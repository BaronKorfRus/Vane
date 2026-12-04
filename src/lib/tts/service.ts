/**
 * Очередь локального синтеза.
 *
 * Один процесс синтеза, один запрос за раз, не больше `maxPending` ждущих.
 * Перегрузка получает `429` до того, как что-то начнёт вычисляться. Процесс
 * поднимается по первому запросу и переиспользуется; после таймаута или
 * падения он считается мёртвым, и следующий запрос поднимает новый.
 *
 * Внедрение рабочего процесса позволяет проверить очередь без Python и без
 * весов.
 */
import {
  MAX_TTS_PENDING,
  TTS_READY_TIMEOUT_MS,
  TTS_TIMEOUT_MS,
  TtsError,
} from './limits';

export type TtsWorker = {
  /** Синтезировать текст и вернуть готовый WAV. */
  request(text: string): Promise<Buffer>;
  /** Освободить процесс. */
  dispose(): void;
};

export type TtsServiceOptions = {
  startWorker: () => Promise<TtsWorker>;
  maxPending?: number;
  timeoutMs?: number;
  readyTimeoutMs?: number;
};

type Job = {
  text: string;
  resolve: (wav: Buffer) => void;
  reject: (err: TtsError) => void;
};

/** Таймаут, который не оставляет висящий таймер. */
const withTimeout = async <T>(
  work: Promise<T>,
  timeoutMs: number,
): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;

  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new TtsError('timeout', `Synthesis exceeded ${timeoutMs} ms`));
    }, timeoutMs);
  });

  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

export class TtsService {
  private worker: TtsWorker | null = null;
  private starting: Promise<TtsWorker> | null = null;
  private queue: Job[] = [];
  private running = false;

  private readonly startWorker: () => Promise<TtsWorker>;
  private readonly maxPending: number;
  private readonly timeoutMs: number;
  private readonly readyTimeoutMs: number;

  constructor(options: TtsServiceOptions) {
    this.startWorker = options.startWorker;
    this.maxPending = options.maxPending ?? MAX_TTS_PENDING;
    this.timeoutMs = options.timeoutMs ?? TTS_TIMEOUT_MS;
    this.readyTimeoutMs = options.readyTimeoutMs ?? TTS_READY_TIMEOUT_MS;
  }

  get isBusy(): boolean {
    return this.running || this.queue.length > 0;
  }

  get pending(): number {
    return this.queue.length;
  }

  /** Синтезировать фрагмент. Один за раз, с ограниченной очередью. */
  synthesize(text: string): Promise<Buffer> {
    if (this.queue.length >= this.maxPending) {
      return Promise.reject(
        new TtsError('busy', 'Too many pending synthesis requests'),
      );
    }

    return new Promise<Buffer>((resolve, reject) => {
      this.queue.push({ text, resolve, reject });
      void this.pump();
    });
  }

  /** Освободить процесс (например, при остановке приложения). */
  dispose(): void {
    this.worker?.dispose();
    this.worker = null;
    this.starting = null;

    const pending = this.queue;
    this.queue = [];
    for (const job of pending) {
      job.reject(new TtsError('unavailable', 'Synthesis worker disposed'));
    }
  }

  private async ensureWorker(): Promise<TtsWorker> {
    if (this.worker) return this.worker;

    if (!this.starting) {
      this.starting = withTimeout(this.startWorker(), this.readyTimeoutMs)
        .then((worker) => {
          this.worker = worker;
          return worker;
        })
        .catch((cause: unknown) => {
          // Нет Python, модели или процесс не поднялся: это «недоступно».
          throw new TtsError('unavailable', 'Cannot start the synthesis worker', {
            cause,
          });
        })
        .finally(() => {
          this.starting = null;
        });
    }

    return this.starting;
  }

  /** Снять с процесса рабочего после сбоя, чтобы следующий запрос поднял новый. */
  private dropWorker(): void {
    const worker = this.worker;
    this.worker = null;

    try {
      worker?.dispose();
    } catch {
      // Процесс уже мог умереть.
    }
  }

  private async pump(): Promise<void> {
    if (this.running) return;

    const job = this.queue.shift();
    if (!job) return;

    this.running = true;

    try {
      const worker = await this.ensureWorker();
      const wav = await withTimeout(worker.request(job.text), this.timeoutMs);

      if (!Buffer.isBuffer(wav) || wav.length === 0) {
        throw new TtsError('synthesis_failed', 'Synthesis returned no audio');
      }

      job.resolve(wav);
    } catch (err) {
      const error =
        err instanceof TtsError
          ? err
          : new TtsError('synthesis_failed', 'Synthesis failed', { cause: err });

      // После таймаута или смерти процесса рабочий непригоден.
      if (error.code !== 'busy') this.dropWorker();

      job.reject(error);
    } finally {
      this.running = false;
      // Следующий запрос из очереди — после завершения текущего.
      if (this.queue.length > 0) void this.pump();
    }
  }
}

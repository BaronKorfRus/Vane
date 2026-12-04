/**
 * Один экземпляр ASR-модели на процесс.
 *
 * Правила из спецификации:
 *   - модель грузится лениво, по первому валидному запросу, и переиспользуется;
 *   - одновременно идёт не больше одного распознавания: второй запрос получает
 *     `busy` (429), а не второй экземпляр модели в памяти;
 *   - через `idleTtlMs` после завершения последнего запроса модель
 *     освобождается, и следующий запрос грузит её снова.
 *
 * Таймер простоя ставится ПОСЛЕ завершения запроса, а не при старте: иначе
 * длинное распознавание могло бы лишиться модели прямо во время работы.
 *
 * Загрузчик и таймеры внедряются, поэтому логика проверяется без GGUF и без
 * настоящего рантайма.
 */
import { PcmError } from './errors';

/** Минимум, который нужно от модели, чтобы менеджер работал. */
export type TranscribeModelLike = {
  transcribe(samples: Float32Array): Promise<{
    text: string;
    /** Распознавание остановлено (таймаут/отмена) — текст может быть частичным. */
    aborted?: boolean;
    /** Вход не поместился в контекст модели. */
    truncated?: boolean;
  }>;
  dispose(): void;
};

export type TranscriptionManagerOptions = {
  /** Ленивая загрузка модели. Вызывается один раз на экземпляр. */
  loadModel: () => Promise<TranscribeModelLike>;
  modelPath: string;
  idleTtlMs: number;
  setTimeoutFn?: (fn: () => void, delay: number) => unknown;
  clearTimeoutFn?: (timer: unknown) => void;
};

export class TranscriptionManager {
  private model: TranscribeModelLike | null = null;
  private loading: Promise<TranscribeModelLike> | null = null;
  private busy = false;
  private idleTimer: unknown = null;

  private readonly loadModel: () => Promise<TranscribeModelLike>;
  private readonly idleTtlMs: number;
  private readonly setTimeoutFn: (fn: () => void, delay: number) => unknown;
  private readonly clearTimeoutFn: (timer: unknown) => void;

  /** Путь к модели: попадает в сообщение об ошибке, не в ответ. */
  readonly modelPath: string;

  constructor(options: TranscriptionManagerOptions) {
    this.loadModel = options.loadModel;
    this.modelPath = options.modelPath;
    this.idleTtlMs = options.idleTtlMs;
    this.setTimeoutFn =
      options.setTimeoutFn ??
      ((fn, delay) => setTimeout(fn, delay) as unknown);
    this.clearTimeoutFn =
      options.clearTimeoutFn ??
      ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  }

  get isLoaded(): boolean {
    return this.model !== null;
  }

  get isBusy(): boolean {
    return this.busy;
  }

  /** Загруженная модель или её загрузка; ошибка загрузки — `not_configured`. */
  private async ensureModel(): Promise<TranscribeModelLike> {
    if (this.model) return this.model;

    if (!this.loading) {
      this.loading = this.loadModel()
        .then((model) => {
          this.model = model;
          return model;
        })
        .catch((cause: unknown) => {
          // Нет файла или он не читается: модель не настроена. Остальной Vane
          // продолжает работать, поэтому это 503, а не падение процесса.
          throw new PcmError(
            'not_configured',
            `Cannot load the model at ${this.modelPath}`,
            { cause },
          );
        })
        .finally(() => {
          this.loading = null;
        });
    }

    return this.loading;
  }

  /** Распознать PCM. Один вызов за раз. */
  async transcribe(samples: Float32Array): Promise<{
    text: string;
    aborted: boolean;
    truncated: boolean;
  }> {
    if (this.busy) {
      throw new PcmError('busy', 'A transcription is already running');
    }

    this.busy = true;
    this.cancelIdleTimer();

    try {
      const model = await this.ensureModel();
      const result = await model.transcribe(samples);

      return {
        text: typeof result.text === 'string' ? result.text : '',
        aborted: result.aborted === true,
        truncated: result.truncated === true,
      };
    } catch (err) {
      // Ошибку самой модели отличаем от «её нет»: первая уже `PcmError`,
      // вторая — обычная ошибка рантайма, и её надо завернуть в 502.
      if (err instanceof PcmError) throw err;

      throw new PcmError('transcription_failed', 'Transcription failed', {
        cause: err,
      });
    } finally {
      this.busy = false;
      // Таймер ставится только когда запрос действительно завершился.
      if (this.model) this.scheduleIdleUnload();
    }
  }

  private scheduleIdleUnload(): void {
    this.cancelIdleTimer();

    this.idleTimer = this.setTimeoutFn(() => {
      this.idleTimer = null;
      // Не выгружаем модель посреди нового запроса: его старт снял бы таймер,
      // но защита не лишняя, если таймер уже был в очереди.
      if (this.busy) return;
      this.unload();
    }, this.idleTtlMs);
  }

  private cancelIdleTimer(): void {
    if (this.idleTimer !== null) {
      this.clearTimeoutFn(this.idleTimer);
      this.idleTimer = null;
    }
  }

  /** Освободить модель. Следующий запрос загрузит её заново. */
  unload(): void {
    if (!this.model) return;

    const model = this.model;
    this.model = null;

    try {
      model.dispose();
    } catch {
      // Освобождение уже не влияет на запрос: ошибку здесь глотаем, иначе
      // таймер упадёт с необработанным исключением.
    }
  }
}

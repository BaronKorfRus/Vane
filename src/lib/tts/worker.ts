/**
 * Процесс синтеза: запуск Python и обмен JSON-строками.
 *
 * Модель живёт в отдельном процессе, потому что Silero и RUAccent — Python.
 * Node только передаёт текст и забирает готовый WAV. Процесс один: очередь
 * выше гарантирует, что одновременно идёт не больше одного запроса.
 */
import { spawn } from 'node:child_process';
import { readFile, unlink } from 'node:fs/promises';
import { TTS_STDERR_TAIL_BYTES } from './limits';
import type { TtsWorker } from './service';

export type WorkerCommand = {
  command: string;
  args: string[];
};

/** Команда из окружения: путь к Python и к worker.py можно переопределить. */
export const workerCommandFromEnv = (): WorkerCommand => ({
  command: process.env.TTS_PYTHON?.trim() || 'python3',
  args: [process.env.TTS_WORKER_SCRIPT?.trim() || '/opt/tts/worker.py'],
});

type Pending = {
  resolve: (wav: Buffer) => void;
  reject: (err: Error) => void;
};

type WorkerMessage = {
  ready?: boolean;
  fatal?: string;
  id?: number;
  ok?: boolean;
  wav?: string;
  ms?: number;
  error?: string;
};

/** Запустить процесс и дождаться его готовности. */
export const startPythonWorker = async (
  command: WorkerCommand = workerCommandFromEnv(),
): Promise<TtsWorker> => {
  const child = spawn(command.command, command.args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: process.env,
  });

  const pending = new Map<number, Pending>();
  let nextId = 1;
  let stderr = '';
  let closed = false;
  let stdoutBuffer = '';

  const failAll = (error: Error) => {
    for (const [, job] of pending) job.reject(error);
    pending.clear();
  };

  const ready = new Promise<void>((resolve, reject) => {
    const onLine = (line: string) => {
      if (!line.trim()) return;

      let message: WorkerMessage;
      try {
        message = JSON.parse(line) as WorkerMessage;
      } catch {
        return;
      }

      if (message.ready) {
        resolve();
        return;
      }

      if (message.fatal) {
        reject(new Error(`Synthesis worker failed: ${message.fatal}`));
        return;
      }

      if (typeof message.id !== 'number') return;

      const job = pending.get(message.id);
      if (!job) return;
      pending.delete(message.id);

      if (!message.ok || !message.wav) {
        job.reject(
          new Error(message.error ?? 'Synthesis worker returned an error'),
        );
        return;
      }

      const path = message.wav;

      // WAV читается и сразу удаляется: временные файлы не копятся.
      void readFile(path)
        .then((data) => job.resolve(data))
        .catch((err: Error) => job.reject(err))
        .finally(() => {
          void unlink(path).catch(() => undefined);
        });
    };

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdoutBuffer += chunk;

      let index = stdoutBuffer.indexOf('\n');
      while (index !== -1) {
        const line = stdoutBuffer.slice(0, index);
        stdoutBuffer = stdoutBuffer.slice(index + 1);
        onLine(line);
        index = stdoutBuffer.indexOf('\n');
      }
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-TTS_STDERR_TAIL_BYTES);
    });

    child.once('error', (err) => {
      closed = true;
      reject(
        err.message.includes('ENOENT')
          ? new Error(`Python is not available: ${err.message}`)
          : err,
      );
      failAll(err);
    });

    child.once('close', (code) => {
      closed = true;
      const error = new Error(
        `Synthesis worker exited with code ${code ?? 'null'}${
          stderr ? `: ${stderr.trim()}` : ''
        }`,
      );
      reject(error);
      failAll(error);
    });
  });

  try {
    await ready;
  } catch (err) {
    try {
      child.kill('SIGKILL');
    } catch {
      // Процесс уже завершился.
    }
    throw err;
  }

  return {
    async request(text: string) {
      if (closed) throw new Error('Synthesis worker is not running');

      const id = nextId++;

      return new Promise<Buffer>((resolve, reject) => {
        pending.set(id, { resolve, reject });

        child.stdin.write(`${JSON.stringify({ id, text })}\n`, (err) => {
          if (!err) return;
          const job = pending.get(id);
          pending.delete(id);
          job?.reject(err);
        });
      });
    },
    dispose() {
      closed = true;
      failAll(new Error('Synthesis worker disposed'));
      try {
        child.kill('SIGTERM');
      } catch {
        // Уже завершился.
      }
    },
  };
};

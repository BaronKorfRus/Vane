/**
 * Настоящий загрузчик модели для `/api/transcribe`.
 *
 * `transcribe-cpp` подгружается лениво: пакет тянет нативную библиотеку под
 * Linux, а сборка и тесты идут и на Windows. Поэтому импорт модуля спрятан за
 * `await import(...)` — без установленной платформенной сборки приложение
 * стартует, а маршрут честно отвечает 503.
 *
 * Модель одна на процесс: путь берётся из `TRANSCRIBE_MODEL_PATH`, иначе из
 * `/models/parakeet-…gguf`. Язык — автоопределение, `TRANSCRIBE_LANGUAGE`
 * позволяет зафиксировать его.
 */
import { PcmError } from './errors';
import { PCM_SAMPLE_RATE } from './limits';
import type { TranscribeModelLike } from './manager';

/** Минимум типов из `transcribe-cpp`, который использует Vane. */
type NativeSession = {
  limits: { effectiveMaxAudioMs: number };
  run(
    samples: Float32Array,
    options?: { language?: string },
  ): Promise<{ text: string; aborted?: boolean; truncated?: boolean }>;
  dispose(): void;
};

type NativeModel = {
  createSession(options?: { nThreads?: number }): NativeSession;
  transcribe(
    samples: Float32Array,
    options?: { language?: string },
  ): Promise<{ text: string }>;
  dispose(): void;
};

type TranscribeCppModule = {
  TranscribeModel: {
    load(
      path: string,
      options?: { backend?: string; noMmap?: boolean },
    ): Promise<NativeModel>;
  };
};

const loadModule = async (): Promise<TranscribeCppModule> => {
  try {
    // Обычный импорт по имени пакета: Next оставляет его внешним
    // (`serverExternalPackages`), поэтому нативная библиотека грузится из
    // node_modules в рантайме, а не упаковывается сборщиком.
    const mod = (await import('transcribe-cpp')) as unknown as TranscribeCppModule;

    if (!mod?.TranscribeModel?.load) {
      throw new Error('transcribe-cpp has no TranscribeModel.load');
    }

    return mod;
  } catch (cause) {
    // Платформенной сборки нет (например, Windows) или пакет не установлен:
    // это «не настроено», а не поломка приложения.
    throw new PcmError(
      'not_configured',
      'transcribe-cpp is not available on this platform',
      { cause },
    );
  }
};

export type LoadOptions = {
  modelPath: string;
  language?: string;
  /** Потоков CPU: 0 — значение библиотеки. */
  threads?: number;
};

/**
 * Загрузить модель и вернуть обёртку с одним `transcribe`.
 *
 * Сессия создаётся один раз вместе с моделью и переиспользуется: она держит
 * KV-буфер, а распознавание и так идёт по одному за раз (это гарантирует
 * менеджер). На выгрузке модели сессия освобождается вместе с ней.
 */
export const loadTranscribeModel = async ({
  modelPath,
  language,
  threads,
}: LoadOptions): Promise<TranscribeModelLike> => {
  const mod = await loadModule();

  // CPU: на хосте нет CUDA. `backend: 'cpu'` не даёт рантайму пытаться
  // поднять GPU-устройство, даже если Vulkan-слой есть в образе.
  const model = await mod.TranscribeModel.load(modelPath, { backend: 'cpu' });

  let session: NativeSession | null = null;

  const ensureSession = (): NativeSession => {
    if (!session) {
      session = model.createSession(threads ? { nThreads: threads } : undefined);
    }
    return session;
  };

  return {
    async transcribe(samples: Float32Array) {
      const result = await ensureSession().run(
        samples,
        language ? { language } : undefined,
      );

      return {
        text: typeof result.text === 'string' ? result.text : '',
        aborted: result.aborted === true,
        truncated: result.truncated === true,
      };
    },
    dispose() {
      try {
        session?.dispose();
      } finally {
        session = null;
        model.dispose();
      }
    },
  };
};

/** Язык из окружения, если задан; пустая строка — автоопределение. */
export const transcriptionLanguage = (): string | undefined => {
  const value = (process.env.TRANSCRIBE_LANGUAGE ?? '').trim();
  return value.length > 0 ? value : undefined;
};

/** Потоки из окружения: без значения — решение библиотеки. */
export const transcriptionThreads = (): number | undefined => {
  const raw = (process.env.TRANSCRIBE_THREADS ?? '').trim();
  if (!raw) return undefined;

  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : undefined;
};

/** Частота, которую ждёт модель; вынесена для проверок и диагностики. */
export const expectedSampleRate = PCM_SAMPLE_RATE;

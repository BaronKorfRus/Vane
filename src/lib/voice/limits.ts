/**
 * Лимиты пути диктовки.
 *
 * Отдельно от `lib/intake/limits.ts` (файл с iPhone до 8 МиБ) и
 * `lib/vision/limits.ts` (base64-картинки): здесь сырой PCM, который клиент
 * уже привёл к 16 кГц mono float32.
 */

/** Максимум тела PCM: 60 с при 16 кГц × 4 байта. */
export const MAX_PCM_BYTES = 3_840_000;

/** Частота дискретизации, которую ждёт модель Parakeet. */
export const PCM_SAMPLE_RATE = 16_000;

/** Длина записи, после которой клиент останавливается сам. */
export const MAX_RECORDING_MS = 60_000;

/** Сколько модель живёт без запросов, прежде чем освободить память. */
export const MODEL_IDLE_TTL_MS = 10 * 60 * 1000;

/** Путь к модели по умолчанию: каталог Orca смонтирован в /models. */
export const DEFAULT_MODEL_PATH =
  '/models/parakeet-tdt-0.6b-v3-Q8_0.gguf';

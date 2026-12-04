/**
 * Лимиты vision-пути.
 *
 * Отдельно от лимитов импорта (`lib/intake/limits.ts`): там размер исходного
 * файла с iPhone (до 8 МиБ), здесь — уже уменьшенный клиентом JPEG/PNG в
 * data-URL. Спецификация фиксирует 2 МиБ на изображение и 9 МиБ на тело.
 */

/** Максимум закодированного изображения после декодирования base64. */
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

/** Максимум изображений в одном запросе. */
export const MAX_IMAGES = 3;

/** Максимум тела запроса для /api/chat и /api/search. */
export const MAX_JSON_BODY_BYTES = 9 * 1024 * 1024;

/** Бюджет ответа vision-модели, пока не проверен на трёх скриншотах. */
export const VISION_MAX_TOKENS = 800;

/** Таймаут одного vision-запроса. */
export const VISION_TIMEOUT_MS = 120_000;

/** Длинная сторона, до которой клиент уменьшает изображение. */
export const CLIENT_MAX_IMAGE_EDGE = 1568;

/** Качество JPEG при отправке. */
export const CLIENT_JPEG_QUALITY = 0.85;

/**
 * Штатная vision-модель: скриншот автоматически обрабатывает `deepseek-flash`
 * из существующего провайдера DeepSeek. Модель ответа выбирается отдельно.
 */
export const VISION_MODEL_KEY = 'deepseek-flash';

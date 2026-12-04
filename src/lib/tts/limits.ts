/**
 * Лимиты и ошибки локальной озвучки.
 *
 * Тело запроса ограничено до синтеза, абзац — тоже: длинный абзац дороже
 * синтезировать и он позже начинает звучать. Код ошибки нужен клиенту, чтобы
 * показать понятный текст, а не «500».
 */

/** Предел одного абзаца: короткая фраза играет почти сразу. */
export const MAX_TTS_TEXT_CHARS = 600;

/** Предел тела запроса: JSON с абзацем и запасом на служебные поля. */
export const MAX_TTS_BODY_BYTES = 8 * 1024;

/** Сколько запросов ждёт в очереди сверх выполняющегося. */
export const MAX_TTS_PENDING = 2;

/** Сколько ждать один синтез: холодная загрузка модели входит сюда. */
export const TTS_TIMEOUT_MS = 120_000;

/** Сколько ждать готовности нового процесса после запуска. */
export const TTS_READY_TIMEOUT_MS = 120_000;

/** Сколько хранить журнал stderr рабочего процесса. */
export const TTS_STDERR_TAIL_BYTES = 4 * 1024;

export type TtsErrorCode =
  | 'invalid_request'
  | 'too_large'
  | 'unsupported_type'
  | 'busy'
  | 'unavailable'
  | 'timeout'
  | 'synthesis_failed';

const STATUS: Record<TtsErrorCode, number> = {
  invalid_request: 400,
  too_large: 413,
  unsupported_type: 415,
  busy: 429,
  unavailable: 503,
  timeout: 504,
  synthesis_failed: 502,
};

export class TtsError extends Error {
  readonly code: TtsErrorCode;
  readonly status: number;

  constructor(code: TtsErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'TtsError';
    this.code = code;
    this.status = STATUS[code];
  }
}

/** Текст для пользователя по коду ошибки. */
export const ttsErrorMessage = (code: TtsErrorCode): string => {
  switch (code) {
    case 'invalid_request':
      return 'Нечего озвучивать: текст пустой или не распознан.';
    case 'too_large':
      return 'Фрагмент ответа слишком длинный для озвучки.';
    case 'unsupported_type':
      return 'Неверный тип запроса: ожидается JSON.';
    case 'busy':
      return 'Озвучка уже готовит другой фрагмент. Подождите немного.';
    case 'unavailable':
      return 'Локальная озвучка недоступна: модель не загрузилась. Остальной Vane работает как обычно.';
    case 'timeout':
      return 'Синтез занял слишком много времени. Попробуйте озвучить ещё раз.';
    case 'synthesis_failed':
      return 'Не удалось синтезировать речь. Попробуйте ещё раз.';
  }
};

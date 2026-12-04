/**
 * Ошибки пути диктовки.
 *
 * Коды закреплены спецификацией: 400 — невалидное тело, 413 — слишком
 * большое, 415 — неправильный тип содержимого, 429 — занято, 503 — модель не
 * настроена. Сообщение для пользователя отдельное от технической причины:
 * наружу не должны уходить пути файлов и внутренние ошибки.
 */
export type PcmErrorCode =
  | 'invalid_request'
  | 'too_large'
  | 'unsupported_type'
  | 'busy'
  | 'not_configured'
  | 'transcription_failed';

const STATUS: Record<PcmErrorCode, number> = {
  invalid_request: 400,
  too_large: 413,
  unsupported_type: 415,
  busy: 429,
  not_configured: 503,
  transcription_failed: 502,
};

export class PcmError extends Error {
  readonly code: PcmErrorCode;
  readonly status: number;

  constructor(code: PcmErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'PcmError';
    this.code = code;
    this.status = STATUS[code];
  }
}

/** Текст для пользователя по коду ошибки. */
export const pcmErrorMessage = (code: PcmErrorCode): string => {
  switch (code) {
    case 'invalid_request':
      return 'Запись не распознана: ожидается 16 кГц mono float32 без пустых и битых сэмплов.';
    case 'too_large':
      return 'Запись слишком длинная: не больше 60 секунд.';
    case 'unsupported_type':
      return 'Неверный тип запроса: ожидается application/octet-stream.';
    case 'busy':
      return 'Распознавание уже идёт. Дождитесь результата и повторите.';
    case 'not_configured':
      return 'Распознавание речи не настроено: модель не найдена. Остальной Vane работает как обычно.';
    case 'transcription_failed':
      return 'Не удалось распознать запись. Черновик сохранён, попробуйте ещё раз.';
  }
};

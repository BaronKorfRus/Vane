/**
 * Ошибки vision-пути.
 *
 * Спецификация закрепляет HTTP-коды за классами ошибок:
 *   400 — невалидный запрос (плохой data-URL, лишнее изображение, формат);
 *   413 — превышен размер тела или изображения;
 *   502 — провайдер вернул ошибку, пустую или усечённую расшифровку;
 *   503 — vision-модель не настроена;
 *   504 — таймаут провайдера.
 *
 * Маршруты ловят `VisionError` и отдают JSON до открытия потока и до запуска
 * поиска, поэтому поиск по ошибке распознавания не начинается.
 */
export type VisionErrorCode =
  | 'invalid_request'
  | 'too_large'
  | 'provider_error'
  | 'not_configured'
  | 'timeout'
  | 'aborted';

const STATUS: Record<VisionErrorCode, number> = {
  invalid_request: 400,
  too_large: 413,
  provider_error: 502,
  not_configured: 503,
  timeout: 504,
  aborted: 499,
};

export class VisionError extends Error {
  readonly code: VisionErrorCode;
  readonly status: number;

  constructor(code: VisionErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'VisionError';
    this.code = code;
    this.status = STATUS[code];
  }
}

/** Текст для пользователя: кириллица, без внутренних терминов провайдера. */
export const visionErrorMessage = (code: VisionErrorCode): string => {
  switch (code) {
    case 'invalid_request':
      return 'Изображение не принято: нужен PNG или JPEG, не больше трёх штук.';
    case 'too_large':
      return 'Изображение или запрос слишком большие.';
    case 'provider_error':
      return 'Не удалось распознать изображение. Черновик сохранён, можно повторить отправку.';
    case 'not_configured':
      return 'Vision-модель не настроена. Скриншоты пока не распознаются.';
    case 'timeout':
      return 'Распознавание изображения не уложилось во время. Черновик сохранён, можно повторить.';
    case 'aborted':
      return 'Распознавание отменено.';
  }
};

/**
 * Обработка `POST /api/transcribe` без Next.
 *
 * Маршрут — тонкая обёртка вокруг этой функции: так проверяются статусы
 * 400/413/415/429/503 и тело ответа без поднятия сервера и без нативной модели.
 *
 * Порядок важен: сначала локальный доступ, затем тип содержимого, затем чтение
 * тела с лимитом, затем разбор PCM, и только потом модель. Поэтому невалидное
 * тело не загружает модель и не платит за распознавание.
 */
import { checkIntakeAccess } from '@/lib/intake/access';
import { BodyTooLargeError, readBodyWithLimit } from '@/lib/intake/body';
import { PcmError, pcmErrorMessage, type PcmErrorCode } from './errors';
import { MAX_PCM_BYTES } from './limits';
import { parsePcmBody } from './pcm';
import type { TranscriptionManager } from './manager';

export type TranscribeDeps = {
  /** Менеджер модели; внедряется, чтобы проверки не грузили GGUF. */
  manager: Pick<TranscriptionManager, 'transcribe'>;
};

const JSON_STATUS: Record<PcmErrorCode, number> = {
  invalid_request: 400,
  too_large: 413,
  unsupported_type: 415,
  busy: 429,
  not_configured: 503,
  transcription_failed: 502,
};

const errorResponse = (code: PcmErrorCode): Response =>
  Response.json(
    { message: pcmErrorMessage(code), code },
    { status: JSON_STATUS[code] },
  );

/** Тип тела проверяется по заголовку, но тело всё равно перечитывается. */
const isOctetStream = (req: Request): boolean => {
  const contentType = (req.headers.get('content-type') ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase();

  return contentType === 'application/octet-stream';
};

export const handleTranscribe = async (
  req: Request,
  { manager }: TranscribeDeps,
): Promise<Response> => {
  // Тот же локальный доступ, что у импорта: порт Vane не выставлен наружу,
  // а за прокси доверие строится на приватном адресе.
  const access = checkIntakeAccess(req);

  if (!access.ok) {
    return Response.json({ message: access.message }, { status: access.status });
  }

  if (!isOctetStream(req)) {
    return errorResponse('unsupported_type');
  }

  let raw: Buffer;

  try {
    raw = await readBodyWithLimit(req, MAX_PCM_BYTES);
  } catch (err) {
    if (err instanceof BodyTooLargeError) {
      return errorResponse('too_large');
    }
    throw err;
  }

  let samples: Float32Array;

  try {
    samples = parsePcmBody(raw);
  } catch (err) {
    if (err instanceof PcmError) return errorResponse(err.code);
    throw err;
  }

  try {
    const result = await manager.transcribe(samples);

    // Пустой текст — успешное распознавание без речи, а не ошибка.
    return Response.json({ text: result.text }, { status: 200 });
  } catch (err) {
    if (err instanceof PcmError) return errorResponse(err.code);
    throw err;
  }
};

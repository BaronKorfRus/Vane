/**
 * `POST /api/tts` без Next.
 *
 * Маршрут — тонкая обёртка: проверки тела и абзаца, вызов локального синтеза и
 * отдача WAV. До синтеза отсекается всё, что заведомо не нужно модели, чтобы
 * перегрузка и лишняя работа не начинались.
 */
import { checkIntakeAccess } from '@/lib/intake/access';
import { BodyTooLargeError, readBodyWithLimit } from '@/lib/intake/body';
import { cleanSpeechText } from './text';
import {
  MAX_TTS_BODY_BYTES,
  MAX_TTS_TEXT_CHARS,
  TtsError,
  ttsErrorMessage,
  type TtsErrorCode,
} from './limits';

export type TtsDeps = {
  /** Очередь синтеза; внедряется, чтобы проверки не запускали Python. */
  service: { synthesize: (text: string) => Promise<Buffer> };
};

const STATUS: Record<TtsErrorCode, number> = {
  invalid_request: 400,
  too_large: 413,
  unsupported_type: 415,
  busy: 429,
  unavailable: 503,
  timeout: 504,
  synthesis_failed: 502,
};

const errorResponse = (code: TtsErrorCode): Response =>
  Response.json(
    { message: ttsErrorMessage(code), code },
    { status: STATUS[code] },
  );

const isJson = (req: Request): boolean => {
  const contentType = (req.headers.get('content-type') ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase();

  return contentType === 'application/json';
};

export const handleTts = async (
  req: Request,
  { service }: TtsDeps,
): Promise<Response> => {
  // Тот же локальный доступ, что у импорта и диктовки.
  const access = checkIntakeAccess(req);
  if (!access.ok) {
    return Response.json({ message: access.message }, { status: access.status });
  }

  if (!isJson(req)) {
    return errorResponse('unsupported_type');
  }

  let raw: Buffer;
  try {
    raw = await readBodyWithLimit(req, MAX_TTS_BODY_BYTES);
  } catch (err) {
    if (err instanceof BodyTooLargeError) return errorResponse('too_large');
    throw err;
  }

  let payload: unknown;
  try {
    payload = JSON.parse(raw.toString('utf8'));
  } catch {
    return errorResponse('invalid_request');
  }

  const text = (payload as { text?: unknown } | null)?.text;

  if (typeof text !== 'string') {
    return errorResponse('invalid_request');
  }

  // Сервер повторяет очистку: клиент не должен присылать разметку в обход.
  const speech = cleanSpeechText(text);

  if (speech.length === 0) {
    return errorResponse('invalid_request');
  }

  if (speech.length > MAX_TTS_TEXT_CHARS) {
    return errorResponse('too_large');
  }

  try {
    const wav = await service.synthesize(speech);

    return new Response(new Uint8Array(wav), {
      status: 200,
      headers: {
        'content-type': 'audio/wav',
        'content-length': String(wav.length),
        // Аудио не сохраняется и не кешируется: это ответ, а не файл.
        'cache-control': 'no-store',
      },
    });
  } catch (err) {
    if (err instanceof TtsError) return errorResponse(err.code);
    return errorResponse('synthesis_failed');
  }
};

/**
 * Клиент `/api/transcribe`.
 *
 * Отправляет готовый PCM (16 кГц mono float32 little-endian) и превращает
 * ответ в один из двух результатов: текст или причина отказа. Наружу не
 * выходит ни исключение `fetch`, ни HTML от прокси — вызывающий код всегда
 * получает предсказуемый объект и показывает понятное сообщение.
 */
import type { DictationError } from './dictation';
import { dictationErrorFromStatus } from './dictation';

export type TranscribeSuccess = { ok: true; text: string };
export type TranscribeFailure = { ok: false; error: DictationError };

export type TranscribeResult = TranscribeSuccess | TranscribeFailure;

/**
 * Прочитать тело ответа как JSON, но не падать на HTML/пустом теле.
 *
 * Прокси и Next в аварийной ситуации отдают HTML или пустоту, и `res.json()`
 * тогда бросает. Сообщение из такого тела всё равно нужно, если оно есть.
 */
const readJsonSafe = async (
  response: Response,
): Promise<{ message?: string; text?: string } | null> => {
  try {
    const raw = await response.text();
    if (!raw) return null;

    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object'
      ? (parsed as { message?: string; text?: string })
      : null;
  } catch {
    return null;
  }
};

export const transcribePcm = async (
  pcm: ArrayBuffer,
): Promise<TranscribeResult> => {
  let response: Response;

  try {
    response = await fetch('/api/transcribe', {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: pcm,
    });
  } catch {
    // Сеть/VPN отвалились до ответа. Текст в поле не трогаем.
    return { ok: false, error: { kind: 'network' } };
  }

  const payload = await readJsonSafe(response);

  if (response.ok) {
    // Успех с пустым текстом — тишина, а не ошибка.
    return {
      ok: true,
      text: typeof payload?.text === 'string' ? payload.text : '',
    };
  }

  return {
    ok: false,
    error: dictationErrorFromStatus(response.status, payload?.message),
  };
};

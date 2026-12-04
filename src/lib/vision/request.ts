/**
 * Чтение JSON-тела запросов /api/chat и /api/search.
 *
 * Собственный ограниченный читатель, а не `req.json()`: последний читает тело
 * целиком и только потом отдаёт ошибку, поэтому запрос на 500 МиБ успел бы
 * занять память. Здесь тело обрывается, как только превышен лимит, а
 * `Content-Length` используется только как ранний признак, но не как
 * доказательство размера.
 */
import { VisionError } from './errors';
import { MAX_JSON_BODY_BYTES } from './limits';

export type ReadJsonOptions = {
  maxBytes?: number;
};

export const readJsonBody = async (
  req: Request,
  { maxBytes = MAX_JSON_BODY_BYTES }: ReadJsonOptions = {},
): Promise<unknown> => {
  const declared = req.headers.get('content-length');

  if (declared) {
    const size = Number(declared);
    // Явно заявленный большой размер отклоняем сразу: читать его незачем.
    if (Number.isFinite(size) && size > maxBytes) {
      throw new VisionError('too_large', 'Request body exceeds the limit');
    }
  }

  if (!req.body) {
    throw new VisionError('invalid_request', 'Request body is empty');
  }

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;

      total += value.byteLength;

      if (total > maxBytes) {
        throw new VisionError('too_large', 'Request body exceeds the limit');
      }

      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }

  if (total === 0) {
    throw new VisionError('invalid_request', 'Request body is empty');
  }

  const text = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString(
    'utf8',
  );

  try {
    return JSON.parse(text);
  } catch {
    throw new VisionError('invalid_request', 'Request body is not valid JSON');
  }
};

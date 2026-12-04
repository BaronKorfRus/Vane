/**
 * Чтение тела запроса с жёстким лимитом.
 *
 * `Content-Length` не является доверенным: поток обрывается, как только
 * превышен лимит, даже если заголовка нет или он врёт.
 */
export class BodyTooLargeError extends Error {
  readonly limit: number;

  constructor(limit: number) {
    super(`Request body exceeds ${limit} bytes`);
    this.name = 'BodyTooLargeError';
    this.limit = limit;
  }
}

export const readBodyWithLimit = async (
  req: Request,
  limit: number,
): Promise<Buffer> => {
  const declared = req.headers.get('content-length');
  if (declared) {
    const length = Number(declared);
    if (Number.isFinite(length) && length > limit) {
      throw new BodyTooLargeError(limit);
    }
  }

  if (!req.body) return Buffer.alloc(0);

  const reader = req.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;

      total += value.byteLength;
      if (total > limit) {
        throw new BodyTooLargeError(limit);
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }

  return Buffer.concat(chunks);
};

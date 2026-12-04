/**
 * Минимальный разбор multipart/form-data для импорта.
 *
 * Зависимости ради одного парсера не добавляем: тело уже прочитано целиком
 * и ограничено лимитом, поэтому разбор в памяти безопасен.
 */

export type MultipartPart = {
  name: string;
  filename?: string;
  contentType?: string;
  data: Buffer;
};

const CRLF = Buffer.from('\r\n');
const DOUBLE_CRLF = Buffer.from('\r\n\r\n');

export const parseMultipart = (
  body: Buffer,
  boundary: string,
): MultipartPart[] | null => {
  if (!boundary) return null;

  const delimiter = Buffer.from(`--${boundary}`);
  const parts: MultipartPart[] = [];

  let cursor = body.indexOf(delimiter);
  if (cursor === -1) return null;

  while (cursor !== -1) {
    cursor += delimiter.length;

    // Закрывающая граница: `--boundary--`
    if (body[cursor] === 0x2d && body[cursor + 1] === 0x2d) break;
    if (body[cursor] === 0x0d && body[cursor + 1] === 0x0a) cursor += 2;

    const headerEnd = body.indexOf(DOUBLE_CRLF, cursor);
    if (headerEnd === -1) break;

    const headerText = body.toString('utf8', cursor, headerEnd);
    const dataStart = headerEnd + DOUBLE_CRLF.length;

    const nextDelimiter = body.indexOf(delimiter, dataStart);
    if (nextDelimiter === -1) break;

    // Перед следующей границей стоит CRLF, он не часть данных.
    let dataEnd = nextDelimiter;
    if (
      dataEnd >= 2 &&
      body[dataEnd - 2] === CRLF[0] &&
      body[dataEnd - 1] === CRLF[1]
    ) {
      dataEnd -= 2;
    }

    const disposition = headerText
      .split('\r\n')
      .find((line) => /^content-disposition:/i.test(line));

    const name = disposition?.match(/name="([^"]*)"/i)?.[1] ?? '';
    const filename = disposition?.match(/filename="([^"]*)"/i)?.[1];
    const contentType = headerText
      .split('\r\n')
      .find((line) => /^content-type:/i.test(line))
      ?.split(':')
      .slice(1)
      .join(':')
      .trim();

    parts.push({
      name,
      filename,
      contentType,
      data: body.subarray(dataStart, dataEnd),
    });

    cursor = nextDelimiter;
  }

  return parts.length > 0 ? parts : null;
};

/** Граница из заголовка `Content-Type`. */
export const multipartBoundary = (contentType: string | null): string | null => {
  if (!contentType) return null;
  if (!/^multipart\/form-data/i.test(contentType)) return null;
  const match = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
  return (match?.[1] ?? match?.[2] ?? '').trim() || null;
};

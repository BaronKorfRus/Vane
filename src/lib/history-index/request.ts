/**
 * `POST /api/chats/search` и `GET /api/chats/search` (статус индекса).
 *
 * Тело ограничено до разбора, запрос — до длины строки; поиск запускается
 * только для непустой строки. Доступ локальный, как у импорта и диктовки:
 * история не должна быть доступна из интернета.
 */
import { checkIntakeAccess } from '@/lib/intake/access';
import { BodyTooLargeError, readBodyWithLimit } from '@/lib/intake/body';
import { MAX_QUERY_CHARS } from './text';
import type { IndexStatus } from './service';

const MAX_BODY_BYTES = 8 * 1024;

export type HistorySearchDeps = {
  service: {
    ensureStarted(): void;
    getStatus(): IndexStatus;
    search(query: string): Promise<{ results: unknown[]; status: IndexStatus }>;
  };
};

const jsonError = (message: string, status: number): Response =>
  Response.json({ message }, { status });

const isJson = (req: Request): boolean =>
  (req.headers.get('content-type') ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase() === 'application/json';

export const handleHistorySearch = async (
  req: Request,
  { service }: HistorySearchDeps,
): Promise<Response> => {
  const access = checkIntakeAccess(req);
  if (!access.ok) {
    return Response.json({ message: access.message }, { status: access.status });
  }

  if (!isJson(req)) {
    return jsonError('Content type must be application/json', 415);
  }

  let raw: Buffer;
  try {
    raw = await readBodyWithLimit(req, MAX_BODY_BYTES);
  } catch (err) {
    if (err instanceof BodyTooLargeError) {
      return jsonError(`Body exceeds ${MAX_BODY_BYTES} bytes`, 413);
    }
    throw err;
  }

  let payload: unknown;
  try {
    payload = JSON.parse(raw.toString('utf8'));
  } catch {
    return jsonError('Invalid JSON body', 400);
  }

  const query = (payload as { query?: unknown } | null)?.query;

  if (typeof query !== 'string') {
    return jsonError('Query must be a string', 400);
  }

  const trimmed = query.trim();

  if (trimmed.length === 0) {
    return jsonError('Query is empty', 400);
  }

  if (trimmed.length > MAX_QUERY_CHARS) {
    return jsonError(`Query exceeds ${MAX_QUERY_CHARS} characters`, 413);
  }

  try {
    const result = await service.search(trimmed);

    return Response.json({
      results: result.results,
      index: result.status,
    });
  } catch (err) {
    console.error('History search failed:', err);
    return jsonError('History search failed', 500);
  }
};

export const handleHistoryStatus = async (
  req: Request,
  { service }: HistorySearchDeps,
): Promise<Response> => {
  const access = checkIntakeAccess(req);
  if (!access.ok) {
    return Response.json({ message: access.message }, { status: access.status });
  }

  service.ensureStarted();

  return Response.json({ index: service.getStatus() });
};

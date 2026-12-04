import Scraper from '@/lib/scraper';
import { isLocalClientRequest } from '@/lib/net/local-access';

export const dynamic = 'force-dynamic';

/**
 * Диагностика чтения страниц.
 *
 * Маршрут не имеет авторизации и отдаёт кусок текста произвольной страницы,
 * поэтому доступен только с доверенного локального адреса. За HTTPS-vhost
 * Vane он закрыт: Nginx не публикует этот путь наружу.
 *
 * GET /api/debug/scrape?url=https://example.com
 */
export const GET = async (req: Request) => {
  if (!isLocalClientRequest(req)) {
    return Response.json({ message: 'Not found' }, { status: 404 });
  }

  const url = new URL(req.url).searchParams.get('url');

  if (!url) {
    return Response.json({ message: 'Missing url' }, { status: 400 });
  }

  const startedAt = Date.now();
  const result = await Scraper.scrape(url);

  return Response.json({
    elapsedMs: Date.now() - startedAt,
    title: result.title,
    chars: result.content.length,
    attempt: Scraper.lastAttempt ?? null,
    preview: result.content.slice(0, 400),
  });
};

import Scraper from '@/lib/scraper';

export const dynamic = 'force-dynamic';

/**
 * Диагностика чтения страниц. Только для локального инстанса:
 * endpoint не имеет авторизации и отдаёт кусок текста страницы.
 *
 * GET /api/debug/scrape?url=https://example.com
 */
export const GET = async (req: Request) => {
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

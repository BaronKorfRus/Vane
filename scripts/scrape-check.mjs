/**
 * Ручная проверка чтения страниц: локально против Firecrawl.
 *
 * В standalone-образе нет src/, поэтому "node -e Scraper.scrape(...)" не работает.
 * Этот файл ходит в собранный route handler /api/debug/scrape.
 *
 *   docker exec vane node /home/vane/scrape-check.mjs
 *   docker exec vane node /home/vane/scrape-check.mjs https://example.com
 */

const DEFAULT_URLS = [
  'https://www.reddit.com/r/DeepSeek/comments/1s694qu/osint_report_deepseek_v4_release_timeline/',
  'https://x.com/deepseek_ai/status/2097930608790167907',
  'https://habr.com/ru/articles/',
  'https://www.ixbt.com/',
  'https://stackoverflow.com/questions/11227809/why-is-processing-a-sorted-array-faster-than-processing-an-unsorted-array',
  'https://medium.com/@talkol/lets-encrypt-is-no-longer-always-free',
  'https://www.cloudflare.com/',
  'https://news.ycombinator.com/item?id=1',
  'https://vc.ru/',
  'https://www.ozon.ru/',
];

const BASE = process.env.SCRAPE_CHECK_BASE ?? 'http://127.0.0.1:3000';
const urls = process.argv.slice(2);
const targets = urls.length > 0 ? urls : DEFAULT_URLS;

const width = (n, len) => String(n ?? '-').padStart(len);

console.log(
  `targets=${targets.length} base=${BASE}\n` +
    '  ms   local  status reason      fc  chosen',
);

for (const url of targets) {
  const startedAt = Date.now();
  try {
    const res = await fetch(
      `${BASE}/api/debug/scrape?url=${encodeURIComponent(url)}`,
      { signal: AbortSignal.timeout(180000) },
    );
    const body = await res.json();
    const a = body.attempt ?? {};
    console.log(
      `${width(body.elapsedMs ?? Date.now() - startedAt, 5)} ${width(a.localChars, 7)} ${width(a.status, 7)} ${String(a.reason ?? '-').padEnd(12)} ${width(a.firecrawlChars, 3)}  ${a.chosen ?? '-'}`,
    );
    if (!res.ok) console.log('       error:', body.message ?? res.status);
  } catch (err) {
    console.log(`${width(Date.now() - startedAt, 5)}  ERROR ${String(err.message).slice(0, 60)}`);
  }
}

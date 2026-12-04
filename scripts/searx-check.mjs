/**
 * Проверка SearXNG внутри контейнера: число результатов и разбивка по движкам.
 *
 *   docker exec vane node /home/vane/searx-check.mjs
 *   docker exec vane node /home/vane/searx-check.mjs "Что такое Keenetic"
 */

const q = process.argv[2] ?? 'Keenetic';
const u = `${process.env.SEARXNG_CHECK_BASE ?? 'http://127.0.0.1:8080'}/search?q=${encodeURIComponent(q)}&format=json`;
const r = await fetch(u, { signal: AbortSignal.timeout(60000) });
const t = await r.text();
console.log(`status=${r.status} bytes=${t.length}`);
if (!r.ok) {
  console.log(t.slice(0, 600));
  process.exit(0);
}
const j = JSON.parse(t);
const byEngine = {};
for (const x of j.results ?? []) byEngine[x.engine] = (byEngine[x.engine] ?? 0) + 1;
console.log(`results=${(j.results ?? []).length}`);
console.log('engines=' + JSON.stringify(byEngine));
console.log('unresponsive=' + JSON.stringify(j.unresponsive_engines ?? []).slice(0, 400));
for (const x of (j.results ?? []).slice(0, 6)) {
  console.log(`- [${x.engine}] ${String(x.title).slice(0, 60)} :: ${String(x.url).slice(0, 80)}`);
}

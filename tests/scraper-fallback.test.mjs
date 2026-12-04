import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  decideFallback,
  isPrivateUrl,
  Budget,
  scrapeWithFirecrawl,
  normalizeForCompare,
  readConfig,
  formatLogLine,
} from '../src/lib/scraper-fallback.ts';

const ok = {
  rawText: 'x'.repeat(600),
  content: '',
  title: 't',
  status: 200,
  threw: false,
};

// --- РїРѕР»РёС‚РёРєР° -------------------------------------------------------------

test('РЅРѕСЂРјР°Р»СЊРЅР°СЏ СЃС‚СЂР°РЅРёС†Р° вЂ” С„РѕР»Р»Р±РµРє РЅРµ РЅСѓР¶РµРЅ', () => {
  assert.deepEqual(decideFallback(ok, { minChars: 500 }), {
    run: false,
    reason: null,
  });
});

test('РїСѓСЃС‚Рѕ РїРѕСЃР»Рµ Readability вЂ” thin', () => {
  assert.deepEqual(decideFallback({ ...ok, rawText: '' }, { minChars: 500 }), {
    run: true,
    reason: 'thin',
  });
});

test('РїРѕСЂРѕРі СЃС‚СЂРѕРіРёР№: 500 СЃРёРјРІРѕР»РѕРІ СЌС‚Рѕ СѓР¶Рµ РґРѕСЃС‚Р°С‚РѕС‡РЅРѕ', () => {
  assert.equal(
    decideFallback({ ...ok, rawText: 'x'.repeat(500) }, { minChars: 500 }).run,
    false,
  );
});

test('РїРѕСЂРѕРі: 499 СЃРёРјРІРѕР»РѕРІ РјР°Р»Рѕ', () => {
  assert.deepEqual(
    decideFallback({ ...ok, rawText: 'x'.repeat(499) }, { minChars: 500 }),
    { run: true, reason: 'thin' },
  );
});

test('goto Р±СЂРѕСЃРёР» РёСЃРєР»СЋС‡РµРЅРёРµ вЂ” timeout', () => {
  assert.deepEqual(
    decideFallback({ ...ok, threw: true, status: 0 }, { minChars: 500 }),
    { run: true, reason: 'timeout' },
  );
});

test('403 РІР°Р¶РЅРµРµ РјР°СЂРєРµСЂР° Р°РЅС‚РёР±РѕС‚Р°', () => {
  assert.deepEqual(
    decideFallback(
      { ...ok, status: 403, rawText: 'Just a moment...' + 'y'.repeat(600) },
      { minChars: 500 },
    ),
    { run: true, reason: 'http4xx' },
  );
});

test('500 вЂ” http5xx', () => {
  assert.deepEqual(decideFallback({ ...ok, status: 500 }, { minChars: 500 }), {
    run: true,
    reason: 'http5xx',
  });
});

test('РјР°СЂРєРµСЂС‹ Р°РЅС‚РёР±РѕС‚Р° СЂР°СЃРїРѕР·РЅР°СЋС‚СЃСЏ', () => {
  for (const marker of [
    'Just a moment',
    'Access denied',
    'Please enable JavaScript',
    'enable cookies',
    'Attention Required',
    'Checking your browser',
    '403 Forbidden',
    'Are you a robot',
  ]) {
    assert.deepEqual(
      decideFallback(
        { ...ok, rawText: marker + ' z'.repeat(400) },
        { minChars: 500 },
      ),
      { run: true, reason: 'antibot' },
      `РЅРµ СЂР°СЃРїРѕР·РЅР°РЅ РјР°СЂРєРµСЂ: ${marker}`,
    );
  }
});

test('thin РІР°Р¶РЅРµРµ antibot: РєРѕСЂРѕС‚РєРёР№ С‚РµРєСЃС‚', () => {
  assert.deepEqual(
    decideFallback({ ...ok, rawText: 'Please enable JavaScript' }, { minChars: 500 }),
    { run: true, reason: 'thin' },
  );
});

test('РїСЂРёРІР°С‚РЅС‹Рµ Р°РґСЂРµСЃР° РѕС‚СЃРµРєР°СЋС‚СЃСЏ', () => {
  for (const u of [
    'http://localhost:8080/x',
    'http://127.0.0.1/',
    'http://10.1.2.3/',
    'http://192.168.1.1/',
    'http://172.16.0.1/',
    'http://172.31.255.1/',
    'http://169.254.1.1/',
    'http://[::1]/',
    'http://[fd00::1]/',
    'http://[fe80::1]/',
    'http://router.local/',
    'http://box.internal/',
    'file:///etc/passwd',
    'ftp://example.com/x',
  ]) {
    assert.equal(isPrivateUrl(u), true, `РЅРµ РѕС‚СЃРµС‡С‘РЅ: ${u}`);
  }
});

test('РїСѓР±Р»РёС‡РЅС‹Рµ Р°РґСЂРµСЃР° РїСЂРѕРїСѓСЃРєР°СЋС‚СЃСЏ', () => {
  for (const u of [
    'https://example.com/',
    'https://reddit.com/r/x',
    'http://172.32.0.1/',
    'http://8.8.8.8/',
    'https://[2606:4700::1111]/',
  ]) {
    assert.equal(isPrivateUrl(u), false, `РѕС€РёР±РѕС‡РЅРѕ РѕС‚СЃРµС‡С‘РЅ: ${u}`);
  }
});

test('РјСѓСЃРѕСЂРЅС‹Р№ URL РЅРµ СЂРѕРЅСЏРµС‚ РїСЂРѕРІРµСЂРєСѓ', () => {
  assert.equal(isPrivateUrl('not a url'), true);
  assert.equal(isPrivateUrl(''), true);
});

// --- Р±СЋРґР¶РµС‚ ---------------------------------------------------------------

const tmp = () =>
  path.join(os.tmpdir(), `budget-${Math.random().toString(36).slice(2)}.json`);
const fixedNow = (iso) => () => new Date(iso);

test('Р±СЋРґР¶РµС‚: РїСѓСЃС‚РѕР№ С„Р°Р№Р» вЂ” ok, РЅРёС‡РµРіРѕ РЅРµ СЃРѕР·РґР°РЅРѕ', async () => {
  const f = tmp();
  const b = new Budget(f, {
    dailyCredits: 40,
    monthlyCredits: 950,
    now: fixedNow('2026-12-04T10:00:00Z'),
  });
  assert.equal(await b.check(), 'ok');
  await assert.rejects(fs.readFile(f));
});

test('Р±СЋРґР¶РµС‚: РґРЅРµРІРЅРѕР№ Р»РёРјРёС‚', async () => {
  const f = tmp();
  const b = new Budget(f, {
    dailyCredits: 5,
    monthlyCredits: 950,
    now: fixedNow('2026-12-04T10:00:00Z'),
  });
  await b.charge(4);
  assert.equal(await b.check(), 'ok');
  await b.charge(1);
  assert.equal(await b.check(), 'day');
});

test('Р±СЋРґР¶РµС‚: РјРµСЃСЏС‡РЅС‹Р№ Р»РёРјРёС‚', async () => {
  const f = tmp();
  const b = new Budget(f, {
    dailyCredits: 1000,
    monthlyCredits: 6,
    now: fixedNow('2026-12-04T10:00:00Z'),
  });
  await b.charge(6);
  assert.equal(await b.check(), 'month');
});

test('Р±СЋРґР¶РµС‚: СЃРјРµРЅР° РјРµСЃСЏС†Р° РѕР±РЅСѓР»СЏРµС‚ spent', async () => {
  const f = tmp();
  let now = new Date('2026-12-30T10:00:00Z');
  const b = new Budget(f, {
    dailyCredits: 5000,
    monthlyCredits: 950,
    now: () => now,
  });
  await b.charge(950);
  assert.equal(await b.check(), 'month');
  now = new Date('2027-01-02T10:00:00Z');
  assert.equal(await b.check(), 'ok');
});

test('Р±СЋРґР¶РµС‚: СЃРјРµРЅР° UTC-РґР°С‚С‹ РѕР±РЅСѓР»СЏРµС‚ daySpent', async () => {
  const f = tmp();
  let now = new Date('2026-12-04T23:00:00Z');
  const b = new Budget(f, {
    dailyCredits: 5,
    monthlyCredits: 950,
    now: () => now,
  });
  await b.charge(5);
  assert.equal(await b.check(), 'day');
  now = new Date('2026-12-05T00:30:00Z');
  assert.equal(await b.check(), 'ok');
});

test('Р±СЋРґР¶РµС‚: circuit breaker РґРµСЂР¶РёС‚СЃСЏ РґРѕ РєРѕРЅС†Р° РїРµСЂРёРѕРґР°', async () => {
  const f = tmp();
  const b = new Budget(f, {
    dailyCredits: 40,
    monthlyCredits: 950,
    now: fixedNow('2026-12-04T10:00:00Z'),
  });
  await b.trip('402');
  assert.equal(await b.check(), 'circuit');
});

test('Р±СЋРґР¶РµС‚: РїР°СЂР°Р»Р»РµР»СЊРЅС‹Рµ СЃРїРёСЃР°РЅРёСЏ РЅРµ С‚РµСЂСЏСЋС‚СЃСЏ', async () => {
  const f = tmp();
  const b = new Budget(f, {
    dailyCredits: 1000,
    monthlyCredits: 5000,
    now: fixedNow('2026-12-04T10:00:00Z'),
  });
  await Promise.all([b.charge(1), b.charge(1), b.charge(1), b.charge(2)]);
  const raw = JSON.parse(await fs.readFile(f, 'utf8'));
  assert.equal(raw.daySpent, 5);
  assert.equal(raw.spent, 5);
});

test('Р±СЋРґР¶РµС‚: Р±РёС‚С‹Р№ С„Р°Р№Р» вЂ” fail open', async () => {
  const f = tmp();
  await fs.writeFile(f, '{ not json');
  const b = new Budget(f, {
    dailyCredits: 40,
    monthlyCredits: 950,
    now: fixedNow('2026-12-04T10:00:00Z'),
  });
  assert.equal(await b.check(), 'ok');
});

test('Р±СЋРґР¶РµС‚: РЅРµРґРѕСЃС‚СѓРїРЅС‹Р№ РїСѓС‚СЊ вЂ” fail open, РЅРµ Р±СЂРѕСЃР°РµС‚', async () => {
  const b = new Budget('/proc/nope/x.json', {
    dailyCredits: 40,
    monthlyCredits: 950,
    now: fixedNow('2026-12-04T10:00:00Z'),
  });
  assert.equal(await b.check(), 'ok');
  await b.charge(1);
});

// --- РєР»РёРµРЅС‚ Firecrawl -----------------------------------------------------

const okBody = {
  success: true,
  data: {
    markdown: 'РџСЂРёРІРµС‚ **РјРёСЂ**',
    metadata: { title: 'T', statusCode: 200, creditsUsed: 5 },
  },
};

test('РєР»РёРµРЅС‚: СѓСЃРїРµС€РЅС‹Р№ РѕС‚РІРµС‚ СЂР°Р·Р±РёСЂР°РµС‚СЃСЏ', async () => {
  const r = await scrapeWithFirecrawl('https://example.com', {
    apiKey: 'k',
    timeoutMs: 1000,
    fetchImpl: async () =>
      new Response(JSON.stringify(okBody), { status: 200 }),
  });
  assert.deepEqual(r, { markdown: 'РџСЂРёРІРµС‚ **РјРёСЂ**', title: 'T', credits: 5 });
});

test('РєР»РёРµРЅС‚: success:false вЂ” null', async () => {
  const r = await scrapeWithFirecrawl('https://x.test', {
    apiKey: 'k',
    timeoutMs: 1000,
    fetchImpl: async () =>
      new Response(JSON.stringify({ success: false, error: 'nope' }), {
        status: 400,
      }),
  });
  assert.equal(r, null);
});

test('РєР»РёРµРЅС‚: 402 РїСЂРѕР±СЂР°СЃС‹РІР°РµС‚СЃСЏ РєР°Рє quota', async () => {
  await assert.rejects(
    scrapeWithFirecrawl('https://x.test', {
      apiKey: 'k',
      timeoutMs: 1000,
      fetchImpl: async () => new Response('{}', { status: 402 }),
    }),
    (e) => e.kind === 'quota',
  );
});

test('РєР»РёРµРЅС‚: 429 СЂРµС‚СЂР°РёС‚СЃСЏ Рё РІ РёС‚РѕРіРµ null', async () => {
  let calls = 0;
  const r = await scrapeWithFirecrawl('https://x.test', {
    apiKey: 'k',
    timeoutMs: 1000,
    retryDelays: [0, 0],
    fetchImpl: async () => {
      calls++;
      return new Response('{}', { status: 429 });
    },
  });
  assert.equal(r, null);
  assert.equal(calls, 3);
});

test('РєР»РёРµРЅС‚: РїСЂРёС‡РёРЅР° РѕС‚РєР°Р·Р° РїРѕРїР°РґР°РµС‚ РІ onFailure', async () => {
  const cases = [
    {
      name: 'http403',
      fetchImpl: async () => new Response('{}', { status: 403 }),
    },
    {
      name: 'network',
      fetchImpl: async () => {
        throw new Error('ECONNRESET');
      },
    },
    {
      name: 'http429',
      fetchImpl: async () => new Response('{}', { status: 429 }),
      retryDelays: [0],
    },
    {
      name: 'code:SCRAPE_ALL_ENGINES_FAILED',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            success: false,
            code: 'SCRAPE_ALL_ENGINES_FAILED',
          }),
          { status: 200 },
        ),
    },
    {
      name: 'empty',
      fetchImpl: async () =>
        new Response(JSON.stringify({ success: true, data: { markdown: '' } }), {
          status: 200,
        }),
    },
  ];

  for (const c of cases) {
    let seen;
    const r = await scrapeWithFirecrawl('https://x.test', {
      apiKey: 'k',
      timeoutMs: 1000,
      retryDelays: c.retryDelays ?? [],
      fetchImpl: c.fetchImpl,
      onFailure: (reason) => {
        seen = reason;
      },
    });
    assert.equal(r, null, c.name);
    assert.equal(seen, c.name);
  }
});

test('РєР»РёРµРЅС‚: СЃРµС‚СЊ СѓРїР°Р»Р° вЂ” null', async () => {
  const r = await scrapeWithFirecrawl('https://x.test', {
    apiKey: 'k',
    timeoutMs: 1000,
    fetchImpl: async () => {
      throw new Error('ECONNRESET');
    },
  });
  assert.equal(r, null);
});

test('РєР»РёРµРЅС‚: РїСѓСЃС‚РѕР№ title РїРѕРґСЃС‚Р°РІР»СЏРµС‚СЃСЏ РёР· URL', async () => {
  const body = {
    success: true,
    data: { markdown: 'x', metadata: { creditsUsed: 1 } },
  };
  const r = await scrapeWithFirecrawl('https://example.com/a', {
    apiKey: 'k',
    timeoutMs: 1000,
    fetchImpl: async () => new Response(JSON.stringify(body), { status: 200 }),
  });
  assert.equal(r.title, 'https://example.com/a');
});

test('РєР»РёРµРЅС‚: normalizeForCompare СѓР±РёСЂР°РµС‚ СЂР°Р·РјРµС‚РєСѓ', () => {
  assert.equal(
    normalizeForCompare('## Р—Р°РіРѕР»РѕРІРѕРє\n\n[СЃСЃС‹Р»РєР°](https://a.b) Рё **Р¶РёСЂРЅС‹Р№**'),
    'Р—Р°РіРѕР»РѕРІРѕРє СЃСЃС‹Р»РєР° Рё Р¶РёСЂРЅС‹Р№',
  );
});

// --- РєРѕРЅС„РёРіСѓСЂР°С†РёСЏ Рё Р»РѕРі ---------------------------------------------------

test('РєРѕРЅС„РёРі: РґРµС„РѕР»С‚С‹ РёР· СЃРїРµРєРё', () => {
  const c = readConfig({});
  assert.equal(c.enabled, true);
  assert.equal(c.dailyCredits, 40);
  assert.equal(c.monthlyCredits, 950);
  assert.equal(c.minLocalChars, 500);
  assert.equal(c.timeoutMs, 60000);
  assert.equal(c.apiKey, '');
});

test('РєРѕРЅС„РёРі: FIRECRAWL_FALLBACK=off РІС‹РєР»СЋС‡Р°РµС‚', () => {
  assert.equal(readConfig({ FIRECRAWL_FALLBACK: 'off' }).enabled, false);
});

test('РєРѕРЅС„РёРі: РјСѓСЃРѕСЂ РІ С‡РёСЃР»Р°С… РЅРµ Р»РѕРјР°РµС‚ РґРµС„РѕР»С‚С‹', () => {
  const c = readConfig({
    FIRECRAWL_DAILY_CREDITS: 'abc',
    FIRECRAWL_MIN_LOCAL_CHARS: '-5',
  });
  assert.equal(c.dailyCredits, 40);
  assert.equal(c.minLocalChars, 500);
});

test('Р»РѕРі: С„РѕСЂРјР°С‚ СЃС‚СЂРѕРєРё С„РёРєСЃРёСЂРѕРІР°РЅ', () => {
  assert.equal(
    formatLogLine({ url: 'https://a.b', reason: 'thin', credits: 1, ms: 900, outcome: 'ok' }),
    'firecrawl fallback url=https://a.b reason=thin credits=1 ms=900 outcome=ok',
  );
  assert.equal(
    formatLogLine({ url: 'https://a.b', outcome: 'skipped', budget: 'day' }),
    'firecrawl fallback url=https://a.b outcome=skipped budget=day',
  );
});

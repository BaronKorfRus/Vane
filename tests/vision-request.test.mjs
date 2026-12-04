/**
 * Чтение JSON-тела /api/chat и /api/search с жёстким лимитом 9 МиБ.
 *
 * `Content-Length` не доверяется: тело обрывается по факту превышения, даже
 * если заголовка нет или он врёт. Отдельно проверяется случай, когда размер
 * известен только из потока — именно так приходит запрос без заголовка.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const body = (text) => new Response(text).body;

const request = (text, headers = {}) =>
  new Request('http://localhost/api/chat', {
    method: 'POST',
    body: text,
    headers,
    duplex: 'half',
  });

test('обычное тело читается и парсится', async () => {
  const { readJsonBody } = await import('../src/lib/vision/request.ts');

  const result = await readJsonBody(
    request(JSON.stringify({ query: 'привет' })),
  );

  assert.deepEqual(result, { query: 'привет' });
});

test('битый JSON — невалидный запрос, а не 500', async () => {
  const { readJsonBody } = await import('../src/lib/vision/request.ts');
  const { VisionError } = await import('../src/lib/vision/errors.ts');

  await assert.rejects(
    () => readJsonBody(request('{"query": ')),
    (err) => err instanceof VisionError && err.status === 400,
  );
  await assert.rejects(
    () => readJsonBody(request('')),
    (err) => err instanceof VisionError && err.status === 400,
  );
});

test('лживый Content-Length не мешает: читается фактическое тело', async () => {
  const { readJsonBody } = await import('../src/lib/vision/request.ts');

  const result = await readJsonBody(
    request(JSON.stringify({ query: 'ok' }), { 'content-length': '5' }),
  );

  assert.deepEqual(result, { query: 'ok' });
});

test('тело сверх лимита без Content-Length обрывается как 413', async () => {
  const { readJsonBody } = await import('../src/lib/vision/request.ts');
  const { VisionError } = await import('../src/lib/vision/errors.ts');

  // 200 КБ против лимита 64 КБ, заголовка длины нет.
  const big = JSON.stringify({ query: 'x'.repeat(200 * 1024) });

  await assert.rejects(
    () => readJsonBody(request(big), { maxBytes: 64 * 1024 }),
    (err) => err instanceof VisionError && err.status === 413,
  );
});

test('заявленный большой Content-Length отклоняется до чтения', async () => {
  const { readJsonBody } = await import('../src/lib/vision/request.ts');
  const { VisionError } = await import('../src/lib/vision/errors.ts');

  await assert.rejects(
    () =>
      readJsonBody(
        request('{}', { 'content-length': String(10 * 1024 * 1024) }),
        { maxBytes: 1024 },
      ),
    (err) => err instanceof VisionError && err.status === 413,
  );
});

test('ровно на границе лимита тело принимается', async () => {
  const { readJsonBody } = await import('../src/lib/vision/request.ts');

  const text = JSON.stringify({ q: 'a'.repeat(100) });
  const exact = new TextEncoder().encode(text);

  const result = await readJsonBody(request(text), {
    maxBytes: exact.length,
  });

  assert.deepEqual(result, { q: 'a'.repeat(100) });
});

test('пустое тело отвергается как невалидный запрос', async () => {
  const { readJsonBody } = await import('../src/lib/vision/request.ts');
  const { VisionError } = await import('../src/lib/vision/errors.ts');

  // Пустой поток без заголовка длины.
  await assert.rejects(
    () =>
      readJsonBody(
        new Request('http://localhost/api/chat', {
          method: 'POST',
          body: body(''),
          duplex: 'half',
        }),
      ),
    (err) => err instanceof VisionError && err.status === 400,
  );

  // Тело отсутствует вовсе.
  await assert.rejects(
    () => readJsonBody(new Request('http://localhost/api/chat', { method: 'POST' })),
    (err) => err instanceof VisionError && err.status === 400,
  );
});

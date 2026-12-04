/**
 * Контракт `/api/search` по изображениям: HTTP-статусы и форма ответа.
 *
 * Проверяется настоящий маршрут, а не отдельные функции: именно он решает,
 * получит клиент 400/413/503 с понятным текстом или 500 из обычного пути.
 * Модели в проверке не настроены (конфигурации нет), поэтому успешное
 * распознавание здесь не проверяется — только отказ до провайдера, который
 * от конфигурации не зависит.
 *
 * Наружу ничего не уходит: при отказе провайдер не вызывается вовсе.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

/** Настоящий PNG 1×1: проходит и подпись, и проверку размеров. */
const TINY_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';

const png = () => `data:image/png;base64,${TINY_PNG}`;

const postSearch = async (body) => {
  const { POST } = await import('../src/app/api/search/route.ts');

  const res = await POST(
    new Request('http://127.0.0.1/api/search', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  );

  const text = await res.text();
  let json = null;

  try {
    json = JSON.parse(text);
  } catch {
    // Стрим: тело не JSON, и это ожидаемо для успешного пути.
  }

  return { status: res.status, json, text };
};

const searchBody = (images) => ({
  optimizationMode: 'speed',
  sources: ['web'],
  query: 'что тут?',
  history: [],
  chatModel: { providerId: 'p', key: 'k' },
  embeddingModel: { providerId: 'p', key: 'e' },
  stream: false,
  images,
});

test('не-image MIME — 400 с кодом и понятным текстом', async () => {
  const { status, json } = await postSearch(
    searchBody(['data:image/gif;base64,R0lGODlhAQABAA==']),
  );

  assert.equal(status, 400);
  assert.equal(json.code, 'invalid_request');
  // Внутренняя формулировка о base64 не должна попасть пользователю.
  assert.ok(!json.message.includes('base64'), json.message);
});

test('четыре изображения — 400: лимит три', async () => {
  const { status, json } = await postSearch(
    searchBody([1, 2, 3, 4].map(() => png())),
  );

  assert.equal(status, 400);
  assert.equal(json.code, 'invalid_request');
  assert.equal(json.message, 'Изображение не принято: нужен PNG или JPEG, не больше трёх штук.');
});

test('ссылка вместо data-URL — 400', async () => {
  const { status, json } = await postSearch(
    searchBody(['https://example.com/screenshot.png']),
  );

  assert.equal(status, 400);
  assert.equal(json.code, 'invalid_request');
});

test('мусор в base64 — 400, а не молчаливое декодирование', async () => {
  const { status, json } = await postSearch(
    searchBody(['data:image/png;base64,@@@@']),
  );

  assert.equal(status, 400);
  assert.equal(json.code, 'invalid_request');
});

test('тело сверх 9 МиБ — 413 и читается с обрывом, а не целиком', async () => {
  const body = JSON.stringify({
    ...searchBody(undefined),
    padding: 'x'.repeat(10 * 1024 * 1024),
  });

  const { status, json } = await postSearch(body);

  assert.equal(status, 413);
  assert.equal(json.code, 'too_large');
});

test('валидное изображение без настроенной vision-модели — 503 до провайдера', async () => {
  const { status, json } = await postSearch(searchBody([png()]));

  assert.equal(status, 503);
  assert.equal(json.code, 'not_configured');
  assert.match(json.message, /vision/i);
});

test('три валидных изображения проходят проверку и упираются только в модель', async () => {
  const { status, json } = await postSearch(
    searchBody([png(), png(), png()]),
  );

  // Не 400: лимит и формат в порядке. 503 здесь означает, что проверки
  // пройдены и дальше нужна настроенная модель.
  assert.equal(status, 503);
  assert.equal(json.code, 'not_configured');
});

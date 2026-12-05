/**
 * HTTP-контракт поиска по истории: тело, лимиты, локальный доступ, статус.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const load = async () => await import('../src/lib/history-index/request.ts');

const request = (
  body,
  { contentType = 'application/json', host = '127.0.0.1:3000' } = {},
) => {
  const headers = { host };
  if (contentType) headers['content-type'] = contentType;

  const payload =
    typeof body === 'string' ? body : body === null ? null : JSON.stringify(body);
  if (payload !== null) {
    headers['content-length'] = String(Buffer.byteLength(payload));
  }

  return new Request('http://127.0.0.1:3000/api/chats/search', {
    method: 'POST',
    headers,
    body: payload,
  });
};

const fakeService = (options = {}) => ({
  queries: [],
  ensureStarted() {},
  getStatus() {
    return {
      state: options.state ?? 'ready',
      done: 4,
      total: 4,
      model: 'model@rev#q8',
    };
  },
  async search(query) {
    this.queries.push(query);
    return {
      results: options.results ?? [],
      status: this.getStatus(),
    };
  },
});

const handle = async (req, service) => {
  const { handleHistorySearch } = await load();
  return handleHistorySearch(req, { service });
};

test('поиск возвращает результаты и состояние индекса', async () => {
  const results = [
    {
      chatId: 'c1',
      title: 'Микрофон',
      createdAt: '2026-01-01',
      fragment: 'В Safari нужно разрешить доступ.',
      kind: 'answer',
      match: 'exact',
      score: 100,
    },
  ];
  const service = fakeService({ results });

  const response = await handle(request({ query: 'Safari' }), service);
  assert.equal(response.status, 200);

  const payload = await response.json();
  assert.deepEqual(payload.results, results);
  assert.equal(payload.index.state, 'ready');
  assert.deepEqual(service.queries, ['Safari']);
});

test('пустой запрос — 400, поиск не запускается', async () => {
  const service = fakeService();
  const response = await handle(request({ query: '   ' }), service);

  assert.equal(response.status, 400);
  assert.equal(service.queries.length, 0);
});

test('запрос не строкой — 400', async () => {
  const service = fakeService();
  const response = await handle(request({ query: 42 }), service);

  assert.equal(response.status, 400);
  assert.equal(service.queries.length, 0);
});

test('слишком длинный запрос — 413 до поиска', async () => {
  const service = fakeService();
  const response = await handle(
    request({ query: 'а'.repeat(501) }),
    service,
  );

  assert.equal(response.status, 413);
  assert.equal(service.queries.length, 0);
});

test('битый JSON и неверный тип — 400 и 415', async () => {
  const service = fakeService();

  const broken = await handle(request('{"query": '), service);
  assert.equal(broken.status, 400);

  const wrongType = await handle(
    request({ query: 'x' }, { contentType: 'text/plain' }),
    service,
  );
  assert.equal(wrongType.status, 415);
  assert.equal(service.queries.length, 0);
});

test('тело больше лимита — 413, в том числе без Content-Length', async () => {
  const service = fakeService();
  const huge = 'x'.repeat(20 * 1024);

  const sized = await handle(request({ query: huge }), service);
  assert.equal(sized.status, 413);

  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(
        new TextEncoder().encode(JSON.stringify({ query: huge })),
      );
      controller.close();
    },
  });

  const chunked = new Request('http://127.0.0.1:3000/api/chats/search', {
    method: 'POST',
    headers: { host: '127.0.0.1:3000', 'content-type': 'application/json' },
    body: stream,
    duplex: 'half',
  });

  const withoutLength = await handle(chunked, service);
  assert.equal(withoutLength.status, 413);
  assert.equal(service.queries.length, 0);
});

test('статус отдаётся отдельно и запускает индексацию', async () => {
  const { handleHistoryStatus } = await load();
  let started = 0;
  const service = {
    ensureStarted() {
      started += 1;
    },
    getStatus() {
      return { state: 'indexing', done: 2, total: 5, model: 'm' };
    },
  };

  const response = await handleHistoryStatus(
    new Request('http://127.0.0.1:3000/api/chats/search', {
      headers: { host: '127.0.0.1:3000' },
    }),
    { service },
  );

  assert.equal(response.status, 200);
  assert.equal((await response.json()).index.done, 2);
  assert.equal(started, 1);
});

test('внешний клиент отклоняется', async () => {
  const service = fakeService();

  const response = await handle(
    new Request('http://vane.home.arpa/api/chats/search', {
      method: 'POST',
      headers: {
        host: 'vane.home.arpa',
        'content-type': 'application/json',
        'x-forwarded-for': '8.8.8.8',
      },
      body: JSON.stringify({ query: 'x' }),
    }),
    service,
  );

  assert.equal(response.status, 403);
  assert.equal(service.queries.length, 0);
});

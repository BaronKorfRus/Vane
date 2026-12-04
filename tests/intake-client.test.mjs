/**
 * Клиентская часть импорта: локальное хранилище черновика.
 *
 * Проверяется то, что нельзя увидеть в браузере руками без iPhone: повторное
 * открытие не тратит одноразовые ссылки, истёкший черновик не отдаётся,
 * оборванная загрузка одного файла не убивает остальные.
 *
 * IndexedDB и fetch подменяются минимальными реализациями: настоящий
 * браузерный API в Node недоступен, а тянуть jsdom ради двух таблиц не нужно.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

/**
 * Минимальный in-memory IndexedDB.
 *
 * Повторяет только то, чем пользуется `client.ts`: одну таблицу с `keyPath`
 * token, запросы get/put/delete/getAll и событие `oncomplete` у транзакции.
 * Операции выполняются в микрозадаче, чтобы обработчики `onsuccess`
 * успевали назначиться, как в настоящем API.
 */
const installFakeIndexedDb = () => {
  const rows = new Map();

  const makeRequest = () => ({
    result: undefined,
    error: null,
    onsuccess: null,
    onerror: null,
  });

  const makeTransaction = () => {
    const pending = [];
    const tx = { oncomplete: null, onerror: null, error: null };

    const schedule = (run) => {
      pending.push(run);
      if (pending.length > 1) return;
      queueMicrotask(() => {
        for (const step of pending) step();
        tx.oncomplete?.();
      });
    };

    const store = {
      put(record) {
        const request = makeRequest();
        schedule(() => {
          rows.set(record.token, record);
          request.onsuccess?.();
        });
        return request;
      },
      get(key) {
        const request = makeRequest();
        schedule(() => {
          request.result = rows.get(key);
          request.onsuccess?.();
        });
        return request;
      },
      delete(key) {
        const request = makeRequest();
        schedule(() => {
          rows.delete(key);
          request.onsuccess?.();
        });
        return request;
      },
      getAll() {
        const request = makeRequest();
        schedule(() => {
          request.result = [...rows.values()];
          request.onsuccess?.();
        });
        return request;
      },
    };

    tx.objectStore = () => store;
    return tx;
  };

  globalThis.indexedDB = {
    open() {
      const request = { result: undefined, error: null, onsuccess: null };
      queueMicrotask(() => {
        request.result = {
          objectStoreNames: { contains: () => true },
          createObjectStore: () => makeTransaction().objectStore(),
          transaction: () => makeTransaction(),
          close: () => {},
        };
        request.onsuccess?.();
      });
      return request;
    },
  };

  return { rows };
};

const pngBlob = () => new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])]);

test('повторное открытие берёт локальную копию и не тратит ссылки', async () => {
  installFakeIndexedDb();
  const { putDraft, getDraft, fetchDraft } = await import(
    '../src/lib/intake/client.ts'
  );

  let networkCalls = 0;
  globalThis.fetch = async () => {
    networkCalls += 1;
    throw new Error('network must not be used');
  };

  const token = 'a'.repeat(43);
  await putDraft({
    token,
    expiresAt: Date.now() + 60_000,
    items: [{ index: 0, kind: 'image/png', bytes: 4 }],
    blobs: { 0: pngBlob() },
    question: 'вопрос',
    savedAt: Date.now(),
  });

  const again = await fetchDraft(token);
  assert.equal(again.ok, true);
  assert.equal(again.record.question, 'вопрос');
  assert.equal(networkCalls, 0);

  const stored = await getDraft(token);
  assert.equal(stored?.items.length, 1);
});

test('истёкший локальный черновик не отдаётся и удаляется', async () => {
  installFakeIndexedDb();
  const { putDraft, getDraft } = await import('../src/lib/intake/client.ts');

  const token = 'b'.repeat(43);
  await putDraft({
    token,
    expiresAt: Date.now() - 1000,
    items: [{ index: 0, kind: 'image/png', bytes: 4 }],
    blobs: { 0: pngBlob() },
    question: '',
    savedAt: Date.now() - 60_000,
  });

  assert.equal(await getDraft(token), null);
});

test('один оборванный файл не убивает остальные вложения', async () => {
  installFakeIndexedDb();
  const { fetchDraft, getDraft } = await import('../src/lib/intake/client.ts');

  const token = 'c'.repeat(43);

  globalThis.fetch = async (url) => {
    if (String(url).includes('/api/intake/')) {
      return new Response(
        JSON.stringify({
          token,
          claim: 'abcdef012345',
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          items: [
            { index: 0, kind: 'image/png', bytes: 4, url: '/file/0' },
            { index: 1, kind: 'image/png', bytes: 4, url: '/file/1' },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (String(url) === '/file/0') {
      return new Response(pngBlob(), { status: 200 });
    }
    return new Response('gone', { status: 404 });
  };

  const result = await fetchDraft(token, 'fresh');
  assert.equal(result.ok, true);
  assert.deepEqual(
    result.record.items.map((i) => i.index),
    [0],
  );

  const stored = await getDraft(token);
  assert.deepEqual(
    stored?.items.map((i) => i.index),
    [0],
  );
});

test('если не удалось ни одного файла, черновик не подменяется пустым', async () => {
  installFakeIndexedDb();
  const { fetchDraft, getDraft } = await import('../src/lib/intake/client.ts');

  const token = 'd'.repeat(43);

  globalThis.fetch = async (url) => {
    if (String(url).includes('/api/intake/')) {
      return new Response(
        JSON.stringify({
          token,
          claim: 'abcdef012345',
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          items: [{ index: 0, kind: 'image/png', bytes: 4, url: '/file/0' }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response('gone', { status: 404 });
  };

  const result = await fetchDraft(token, 'fresh');
  assert.equal(result.ok, false);
  assert.equal(result.status, 502);
  assert.equal(await getDraft(token), null);
});

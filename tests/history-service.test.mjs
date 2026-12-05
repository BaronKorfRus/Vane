/**
 * Очередь индексации: фоновая разметка, ревизия, перестройка чата, поиск.
 *
 * База и модель подменены: проверяется поведение сервиса, а не SQLite/ONNX.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const load = async () => await import('../src/lib/history-index/service.ts');
const loadText = async () => await import('../src/lib/history-index/text.ts');

const vector = (pair) => Float32Array.from(pair);
const toFloat = (buffer) =>
  Float32Array.from(
    new Float32Array(buffer.buffer, buffer.byteOffset, buffer.byteLength / 4),
  );

const makeStore = async () => {
  const { buildDocuments } = await loadText();

  const chats = new Map();
  const messages = new Map(); // key `${chatId}:${messageId}`
  const rows = new Map(); // key `${chatId}:${messageId}:${model}`

  const key = (chatId, messageId) => `${chatId}:${messageId}`;
  const rowKey = (chatId, messageId, model) =>
    `${chatId}:${messageId}:${model}`;

  return {
    chats,
    messages,
    rows,
    addChat(chat) {
      chats.set(chat.id, chat);
    },
    addMessage(message) {
      messages.set(key(message.chatId, message.messageId), message);
    },
    removeMessage(chatId, messageId) {
      messages.delete(key(chatId, messageId));
    },
    updateQuery(chatId, messageId, query) {
      const message = messages.get(key(chatId, messageId));
      message.query = query;
    },
    async streamDocuments(pageSize, onBatch) {
      const docs = [...chats.values()].flatMap((chat) =>
        buildDocuments(
          chat,
          [...messages.values()].filter((m) => m.chatId === chat.id),
        ),
      );

      for (let i = 0; i < docs.length; i += pageSize) {
        onBatch(docs.slice(i, i + pageSize));
      }
    },
    async getChatsByIds(ids) {
      return ids.map((id) => chats.get(id)).filter(Boolean);
    },
    async streamVectors(model, pageSize, onBatch) {
      const all = [];

      for (const [keyName, stored] of rows.entries()) {
        if (!keyName.endsWith(`:${model}`)) continue;
        for (const row of stored) {
          all.push({
            chatId: row.chatId,
            text: row.text,
            vector: toFloat(row.vector),
          });
        }
      }

      for (let i = 0; i < all.length; i += pageSize) {
        onBatch(all.slice(i, i + pageSize));
      }
    },
    async readChat(chatId) {
      return chats.get(chatId);
    },
    async readMessage(chatId, messageId) {
      return messages.get(key(chatId, messageId));
    },
    async listChats(limit, offset) {
      return [...chats.values()].slice(offset, offset + limit);
    },
    async listMessages(limit, offset) {
      return [...messages.values()].slice(offset, offset + limit);
    },
    async listMessagesByChat(chatId) {
      return [...messages.values()].filter((m) => m.chatId === chatId);
    },
    async readRows(chatId, messageId, model) {
      const stored = rows.get(rowKey(chatId, messageId, model)) ?? [];
      return stored.map((row) => ({ ...row, vector: toFloat(row.vector) }));
    },
    async replaceRows(chatId, messageId, model, next) {
      rows.set(rowKey(chatId, messageId, model), next);
    },
    async deleteTargetRows(chatId, messageId, model) {
      rows.delete(rowKey(chatId, messageId, model));
    },
    async deleteChatRows(chatId) {
      for (const keyName of [...rows.keys()]) {
        if (keyName.startsWith(`${chatId}:`)) rows.delete(keyName);
      }
    },
    async getCurrentVectors(model) {
      const out = [];
      for (const [keyName, stored] of rows.entries()) {
        if (!keyName.endsWith(`:${model}`)) continue;
        for (const row of stored) {
          out.push({
            chatId: row.chatId,
            text: row.text,
            vector: toFloat(row.vector),
          });
        }
      }
      return out;
    },
    async countTargets(model) {
      let indexed = 0;
      for (const [keyName, stored] of rows.entries()) {
        if (keyName.endsWith(`:${model}`) && stored.length > 0) indexed += 1;
      }
      return { total: chats.size + messages.size, indexed };
    },
  };
};

const makeService = async (store, options = {}) => {
  const { HistoryIndexService } = await load();

  const embedCalls = [];
  const queryCalls = [];

  const service = new HistoryIndexService({
    store,
    modelKey: options.modelKey ?? 'model@rev#q8',
    batchSize: options.batchSize ?? 8,
    yieldFn: async () => {},
    embedPassages: async (texts) => {
      embedCalls.push([...texts]);
      if (options.beforeEmbed) await options.beforeEmbed(texts);
      return texts.map((text) =>
        options.vectorFor ? options.vectorFor(text) : vector([1, text.length]),
      );
    },
    embedQuery: async (text) => {
      queryCalls.push(text);
      if (options.queryVector) return options.queryVector(text);
      return vector([1, 0]);
    },
  });

  return { service, embedCalls, queryCalls };
};

const waitReady = async (service, timeout = 4000) => {
  const start = Date.now();
  while (service.getStatus().state !== 'ready') {
    if (Date.now() - start > timeout) {
      throw new Error(
        `index did not become ready: ${JSON.stringify(service.getStatus())}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

const seed = async (store) => {
  store.addChat({ id: 'chat1', title: 'Микрофон', createdAt: '2026-01-01' });
  store.addMessage({
    chatId: 'chat1',
    messageId: 'm1',
    query: 'Почему не работает микрофон',
    responseBlocks: [
      { id: 'b', type: 'text', data: 'В Safari нужно разрешить доступ.' },
    ],
    createdAt: '2026-01-01T10:00:00.000Z',
  });
  store.addChat({ id: 'chat2', title: 'Docker', createdAt: '2026-01-02' });
  store.addMessage({
    chatId: 'chat2',
    messageId: 'm2',
    query: 'Как собрать контейнер',
    responseBlocks: [{ id: 'b', type: 'text', data: 'Используйте docker build.' }],
    createdAt: '2026-01-02T10:00:00.000Z',
  });
};

test('фоновая индексация проходит цели и делает состояние ready', async () => {
  const store = await makeStore();
  await seed(store);

  const { service, embedCalls } = await makeService(store);
  service.ensureStarted();
  await waitReady(service);

  const status = service.getStatus();
  assert.equal(status.state, 'ready');
  assert.equal(status.total, 4);
  assert.ok(embedCalls.length > 0);

  // Заголовок, вопрос и ответ каждого чата лежат в индексе.
  assert.ok(store.rows.has('chat1::model@rev#q8'));
  assert.ok(store.rows.has('chat1:m1:model@rev#q8'));
  assert.ok(store.rows.has('chat2::model@rev#q8'));
  assert.ok(store.rows.has('chat2:m2:model@rev#q8'));
});

test('повторная индексация не пересчитывает неизменённый текст', async () => {
  const store = await makeStore();
  await seed(store);

  const { service, embedCalls } = await makeService(store);
  service.ensureStarted();
  await waitReady(service);

  const before = embedCalls.length;
  await service.indexMessage('chat1', 'm1');

  assert.equal(embedCalls.length, before, 'вектор пересчитан без изменений');
});

test('изменение во время расчёта не сохраняет устаревший вектор', async () => {
  const store = await makeStore();
  await seed(store);

  const { service } = await makeService(store, {
    beforeEmbed: async (texts) => {
      if (
        texts.some(
          (text) =>
            text.includes('Почему не работает микрофон') ||
            text.includes('Safari'),
        )
      ) {
        store.updateQuery(
          'chat1',
          'm1',
          'Текст изменился во время расчёта',
        );
      }
    },
  });

  service.ensureStarted();
  await waitReady(service);

  // Меняем вопрос ещё раз и просим переиндексировать: во время расчёта
  // beforeEmbed снова изменит его, ревизия не совпадёт.
  store.updateQuery('chat2', 'm2', 'Новая версия вопроса');
  await service.indexMessage('chat2', 'm2');

  assert.equal(store.rows.has('chat1:m1:model@rev#q8'), false);

  const stored = store.rows.get('chat2:m2:model@rev#q8');
  assert.ok(stored, 'строки должны остаться от прошлой удачной индексации');
  assert.ok(
    stored.every((row) => !row.text.includes('во время расчёта')),
    'сохранён устаревший текст',
  );
});

test('удалённое сообщение убирает свои векторы', async () => {
  const store = await makeStore();
  await seed(store);

  const { service } = await makeService(store);
  service.ensureStarted();
  await waitReady(service);

  store.removeMessage('chat1', 'm1');
  await service.indexMessage('chat1', 'm1');

  assert.equal(store.rows.has('chat1:m1:model@rev#q8'), false);
});

test('перестройка чата убирает строки удалённых сообщений', async () => {
  const store = await makeStore();
  await seed(store);

  const { service } = await makeService(store);
  service.ensureStarted();
  await waitReady(service);

  store.removeMessage('chat1', 'm1');
  await service.reindexChat('chat1');

  assert.equal(store.rows.has('chat1:m1:model@rev#q8'), false);
  assert.ok(store.rows.has('chat1::model@rev#q8'));
});

test('поиск отдаёт текст и добавляет смысл, когда модель готова', async () => {
  const store = await makeStore();
  await seed(store);

  const { service, queryCalls } = await makeService(store, {
    vectorFor: (text) =>
      /Safari|микрофон/i.test(text) ? vector([1, 0]) : vector([0, 1]),
    queryVector: () => vector([1, 0]),
  });

  service.ensureStarted();
  await waitReady(service);

  const exact = await service.search('Safari');
  assert.equal(exact.results.length, 1);
  assert.equal(exact.results[0].chatId, 'chat1');
  assert.equal(exact.results[0].match, 'exact');

  const paraphrase = await service.search('доступ к записи звука');
  assert.equal(queryCalls.includes('доступ к записи звука'), true);
  assert.ok(paraphrase.results.some((item) => item.chatId === 'chat1'));
});

test('без модели текстовый поиск продолжает работать', async () => {
  const store = await makeStore();
  await seed(store);

  const { service } = await makeService(store, {
    beforeEmbed: async () => {
      throw new Error('model is unavailable');
    },
  });

  service.ensureStarted();
  const start = Date.now();
  while (service.getStatus().state !== 'unavailable') {
    if (Date.now() - start > 4000) throw new Error('state did not change');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }

  const result = await service.search('Safari');
  assert.equal(result.status.state, 'unavailable');
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].match, 'exact');
});

test('батчи ограничены и цели обходятся порциями', async () => {
  const store = await makeStore();
  for (let i = 0; i < 12; i++) {
    store.addChat({ id: `c${i}`, title: `Тема ${i}`, createdAt: '2026-01-01' });
  }

  const { service, embedCalls } = await makeService(store, { batchSize: 2 });
  service.ensureStarted();
  await waitReady(service);

  assert.ok(embedCalls.length >= 6);
  assert.ok(
    embedCalls.every((batch) => batch.length <= 2),
    'батч больше лимита',
  );
});

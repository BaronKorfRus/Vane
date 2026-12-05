/**
 * Подготовка и ранжирование истории: видимый текст, фрагменты, точный и
 * смысловой поиск.
 *
 * Проверяется то, что определяет выдачу: какие блоки ответа видимы, как
 * сравниваются регистр и пунктуация, почему точная фраза выше совпадения по
 * словам, и когда смысловые кандидаты не должны попадать в результат.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const load = async () => await import('../src/lib/history-index/text.ts');

const blocks = [
  { id: '1', type: 'text', data: 'Ответ про микрофон и Safari.' },
  { id: '2', type: 'source', data: [{ content: 'источник' }] },
  {
    id: '3',
    type: 'research',
    data: { subSteps: [{ type: 'reasoning', reasoning: 'скрытое' }] },
  },
  { id: '4', type: 'text', data: 'Второй абзац с [1] ссылкой.' },
];

test('видимый текст — только текстовые блоки, без citation и ссылок', async () => {
  const { extractVisibleText } = await load();

  const text = extractVisibleText([
    {
      id: '1',
      type: 'text',
      data: 'Факт<citation href="https://a.b">1</citatioN> и [документация](https://a.b) [2].',
    },
    { id: '2', type: 'source', data: [] },
  ]);

  assert.match(text, /Факт/);
  assert.match(text, /документация/);
  assert.doesNotMatch(text, /https?:\/\//);
  assert.doesNotMatch(text, /\[2\]/);
  assert.doesNotMatch(text, /citation/i);
});

test('регистр кириллицы и латиницы не важен', async () => {
  const { normalizeSearchText } = await load();

  assert.equal(
    normalizeSearchText('  ПРИВЕТ   Hello  '),
    'привет hello',
  );
});

test('точная фраза важнее совпадения по отдельным словам', async () => {
  const { scoreDocument } = await load();

  const exact = scoreDocument('замок на холме', {
    chatId: 'a',
    chatTitle: 'Замок',
    messageId: 'm',
    kind: 'answer',
    chunk: 0,
    text: 'На холме стоит замок на холме, старый и большой.',
    createdAt: '2026-01-01',
    revision: 'r',
  });

  const words = scoreDocument('замок на холме', {
    chatId: 'b',
    chatTitle: 'Замок',
    messageId: 'm',
    kind: 'answer',
    chunk: 0,
    text: 'Замок стоит. На горе. Холме рядом.',
    createdAt: '2026-01-01',
    revision: 'r',
  });

  assert.ok(exact, 'точная фраза не найдена');
  assert.ok(words, 'совпадение по словам не найдено');
  assert.equal(exact.exact, true);
  assert.ok(exact.score > words.score);
});

test('код и версия сравниваются с пунктуацией', async () => {
  const { scoreDocument } = await load();

  const match = scoreDocument('2.6.1', {
    chatId: 'a',
    chatTitle: 'Релиз',
    messageId: 'm',
    kind: 'answer',
    chunk: 0,
    text: 'Версия 2.6.1 вышла вчера.',
    createdAt: '2026-01-01',
    revision: 'r',
  });

  assert.ok(match?.exact);

  const other = scoreDocument('2.6.1', {
    chatId: 'b',
    chatTitle: 'Релиз',
    messageId: 'm',
    kind: 'answer',
    chunk: 0,
    text: 'Версия 2 6 1 вышла вчера.',
    createdAt: '2026-01-01',
    revision: 'r',
  });

  assert.equal(other, null);
});

test('нужны все значимые слова, служебные не мешают', async () => {
  const { scoreDocument } = await load();

  const doc = {
    chatId: 'a',
    chatTitle: 'Телефон',
    messageId: 'm',
    kind: 'answer',
    chunk: 0,
    text: 'На телефоне не работает микрофон, поэтому не получается записать.',
    createdAt: '2026-01-01',
    revision: 'r',
  };

  assert.ok(scoreDocument('телефон не работает микрофон', doc));
  assert.equal(scoreDocument('телефон микрофон камера', doc), null);
  assert.equal(scoreDocument('духовка пирог', doc), null);
});

test('документы строятся из заголовка, вопросов и видимого ответа', async () => {
  const { buildDocuments } = await load();

  const docs = buildDocuments(
    { id: 'chat', title: 'Первый вопрос', createdAt: '2026-01-01' },
    [
      {
        chatId: 'chat',
        messageId: 'm1',
        query: 'Первый вопрос',
        responseBlocks: [{ id: 'b', type: 'text', data: 'Ответ один.' }],
        createdAt: '2026-01-01T10:00:00.000Z',
      },
      {
        chatId: 'chat',
        messageId: 'm2',
        query: 'Уточнение',
        responseBlocks: [{ id: 'b', type: 'text', data: 'Ответ два.' }],
        createdAt: '2026-01-02T10:00:00.000Z',
      },
    ],
  );

  const kinds = docs.map((doc) => `${doc.kind}:${doc.messageId}`);

  assert.ok(kinds.includes('title:'));
  assert.ok(kinds.includes('query:m1'));
  assert.ok(kinds.includes('query:m2'));
  assert.ok(kinds.includes('answer:m1'));
  assert.ok(kinds.includes('answer:m2'));
  assert.ok(docs.every((doc) => doc.chatId === 'chat' && doc.revision));
});

test('длинный ответ режется на фрагменты без потери текста', async () => {
  const { chunkText, MAX_CHUNK_CHARS } = await load();

  const text = 'Слово '.repeat(500).trim();
  const chunks = chunkText(text);

  assert.ok(chunks.length > 1);
  for (const chunk of chunks) {
    assert.ok(chunk.length <= MAX_CHUNK_CHARS, `${chunk.length}`);
  }
  assert.equal(chunks.join(' ').replace(/\s+/g, ' '), text.replace(/\s+/g, ' '));
});

test('фрагмент показывает место совпадения и не раздувается', async () => {
  const { pickFragment } = await load();

  const text = `${'Начало. '.repeat(30)}Здесь важный замок на холме.${' Конец.'.repeat(30)}`;
  const fragment = pickFragment(text, 'замок на холме');

  assert.match(fragment, /замок на холме/);
  assert.ok(fragment.length <= 260, `${fragment.length}`);
});

test('на чат один результат — лучший документ', async () => {
  const { selectTextResults } = await load();

  const base = {
    chatId: 'a',
    chatTitle: 'Замок',
    createdAt: '2026-01-01',
    revision: 'r',
  };

  const results = selectTextResults('замок на холме', [
    { ...base, messageId: 'm1', kind: 'answer', chunk: 0, text: 'Замок.' },
    {
      ...base,
      messageId: 'm2',
      kind: 'answer',
      chunk: 0,
      text: 'На холме стоит замок на холме.',
    },
  ]);

  assert.equal(results.length, 1);
  assert.match(results[0].fragment, /замок на холме/);
});

test('смысловые результаты идут после текстовых и без повторов', async () => {
  const { combineResults } = await load();

  const combined = combineResults({
    query: 'почему не работает микрофон',
    textResults: [
      {
        chatId: 'a',
        title: 'Микрофон',
        createdAt: '2026-01-01',
        fragment: 'микрофон не работает',
        kind: 'answer',
        match: 'exact',
        score: 100,
      },
    ],
    semantic: [
      { chatId: 'a', title: 'Микрофон', createdAt: '2026-01-01', fragment: 'дубль', similarity: 0.9 },
      { chatId: 'b', title: 'Safari', createdAt: '2026-01-02', fragment: 'доступ к микрофону', similarity: 0.86 },
    ],
    limit: 10,
  });

  assert.deepEqual(
    combined.map((item) => item.chatId),
    ['a', 'b'],
  );
  assert.equal(combined[1].match, 'semantic');
});

test('низкое сходство и код без букв не дают смысловой выдачи', async () => {
  const { combineResults } = await load();

  const low = combineResults({
    query: 'совсем другая тема',
    textResults: [],
    semantic: [
      { chatId: 'a', title: 'A', createdAt: '2026-01-01', fragment: 'x', similarity: 0.79 },
      { chatId: 'b', title: 'B', createdAt: '2026-01-01', fragment: 'y', similarity: 0.78 },
    ],
    limit: 10,
  });

  assert.deepEqual(low, []);

  const code = combineResults({
    query: '2.6.1',
    textResults: [],
    semantic: [
      { chatId: 'a', title: 'A', createdAt: '2026-01-01', fragment: 'x', similarity: 0.9 },
    ],
    limit: 10,
  });

  assert.deepEqual(code, []);
});

test('маргинальное сходство без отрыва от второго не показывается', async () => {
  const { combineResults } = await load();

  const results = combineResults({
    query: 'похожие темы',
    textResults: [],
    semantic: [
      { chatId: 'a', title: 'A', createdAt: '2026-01-01', fragment: 'x', similarity: 0.823 },
      { chatId: 'b', title: 'B', createdAt: '2026-01-01', fragment: 'y', similarity: 0.821 },
    ],
    limit: 10,
  });

  assert.deepEqual(results, []);
});

test('пустой запрос не даёт результатов', async () => {
  const { selectTextResults } = await load();

  assert.deepEqual(selectTextResults('   ', []), []);
});

test('точная фраза в хвосте длинного ответа находится без лимита фрагментов', async () => {
  const { answerTextDocument, buildDocuments, scoreDocument } = await load();

  const long = `${'Начало. '.repeat(1200)}Секретный код 9.9.9-legacy в самом конце.`;

  const chat = { id: 'c', title: 'Длинный ответ', createdAt: '2026-01-01' };
  const message = {
    chatId: 'c',
    messageId: 'm',
    query: 'длинный вопрос',
    responseBlocks: [{ id: 'b', type: 'text', data: long }],
    createdAt: '2026-01-01T10:00:00.000Z',
  };

  // Индекс векторов режет ответ на 10 фрагментов...
  const indexed = buildDocuments(chat, [message]).filter(
    (doc) => doc.kind === 'answer',
  );
  assert.equal(indexed.length, 10);
  assert.equal(
    indexed.some((doc) => doc.text.includes('9.9.9-legacy')),
    false,
  );

  // ...а текстовый документ содержит весь ответ и находит хвост.
  const full = answerTextDocument(chat, message);
  assert.ok(full);
  const scored = scoreDocument('9.9.9-legacy', full);
  assert.ok(scored?.exact);
});

test('накопитель ограничен и хранит лучший документ на чат', async () => {
  const { TextMatchAccumulator } = await load();

  const accumulator = new TextMatchAccumulator('общий вопрос', 3);

  for (let i = 0; i < 100; i++) {
    accumulator.add({
      chatId: `c${i}`,
      chatTitle: `Чат ${i}`,
      messageId: `m${i}`,
      kind: 'answer',
      chunk: 0,
      text: i === 7 ? 'общий вопрос целиком' : `общий вопрос, вариант ${i}`,
      createdAt: '2026-01-01',
      revision: 'r',
    });
  }

  assert.ok(accumulator.size <= 32, `в памяти ${accumulator.size} чатов`);

  const results = accumulator.results();
  assert.equal(results.length, 3);
  assert.equal(results[0].chatId, 'c7');
});

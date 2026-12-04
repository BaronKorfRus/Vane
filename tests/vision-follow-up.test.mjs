/**
 * Уточняющий вопрос после скриншота.
 *
 * Спецификация: при уточнении модель ответа переиспользует сохранённый
 * контекст изображений. Отсюда три требования, которые легко нарушить по
 * отдельности:
 *   1. прошлая расшифровка доходит до модели ответа;
 *   2. новый шаг распознавания НЕ создаётся — иначе пользователь увидит старый
 *      текст как только что распознанный;
 *   3. в поиск прошлая расшифровка не уходит.
 *
 * Хранилище подменено объектом в памяти: SQLite не нужен.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const MARKER = 'ПРОШЛЫЙ-5F82';

const spyLlm = (calls) => ({
  generateObject: async (input) => {
    calls.push({ role: 'classifier', messages: input.messages });

    return {
      classification: {
        skipSearch: true,
        personalSearch: false,
        academicSearch: false,
        discussionSearch: false,
        showWeatherWidget: false,
        showStockWidget: false,
        showCalculationWidget: false,
      },
      standaloneFollowUp: 'сроки',
    };
  },
  streamText: async function* (input) {
    calls.push({ role: 'writer', messages: input.messages });
    yield { contentChunk: 'Срок — пятница.', toolCallChunk: [] };
  },
  generateText: async () => ({ content: '', toolCalls: [] }),
});

const storeWith = (transcripts) => ({
  findMessage: async () => undefined,
  beginAnswer: async () => {},
  readBlocks: async () => [],
  readChatTranscripts: async () => transcripts,
  finishAnswer: async () => {},
});

const run = async ({ calls, store, historyImageContext, imageContext }) => {
  const SearchAgent = (await import('../src/lib/agents/search/index.ts'))
    .default;
  const SessionManager = (await import('../src/lib/session.ts')).default;

  const session = SessionManager.createSession();

  await new SearchAgent(store).searchAsync(session, {
    chatHistory: [
      { role: 'user', content: 'что на скриншоте?' },
      { role: 'assistant', content: 'Вижу срок.' },
      { role: 'user', content: 'а точнее по срокам?' },
    ],
    followUp: 'а точнее по срокам?',
    chatId: 'follow-up',
    messageId: 'follow-up-2',
    historyImageContext,
    imageContext,
    config: {
      llm: spyLlm(calls),
      embedding: { embedText: async () => [[0]] },
      sources: ['web'],
      mode: 'speed',
      fileIds: [],
      systemInstructions: '',
      // Сохранять нечего, но хранилище передано явно: чтение допустимо.
      skipPersistence: true,
    },
  });

  return session;
};

test('прошлая расшифровка доходит до модели ответа при уточнении', async () => {
  const calls = [];

  await run({
    calls,
    store: storeWith([`Изображение 1:\n${MARKER}`]),
    historyImageContext: [0],
  });

  const writer = calls
    .filter((call) => call.role === 'writer')
    .map((call) => JSON.stringify(call.messages))
    .join('\n');

  assert.match(writer, new RegExp(MARKER), 'уточнение опирается на скриншот');
  assert.match(writer, /<attachments/);
});

test('прошлая расшифровка не создаёт новый шаг распознавания', async () => {
  const calls = [];

  const session = await run({
    calls,
    store: storeWith([`Изображение 1:\n${MARKER}`]),
    historyImageContext: [0],
  });

  const transcriptSteps = session
    .getAllBlocks()
    .flatMap((block) =>
      block.type === 'research'
        ? block.data.subSteps.filter((step) => step.type === 'transcript')
        : [],
    );

  assert.equal(
    transcriptSteps.length,
    0,
    'старый текст нельзя выдавать за только что распознанный',
  );
});

test('прошлая расшифровка не попадает в поиск', async () => {
  const calls = [];

  await run({
    calls,
    store: storeWith([`Изображение 1:\n${MARKER}`]),
    historyImageContext: [0],
  });

  const classifier = calls
    .filter((call) => call.role === 'classifier')
    .map((call) => JSON.stringify(call.messages))
    .join('\n');

  assert.ok(!classifier.includes(MARKER), 'расшифровка утекла в классификатор');
});

test('без позиции картинки прошлый контекст не читается', async () => {
  const calls = [];
  let reads = 0;

  const store = {
    ...storeWith([`Изображение 1:\n${MARKER}`]),
    readChatTranscripts: async () => {
      reads += 1;
      return [`Изображение 1:\n${MARKER}`];
    },
  };

  await run({ calls, store, historyImageContext: undefined });

  assert.equal(reads, 0, 'лишнее чтение истории без изображений');

  const writer = calls
    .filter((call) => call.role === 'writer')
    .map((call) => JSON.stringify(call.messages))
    .join('\n');

  assert.ok(!writer.includes(MARKER));
});

test('новый скриншот и прошлый в одном вопросе доходят до модели вместе', async () => {
  const calls = [];
  const NEW = 'НОВЫЙ-3A19';

  const session = await run({
    calls,
    store: storeWith([`Изображение 1:\n${MARKER}`]),
    historyImageContext: [0],
    imageContext: [`Изображение 1:\n${NEW}`],
  });

  const writer = calls
    .filter((call) => call.role === 'writer')
    .map((call) => JSON.stringify(call.messages))
    .join('\n');

  assert.match(writer, new RegExp(MARKER), 'прошлый скриншот потерян');
  assert.match(writer, new RegExp(NEW), 'новый скриншот потерян');

  // В новом сообщении шаг один и относится только к текущему скриншоту:
  // прошлый текст пользователь уже видел.
  const steps = session
    .getAllBlocks()
    .flatMap((block) =>
      block.type === 'research'
        ? block.data.subSteps.filter((step) => step.type === 'transcript')
        : [],
    );

  assert.equal(steps.length, 1);
  assert.match(steps[0].text, new RegExp(NEW));
  assert.ok(!steps[0].text.includes(MARKER));

  // И прошлая расшифровка не уходит в поиск даже вместе с новой.
  const classifier = calls
    .filter((call) => call.role === 'classifier')
    .map((call) => JSON.stringify(call.messages))
    .join('\n');

  assert.ok(!classifier.includes(MARKER), 'прошлая расшифровка утекла в поиск');
  assert.ok(!classifier.includes(NEW), 'новая расшифровка утекла в поиск');
});

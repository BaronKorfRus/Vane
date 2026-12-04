/**
 * Повторная генерация: расшифровка берётся из сохранённого ответа.
 *
 * Спецификация требует, чтобы при перегенерации не было второго vision-вызова:
 * текст со скриншота уже лежит шагом в сохранённом ответе. Проверяется именно
 * это — что агент читает шаг из хранилища и передаёт его модели ответа, а не
 * просит клиента прислать картинки заново.
 *
 * Хранилище подменено объектом в памяти: SQLite и нативная сборка не нужны.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const MARKER = 'ПОВТОР-3D77';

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
      standaloneFollowUp: 'вопрос',
    };
  },
  streamText: async function* (input) {
    calls.push({ role: 'writer', messages: input.messages });
    yield { contentChunk: 'Новый ответ.', toolCallChunk: [] };
  },
  generateText: async () => ({ content: '', toolCalls: [] }),
});

/** Хранилище в памяти: только чтение сохранённых блоков. */
const storeWith = (blocks) => ({
  findMessage: async () => undefined,
  beginAnswer: async () => {},
  readBlocks: async () => blocks,
  finishAnswer: async () => {},
});

const savedTransport = [
  {
    id: 'r1',
    type: 'research',
    data: {
      subSteps: [
        { id: 's1', type: 'transcript', text: `Изображение 1:\n${MARKER}` },
      ],
    },
  },
  { id: 't1', type: 'text', data: 'Старый ответ.' },
];

test('при повторной генерации расшифровка берётся из сохранённого шага', async () => {
  const SearchAgent = (await import('../src/lib/agents/search/index.ts'))
    .default;
  const SessionManager = (await import('../src/lib/session.ts')).default;

  const calls = [];
  const session = SessionManager.createSession();

  const agent = new SearchAgent(storeWith(savedTransport));

  await agent.searchAsync(session, {
    chatHistory: [{ role: 'user', content: 'что на скриншоте?' }],
    followUp: 'что на скриншоте?',
    chatId: 'rewrite-chat',
    messageId: 'rewrite-message',
    // Клиент картинки заново не присылает.
    reuseSavedImageContext: true,
    config: {
      llm: spyLlm(calls),
      embedding: { embedText: async () => [[0]] },
      sources: ['web'],
      mode: 'speed',
      fileIds: [],
      systemInstructions: '',
      skipPersistence: true,
    },
  });

  const writer = calls
    .filter((call) => call.role === 'writer')
    .map((call) => JSON.stringify(call.messages))
    .join('\n');

  assert.match(writer, new RegExp(MARKER), 'расшифровка должна дойти до модели');
  assert.match(writer, /<attachments/);
});

test('без reuseSavedImageContext сохранённый шаг не подставляется', async () => {
  const SearchAgent = (await import('../src/lib/agents/search/index.ts'))
    .default;
  const SessionManager = (await import('../src/lib/session.ts')).default;

  const calls = [];
  const session = SessionManager.createSession();

  // Хранилище отдало бы шаг, но запрос о нём не просил.
  const agent = new SearchAgent(storeWith(savedTransport));

  await agent.searchAsync(session, {
    chatHistory: [],
    followUp: 'обычный вопрос',
    chatId: 'no-reuse',
    messageId: 'no-reuse-1',
    config: {
      llm: spyLlm(calls),
      embedding: { embedText: async () => [[0]] },
      sources: ['web'],
      mode: 'speed',
      fileIds: [],
      systemInstructions: '',
      skipPersistence: true,
    },
  });

  const writer = calls
    .filter((call) => call.role === 'writer')
    .map((call) => JSON.stringify(call.messages))
    .join('\n');

  assert.ok(!writer.includes(MARKER));
  assert.ok(!writer.includes('<attachments'));
});

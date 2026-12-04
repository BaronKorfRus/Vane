/**
 * Порядок действий при повторной генерации.
 *
 * Спецификация требует читать сохранённый шаг расшифровки ДО замены ответа:
 * `beginAnswer` удаляет блоки перегенерируемого сообщения и всё, что было
 * после него. Если читать после, расшифровка исчезнет вместе с ответом и
 * повторная генерация потеряет скриншот — при этом без второго vision-вызова
 * восстановить её будет нечем.
 *
 * Поэтому проверяется не «дошло ли до модели», а порядок вызовов: чтение
 * должно произойти раньше записи.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const MARKER = 'ПОРЯДОК-9B4E';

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
    yield { contentChunk: 'Ответ.', toolCallChunk: [] };
  },
  generateText: async () => ({ content: '', toolCalls: [] }),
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

test('сохранённая расшифровка читается до очистки ответа', async () => {
  const SearchAgent = (await import('../src/lib/agents/search/index.ts'))
    .default;
  const SessionManager = (await import('../src/lib/session.ts')).default;

  const order = [];

  const store = {
    findMessage: async () => undefined,
    beginAnswer: async () => {
      order.push('write');
      // Настоящая реализация здесь стирает блоки и всё, что после сообщения:
      // после этой точки сохранённого шага уже нет.
      savedTransport.length = 0;
    },
    readBlocks: async () => {
      order.push('read');
      return savedTransport;
    },
    readChatTranscripts: async () => [],
    finishAnswer: async () => {
      order.push('finish');
    },
  };

  const calls = [];
  const session = SessionManager.createSession();

  await new SearchAgent(store).searchAsync(session, {
    chatHistory: [{ role: 'user', content: 'что на скриншоте?' }],
    followUp: 'что на скриншоте?',
    chatId: 'order-chat',
    messageId: 'order-message',
    reuseSavedImageContext: true,
    config: {
      llm: spyLlm(calls),
      embedding: { embedText: async () => [[0]] },
      sources: ['web'],
      mode: 'speed',
      fileIds: [],
      systemInstructions: '',
      // Запись включена: именно она стирает сохранённый шаг, и проверка
      // имеет смысл только если стирание действительно произошло.
      skipPersistence: false,
    },
  });

  assert.deepEqual(
    order,
    ['read', 'write', 'finish'],
    'чтение должно идти до разрушительной записи',
  );

  const writer = calls
    .filter((call) => call.role === 'writer')
    .map((call) => JSON.stringify(call.messages))
    .join('\n');

  assert.match(writer, new RegExp(MARKER), 'расшифровка потеряна при генерации');
});

test('при сохранении чтение идёт до записи, а запись — после ответа', async () => {
  const SearchAgent = (await import('../src/lib/agents/search/index.ts'))
    .default;
  const SessionManager = (await import('../src/lib/session.ts')).default;

  const order = [];

  const store = {
    findMessage: async () => undefined,
    beginAnswer: async () => {
      order.push('begin');
    },
    readBlocks: async () => {
      order.push('read');
      return savedTransport;
    },
    readChatTranscripts: async () => {
      order.push('chat');
      return [];
    },
    finishAnswer: async () => {
      order.push('finish');
    },
  };

  const session = SessionManager.createSession();

  await new SearchAgent(store).searchAsync(session, {
    chatHistory: [{ role: 'user', content: 'что на скриншоте?' }],
    followUp: 'что на скриншоте?',
    chatId: 'order-chat-2',
    messageId: 'order-message-2',
    reuseSavedImageContext: true,
    // Пустая история позиций: чтение прошлых ходов не запрашивается.
    historyImageContext: [],
    config: {
      llm: spyLlm([]),
      embedding: { embedText: async () => [[0]] },
      sources: ['web'],
      mode: 'speed',
      fileIds: [],
      systemInstructions: '',
      skipPersistence: false,
    },
  });

  assert.deepEqual(order, ['read', 'begin', 'finish']);
});

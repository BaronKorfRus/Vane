/**
 * `/api/search`: пересказ скриншота не уходит в классификатор и исследователя.
 *
 * Внешний API получает историю как есть плюс позиции реплик с изображениями.
 * Проверяется, что агент вырезает ответ-пересказ перед поиском, но оставляет
 * его пользователю в ответе как данные вложения.
 *
 * Модели и поиск подменены: наружу ничего не уходит.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const MARKER = 'API-УТЕЧКА-9C31';

const spyLlm = (calls) => ({
  generateObject: async (input) => {
    calls.push({ role: 'classifier', messages: input.messages });

    return {
      classification: {
        skipSearch: false,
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
    calls.push({
      role: input.tools ? 'researcher' : 'writer',
      messages: input.messages,
    });

    if (input.tools) {
      yield { contentChunk: '', toolCallChunk: [] };
      return;
    }

    yield { contentChunk: 'Ответ.', toolCallChunk: [] };
  },
  generateText: async () => ({ content: '', toolCalls: [] }),
});

test('пересказ прошлого скриншота вырезан из истории поиска', async () => {
  const APISearchAgent = (await import('../src/lib/agents/search/api.ts'))
    .default;
  const SessionManager = (await import('../src/lib/session.ts')).default;

  const calls = [];
  const session = SessionManager.createSession();

  await new APISearchAgent().searchAsync(session, {
    chatHistory: [
      { role: 'user', content: 'что на скриншоте?' },
      { role: 'assistant', content: `Вижу ${MARKER}.` },
      { role: 'user', content: 'а сроки?' },
      { role: 'assistant', content: 'Обычный прошлый ответ.' },
    ],
    followUp: 'а сроки?',
    chatId: 'api-1',
    messageId: 'api-1',
    imageContext: [`Изображение 1:\n${MARKER}`],
    historyImageContext: [0],
    config: {
      llm: spyLlm(calls),
      embedding: { embedText: async () => [[0]] },
      sources: ['web'],
      mode: 'speed',
      fileIds: [],
      systemInstructions: '',
    },
  });

  const byRole = (role) =>
    calls
      .filter((call) => call.role === role)
      .map((call) => JSON.stringify(call.messages))
      .join('\n');

  const classifier = byRole('classifier');
  const researcher = byRole('researcher');
  const writer = byRole('writer');

  assert.ok(classifier.length > 0 && researcher.length > 0);
  assert.ok(!classifier.includes(MARKER), 'пересказ попал в классификатор');
  assert.ok(!researcher.includes(MARKER), 'пересказ попал в исследователя');

  // Обычный прошлый ответ остаётся: фильтр не вырезает всё подряд.
  assert.match(researcher, /Обычный прошлый ответ/);

  // Пользователю расшифровка всё же доступна — через данные вложения.
  assert.match(writer, new RegExp(MARKER));
  assert.match(writer, /<attachments/);
});

test('событие imageContext приходит раньше событий поиска', async () => {
  const APISearchAgent = (await import('../src/lib/agents/search/api.ts'))
    .default;
  const SessionManager = (await import('../src/lib/session.ts')).default;

  const session = SessionManager.createSession();
  const events = [];

  session.subscribe((event, data) => {
    if (event === 'data' && data.type) events.push(data.type);
  });

  await new APISearchAgent().searchAsync(session, {
    chatHistory: [],
    followUp: 'что тут?',
    chatId: 'api-2',
    messageId: 'api-2',
    imageContext: ['Изображение 1:\nтекст'],
    config: {
      llm: spyLlm([]),
      embedding: { embedText: async () => [[0]] },
      sources: ['web'],
      mode: 'speed',
      fileIds: [],
      systemInstructions: '',
    },
  });

  assert.equal(events[0], 'imageContext');
  assert.ok(events.includes('searchResults'));
  assert.ok(events.includes('researchComplete'));
});

test('без изображений события imageContext нет — форма ответа прежняя', async () => {
  const APISearchAgent = (await import('../src/lib/agents/search/api.ts'))
    .default;
  const SessionManager = (await import('../src/lib/session.ts')).default;

  const session = SessionManager.createSession();
  const events = [];

  session.subscribe((event, data) => {
    if (event === 'data' && data.type) events.push(data.type);
  });

  await new APISearchAgent().searchAsync(session, {
    chatHistory: [],
    followUp: 'обычный вопрос',
    chatId: 'api-3',
    messageId: 'api-3',
    config: {
      llm: spyLlm([]),
      embedding: { embedText: async () => [[0]] },
      sources: ['web'],
      mode: 'speed',
      fileIds: [],
      systemInstructions: '',
    },
  });

  assert.ok(!events.includes('imageContext'));
  assert.ok(events.includes('searchResults'));
});

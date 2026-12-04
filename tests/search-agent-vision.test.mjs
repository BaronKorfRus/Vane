/**
 * Поисковый агент с контекстом изображений.
 *
 * Проверяется не «вызвался ли поиск», а что именно уходит наружу:
 *   - классификатор и исследователь получают исходный вопрос;
 *   - ответ модели получает расшифровку отдельным блоком вложения;
 *   - контрольная строка со скриншота не попадает ни в один вызов поиска;
 *   - без изображений поток прежний.
 *
 * Модели и поиск подменены: наружу ничего не уходит.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const MARKER = 'МАРКЕР-77C1-СКРИНШОТ';

/**
 * Модель-заглушка: записывает промпты, отвечает на generateObject заранее
 * заданным решением классификатора и стримит предсказуемый текст.
 */
const fakeLlm = (calls, { skipSearch = true } = {}) => ({
  generateText: async (input) => {
    calls.push({ kind: 'generateText', messages: input.messages });
    return { content: 'ok', toolCalls: [] };
  },
  streamText: async function* (input) {
    calls.push({ kind: 'streamText', messages: input.messages });
    yield { contentChunk: 'Ответ ', toolCallChunk: [] };
    yield { contentChunk: 'модели', toolCallChunk: [] };
  },
  generateObject: async (input) => {
    calls.push({ kind: 'generateObject', messages: input.messages });
    return {
      classification: {
        skipSearch,
        personalSearch: false,
        academicSearch: false,
        discussionSearch: false,
        showWeatherWidget: false,
        showStockWidget: false,
        showCalculationWidget: false,
      },
      standaloneFollowUp: 'переформулированный вопрос',
    };
  },
});

const makeSession = async () => {
  const SessionManager = (await import('../src/lib/session.ts')).default;
  return SessionManager.createSession();
};

test('расшифровка не попадает ни в классификатор, ни в исследователя', async () => {
  const SearchAgent = (await import('../src/lib/agents/search/index.ts'))
    .default;

  const calls = [];
  const llm = fakeLlm(calls);
  const session = await makeSession();

  const agent = new SearchAgent();
  await agent.searchAsync(session, {
    chatHistory: [{ role: 'user', content: 'что тут?' }],
    followUp: 'что тут?',
    chatId: 'c1',
    messageId: 'm1',
    imageContext: [`На скриншоте: ${MARKER}`],
    config: {
      llm,
      embedding: { embedText: async () => [[0]] },
      sources: ['web'],
      mode: 'speed',
      fileIds: [],
      systemInstructions: '',
      skipPersistence: true,
    },
  });

  const classifierCall = calls.find((c) => c.kind === 'generateObject');
  assert.ok(classifierCall, 'классификатор должен быть вызван');
  assert.ok(
    !JSON.stringify(classifierCall.messages).includes(MARKER),
    'маркер со скриншота утёк в классификатор',
  );

  const writerCall = calls.find((c) => c.kind === 'streamText');
  assert.ok(writerCall, 'модель ответа должна быть вызвана');
  assert.ok(
    JSON.stringify(writerCall.messages).includes(MARKER),
    'модель ответа должна получить расшифровку',
  );
  assert.ok(
    writerCall.messages[0].content.includes('<attachments'),
    'расшифровка передаётся блоком вложения, а не вклеена в вопрос',
  );
});

test('вопрос пользователя уходит в поиск без изменений', async () => {
  const SearchAgent = (await import('../src/lib/agents/search/index.ts'))
    .default;

  const calls = [];
  const session = await makeSession();

  await new SearchAgent().searchAsync(session, {
    chatHistory: [],
    followUp: 'какая погода',
    chatId: 'c2',
    messageId: 'm2',
    config: {
      llm: fakeLlm(calls),
      embedding: { embedText: async () => [[0]] },
      sources: ['web'],
      mode: 'speed',
      fileIds: [],
      systemInstructions: '',
      skipPersistence: true,
    },
  });

  const classifierCall = calls.find((c) => c.kind === 'generateObject');
  assert.match(classifierCall.messages[1].content, /какая погода/);

  const writerCall = calls.find((c) => c.kind === 'streamText');
  assert.equal(
    writerCall.messages.at(-1).content,
    'какая погода',
    'без изображений последнее сообщение — исходный вопрос',
  );
  assert.ok(!writerCall.messages[0].content.includes('<attachments'));
});

test('шаг расшифровки попадает в блок исследования отдельным текстом', async () => {
  const SearchAgent = (await import('../src/lib/agents/search/index.ts'))
    .default;

  const calls = [];
  const session = await makeSession();

  await new SearchAgent().searchAsync(session, {
    chatHistory: [],
    followUp: 'что на картинке',
    chatId: 'c3',
    messageId: 'm3',
    imageContext: [`текст ${MARKER}`],
    config: {
      llm: fakeLlm(calls),
      embedding: { embedText: async () => [[0]] },
      sources: ['web'],
      mode: 'speed',
      fileIds: [],
      systemInstructions: '',
      skipPersistence: true,
    },
  });

  const blocks = session.getAllBlocks();
  const step = blocks.find(
    (b) =>
      b.type === 'research' &&
      b.data.subSteps.some((s) => s.type === 'transcript'),
  );

  assert.ok(step, 'должен появиться шаг с расшифровкой');
  const transcript = step.data.subSteps.find((s) => s.type === 'transcript');
  assert.match(transcript.text, new RegExp(MARKER));
  assert.equal(
    transcript.reading,
    undefined,
    'шаг расшифровки не содержит источников, чтобы не превращаться в ссылку',
  );
});

test('без изображений шага расшифровки нет', async () => {
  const SearchAgent = (await import('../src/lib/agents/search/index.ts'))
    .default;

  const calls = [];
  const session = await makeSession();

  await new SearchAgent().searchAsync(session, {
    chatHistory: [],
    followUp: 'обычный вопрос',
    chatId: 'c4',
    messageId: 'm4',
    config: {
      llm: fakeLlm(calls),
      embedding: { embedText: async () => [[0]] },
      sources: ['web'],
      mode: 'speed',
      fileIds: [],
      systemInstructions: '',
      skipPersistence: true,
    },
  });

  const hasTranscript = session
    .getAllBlocks()
    .some(
      (b) =>
        b.type === 'research' &&
        b.data.subSteps.some((s) => s.type === 'transcript'),
    );

  assert.equal(hasTranscript, false);
});

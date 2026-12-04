/**
 * Вопрос из одного скриншота, без текста.
 *
 * Раньше пустой текст отклонялся как «нет вопроса». Со скриншотом вопрос есть
 * — это изображение, и расшифровка должна дойти до модели ответа, а поиск при
 * этом идти по пустой пользовательской реплике, а не по пересказу.
 *
 * Модели подменены: наружу ничего не уходит.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const MARKER = 'СКРИНШОТ-7A11';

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
      standaloneFollowUp: '',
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

    yield { contentChunk: 'Вижу на скриншоте срок.', toolCallChunk: [] };
  },
  generateText: async () => ({ content: '', toolCalls: [] }),
});

test('пустой вопрос с расшифровкой доходит до модели ответа', async () => {
  const SearchAgent = (await import('../src/lib/agents/search/index.ts'))
    .default;
  const SessionManager = (await import('../src/lib/session.ts')).default;

  const calls = [];
  const session = SessionManager.createSession();

  await new SearchAgent().searchAsync(session, {
    chatHistory: [],
    followUp: '',
    chatId: 'image-only',
    messageId: 'image-only-1',
    imageContext: [`Изображение 1:\n${MARKER}`],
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

  // Расшифровка — у модели ответа.
  assert.match(writer, new RegExp(MARKER));

  // И в интерфейсе есть шаг с расшифровкой, а не пустой ответ.
  const blocks = session.getAllBlocks();
  const transcript = blocks.find(
    (block) =>
      block.type === 'research' &&
      block.data.subSteps.some((step) => step.type === 'transcript'),
  );

  assert.ok(transcript, 'шаг расшифровки должен быть в ответе');

  // Текст ответа сохранён: пустой followUp не ломает сохранение.
  const text = blocks.find((block) => block.type === 'text');
  assert.ok(text && text.data.length > 0);
});

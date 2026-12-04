/**
 * Утечка через исследователя, проверенная на всём пути агента.
 *
 * История подаётся полной — вместе с ответом, в котором пересказан
 * скриншот, — а агент получает только позицию реплики с картинкой. Затем
 * проверяется то, что реально уходит в промпты классификатора, исследователя
 * и модели ответа: контрольной строки не должно быть нигде, кроме блока
 * вложения для модели ответа.
 *
 * Поиск и модели подменены: наружу не уходит ничего.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const MARKER = 'УТЕЧКА-4B21-МАРКЕР';

/**
 * Модель-заглушка: пишет промпты и различает три роли по форме вызова.
 * `generateObject` — классификатор и виджеты, `streamText` с инструментами —
 * исследователь, `streamText` без инструментов — модель ответа.
 */
const spyLlm = (calls, { skipSearch = false } = {}) => ({
  generateObject: async (input) => {
    calls.push({ role: 'classifier', messages: input.messages });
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
      picked_indices: [],
      extracted_facts: '',
    };
  },
  streamText: async function* (input) {
    calls.push({
      role: input.tools ? 'researcher' : 'writer',
      messages: input.messages,
    });

    if (input.tools) {
      // Исследователь без вызовов инструментов завершает цикл сразу.
      yield { contentChunk: '', toolCallChunk: [] };
      return;
    }

    yield { contentChunk: 'Ответ модели', toolCallChunk: [] };
  },
  generateText: async (input) => {
    calls.push({ role: 'other', messages: input.messages });
    return { content: '', toolCalls: [] };
  },
});

const runAgent = async ({ calls, chatHistory, historyImageContext, imageContext }) => {
  const SearchAgent = (await import('../src/lib/agents/search/index.ts'))
    .default;
  const SessionManager = (await import('../src/lib/session.ts')).default;

  const session = SessionManager.createSession();

  await new SearchAgent().searchAsync(session, {
    chatHistory,
    followUp: 'а что там по срокам?',
    chatId: 'leak-chat',
    messageId: 'leak-message',
    imageContext,
    historyImageContext,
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

  return session;
};

test('пересказ скриншота не попадает ни в классификатор, ни в исследователя', async () => {
  const calls = [];

  // История в том виде, в каком её восстанавливает клиент: ответ на вопрос
  // со скриншотом — пересказ. Позиция 0 говорит, что у этой реплики было
  // изображение.
  await runAgent({
    calls,
    chatHistory: [
      { role: 'user', content: 'что на скриншоте?' },
      { role: 'assistant', content: `Вижу надпись ${MARKER}.` },
      { role: 'user', content: 'а что там по срокам?' },
      { role: 'assistant', content: 'Отвечаю по источникам.' },
    ],
    historyImageContext: [0],
    imageContext: [`Изображение 1:\nконтрольный текст ${MARKER}`],
  });

  const byRole = (role) =>
    calls
      .filter((call) => call.role === role)
      .map((call) => JSON.stringify(call.messages))
      .join('\n');

  const classifier = byRole('classifier');
  const researcher = byRole('researcher');

  assert.ok(classifier.length > 0, 'классификатор должен быть вызван');
  assert.ok(researcher.length > 0, 'исследователь должен быть вызван');

  assert.ok(
    !classifier.includes(MARKER),
    'пересказ скриншота попал в классификатор',
  );
  assert.ok(
    !researcher.includes(MARKER),
    'пересказ скриншота попал в исследователя',
  );

  // Проверка не пустая: обычный прошлый ответ остался в истории.
  assert.match(researcher, /Отвечаю по источникам/);

  // Модель ответа расшифровку получает — иначе функция бесполезна.
  const writer = byRole('writer');

  assert.ok(writer.includes(MARKER), 'модель ответа должна видеть расшифровку');
  assert.match(writer, /<attachments/);
});

test('без позиции картинки история уходит как есть', async () => {
  const calls = [];

  await runAgent({
    calls,
    chatHistory: [
      { role: 'user', content: 'обычный вопрос' },
      { role: 'assistant', content: 'обычный ответ' },
    ],
    historyImageContext: undefined,
  });

  const researcher = calls
    .filter((call) => call.role === 'researcher')
    .map((call) => JSON.stringify(call.messages))
    .join('\n');

  assert.match(researcher, /обычный ответ/);
});

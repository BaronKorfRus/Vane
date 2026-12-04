/**
 * Предел на число прошлых расшифровок.
 *
 * Каждое уточнение прикладывает к промпту расшифровки прошлых скриншотов. Без
 * предела двадцать скриншотов подряд давали бы неразумно длинный запрос к
 * модели ответа, а старые обычно к делу не относятся.
 *
 * Проверяется именно предел, а не «дошло ли хоть что-то»: слабая проверка
 * прошла бы и при полном списке.
 *
 * Сравниваются метки, а не строки целиком: сообщения модели собраны через
 * `JSON.stringify`, и переводы строк внутри расшифровки там экранированы.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const transcriptAt = (n) =>
  `Изображение ${n}:\nМЕТКА-${String(n).padStart(2, '0')}`;

const markersIn = (prompt) =>
  [...prompt.matchAll(/МЕТКА-(\d{2})/g)].map((match) => Number(match[1]));

/** Выполняет уточняющий вопрос с заданными прошлыми расшифровками. */
const askWithTranscripts = async (transcripts) => {
  const SearchAgent = (await import('../src/lib/agents/search/index.ts'))
    .default;
  const SessionManager = (await import('../src/lib/session.ts')).default;

  const writerPrompts = [];

  const llm = {
    generateObject: async () => ({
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
    }),
    streamText: async function* (input) {
      writerPrompts.push(JSON.stringify(input.messages));
      yield { contentChunk: 'Ответ.', toolCallChunk: [] };
    },
    generateText: async () => ({ content: '', toolCalls: [] }),
  };

  const store = {
    findMessage: async () => undefined,
    beginAnswer: async () => {},
    readBlocks: async () => [],
    readChatTranscripts: async () => transcripts,
    finishAnswer: async () => {},
  };

  await new SearchAgent(store).searchAsync(SessionManager.createSession(), {
    chatHistory: [{ role: 'user', content: 'а что там по срокам?' }],
    followUp: 'а что там по срокам?',
    chatId: 'bound-chat',
    messageId: 'bound-message',
    // Непустой список: чтение прошлых расшифровок запрашивается.
    historyImageContext: [0],
    config: {
      llm,
      embedding: { embedText: async () => [[0]] },
      sources: ['web'],
      mode: 'speed',
      fileIds: [],
      systemInstructions: '',
      skipPersistence: false,
    },
  });

  return writerPrompts.join('\n');
};

test('в модель ответа уходят только последние расшифровки', async () => {
  const transcripts = Array.from({ length: 12 }, (_, i) => transcriptAt(i + 1));

  const prompt = await askWithTranscripts(transcripts);
  const markers = markersIn(prompt);

  assert.deepEqual(
    markers,
    [7, 8, 9, 10, 11, 12],
    `в промпте не те расшифровки: ${markers.join(',')}`,
  );
});

test('короткая история передаётся целиком', async () => {
  // Обратная сторона предела: он не должен срезать обычный случай.
  const transcripts = [transcriptAt(1), transcriptAt(2)];

  const prompt = await askWithTranscripts(transcripts);

  assert.deepEqual(markersIn(prompt), [1, 2], 'расшифровки потеряны');
});

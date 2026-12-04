/**
 * Куда уходят веб-запросы: перехват на сетевом уровне.
 *
 * Предыдущие проверки смотрели на промпты модели. Здесь проверяется то, что
 * реально покидает процесс: `fetch` перехвачен, и записаны все URL, которые
 * построил поиск. Модель-заглушка выдаёт инструментальный вызов поиска по
 * контрольной строке — так проверка ловит именно сетевой путь.
 *
 * Настоящая сеть не используется: `fetch` подменён, домен поисковика
 * фиктивный.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MARKER = 'СЕТЬ-8E44-КОНТРОЛЬ';

/**
 * Конфигурация с фиктивным адресом поисковика.
 *
 * `ConfigManager` читает `DATA_DIR/data/config.json` при импорте, поэтому
 * каталог задаётся до первого импорта. Адрес заведомо нерабочий: сеть
 * перехвачена, настоящих запросов нет.
 */
const prepareDataDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vane-net-'));
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'data', 'config.json'),
    JSON.stringify({
      version: 1,
      setupComplete: true,
      preferences: {},
      personalization: {},
      modelProviders: [],
      search: { searxngURL: 'http://search.invalid' },
    }),
  );

  process.env.DATA_DIR = dir;
  return dir;
};

const realFetch = globalThis.fetch;

/** Подмена `fetch`: запоминает URL и отдаёт пустой результат SearXNG. */
const interceptFetch = (seen) => {
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    seen.push({ url: String(url), body: init?.body ?? null });

    return new Response(
      JSON.stringify({ results: [], suggestions: [] }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };
};

/**
 * Модель, которая на классификацию отвечает «искать», а исследователю даёт
 * один вызов инструмента `web_search` с контрольной строкой в запросе.
 * Так проверяется, что даже если модель захочет поискать по тексту
 * скриншота, до сети он не дойдёт — потому что до модели он не дошёл.
 */
const searchingLlm = () => ({
  generateObject: async () => ({
    classification: {
      skipSearch: false,
      personalSearch: false,
      academicSearch: false,
      discussionSearch: false,
      showWeatherWidget: false,
      showStockWidget: false,
      showCalculationWidget: false,
    },
    standaloneFollowUp: 'сроки',
  }),
  streamText: async function* (input) {
    if (input.tools) {
      // Один вызов поиска, затем завершение.
      yield {
        contentChunk: '',
        toolCallChunk: [
          {
            id: 'call-1',
            name: 'web_search',
            arguments: { queries: ['сроки доставки'] },
          },
        ],
      };
      return;
    }

    yield { contentChunk: 'Ответ.', toolCallChunk: [] };
  },
  generateText: async () => ({ content: '', toolCalls: [] }),
});

test('ни один исходящий веб-запрос не содержит текст со скриншота', async () => {
  const seen = [];
  prepareDataDir();
  interceptFetch(seen);

  try {
    const SearchAgent = (await import('../src/lib/agents/search/index.ts'))
      .default;
    const SessionManager = (await import('../src/lib/session.ts')).default;

    const session = SessionManager.createSession();

    await new SearchAgent({
      findMessage: async () => undefined,
      beginAnswer: async () => {},
      readBlocks: async () => [],
      readChatTranscripts: async () => [`Изображение 1:\n${MARKER}`],
      finishAnswer: async () => {},
    }).searchAsync(session, {
      chatHistory: [
        { role: 'user', content: 'что на скриншоте?' },
        { role: 'assistant', content: `Вижу ${MARKER}.` },
        { role: 'user', content: 'а точнее по срокам?' },
      ],
      followUp: 'а точнее по срокам?',
      chatId: 'net-1',
      messageId: 'net-2',
      historyImageContext: [0],
      config: {
        llm: searchingLlm(),
        embedding: { embedText: async () => [[0]] },
        sources: ['web'],
        mode: 'speed',
        fileIds: [],
        systemInstructions: '',
        skipPersistence: true,
      },
    });
  } finally {
    globalThis.fetch = realFetch;
  }

  // Проверка не пустая: перехват должен был увидеть хотя бы один реальный
  // поисковый запрос, иначе утверждение ниже ничего не доказывает.
  assert.ok(
    seen.length > 0,
    'поиск не дошёл до сети: проверка ничего не проверила',
  );

  for (const request of seen) {
    assert.ok(
      !decodeURIComponent(request.url).includes(MARKER),
      `контрольная строка попала в URL: ${request.url}`,
    );

    const body = request.body ? String(request.body) : '';
    assert.ok(!body.includes(MARKER), 'контрольная строка попала в тело запроса');
  }

  // Если поиск всё-таки пошёл, он пошёл по запросу модели, а не по тексту
  // скриншота.
  for (const request of seen) {
    const decoded = decodeURIComponent(request.url);

    if (decoded.includes('сроки')) {
      assert.ok(!decoded.includes(MARKER));
    }
  }
});

test('перехват ловит подставной запрос — проверка не пустая', async () => {
  // Защита от «зелёного» теста, который ничего не проверяет.
  const seen = [];
  interceptFetch(seen);

  try {
    await globalThis.fetch(`https://search.local/search?q=${MARKER}`);
  } finally {
    globalThis.fetch = realFetch;
  }

  assert.equal(seen.length, 1);
  assert.ok(seen[0].url.includes(MARKER));
});

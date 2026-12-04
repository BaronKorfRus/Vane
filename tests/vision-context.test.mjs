/**
 * Главное требование этапа: текст со скриншота не должен попасть в веб-поиск.
 *
 * Проверяется на синтетике с контрольной строкой: она есть в расшифровке и в
 * старом ответе модели, но её не должно быть ни в истории для классификатора
 * и исследователя, ни в запросах, которые они строят.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const MARKER = 'КОНТРОЛЬ-9F3A-МАРКЕР';

const history = [
  ['human', 'что на скриншоте?'],
  ['assistant', `На скриншоте написано ${MARKER}.`],
  ['human', 'а подробнее?'],
  ['assistant', 'Уточняю по источникам.'],
];

test('позиция должна указывать на пользовательскую реплику', async () => {
  const { parseHistoryImageContext } = await import(
    '../src/lib/vision/context.ts'
  );
  const { VisionError } = await import('../src/lib/vision/errors.ts');

  for (const bad of [
    [{ at: 1, transcripts: ['текст'] }],
    [{ at: 9, transcripts: ['текст'] }],
    [{ at: -1, transcripts: ['текст'] }],
    [{ at: 0, transcripts: [] }],
    [{ at: 0, transcripts: ['  '] }],
    [{ at: 0, transcripts: ['a', 'b', 'c', 'd'] }],
    [{ at: 0, transcripts: ['a'] }, { at: 0, transcripts: ['b'] }],
  ]) {
    assert.throws(
      () => parseHistoryImageContext(bad, history),
      (err) => err instanceof VisionError && err.status === 400,
      `должен отклонить ${JSON.stringify(bad)}`,
    );
  }
});

test('корректный historyImageContext принимается', async () => {
  const { parseHistoryImageContext } = await import(
    '../src/lib/vision/context.ts'
  );

  const parsed = parseHistoryImageContext(
    [{ at: 0, transcripts: ['первый', 'второй'] }],
    history,
  );

  assert.deepEqual(parsed, [{ at: 0, transcripts: ['первый', 'второй'] }]);
});

test('ответ, подготовленный с расшифровкой, не идёт в поиск', async () => {
  const { buildSearchHistory, parseHistoryImageContext } = await import(
    '../src/lib/vision/context.ts'
  );

  const context = parseHistoryImageContext(
    [{ at: 0, transcripts: [`скриншот с ${MARKER}`] }],
    history,
  );

  const searchHistory = buildSearchHistory(history, context);
  const flat = JSON.stringify(searchHistory);

  assert.ok(
    !flat.includes(MARKER),
    `контрольный маркер утёк в историю поиска: ${flat}`,
  );
  assert.deepEqual(
    searchHistory.map(([role]) => role),
    ['human', 'human', 'assistant'],
    'вопрос пользователя и обычный ответ следующей реплики остаются',
  );
  assert.equal(searchHistory[0][1], 'что на скриншоте?');
});

test('чат без изображений полностью сохраняет историю', async () => {
  const { buildSearchHistory, parseHistoryImageContext } = await import(
    '../src/lib/vision/context.ts'
  );

  const searchHistory = buildSearchHistory(
    history,
    parseHistoryImageContext(undefined, history),
  );

  assert.deepEqual(searchHistory, history);
});

test('утечка не появляется и после второго вопроса с картинкой', async () => {
  const { buildSearchHistory, parseHistoryImageContext } = await import(
    '../src/lib/vision/context.ts'
  );

  const twoImageTurns = [
    ['human', 'первый скриншот'],
    ['assistant', `вижу ${MARKER}`],
    ['human', 'второй скриншот'],
    ['assistant', `снова ${MARKER}`],
    ['human', 'итог?'],
  ];

  const context = parseHistoryImageContext(
    [
      { at: 0, transcripts: [`a ${MARKER}`] },
      { at: 2, transcripts: [`b ${MARKER}`] },
    ],
    twoImageTurns,
  );

  const searchHistory = buildSearchHistory(twoImageTurns, context);
  assert.ok(!JSON.stringify(searchHistory).includes(MARKER));
  assert.deepEqual(
    searchHistory.map(([role, text]) => [role, text]),
    [
      ['human', 'первый скриншот'],
      ['human', 'второй скриншот'],
      ['human', 'итог?'],
    ],
  );
});

test('блок вложения для writer содержит расшифровку как данные', async () => {
  const { buildAttachmentBlock } = await import(
    '../src/lib/vision/context.ts'
  );

  const block = buildAttachmentBlock(['первый скриншот', 'второй скриншот']);

  assert.match(block, /<attachments/);
  assert.match(block, /данные вложения/);
  assert.match(block, /<image index="1">\nпервый скриншот\n<\/image>/);
  assert.match(block, /<image index="2">\nвторой скриншот\n<\/image>/);
});

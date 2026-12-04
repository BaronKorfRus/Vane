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

const isInvalid = (err) => err?.name === 'VisionError' && err.status === 400;

test('позиция должна указывать на пользовательскую реплику', async () => {
  const { parseHistoryImageContext } = await import(
    '../src/lib/vision/context.ts'
  );

  for (const bad of [
    [1], // ответ модели, а не вопрос
    [9], // за пределами истории
    [-1],
    ['0x'],
    [0.5],
    [0, 0], // повтор
    [{ at: 0 }], // объект вместо позиции
  ]) {
    assert.throws(
      () => parseHistoryImageContext(bad, history),
      isInvalid,
      `должен отклонить ${JSON.stringify(bad)}`,
    );
  }
});

test('корректные позиции принимаются', async () => {
  const { parseHistoryImageContext } = await import(
    '../src/lib/vision/context.ts'
  );

  assert.deepEqual(parseHistoryImageContext([0, 2], history), [0, 2]);
  assert.deepEqual(parseHistoryImageContext(undefined, history), []);
});

test('ответ, подготовленный с расшифровкой, не идёт в поиск', async () => {
  const { buildSearchHistory, parseHistoryImageContext } = await import(
    '../src/lib/vision/context.ts'
  );

  const positions = parseHistoryImageContext([0], history);
  const searchHistory = buildSearchHistory(history, positions);
  const flat = JSON.stringify(searchHistory);

  assert.ok(
    !flat.includes(MARKER),
    `контрольный маркер утёк в историю поиска: ${flat}`,
  );
  assert.deepEqual(
    searchHistory,
    [
      ['human', 'что на скриншоте?'],
      ['human', 'а подробнее?'],
      ['assistant', 'Уточняю по источникам.'],
    ],
    'вопрос пользователя остаётся, ответ с пересказом выпадает',
  );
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

  const positions = parseHistoryImageContext([0, 2], twoImageTurns);
  const searchHistory = buildSearchHistory(twoImageTurns, positions);

  assert.ok(!JSON.stringify(searchHistory).includes(MARKER));
  assert.deepEqual(searchHistory, [
    ['human', 'первый скриншот'],
    ['human', 'второй скриншот'],
    ['human', 'итог?'],
  ]);
});

test('ответ, не относящийся к картинке, остаётся', async () => {
  const { buildSearchHistory } = await import('../src/lib/vision/context.ts');

  const mixed = [
    ['human', 'обычный вопрос'],
    ['assistant', 'обычный ответ'],
    ['human', 'вот скриншот'],
    ['assistant', `пересказ ${MARKER}`],
    ['human', 'спасибо'],
    ['assistant', 'пожалуйста'],
  ];

  const searchHistory = buildSearchHistory(mixed, [2]);

  assert.deepEqual(searchHistory, [
    ['human', 'обычный вопрос'],
    ['assistant', 'обычный ответ'],
    ['human', 'вот скриншот'],
    ['human', 'спасибо'],
    ['assistant', 'пожалуйста'],
  ]);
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

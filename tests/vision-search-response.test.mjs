/**
 * Форма JSON-ответа `/api/search`.
 *
 * Проверяется контракт из спецификации: поле `imageContext` появляется только
 * при непустых расшифровках, а обычный запрос получает прежний ответ. Пустое
 * поле было бы хуже отсутствующего: клиент, проверяющий наличие, показал бы
 * пустую расшифровку на каждом запросе.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const build = async (input) => {
  const { buildSearchJson } = await import(
    '../src/lib/vision/search-response.ts'
  );

  return buildSearchJson(input);
};

test('обычный запрос сохраняет прежнюю форму ответа', async () => {
  const body = await build({
    message: 'Ответ.',
    sources: [{ metadata: { url: 'https://example.com' } }],
  });

  assert.deepEqual(Object.keys(body).sort(), ['message', 'sources']);
});

test('запрос с расшифровками добавляет поле imageContext', async () => {
  const body = await build({
    message: 'Ответ.',
    sources: [],
    imageContext: ['Изображение 1:\nтекст'],
  });

  assert.deepEqual(body.imageContext, ['Изображение 1:\nтекст']);
});

test('пустой список не добавляет поле', async () => {
  for (const imageContext of [[], [''], ['   ']]) {
    const body = await build({ message: 'Ответ.', sources: [], imageContext });

    assert.equal(
      'imageContext' in body,
      false,
      `пустое поле для ${JSON.stringify(imageContext)}`,
    );
  }
});

test('пустые строки внутри набора отбрасываются, порядок сохраняется', async () => {
  const body = await build({
    message: 'Ответ.',
    sources: [],
    imageContext: ['Изображение 1:\nпервый', '', 'Изображение 2:\nвторой'],
  });

  assert.deepEqual(body.imageContext, [
    'Изображение 1:\nпервый',
    'Изображение 2:\nвторой',
  ]);
});

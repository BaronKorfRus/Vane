/**
 * Разбор ответа vision-модели: полнота, нумерация, непустой текст, усечение.
 *
 * Это единственное место, где решается «идти ли в поиск»: любая аномалия
 * ответа превращается в 502 и поиск не начинается.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const isProviderError = (err) => err?.name === 'VisionError' && err.status === 502;

test('JSON-ответ разбирается и сортируется по номеру', async () => {
  const { parseVisionTranscript } = await import(
    '../src/lib/vision/transcript.ts'
  );

  const result = parseVisionTranscript({
    expected: 2,
    content: JSON.stringify([
      { index: 2, text: 'второй скриншот' },
      { index: 1, text: 'первый скриншот' },
    ]),
  });

  assert.deepEqual(result, [
    { index: 1, text: 'первый скриншот' },
    { index: 2, text: 'второй скриншот' },
  ]);
});

test('нумерованный текст разбирается и склеивает многострочные записи', async () => {
  const { parseVisionTranscript } = await import(
    '../src/lib/vision/transcript.ts'
  );

  const result = parseVisionTranscript({
    expected: 2,
    content: ['1. Первый абзац', 'продолжение', '2) Второй абзац'].join('\n'),
  });

  assert.deepEqual(result, [
    { index: 1, text: 'Первый абзац\nпродолжение' },
    { index: 2, text: 'Второй абзац' },
  ]);
});

test('пустой ответ модели отклоняется', async () => {
  const { parseVisionTranscript } = await import(
    '../src/lib/vision/transcript.ts'
  );

  assert.throws(
    () => parseVisionTranscript({ expected: 1, content: '   ' }),
    isProviderError,
  );
});

test('усечённый ответ отклоняется по finish_reason', async () => {
  const { parseVisionTranscript } = await import(
    '../src/lib/vision/transcript.ts'
  );

  assert.throws(
    () =>
      parseVisionTranscript({
        expected: 1,
        content: '1. какой-то текст',
        finishReason: 'length',
      }),
    isProviderError,
  );
});

test('пропущенное изображение отклоняется', async () => {
  const { parseVisionTranscript } = await import(
    '../src/lib/vision/transcript.ts'
  );

  assert.throws(
    () =>
      parseVisionTranscript({
        expected: 3,
        content: JSON.stringify([
          { index: 1, text: 'a' },
          { index: 3, text: 'c' },
        ]),
      }),
    isProviderError,
  );
});

test('повтор номера отклоняется', async () => {
  const { parseVisionTranscript } = await import(
    '../src/lib/vision/transcript.ts'
  );

  assert.throws(
    () =>
      parseVisionTranscript({
        expected: 2,
        content: JSON.stringify([
          { index: 1, text: 'a' },
          { index: 1, text: 'b' },
        ]),
      }),
    isProviderError,
  );
});

test('пустая расшифровка одной картинки отклоняется', async () => {
  const { parseVisionTranscript } = await import(
    '../src/lib/vision/transcript.ts'
  );

  assert.throws(
    () =>
      parseVisionTranscript({
        expected: 2,
        content: JSON.stringify([
          { index: 1, text: 'a' },
          { index: 2, text: '   ' },
        ]),
      }),
    isProviderError,
  );
});

test('лишняя запись отклоняется: одна картинка — одна расшифровка', async () => {
  const { parseVisionTranscript } = await import(
    '../src/lib/vision/transcript.ts'
  );

  assert.throws(
    () =>
      parseVisionTranscript({
        expected: 1,
        content: JSON.stringify([
          { index: 1, text: 'a' },
          { index: 2, text: 'b' },
        ]),
      }),
    isProviderError,
  );
});

test('текстовый шаг перечисляет изображения по порядку', async () => {
  const { formatTranscriptStep } = await import(
    '../src/lib/vision/transcript.ts'
  );

  const step = formatTranscriptStep([
    { index: 1, text: 'первый' },
    { index: 2, text: 'второй' },
  ]);

  assert.equal(step, 'Изображение 1:\nпервый\n\nИзображение 2:\nвторой');
});

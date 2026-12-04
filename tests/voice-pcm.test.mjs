/**
 * Проверка PCM-тела `/api/transcribe`.
 *
 * Спецификация: 16 кГц, mono, float32 little-endian. Тело обязано быть
 * непустым, кратным четырём, без NaN и бесконечностей, а сэмплы — в диапазоне
 * от −1 до 1. Все проверки ДО загрузки модели: платить за загрузку ради
 * тела, которое всё равно будет отклонено, нельзя.
 *
 * Проверяется именно отказ: тест «валидное проходит» сам по себе прошёл бы и
 * при полном отсутствии проверок.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const parse = async (buffer) => {
  const { parsePcmBody } = await import('../src/lib/voice/pcm.ts');
  return parsePcmBody(buffer);
};

/** Float32 little-endian из массива чисел. */
const pcm = (samples) => {
  const buffer = Buffer.alloc(samples.length * 4);
  samples.forEach((value, index) => buffer.writeFloatLE(value, index * 4));
  return buffer;
};

const isPcmError = (status) => (err) =>
  err?.name === 'PcmError' && err.status === status;

test('валидный PCM разбирается в Float32Array в том же порядке', async () => {
  const result = await parse(pcm([0, 0.5, -0.5, 1, -1]));

  assert.ok(result instanceof Float32Array);
  assert.deepEqual(Array.from(result), [0, 0.5, -0.5, 1, -1]);
});

test('пустое тело — 400', async () => {
  await assert.rejects(() => parse(Buffer.alloc(0)), isPcmError(400));
});

test('размер не кратен четырём — 400', async () => {
  // 10 байт: 2.5 сэмпла. Читать это как float нельзя.
  await assert.rejects(() => parse(Buffer.alloc(10)), isPcmError(400));
});

test('NaN отклоняется — 400', async () => {
  await assert.rejects(() => parse(pcm([0, Number.NaN])), isPcmError(400));
});

test('бесконечность отклоняется — 400', async () => {
  for (const bad of [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    await assert.rejects(() => parse(pcm([0, bad])), isPcmError(400));
  }
});

test('сэмпл вне диапазона −1..1 отклоняется — 400', async () => {
  for (const bad of [1.0001, -1.0001, 42]) {
    await assert.rejects(() => parse(pcm([0, bad])), isPcmError(400));
  }
});

test('границы −1 и 1 принимаются', async () => {
  const result = await parse(pcm([-1, 1]));

  assert.deepEqual(Array.from(result), [-1, 1]);
});

test('предел длины тела — 3 840 000 байт', async () => {
  const { MAX_PCM_BYTES } = await import('../src/lib/voice/limits.ts');

  assert.equal(MAX_PCM_BYTES, 3_840_000);

  // Ровно лимит: 60 с при 16 кГц.
  const ok = Buffer.alloc(MAX_PCM_BYTES);
  const result = await parse(ok);
  assert.equal(result.length, MAX_PCM_BYTES / 4);

  // На байт больше — 413.
  await assert.rejects(
    () => parse(Buffer.alloc(MAX_PCM_BYTES + 4)),
    isPcmError(413),
  );
});

/**
 * Общий путь для микрофона и вложенного файла: декодировать аудио в PCM
 * 16 кГц mono float32 и ограничить длительность.
 *
 * Проверяется то, что не требует браузера: сколько сэмплов ждать при
 * ресемплинге, как обрезать до 60 секунд и как отличить мусор от аудио.
 * Настоящий `AudioContext` в тестах не поднимается.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const load = async () => await import('../src/lib/voice/audio.ts');

test('число сэмплов при 16 кГц считается по длительности', async () => {
  const { targetSampleCount } = await load();

  assert.equal(targetSampleCount(1), 16_000);
  assert.equal(targetSampleCount(0.5), 8_000);
  assert.equal(targetSampleCount(60), 960_000);
});

test('отрицательная или нулевая длительность не даёт сэмплов', async () => {
  const { targetSampleCount } = await load();

  assert.equal(targetSampleCount(0), 0);
  assert.equal(targetSampleCount(-5), 0);
  assert.equal(targetSampleCount(Number.NaN), 0);
});

test('длинная запись обрезается до 60 секунд', async () => {
  const { clampToMaxDuration } = await load();

  // 90 секунд при 48 кГц: должно остаться ровно 60 секунд.
  const samples = new Float32Array(48_000 * 90);
  const clamped = clampToMaxDuration(samples, 48_000);

  assert.equal(clamped.length, 48_000 * 60);
});

test('короткая запись не удлиняется', async () => {
  const { clampToMaxDuration } = await load();

  const samples = new Float32Array(48_000 * 3);
  assert.equal(clampToMaxDuration(samples, 48_000).length, samples.length);
});

test('тишина распознаётся как отсутствие сигнала', async () => {
  const { isSilent } = await load();

  assert.equal(isSilent(new Float32Array(16_000)), true);
  // Почти нулевой шум микрофона тоже считается тишиной.
  const noise = Float32Array.from({ length: 16_000 }, () => Math.random() * 1e-6);
  assert.equal(isSilent(noise), true);
});

test('речь не считается тишиной', async () => {
  const { isSilent } = await load();

  const tone = Float32Array.from({ length: 16_000 }, (_, i) =>
    Math.sin((2 * Math.PI * 200 * i) / 16_000) * 0.3,
  );

  assert.equal(isSilent(tone), false);
});

test('пустой вход — тишина, а не ошибка деления на ноль', async () => {
  const { isSilent } = await load();

  assert.equal(isSilent(new Float32Array(0)), true);
});

test('PCM упаковывается в little-endian float32 для тела запроса', async () => {
  const { encodePcm } = await load();

  const buffer = encodePcm(Float32Array.from([0, 0.5, -0.5]));

  assert.equal(buffer.byteLength, 12);
  assert.equal(new DataView(buffer).getFloat32(4, true), 0.5);
  assert.equal(new DataView(buffer).getFloat32(8, true), -0.5);
});

test('PCM ровно в лимит проходит проверку размера', async () => {
  const { fitsPcmLimit } = await load();

  assert.equal(fitsPcmLimit(960_000), true, '60 с по 16 кГц не влезли');
  assert.equal(fitsPcmLimit(960_001), false);
});

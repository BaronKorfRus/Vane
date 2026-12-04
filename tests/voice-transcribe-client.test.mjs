/**
 * Клиент `/api/transcribe`: отправка PCM и разбор ответа.
 *
 * Проверяется: тело уходит ровно как octet-stream, пустой результат — успех,
 * а каждый статус сервера превращается в понятный вид ошибки (429 — занято,
 * 503 — не настроено, 413 — долго, 400/415 — пустой/битый звук). Сеть и
 * не-JSON ответ тоже не должны выдавать «сырую» ошибку.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

/** Подменённый `fetch`, возвращающий заданный ответ. */
const withFetch = async (impl, run) => {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  try {
    return await run();
  } finally {
    globalThis.fetch = original;
  }
};

const loadClient = async () => await import('../src/lib/voice/transcribe.ts');

const pcmBuffer = (seconds = 1) => {
  const samples = new Float32Array(16_000 * seconds);
  samples[0] = 0.1;
  return samples.buffer;
};

test('PCM уходит как octet-stream в /api/transcribe', async () => {
  const { transcribePcm } = await loadClient();

  let captured;
  const result = await withFetch(
    async (url, init) => {
      captured = { url, init };
      return Response.json({ text: 'привет' });
    },
    () => transcribePcm(pcmBuffer()),
  );

  assert.equal(result.ok, true);
  assert.equal(result.text, 'привет');
  assert.equal(captured.url, '/api/transcribe');
  assert.equal(captured.init.method, 'POST');
  assert.equal(captured.init.headers['content-type'], 'application/octet-stream');
  assert.equal(captured.init.body.byteLength, 16_000 * 4);
});

test('пустой текст — успех без речи', async () => {
  const { transcribePcm } = await loadClient();

  const result = await withFetch(
    async () => Response.json({ text: '' }),
    () => transcribePcm(pcmBuffer()),
  );

  assert.equal(result.ok, true);
  assert.equal(result.text, '');
});

test('429 — занято', async () => {
  const { transcribePcm } = await loadClient();

  const result = await withFetch(
    async () => Response.json({ message: 'busy', code: 'busy' }, { status: 429 }),
    () => transcribePcm(pcmBuffer()),
  );

  assert.equal(result.ok, false);
  assert.equal(result.error.kind, 'busy');
});

test('503 — модель не настроена', async () => {
  const { transcribePcm } = await loadClient();

  const result = await withFetch(
    async () => Response.json({ message: 'no model' }, { status: 503 }),
    () => transcribePcm(pcmBuffer()),
  );

  assert.equal(result.error.kind, 'not-configured');
});

test('413 — слишком длинная запись', async () => {
  const { transcribePcm } = await loadClient();

  const result = await withFetch(
    async () => Response.json({ message: 'too large' }, { status: 413 }),
    () => transcribePcm(pcmBuffer()),
  );

  assert.equal(result.error.kind, 'too-large');
});

test('400 и 415 — пустой или неверный звук', async () => {
  const { transcribePcm } = await loadClient();

  for (const status of [400, 415]) {
    const result = await withFetch(
      async () => Response.json({ message: 'bad' }, { status }),
      () => transcribePcm(pcmBuffer()),
    );

    assert.equal(result.error.kind, 'empty-audio');
  }
});

test('502 — ошибка распознавания с текстом сервера', async () => {
  const { transcribePcm } = await loadClient();

  const result = await withFetch(
    async () =>
      Response.json({ message: 'модель упала', code: 'transcription_failed' }, { status: 502 }),
    () => transcribePcm(pcmBuffer()),
  );

  assert.equal(result.error.kind, 'asr');
  assert.equal(result.error.serverMessage, 'модель упала');
});

test('сеть недоступна — ошибка сети, а не «сырое» исключение', async () => {
  const { transcribePcm } = await loadClient();

  const result = await withFetch(
    async () => {
      throw new TypeError('Failed to fetch');
    },
    () => transcribePcm(pcmBuffer()),
  );

  assert.equal(result.ok, false);
  assert.equal(result.error.kind, 'network');
});

test('ответ не JSON — не падаем, а показываем ошибку распознавания', async () => {
  const { transcribePcm } = await loadClient();

  const result = await withFetch(
    async () => new Response('<html>502</html>', { status: 502 }),
    () => transcribePcm(pcmBuffer()),
  );

  assert.equal(result.ok, false);
  assert.equal(result.error.kind, 'asr');
});

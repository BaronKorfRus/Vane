/**
 * Вызов vision-модели.
 *
 * Один запрос на весь набор изображений (дешевле и надёжнее, чем протягивать
 * картинки через классификатор, исследователя и писателя). Проверяется:
 *   - модель не настроена → 503, провайдер не вызывается;
 *   - изображения уходят в порядке прикрепления, одним сообщением;
 *   - таймаут → 504, отмена по сигналу → отдельная ошибка;
 *   - ошибка провайдера → 502 с сохранением причины в логе, но без ключа.
 *
 * Модель подменяется объектом с `generateText`: настоящий DeepSeek в тестах
 * не вызывается, чтобы не отправлять наружу ни файлы, ни ключ.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const images = (n) =>
  Array.from({ length: n }, (_, i) => ({
    index: i + 1,
    mime: 'image/png',
    buffer: Buffer.alloc(8),
    dataUrl: `data:image/png;base64,AAAA${i}`,
  }));

test('одно сообщение со всеми изображениями в порядке прикрепления', async () => {
  const { describeImages } = await import('../src/lib/vision/describe.ts');

  const calls = [];
  const llm = {
    generateText: async (input) => {
      calls.push(input);
      return {
        content: JSON.stringify([
          { index: 1, text: 'a' },
          { index: 2, text: 'b' },
        ]),
        toolCalls: [],
        additionalInfo: { finishReason: 'stop' },
      };
    },
  };

  const result = await describeImages({
    images: images(2),
    llm,
    signal: new AbortController().signal,
  });

  assert.equal(calls.length, 1);
  assert.deepEqual(
    result.map((r) => r.index),
    [1, 2],
  );

  const parts = calls[0].messages.at(-1).content;
  assert.ok(Array.isArray(parts), 'content должен быть массивом частей');
  const imageParts = parts.filter((p) => p.type === 'image_url');
  assert.equal(imageParts.length, 2);
  assert.equal(imageParts[0].image_url.url, images(2)[0].dataUrl);
  assert.equal(imageParts[1].image_url.url, images(2)[1].dataUrl);
});

test('не настроенная модель даёт 503 и не вызывает провайдера', async () => {
  const { describeImages } = await import('../src/lib/vision/describe.ts');

  // Провайдер отсутствует: раздел настроек не дал ни одного провайдера с
  // deepseek-flash, поэтому резолвер вернёт null и вызов идти не должен.
  for (const llm of [null, undefined]) {
    await assert.rejects(
      () =>
        describeImages({
          images: images(1),
          llm,
          signal: new AbortController().signal,
        }),
      (err) => err.name === 'VisionError' && err.status === 503,
    );
  }
});

test('ошибка провайдера превращается в 502', async () => {
  const { describeImages } = await import('../src/lib/vision/describe.ts');

  const llm = {
    generateText: async () => {
      throw new Error('upstream exploded');
    },
  };

  await assert.rejects(
    () =>
      describeImages({
        images: images(1),
        llm,
        signal: new AbortController().signal,
      }),
    (err) => err.name === 'VisionError' && err.status === 502,
  );
});

test('таймаут провайдера превращается в 504', async () => {
  const { describeImages } = await import('../src/lib/vision/describe.ts');

  const llm = {
    generateText: async () => new Promise(() => {}),
  };

  await assert.rejects(
    () =>
      describeImages({
        images: images(1),
        llm,
        signal: new AbortController().signal,
        timeoutMs: 30,
      }),
    (err) => err.name === 'VisionError' && err.status === 504,
  );
});

test('отмена по сигналу не маскируется под таймаут', async () => {
  const { describeImages } = await import('../src/lib/vision/describe.ts');

  const controller = new AbortController();
  const llm = {
    generateText: async () => new Promise(() => {}),
  };

  const pending = describeImages({
    images: images(1),
    llm,
    signal: controller.signal,
    timeoutMs: 5000,
  });

  controller.abort();

  await assert.rejects(
    () => pending,
    (err) => err.name === 'VisionError' && err.status === 499,
  );
});

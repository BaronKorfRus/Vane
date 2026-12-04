/**
 * Подготовка контекста изображений в маршрутах.
 *
 * Проверяется контракт «ошибка до провайдера»: невалидные и слишком большие
 * изображения отклоняются раньше, чем вызывается vision-модель, а не после.
 * Модель подменена, поэтому наружу ничего не уходит.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

/** Минимальный настоящий PNG 1×1 — проходит и подпись, и размеры. */
const TINY_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';

const png = () => `data:image/png;base64,${TINY_PNG}`;

const registry = {
  activeProviders: [
    {
      id: 'deepseek',
      name: 'DeepSeek',
      provider: {
        getModelList: async () => ({
          chat: [{ key: 'deepseek-flash', name: 'Flash' }],
          embedding: [],
        }),
        loadChatModel: async () => ({ kind: 'vision-model' }),
      },
    },
  ],
};

const signal = () => new AbortController().signal;

test('без изображений провайдер не вызывается и контекст пуст', async () => {
  const { prepareVisionContext } = await import('../src/lib/vision/prepare.ts');

  let called = false;

  for (const images of [undefined, null, []]) {
    const context = await prepareVisionContext({
      images,
      registry,
      signal: signal(),
      describe: async () => {
        called = true;
        return [];
      },
    });

    assert.deepEqual(context, []);
  }

  assert.equal(called, false);
});

test('невалидное изображение отклоняется до вызова провайдера', async () => {
  const { prepareVisionContext } = await import('../src/lib/vision/prepare.ts');

  let called = false;

  await assert.rejects(
    () =>
      prepareVisionContext({
        images: ['data:image/gif;base64,R0lGODlhAQABAA=='],
        registry,
        signal: signal(),
        describe: async () => {
          called = true;
          return [];
        },
      }),
    (err) => err.name === 'VisionError' && err.status === 400,
  );

  assert.equal(called, false);
});

test('без vision-модели — 503 и провайдер не вызывается', async () => {
  const { prepareVisionContext } = await import('../src/lib/vision/prepare.ts');

  let called = false;

  const emptyRegistry = { activeProviders: [] };

  await assert.rejects(
    () =>
      prepareVisionContext({
        images: [png()],
        registry: emptyRegistry,
        signal: signal(),
        describe: async () => {
          called = true;
          return [];
        },
      }),
    (err) => err.name === 'VisionError' && err.status === 503,
  );

  assert.equal(called, false);
});

test('отсутствие реестра моделей — 503, а не падение', async () => {
  const { prepareVisionContext } = await import('../src/lib/vision/prepare.ts');

  await assert.rejects(
    () =>
      prepareVisionContext({
        images: [png()],
        registry: null,
        signal: signal(),
      }),
    (err) => err.name === 'VisionError' && err.status === 503,
  );
});

test('расшифровки возвращаются по порядку и нумеруются для интерфейса', async () => {
  const { prepareVisionContext } = await import('../src/lib/vision/prepare.ts');

  let seen;

  const context = await prepareVisionContext({
    images: [png(), png(), png()],
    registry,
    signal: signal(),
    describe: async ({ images }) => {
      seen = images;
      // Модель ответила в обратном порядке.
      return [
        { index: 3, text: 'третий' },
        { index: 1, text: 'первый' },
        { index: 2, text: 'второй' },
      ];
    },
  });

  assert.equal(seen.length, 3);
  assert.deepEqual(seen.map((i) => i.index), [1, 2, 3]);
  assert.deepEqual(context, [
    'Изображение 1:\nпервый',
    'Изображение 2:\nвторой',
    'Изображение 3:\nтретий',
  ]);
});

test('ошибка провайдера пробрасывается как 502 без подмены', async () => {
  const { prepareVisionContext } = await import('../src/lib/vision/prepare.ts');

  await assert.rejects(
    () =>
      prepareVisionContext({
        images: [png()],
        registry,
        signal: signal(),
        describe: async () => {
          const { VisionError } = await import('../src/lib/vision/errors.ts');
          throw new VisionError('provider_error', 'upstream failed');
        },
      }),
    (err) => err.name === 'VisionError' && err.status === 502,
  );
});

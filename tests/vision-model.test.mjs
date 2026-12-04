/**
 * Поиск штатной vision-модели `deepseek-flash`.
 *
 * Спецификация требует автоматически использовать `deepseek-flash` из
 * существующего провайдера DeepSeek, а модель основного чата выбирать
 * независимо. Резолвер ничего не загружает по сети: список моделей у
 * OpenAI-совместимого провайдера берётся из конфигурации.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const fakeProvider = (id, models, onLoad) => ({
  id,
  name: id,
  provider: {
    getModelList: async () => ({ chat: models, embedding: [] }),
    loadChatModel: async (key) => {
      if (onLoad) onLoad(key);
      return { model: key, providerId: id };
    },
  },
});

test('находит deepseek-flash у провайдера, где он настроен', async () => {
  const { resolveVisionModel } = await import('../src/lib/vision/model.ts');

  const loaded = [];
  const registry = {
    activeProviders: [
      fakeProvider('other', [{ key: 'gpt-4o', name: 'GPT-4o' }], (k) =>
        loaded.push(['other', k]),
      ),
      fakeProvider(
        'deepseek',
        [
          { key: 'deepseek-chat', name: 'DeepSeek Chat' },
          { key: 'deepseek-flash', name: 'DeepSeek Flash' },
        ],
        (k) => loaded.push(['deepseek', k]),
      ),
    ],
  };

  const model = await resolveVisionModel(registry);

  assert.equal(model.providerId, 'deepseek');
  assert.equal(model.model, 'deepseek-flash');
  assert.deepEqual(loaded, [['deepseek', 'deepseek-flash']]);
});

test('без настроенной модели возвращает null, а не бросает', async () => {
  const { resolveVisionModel } = await import('../src/lib/vision/model.ts');

  const registry = {
    activeProviders: [fakeProvider('other', [{ key: 'gpt-4o', name: 'GPT-4o' }])],
  };

  assert.equal(await resolveVisionModel(registry), null);
  assert.equal(await resolveVisionModel({ activeProviders: [] }), null);
});

test('провайдер, который не отдал список, не ломает поиск', async () => {
  const { resolveVisionModel } = await import('../src/lib/vision/model.ts');

  const registry = {
    activeProviders: [
      {
        id: 'broken',
        name: 'broken',
        provider: {
          getModelList: async () => {
            throw new Error('network down');
          },
          loadChatModel: async () => {
            throw new Error('must not be called');
          },
        },
      },
      fakeProvider('deepseek', [{ key: 'deepseek-flash', name: 'Flash' }]),
    ],
  };

  const model = await resolveVisionModel(registry);
  assert.equal(model.providerId, 'deepseek');
});

test('модель загружается из провайдера DeepSeek, а не по первому совпадению', async () => {
  const { resolveVisionModel } = await import('../src/lib/vision/model.ts');

  // Оба провайдера знают ключ, но имя DeepSeek должно побеждать: спека
  // фиксирует штатного провайдера DeepSeek.
  const registry = {
    activeProviders: [
      fakeProvider('copy', [{ key: 'deepseek-flash', name: 'Flash copy' }]),
      fakeProvider('deepseek', [{ key: 'deepseek-flash', name: 'Flash' }]),
    ],
  };

  const model = await resolveVisionModel(registry);
  assert.equal(model.providerId, 'deepseek');
});

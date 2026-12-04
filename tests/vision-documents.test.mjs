/**
 * Документ вместе со скриншотом.
 *
 * Спецификация требует сохранить прежнюю загрузку документов: изображения идут
 * своим путём (data-URL в теле), а `.pdf/.docx/.txt` по-прежнему передаются
 * идентификаторами файлов. Проверяется, что одно не вытесняет другое:
 *   - при наличии файлов исследователю доступен инструмент поиска по
 *     документам, и это не зависит от изображений;
 *   - без файлов этого инструмента нет — регрессия «документы пропали» была бы
 *     незаметна, если проверять только положительный случай.
 *
 * Проверка идёт через реестр действий, а не через полный запуск агента:
 * промпт исследователя читает запись загруженных файлов с диска, и такая
 * проверка зависела бы от содержимого data/uploads на машине разработчика.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const toolNames = async (fileIds) => {
  // Импорт регистрации действий: без него реестр пуст.
  await import('../src/lib/agents/search/researcher/actions/index.ts');

  const { default: ActionRegistry } = await import(
    '../src/lib/agents/search/researcher/actions/registry.ts'
  );

  return ActionRegistry.getAvailableActionTools({
    classification: {
      // `ClassifierOutput` — обёртка: решение лежит во вложенном поле, и
      // именно его читает `enabled` у действий.
      classification: {
        skipSearch: false,
        personalSearch: false,
        academicSearch: false,
        discussionSearch: false,
        showWeatherWidget: false,
        showStockWidget: false,
        showCalculationWidget: false,
      },
      standaloneFollowUp: '',
    },
    fileIds,
    mode: 'speed',
    // Те же источники, что у обычного вопроса со скриншотом.
    sources: ['web'],
  }).map((tool) => tool.name);
};

test('с документами доступен поиск по файлам', async () => {
  const names = await toolNames(['file-1', 'file-2']);

  assert.ok(
    names.some((name) => /upload/i.test(name)),
    `нет инструмента по документам: ${names.join(', ')}`,
  );
});

test('без документов поиска по файлам нет', async () => {
  const names = await toolNames([]);

  assert.ok(
    !names.some((name) => /upload/i.test(name)),
    `инструмент по документам предложен без файлов: ${names.join(', ')}`,
  );
});

test('обычный веб-поиск доступен в обоих случаях', async () => {
  // Регрессия текстового чата: изображения не должны отбирать веб-поиск.
  for (const fileIds of [[], ['file-1']]) {
    const names = await toolNames(fileIds);

    assert.ok(
      names.some((name) => /web/i.test(name)),
      `веб-поиск пропал при fileIds=${JSON.stringify(fileIds)}: ${names.join(', ')}`,
    );
  }
});

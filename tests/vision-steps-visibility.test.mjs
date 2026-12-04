/**
 * Видимость расшифровки в блоке исследования.
 *
 * Спецификация: расшифровка выводится как обычный текст, а не как шаг поиска, и
 * видна в том числе после открытия истории. Если положить её в сворачиваемую
 * панель «Research Progress», после перезагрузки пользователь увидит один
 * заголовок и не увидит, что было на скриншоте.
 *
 * Отсюда правило: расшифровка видна всегда, служебные шаги — сворачиваются.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const step = (type, extra = {}) => ({ id: `${type}-1`, type, ...extra });

test('расшифровка попадает в видимую часть, а не в панель', async () => {
  const { splitResearchSteps } = await import(
    '../src/lib/vision/steps-visibility.ts'
  );

  const split = splitResearchSteps([
    step('reasoning', { reasoning: 'подумал' }),
    step('transcript', { text: 'Изображение 1:\nтекст' }),
    step('searching', { searching: ['запрос'] }),
  ]);

  assert.equal(split.transcripts.length, 1);
  assert.equal(split.transcripts[0].text, 'Изображение 1:\nтекст');
  assert.deepEqual(
    split.others.map((s) => s.type),
    ['reasoning', 'searching'],
  );
});

test('пустая расшифровка не занимает место', async () => {
  const { splitResearchSteps } = await import(
    '../src/lib/vision/steps-visibility.ts'
  );

  for (const text of ['', '   ', '\n']) {
    const split = splitResearchSteps([step('transcript', { text })]);

    assert.equal(
      split.transcripts.length,
      0,
      `пустой текст ${JSON.stringify(text)} показан как расшифровка`,
    );
    assert.equal(split.others.length, 1, 'шаг потерян при фильтрации');
  }
});

test('без расшифровок блок остаётся обычной панелью исследования', async () => {
  const { splitResearchSteps } = await import(
    '../src/lib/vision/steps-visibility.ts'
  );

  const split = splitResearchSteps([
    step('reasoning', { reasoning: 'подумал' }),
    step('reading', { reading: [{ content: '', metadata: { url: '' } }] }),
  ]);

  assert.equal(split.transcripts.length, 0);
  assert.equal(split.others.length, 2);
});

test('порядок расшифровок сохраняется', async () => {
  const { splitResearchSteps } = await import(
    '../src/lib/vision/steps-visibility.ts'
  );

  const split = splitResearchSteps([
    step('transcript', { text: 'Изображение 1:\nпервый', id: 't1' }),
    step('reasoning', { reasoning: 'между ними' }),
    step('transcript', { text: 'Изображение 2:\nвторой', id: 't2' }),
  ]);

  assert.deepEqual(
    split.transcripts.map((s) => s.id),
    ['t1', 't2'],
  );
});

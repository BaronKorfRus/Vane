/**
 * Позиции реплик с изображениями в истории запроса.
 *
 * Ошибка здесь стоит дорого в обе стороны: неверная позиция либо не исключит
 * пересказ скриншота из поиска, либо выкинет обычный ответ пользователя.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('история без изображений даёт пустой список', async () => {
  const { imageTurnPositions } = await import('../src/lib/vision/history.ts');

  assert.deepEqual(
    imageTurnPositions([
      { hasResponseText: true, hasImages: false },
      { hasResponseText: true, hasImages: false },
    ]),
    [],
  );
});

test('позиция считается по фактическому числу записей', async () => {
  const { imageTurnPositions } = await import('../src/lib/vision/history.ts');

  // Сообщение 1: вопрос + ответ; сообщение 2: вопрос + ответ с картинкой;
  // сообщение 3: вопрос + ответ.
  assert.deepEqual(
    imageTurnPositions([
      { hasResponseText: true, hasImages: false },
      { hasResponseText: true, hasImages: true },
      { hasResponseText: true, hasImages: false },
    ]),
    [2],
  );
});

test('сообщение без ответа занимает одну запись, а не две', async () => {
  const { imageTurnPositions } = await import('../src/lib/vision/history.ts');

  // Второе сообщение осталось без текста ответа: в истории у него только
  // вопрос, поэтому вопрос третьего сообщения стоит на позиции 3, а не 4.
  assert.deepEqual(
    imageTurnPositions([
      { hasResponseText: true, hasImages: false },
      { hasResponseText: false, hasImages: false },
      { hasResponseText: true, hasImages: true },
    ]),
    [3],
  );
});

test('первое сообщение с картинкой — позиция 0', async () => {
  const { imageTurnPositions } = await import('../src/lib/vision/history.ts');

  assert.deepEqual(
    imageTurnPositions([{ hasResponseText: false, hasImages: true }]),
    [0],
  );
});

test('точка отсечения для повторной генерации считается по записям', async () => {
  const { historyEntriesBefore } = await import(
    '../src/lib/vision/history.ts'
  );

  const shapes = [
    { hasResponseText: true, hasImages: false },
    { hasResponseText: false, hasImages: false },
    { hasResponseText: true, hasImages: true },
  ];

  assert.equal(historyEntriesBefore(shapes, 0), 0);
  assert.equal(historyEntriesBefore(shapes, 1), 2);
  assert.equal(historyEntriesBefore(shapes, 2), 3);
  assert.equal(historyEntriesBefore(shapes, 3), 5);
  // За пределами массива не выходит за границы.
  assert.equal(historyEntriesBefore(shapes, 99), 5);
  assert.equal(historyEntriesBefore(shapes, -1), 0);
});

test('форма сообщения определяется по блокам ответа', async () => {
  const { shapeOfBlocks } = await import('../src/lib/vision/history.ts');

  const text = [{ id: 'a', type: 'text', data: 'ответ' }];
  const transcript = [
    {
      id: 'r',
      type: 'research',
      data: { subSteps: [{ id: 's', type: 'transcript', text: 'текст' }] },
    },
  ];

  assert.deepEqual(shapeOfBlocks(text), {
    hasResponseText: true,
    hasImages: false,
  });

  assert.deepEqual(shapeOfBlocks(transcript), {
    hasResponseText: false,
    hasImages: true,
  });

  // Пустой текст не считается ответом: в историю он не попадёт.
  assert.deepEqual(shapeOfBlocks([{ id: 'b', type: 'text', data: '   ' }]), {
    hasResponseText: false,
    hasImages: false,
  });
});

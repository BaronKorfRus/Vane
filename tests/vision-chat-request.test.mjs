/**
 * Форма запроса к `/api/chat`.
 *
 * Проверяется проводной контракт, а не React: какие поля уходят при
 * изображениях, что остаётся при повторной генерации и что запрос без
 * изображений не меняет форму.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const base = {
  message: 'что тут?',
  messageId: 'm1',
  chatId: 'c1',
  history: [
    ['human', 'прошлый вопрос'],
    ['assistant', 'прошлый ответ'],
    ['human', 'что тут?'],
  ],
  fileIds: [],
  sources: ['web'],
  optimizationMode: 'speed',
  chatModel: { providerId: 'p', key: 'k' },
  embeddingModel: { providerId: 'p', key: 'e' },
  systemInstructions: '',
};

test('без изображений поля images и historyImageContext отсутствуют', async () => {
  const { buildChatRequestBody } = await import(
    '../src/lib/vision/chat-request.ts'
  );

  const body = buildChatRequestBody({
    ...base,
    shapes: [
      { hasResponseText: true, hasImages: false },
      { hasResponseText: false, hasImages: false },
    ],
  });

  assert.equal('images' in body, false);
  assert.equal('historyImageContext' in body, false);
  assert.equal('reuseSavedImageContext' in body, false);
  assert.deepEqual(body.history, base.history);
});

test('с изображениями уходят data-URL и позиции реплик с картинками', async () => {
  const { buildChatRequestBody } = await import(
    '../src/lib/vision/chat-request.ts'
  );

  const body = buildChatRequestBody({
    ...base,
    images: ['data:image/png;base64,AAA'],
    shapes: [
      { hasResponseText: true, hasImages: true },
      { hasResponseText: false, hasImages: false },
    ],
  });

  assert.deepEqual(body.images, ['data:image/png;base64,AAA']);
  assert.deepEqual(body.historyImageContext, [0]);
});

test('повторная генерация отсекает историю по записям, а не по 2×индексу', async () => {
  const { buildChatRequestBody } = await import(
    '../src/lib/vision/chat-request.ts'
  );

  // Второе сообщение без ответа занимает одну запись, поэтому у третьего
  // сообщения перед ним 3 записи истории, а не 4.
  const body = buildChatRequestBody({
    ...base,
    history: [
      ['human', 'первый'],
      ['assistant', 'ответ'],
      ['human', 'второй'],
      ['human', 'третий'],
    ],
    shapes: [
      { hasResponseText: true, hasImages: false },
      { hasResponseText: false, hasImages: false },
      { hasResponseText: true, hasImages: false },
    ],
    rewrite: true,
    rewriteIndex: 2,
  });

  assert.deepEqual(body.history, [
    ['human', 'первый'],
    ['assistant', 'ответ'],
    ['human', 'второй'],
  ]);
  assert.equal(body.reuseSavedImageContext, true);
});

test('при повторной генерации позиции картинок берутся только до сообщения', async () => {
  const { buildChatRequestBody } = await import(
    '../src/lib/vision/chat-request.ts'
  );

  const body = buildChatRequestBody({
    ...base,
    history: [
      ['human', 'картинка'],
      ['assistant', 'пересказ'],
      ['human', 'ещё вопрос'],
    ],
    shapes: [
      { hasResponseText: true, hasImages: true },
      { hasResponseText: false, hasImages: false },
    ],
    rewrite: true,
    rewriteIndex: 1,
  });

  assert.deepEqual(body.historyImageContext, [0]);
  assert.deepEqual(body.history, [
    ['human', 'картинка'],
    ['assistant', 'пересказ'],
  ]);
});

test('перегенерация сама не отправляет изображения заново', async () => {
  const { buildChatRequestBody } = await import(
    '../src/lib/vision/chat-request.ts'
  );

  const body = buildChatRequestBody({
    ...base,
    images: ['data:image/png;base64,AAA'],
    shapes: [{ hasResponseText: true, hasImages: true }],
    rewrite: true,
    rewriteIndex: 0,
  });

  // Клиент мог оставить картинки в поле ввода после ошибки; при
  // перегенерации сервер берёт расшифровку из сохранённого ответа.
  assert.equal('images' in body, false);
});

test('позиции не выходят за границы истории, пока ответ ещё не пришёл', async () => {
  const { buildChatRequestBody } = await import(
    '../src/lib/vision/chat-request.ts'
  );

  // Первое сообщение с картинкой ответа ещё не имеет: в истории только его
  // вопрос, значит позиция 0 в границах. Если бы позиция считалась по форме
  // ответа, сервер отклонил бы запрос как выход за границы.
  const body = buildChatRequestBody({
    ...base,
    history: [['human', 'что на скриншоте?']],
    shapes: [{ hasResponseText: false, hasImages: true }],
  });

  assert.deepEqual(body.historyImageContext, [0]);
});

test('позиция отбрасывается, если истории ещё нет вовсе', async () => {
  const { buildChatRequestBody } = await import(
    '../src/lib/vision/chat-request.ts'
  );

  // Перегенерация без истории: позиций быть не может, а не «0 за границей».
  const body = buildChatRequestBody({
    ...base,
    history: [],
    shapes: [{ hasResponseText: false, hasImages: true }],
    rewrite: true,
    rewriteIndex: 0,
  });

  assert.deepEqual(body.historyImageContext, []);
});

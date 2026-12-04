/**
 * Что клиент показывает при отказе сервера.
 *
 * Ошибки изображений приходят обычным HTTP-статусом до начала потока, и от
 * кода зависит решение пользователя: 400/413 — поправить вложение, 502/504 —
 * повторить, 503 — включить vision. Поэтому разбор ответа вынесен из хука и
 * проверяется отдельно: ответ без тела или не-JSON не должен терять статус.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const describe = async (status, body) => {
  const { describeSendFailure } = await import(
    '../src/lib/vision/send-failure.ts'
  );

  return describeSendFailure(
    new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    }),
  );
};

test('сообщение сервера показывается как есть', async () => {
  const message = await describe(400, {
    message: 'Изображение не принято: нужен PNG или JPEG.',
    code: 'invalid_request',
  });

  assert.equal(message, 'Изображение не принято: нужен PNG или JPEG.');
});

test('ошибка без тела не теряет код статуса и не выглядит успехом', async () => {
  const message = await describe(500, undefined);

  assert.match(message, /Не удалось отправить сообщение \(500\)/);
  assert.match(message, /Черновик сохранён/);
});

test('ответ не-JSON не превращается в исключение', async () => {
  const { describeSendFailure } = await import(
    '../src/lib/vision/send-failure.ts'
  );

  const message = await describeSendFailure(
    new Response('<html>502 Bad Gateway</html>', { status: 502 }),
  );

  assert.match(message, /Не удалось отправить сообщение \(502\)/);
});

test('оборванное чтение тела тоже даёт понятный текст', async () => {
  const { describeSendFailure } = await import(
    '../src/lib/vision/send-failure.ts'
  );

  const broken = new Response(
    new ReadableStream({
      start(controller) {
        controller.error(new Error('connection reset'));
      },
    }),
    { status: 503 },
  );

  const message = await describeSendFailure(broken);

  assert.match(message, /Не удалось отправить сообщение \(503\)/);
});

test('пустой JSON-объект тоже даёт понятный текст', async () => {
  const message = await describe(502, {});

  assert.ok(message.trim().length > 0);
  assert.match(message, /Черновик сохранён/);
});

test('пустое сообщение сервера не показывается пустым тостом', async () => {
  const message = await describe(413, { message: '   ' });

  assert.match(message, /Не удалось отправить сообщение \(413\)/);
});

test('текст для каждого статуса из спецификации содержит статус', async () => {
  // 400 — невалидно, 413 — велико, 502 — провайдер, 503 — не настроено,
  // 504 — таймаут.
  for (const status of [400, 413, 502, 503, 504]) {
    const message = await describe(status, undefined);
    assert.ok(message.includes(String(status)), `${status}: ${message}`);
  }
});

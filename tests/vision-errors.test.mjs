/**
 * HTTP-коды ошибок распознавания.
 *
 * Спецификация закрепляет их за классами сбоев, и по ним клиент решает, что
 * делать: 400/413 — поправить вложение, 502/504 — повторить, 503 — сообщить,
 * что vision не настроен. Проверяется именно соответствие, потому что от
 * него зависит текст и сохранение черновика.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const cases = [
  ['invalid_request', 400],
  ['too_large', 413],
  ['provider_error', 502],
  ['not_configured', 503],
  ['timeout', 504],
  ['aborted', 499],
];

test('каждому классу ошибки соответствует свой HTTP-код', async () => {
  const { VisionError } = await import('../src/lib/vision/errors.ts');

  for (const [code, status] of cases) {
    const err = new VisionError(code, 'внутреннее сообщение');
    assert.equal(err.status, status, `код ${code}`);
  }
});

test('ответ содержит понятный текст и машиночитаемый код', async () => {
  const { VisionError } = await import('../src/lib/vision/errors.ts');
  const { visionErrorResponse } = await import('../src/lib/vision/respond.ts');

  const response = visionErrorResponse(
    new VisionError('not_configured', 'no deepseek-flash provider'),
  );

  assert.equal(response.status, 503);
  assert.equal(response.body.code, 'not_configured');
  assert.ok(response.body.message.length > 0);
  // Внутренняя формулировка провайдера не должна попасть пользователю.
  assert.ok(!response.body.message.includes('deepseek-flash provider'));
});

test('для каждого кода есть текст без латиницы провайдера', async () => {
  const { VisionError, visionErrorMessage } = await import(
    '../src/lib/vision/errors.ts'
  );

  for (const [code] of cases) {
    const message = visionErrorMessage(new VisionError(code, 'x').code);
    assert.ok(typeof message === 'string' && message.length > 0, code);
    assert.ok(!message.includes('deepseek'), `${code} упоминает провайдера`);
  }
});

test('сообщения для повтора говорят, что черновик сохранён', async () => {
  const { visionErrorMessage } = await import('../src/lib/vision/errors.ts');

  // Спека требует: при сбое распознавания текст и вложения остаются, чтобы
  // пользователь мог повторить отправку.
  assert.match(visionErrorMessage('provider_error'), /Черновик сохранён/);
  assert.match(visionErrorMessage('timeout'), /Черновик сохранён/);
});

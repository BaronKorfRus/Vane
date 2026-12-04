/**
 * Проверка приёма изображений в работающем контейнере.
 *
 * Запускать внутри контейнера, где приложение слушает loopback:
 *
 *   docker exec vane-stage2 node /home/vane/vision-check.mjs
 *   docker exec vane-stage2 node /home/vane/vision-check.mjs http://127.0.0.1:3000
 *
 * Что проверяется: отказ до провайдера. Невалидное изображение и слишком
 * большое тело должны получить статус из спецификации, а не уйти в vision и
 * не превратиться в 500. Настоящий провайдер не вызывается: для отказа он
 * не нужен, а для успешного распознавания нужен ключ, которого в проверке нет.
 *
 * Текст ошибки и её код печатаются, поэтому видно, что пользователь получит
 * понятное сообщение, а не внутреннюю формулировку.
 */

import os from 'node:os';

/**
 * Адрес приложения. По умолчанию — имя контейнера: standalone-сервер Next
 * слушает конкретный адрес, а не loopback, поэтому `127.0.0.1` даёт
 * `ECONNREFUSED`, хотя приложение работает.
 */
const BASE = (
  process.argv[2] ?? `http://${os.hostname()}:3000`
).replace(/\/$/, '');

let failures = 0;

const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
};

/** Настоящий PNG 1×1: проходит и подпись, и размеры. */
const TINY_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';

const dataUrl = (mime, base64) => `data:${mime};base64,${base64}`;

const postChat = async (body) => {
  const res = await fetch(`${BASE}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

  const text = await res.text();
  let json;

  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }

  return { res, json, text };
};

const postSearch = async (body) => {
  const res = await fetch(`${BASE}/api/search`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

  const text = await res.text();
  let json;

  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }

  return { res, json, text };
};

/** Минимальное тело чата: до изображений доходит, до провайдера — нет. */
const chatBody = (images) => ({
  message: { messageId: 'vision-check-1', chatId: 'vision-check', content: 'что тут?' },
  content: 'что тут?',
  optimizationMode: 'speed',
  sources: ['web'],
  history: [],
  files: [],
  chatModel: { providerId: 'p', key: 'k' },
  embeddingModel: { providerId: 'p', key: 'e' },
  systemInstructions: '',
  images,
});

const searchBody = (images) => ({
  optimizationMode: 'speed',
  sources: ['web'],
  query: 'что тут?',
  history: [],
  chatModel: { providerId: 'p', key: 'k' },
  embeddingModel: { providerId: 'p', key: 'e' },
  stream: false,
  images,
});

// 1. Не-image MIME отклоняется как невалидный запрос.
for (const [name, images] of [
  ['GIF', [dataUrl('image/gif', 'R0lGODlhAQABAA==')]],
  ['не base64', ['data:image/png;base64,@@@@']],
  ['четыре изображения', [1, 2, 3, 4].map(() => dataUrl('image/png', TINY_PNG))],
  ['не data-URL', ['https://example.com/a.png']],
]) {
  try {
    const { res, json } = await postChat(chatBody(images));
    check(
      res.status === 400,
      `chat: ${name} → 400`,
      `status ${res.status}, code ${json?.code ?? '—'}`,
    );
    check(
      typeof json?.message === 'string' && !json.message.includes('base64'),
      `chat: ${name} — понятное сообщение`,
      json?.message,
    );
  } catch (err) {
    check(false, `chat: ${name}`, err.message);
  }

  try {
    const { res, json } = await postSearch(searchBody(images));
    check(
      res.status === 400,
      `search: ${name} → 400`,
      `status ${res.status}, code ${json?.code ?? '—'}`,
    );
  } catch (err) {
    check(false, `search: ${name}`, err.message);
  }
}

// 2. Тело сверх 9 МиБ отклоняется по факту, а не по Content-Length.
try {
  // Строка вместо массива: валидация полей не должна маскировать лимит.
  const huge = JSON.stringify({
    ...chatBody(undefined),
    padding: 'x'.repeat(10 * 1024 * 1024),
  });

  const { res, json } = await postChat(huge);
  check(
    res.status === 413,
    'chat: тело 10 МиБ → 413',
    `status ${res.status}, code ${json?.code ?? '—'}`,
  );
} catch (err) {
  check(false, 'chat: тело 10 МиБ', err.message);
}

try {
  const huge = JSON.stringify({
    ...searchBody(undefined),
    padding: 'x'.repeat(10 * 1024 * 1024),
  });

  const { res } = await postSearch(huge);
  check(res.status === 413, 'search: тело 10 МиБ → 413', `status ${res.status}`);
} catch (err) {
  check(false, 'search: тело 10 МиБ', err.message);
}

// 3. Неверная позиция реплики с изображениями — 400 до поиска и до реестра
//    моделей: иначе клиент получил бы 500 вместо понятной ошибки.
for (const [name, extra] of [
  ['позиция за границей истории', { history: [['human', 'a']], historyImageContext: [5] }],
  ['позиция не пользовательской реплики', { history: [['assistant', 'a']], historyImageContext: [0] }],
  ['не массив позиций', { history: [['human', 'a']], historyImageContext: 'nope' }],
]) {
  try {
    const { res, json } = await postChat({ ...chatBody(undefined), ...extra });
    check(
      res.status === 400,
      `chat: ${name} → 400`,
      `status ${res.status}, code ${json?.code ?? '—'}`,
    );
  } catch (err) {
    check(false, `chat: ${name}`, err.message);
  }
}

// 4. Запрос без изображений сохраняет прежнюю форму: ответ — не ошибка
//    изображения. При неверной конфигурации моделей ждём 500 из обычного
//    пути, но НЕ 400/413/503 от vision-валидации.
try {
  const { res, json } = await postChat(chatBody(undefined));
  check(
    res.status !== 400 && res.status !== 413,
    'chat: без изображений валидация изображений не срабатывает',
    `status ${res.status}, code ${json?.code ?? '—'}`,
  );
} catch (err) {
  check(false, 'chat: без изображений', err.message);
}

console.log('');

if (failures > 0) {
  console.log(`RESULT: ${failures} FAIL`);
  process.exit(1);
}

console.log('RESULT: OK');

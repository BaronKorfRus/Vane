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
import http from 'node:http';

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
//
//    Два случая: обычная строка (fetch сам ставит Content-Length, и размер
//    виден сразу) и поток без Content-Length — там размер выясняется только
//    при чтении. Второй случай важен: клиент вправе не сообщать длину, и
//    проверка не должна на это полагаться.
const hugeBody = (body) =>
  JSON.stringify({ ...body, padding: 'x'.repeat(10 * 1024 * 1024) });

/**
 * Отправка потоком: Content-Length не выставляется, размер неизвестен.
 *
 * Обещание завершается один раз — и по концу ответа, и по обрыву соединения:
 * сервер вправе ответить 413 и закрыть сокет, не дочитав тело, а нормально
 * закрытый ответ может так и не прислать `end`. Проверке нужен только статус,
 * тело — как получится.
 */
const postWithoutLength = (path, text) =>
  new Promise((resolve, reject) => {
    const url = new URL(`${BASE}${path}`);
    let settled = false;
    let status = 0;
    const chunks = [];

    const finish = () => {
      if (settled) return;
      settled = true;

      if (!status) {
        reject(new Error('connection closed before a response'));
        return;
      }

      let json = null;
      try {
        json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        json = null;
      }

      resolve({ status, json });
    };

    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method: 'POST',
        // Новое соединение на каждый запрос: сервер обрывает сокет, не
        // дочитав слишком большое тело, и общий пул отдал бы мёртвый сокет
        // следующей проверке — она упала бы «до ответа» без всякой причины.
        agent: false,
        headers: {
          'content-type': 'application/json',
          // Только chunked: без длины сервер узнаёт размер при чтении. Если
          // объявить длину, ранняя проверка пройдёт по заголовку, и тест
          // перестанет проверять то, что должен.
          'transfer-encoding': 'chunked',
        },
      },
      (res) => {
        status = res.statusCode ?? 0;

        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', finish);
        res.on('close', finish);
        res.on('aborted', finish);
        res.on('error', finish);
      },
    );

    // Обрыв при записи тела после полученного ответа — ожидаемое поведение:
    // сервер отказал, не дочитав. Статус уже есть, отдаём его.
    req.on('error', (err) => {
      if (status) {
        finish();
        return;
      }

      if (err.code === 'EPIPE' || err.code === 'ECONNRESET') {
        finish();
        return;
      }

      if (settled) return;
      settled = true;
      reject(err);
    });

    req.end(Buffer.from(text, 'utf8'));
  });

try {
  const { res, json } = await postChat(hugeBody(chatBody(undefined)));
  check(
    res.status === 413,
    'chat: тело 10 МиБ → 413',
    `status ${res.status}, code ${json?.code ?? '—'}`,
  );
} catch (err) {
  check(false, 'chat: тело 10 МиБ', err.message);
}

try {
  const { res } = await postSearch(hugeBody(searchBody(undefined)));
  check(res.status === 413, 'search: тело 10 МиБ → 413', `status ${res.status}`);
} catch (err) {
  check(false, 'search: тело 10 МиБ', err.message);
}

try {
  const { status, json } = await postWithoutLength(
    '/api/chat',
    hugeBody(chatBody(undefined)),
  );
  check(
    status === 413,
    'chat: тело 10 МиБ без Content-Length → 413',
    `status ${status}, code ${json?.code ?? '—'}`,
  );
} catch (err) {
  check(false, 'chat: тело 10 МиБ без Content-Length', err.message);
}

try {
  const { status } = await postWithoutLength(
    '/api/search',
    hugeBody(searchBody(undefined)),
  );
  check(
    status === 413,
    'search: тело 10 МиБ без Content-Length → 413',
    `status ${status}`,
  );
} catch (err) {
  check(false, 'search: тело 10 МиБ без Content-Length', err.message);
}

// 2б. Изображение больше 2 МиБ после декодирования. Заявлять размер в base64
//     бессмысленно: base64 длиннее исходника, поэтому проверяется именно
//     декодированный размер.
{
  // Валидный PNG 1×1, дополненный безвредным хвостом до 2 МиБ + 64 КиБ. Хвост
  // после IEND не мешает чтению размеров (IHDR идёт первым), но делает файл
  // большим — так отказ приходит именно по размеру.
  const tiny = Buffer.from(TINY_PNG, 'base64');
  const tooBig = 2 * 1024 * 1024 + 64 * 1024;
  const padded = Buffer.concat([tiny, Buffer.alloc(tooBig - tiny.length, 0)]);

  for (const [path, build] of [
    ['/api/chat', chatBody],
    ['/api/search', searchBody],
  ]) {
    try {
      const { res, json } = await (
        path === '/api/chat' ? postChat : postSearch
      )(
        build([
          dataUrl('image/png', padded.toString('base64')),
        ]),
      );
      check(
        res.status === 413,
        `${path.slice(5)}: изображение 2 МиБ после декодирования → 413`,
        `status ${res.status}, code ${json?.code ?? '—'}`,
      );
    } catch (err) {
      check(false, `${path.slice(5)}: большое изображение`, err.message);
    }
  }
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

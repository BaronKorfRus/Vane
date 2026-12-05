/**
 * Проверка щели этапа 5: старые чаты и сообщения за пределами 1000/5000.
 *
 *   docker exec <container> node /home/vane/history-large-check.mjs --seed
 *   docker restart <container>
 *   docker exec <container> node /home/vane/history-large-check.mjs --verify
 *
 * Сид: один старый целевой чат (самый ранний по createdAt и по id сообщений)
 * с точным кодом в хвосте длинного ответа и смысловой темой, затем 1004 более
 * новых чата по пять коротких сообщений — всего больше 5000 сообщений.
 * Проверяется, что потоковый текстовый поиск находит хвост, смысловой поиск
 * возвращает старый чат с заголовком, а индекс проиндексировал старые строки.
 * Только синтетические данные.
 */

import Database from 'better-sqlite3';
import os from 'node:os';

const BASE = (
  process.argv.find((arg) => arg.startsWith('http')) ??
  `http://${os.hostname()}:3000`
).replace(/\/$/, '');

const DB_PATH = process.env.VANE_DB ?? '/home/vane/data/db.sqlite';
const flag = (name) => process.argv.includes(name);

const TARGET_ID = 's6-old';
const FILLERS = 1004;
const MESSAGES_PER_FILLER = 5;
const TAIL_CODE = '9.9.9-legacy-tail';

let failures = 0;

const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
};

const openDb = () =>
  new Database(DB_PATH, { timeout: 10000, readonly: false });

const seed = () => {
  const db = openDb();

  try {
    const exists = db
      .prepare('SELECT 1 FROM chats WHERE id = ?')
      .get(TARGET_ID);

    if (exists) {
      console.log('Large synthetic set already present.');
      return;
    }

    const insertChat = db.prepare(
      'INSERT INTO chats (id, title, createdAt, sources, files) VALUES (?, ?, ?, ?, ?)',
    );
    const insertMessage = db.prepare(
      'INSERT INTO messages (messageId, chatId, backendId, query, createdAt, responseBlocks, status) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );

    const longAnswer = `${'Повторяющийся текст старого ответа. '.repeat(
      900,
    )}Точный код ${TAIL_CODE}.`;

    const tx = db.transaction(() => {
      // Старый чат — первым, чтобы его id сообщений были самыми ранними.
      insertChat.run(
        TARGET_ID,
        'Старый вопрос про микрофон в Safari',
        '2020-01-01T00:00:00.000Z',
        '[]',
        '[]',
      );
      insertMessage.run(
        's6-old-m1',
        TARGET_ID,
        'history-check',
        'Старый вопрос про доступ к микрофону в Safari',
        '2020-01-01T00:00:01.000Z',
        JSON.stringify([
          {
            id: 's6-old-m1-text',
            type: 'text',
            data: longAnswer,
          },
        ]),
        'completed',
      );
      insertMessage.run(
        's6-old-m2',
        TARGET_ID,
        'history-check',
        'Как разрешить микрофон в старом Safari',
        '2020-01-01T00:00:02.000Z',
        JSON.stringify([
          {
            id: 's6-old-m2-text',
            type: 'text',
            data: 'Откройте настройки сайта и разрешите доступ к микрофону.',
          },
        ]),
        'completed',
      );

      for (let i = 0; i < FILLERS; i++) {
        const id = `s6-fill-${i}`;
        const createdAt = `2021-01-01T00:${String(i % 60).padStart(
          2,
          '0',
        )}:00.000Z`;

        insertChat.run(id, `Новая тема ${i}`, createdAt, '[]', '[]');

        for (let m = 0; m < MESSAGES_PER_FILLER; m++) {
          insertMessage.run(
            `${id}-m${m}`,
            id,
            'history-check',
            `Вопрос ${i} ${m}`,
            createdAt,
            JSON.stringify([
              {
                id: `${id}-m${m}-text`,
                type: 'text',
                data: `Короткий ответ ${i} ${m}.`,
              },
            ]),
            'completed',
          );
        }
      }
    });

    tx();
    console.log(
      `Seeded ${FILLERS + 1} chats and ${FILLERS * MESSAGES_PER_FILLER + 2} messages.`,
    );
  } finally {
    db.close();
  }
};

const getJson = async (path) => {
  const res = await fetch(`${BASE}${path}`, { cache: 'no-store' });
  return { status: res.status, json: await res.json().catch(() => null) };
};

const postJson = async (path, body) => {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
};

const waitReady = async (timeoutMs = 1200000) => {
  const start = Date.now();
  let status = null;

  while (Date.now() - start < timeoutMs) {
    const res = await getJson('/api/chats/search');
    status = res.json?.index ?? null;

    if (status?.state === 'ready' || status?.state === 'unavailable') {
      return status;
    }

    await new Promise((resolve) => setTimeout(resolve, 3000));
  }

  return status;
};

const verify = async () => {
  console.log(`Large history check against ${BASE}`);

  const status = await waitReady();

  check(
    status?.state === 'ready',
    'индекс старой истории готов',
    JSON.stringify(status),
  );

  if (status?.state !== 'ready') {
    console.log(`${failures} CHECK(S) FAILED`);
    process.exitCode = 1;
    return;
  }

  // Точный код в хвосте длинного ответа старого чата.
  const exact = await postJson('/api/chats/search', { query: TAIL_CODE });
  check(
    exact.status === 200 && exact.json?.results?.[0]?.chatId === TARGET_ID,
    'точный код из хвоста старого ответа найден',
    `${exact.json?.results?.[0]?.title ?? '—'}`,
  );

  // Смысловой запрос: старый чат за пределами 1000 строк, заголовок из JOIN.
  const semantic = await postJson('/api/chats/search', {
    query: 'доступ к микрофону в Safari на старом устройстве',
  });
  const top = semantic.json?.results?.[0];
  check(
    top?.chatId === TARGET_ID,
    'старый чат найден по смыслу',
    `${top?.match ?? '—'}: ${top?.title ?? '—'}`,
  );
  check(
    typeof top?.title === 'string' && top.title.length > 0,
    'у старого чата есть заголовок',
    top?.title ?? '—',
  );

  const db = openDb();
  try {
    const vectors = db
      .prepare('SELECT count(*) AS n FROM chat_embeddings WHERE chatId = ?')
      .get(TARGET_ID).n;
    check(vectors > 0, 'старые строки попали в индекс', String(vectors));

    const duplicates = db
      .prepare(
        'SELECT chatId, messageId, kind, chunk, model, count(*) AS n FROM chat_embeddings GROUP BY chatId, messageId, kind, chunk, model HAVING n > 1',
      )
      .all();
    check(duplicates.length === 0, 'нет дублей векторов', String(duplicates.length));

    const total = db
      .prepare('SELECT count(*) AS n FROM chat_embeddings')
      .get().n;
    console.log(`VECTORS ${total}`);
  } finally {
    db.close();
  }

  const chat = await getJson(`/api/chats/${TARGET_ID}`);
  check(chat.status === 200, 'старый чат открывается штатным маршрутом', String(chat.status));

  // Удаление нового чата не трогает старый и убирает его векторы.
  const remove = await fetch(`${BASE}/api/chats/s6-fill-500`, {
    method: 'DELETE',
  });
  check(remove.status === 200, 'удаление нового чата — 200', String(remove.status));

  const db2 = openDb();
  try {
    const removedVectors = db2
      .prepare('SELECT count(*) AS n FROM chat_embeddings WHERE chatId = ?')
      .get('s6-fill-500').n;
    check(removedVectors === 0, 'векторы удалённого чата убраны', String(removedVectors));

    const targetStill = db2
      .prepare('SELECT count(*) AS n FROM chat_embeddings WHERE chatId = ?')
      .get(TARGET_ID).n;
    check(targetStill > 0, 'старый чат не задет удалением', String(targetStill));
  } finally {
    db2.close();
  }

  console.log('');
  console.log(failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`);
  process.exitCode = failures === 0 ? 0 : 1;
};

const run = async () => {
  if (flag('--seed')) {
    seed();
    return;
  }

  await verify();
};

run().catch((err) => {
  console.error('CHECK ERROR', err);
  process.exitCode = 1;
});

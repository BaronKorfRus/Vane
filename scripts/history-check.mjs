/**
 * Проверка недавних чатов и гибридного поиска в работающем контейнере.
 *
 *   docker exec <container> node /home/vane/history-check.mjs --seed
 *   docker restart <container>
 *   docker exec <container> node /home/vane/history-check.mjs --verify
 *   docker exec <container> node /home/vane/history-check.mjs --delete
 *
 * В базе только синтетические вопросы: реальная история не нужна и не
 * журналируется. Сид создаёт восемь чатов; проверка ждёт готовности индекса,
 * затем сверяет порядок, точные совпадения, регистр, перефразирование,
 * отсутствие совпадений и удаление.
 */

import Database from 'better-sqlite3';
import os from 'node:os';

const BASE = (
  process.argv.find((arg) => arg.startsWith('http')) ??
  `http://${os.hostname()}:3000`
).replace(/\/$/, '');

const DB_PATH = process.env.VANE_DB ?? '/home/vane/data/db.sqlite';

const flag = (name) => process.argv.includes(name);

let failures = 0;

const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
};

const openDb = () =>
  new Database(DB_PATH, { timeout: 5000, readonly: false });

const CHATS = [
  {
    id: 's5-mic',
    title: 'Почему на телефоне не получается записать голос',
    createdAt: '2026-01-01T08:00:00.000Z',
    messages: [
      {
        id: 's5-mic-1',
        query: 'Почему на телефоне не получается записать голос',
        createdAt: '2026-01-10T08:00:00.000Z',
        answer:
          'Safari не даёт доступ к микрофону, пока вы не разрешите его в настройках сайта. После разрешения запись звука работает.',
      },
      {
        id: 's5-mic-2',
        query: 'А если микрофон всё равно молчит?',
        createdAt: '2026-01-05T08:00:00.000Z',
        answer:
          'Проверьте, не выключен ли микрофон в системных настройках и не занят ли он другим приложением.',
      },
    ],
  },
  {
    id: 's5-castle',
    title: 'Замок на холме',
    createdAt: '2026-01-01T09:00:00.000Z',
    messages: [
      {
        id: 's5-castle-1',
        query: 'Расскажи про замок на холме',
        createdAt: '2026-01-09T08:00:00.000Z',
        answer:
          'На холме стоит старый каменный замок с башнями и высокими стенами. Внутри сохранился двор и колодец.',
      },
    ],
  },
  {
    id: 's5-release',
    title: 'Что нового в версии 2.6.1',
    createdAt: '2026-01-01T10:00:00.000Z',
    messages: [
      {
        id: 's5-release-1',
        query: 'Что нового в версии 2.6.1',
        createdAt: '2026-01-08T08:00:00.000Z',
        answer:
          'Версия 2.6.1 вышла 3 марта 2026 года: ускорен поиск и исправлены ошибки интерфейса.',
      },
    ],
  },
  {
    id: 's5-docker',
    title: 'Как собрать контейнер',
    createdAt: '2026-01-01T11:00:00.000Z',
    messages: [
      {
        id: 's5-docker-1',
        query: 'Как собрать контейнер',
        createdAt: '2026-01-07T08:00:00.000Z',
        answer:
          'Соберите образ командой docker build, затем запустите контейнер через docker run.',
      },
    ],
  },
  {
    id: 's5-weather',
    title: 'Какая погода в Москве',
    createdAt: '2026-01-01T12:00:00.000Z',
    messages: [
      {
        id: 's5-weather-1',
        query: 'Какая погода в Москве',
        createdAt: '2026-01-06T08:00:00.000Z',
        answer: 'Завтра в Москве облачно, небольшой ветер и плюс пять градусов.',
      },
    ],
  },
  {
    id: 's5-travel',
    title: 'Куда поехать летом',
    createdAt: '2026-01-01T13:00:00.000Z',
    messages: [
      {
        id: 's5-travel-1',
        query: 'Куда поехать летом',
        createdAt: '2026-01-05T08:00:00.000Z',
        answer: 'Летом можно поехать на Байкал или в Карелию, там прохладно и красиво.',
      },
    ],
  },
  {
    id: 's5-mail',
    title: 'Как настроить почту',
    createdAt: '2026-01-01T14:00:00.000Z',
    messages: [
      {
        id: 's5-mail-1',
        query: 'Как настроить почту',
        createdAt: '2026-01-04T08:00:00.000Z',
        answer: 'Укажите сервер imap, порт 993 и включите защищённое соединение.',
      },
    ],
  },
  {
    id: 's5-keyboard',
    title: 'Не работает клавиша Enter',
    createdAt: '2026-01-01T15:00:00.000Z',
    messages: [
      {
        id: 's5-keyboard-1',
        query: 'Не работает клавиша Enter',
        createdAt: '2026-01-03T08:00:00.000Z',
        answer: 'Проверьте раскладку, драйвер клавиатуры и не залипла ли клавиша.',
      },
    ],
  },
];

const seed = () => {
  const db = openDb();

  try {
    const exists = db
      .prepare('SELECT 1 FROM chats WHERE id = ?')
      .get('s5-mic');

    if (exists) {
      console.log('Synthetic chats already present; nothing to seed.');
      return;
    }

    const insertChat = db.prepare(
      'INSERT INTO chats (id, title, createdAt, sources, files) VALUES (?, ?, ?, ?, ?)',
    );
    const insertMessage = db.prepare(
      'INSERT INTO messages (messageId, chatId, backendId, query, createdAt, responseBlocks, status) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );

    const tx = db.transaction(() => {
      for (const chat of CHATS) {
        insertChat.run(chat.id, chat.title, chat.createdAt, '[]', '[]');

        for (const message of chat.messages) {
          insertMessage.run(
            message.id,
            chat.id,
            'history-check',
            message.query,
            message.createdAt,
            JSON.stringify([
              { id: `${message.id}-text`, type: 'text', data: message.answer },
            ]),
            'completed',
          );
        }
      }
    });

    tx();
    console.log(`Seeded ${CHATS.length} synthetic chats.`);
  } finally {
    db.close();
  }
};

const getJson = async (path) => {
  const res = await fetch(`${BASE}${path}`, { cache: 'no-store' });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
};

const postJson = async (path, body) => {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
};

const waitReady = async (timeoutMs = 300000) => {
  const start = Date.now();
  let status = null;

  while (Date.now() - start < timeoutMs) {
    const res = await getJson('/api/chats/search');
    status = res.json?.index ?? null;

    if (status?.state === 'ready') return status;
    if (status?.state === 'unavailable') return status;

    await new Promise((resolve) => setTimeout(resolve, 2000));
  }

  return status;
};

const verify = async () => {
  console.log(`History check against ${BASE} (${DB_PATH})`);

  const status = await waitReady();

  check(
    status?.state === 'ready',
    'индекс готов',
    JSON.stringify(status),
  );

  if (status?.state !== 'ready') {
    console.log(`${failures} CHECK(S) FAILED`);
    process.exitCode = 1;
    return;
  }

  // --- Прежний список и лимит --------------------------------------------

  const all = await getJson('/api/chats');
  check(
    all.status === 200 && Array.isArray(all.json?.chats),
    'полный список без параметров сохраняет { chats }',
    `${all.status}`,
  );
  check(
    (all.json?.chats ?? []).length >= CHATS.length,
    'синтетические чаты сохранены',
    String((all.json?.chats ?? []).length),
  );

  const recent = await getJson('/api/chats?limit=3');
  const recentIds = (recent.json?.chats ?? []).map((chat) => chat.id);

  check(
    recentIds.length === 3,
    'лимит недавних чатов соблюдается',
    recentIds.join(', '),
  );
  {
    const db = openDb();
    let expected;
    try {
      expected = db
        .prepare(
          `SELECT c.id FROM chats c
           LEFT JOIN (SELECT chatId, max(createdAt) AS lastAt FROM messages GROUP BY chatId) m
             ON m.chatId = c.id
           ORDER BY coalesce(m.lastAt, c.createdAt) DESC
           LIMIT 3`,
        )
        .all()
        .map((row) => row.id);
    } finally {
      db.close();
    }

    check(
      recentIds.join(',') === expected.join(','),
      'порядок по времени последнего запроса',
      `${recentIds.join(', ')} (ожидалось ${expected.join(', ')})`,
    );
  }

  // Уточнение в старом чате поднимает его наверх.
  {
    const db = openDb();
    try {
      const exists = db
        .prepare('SELECT 1 FROM messages WHERE messageId = ?')
        .get('s5-keyboard-2');

      if (!exists) {
        db.prepare(
          'INSERT INTO messages (messageId, chatId, backendId, query, createdAt, responseBlocks, status) VALUES (?, ?, ?, ?, ?, ?, ?)',
        ).run(
          's5-keyboard-2',
          's5-keyboard',
          'history-check',
          'Ещё одно уточнение',
          '2026-01-11T08:00:00.000Z',
          JSON.stringify([{ id: 's5-keyboard-2-text', type: 'text', data: 'Ответ.' }]),
          'completed',
        );
      }
    } finally {
      db.close();
    }
  }

  const afterContinue = await getJson('/api/chats?limit=3');
  check(
    (afterContinue.json?.chats ?? [])[0]?.id === 's5-keyboard',
    'продолжение старого чата поднимает его',
    (afterContinue.json?.chats ?? []).map((chat) => chat.id).join(', '),
  );

  // --- Поиск --------------------------------------------------------------

  const exact = await postJson('/api/chats/search', { query: '2.6.1' });
  check(
    exact.status === 200 && exact.json?.results?.[0]?.chatId === 's5-release',
    'точная версия находит чат',
    `${exact.status}: ${exact.json?.results?.[0]?.title ?? '—'}`,
  );
  check(
    exact.json?.results?.[0]?.match === 'exact',
    'точное совпадение помечено',
    exact.json?.results?.[0]?.match ?? '—',
  );

  const cyrillicCase = await postJson('/api/chats/search', {
    query: 'ПОЧЕМУ НЕ РАБОТАЕТ МИКРОФОН',
  });
  check(
    cyrillicCase.json?.results?.[0]?.chatId === 's5-mic',
    'регистр кириллицы не важен',
    cyrillicCase.json?.results?.[0]?.title ?? '—',
  );

  const latinCase = await postJson('/api/chats/search', { query: 'SAFARI' });
  check(
    latinCase.json?.results?.[0]?.chatId === 's5-mic',
    'регистр латиницы не важен',
    latinCase.json?.results?.[0]?.title ?? '—',
  );

  const paraphrase = await postJson('/api/chats/search', {
    query: 'почему с телефона не получается надиктовать',
  });
  check(
    paraphrase.json?.results?.[0]?.chatId === 's5-mic',
    'перефразирование находит чат по смыслу',
    `${paraphrase.json?.results?.[0]?.match ?? '—'}: ${
      paraphrase.json?.results?.[0]?.title ?? '—'
    }`,
  );

  const duplicates = await postJson('/api/chats/search', {
    query: 'микрофон',
  });
  const micResults = (duplicates.json?.results ?? []).filter(
    (result) => result.chatId === 's5-mic',
  );
  check(
    micResults.length === 1,
    'на чат один результат с лучшим фрагментом',
    String(micResults.length),
  );

  const none = await postJson('/api/chats/search', {
    query: 'рецепт борща со свёклой',
  });
  check(
    none.status === 200 && (none.json?.results ?? []).length === 0,
    'нерелевантный запрос не даёт выдачи',
    `${(none.json?.results ?? []).length} результатов`,
  );

  // --- Целостность индекса ----------------------------------------------

  const db = openDb();
  try {
    const duplicates = db
      .prepare(
        'SELECT chatId, messageId, kind, chunk, model, count(*) AS n FROM chat_embeddings GROUP BY chatId, messageId, kind, chunk, model HAVING n > 1',
      )
      .all();
    check(
      duplicates.length === 0,
      'нет дублирующихся векторов',
      String(duplicates.length),
    );

    const total = db
      .prepare('SELECT count(*) AS n FROM chat_embeddings')
      .get().n;
    console.log(`VECTORS ${total}`);

    const orphan = db
      .prepare(
        'SELECT count(*) AS n FROM chat_embeddings e LEFT JOIN chats c ON c.id = e.chatId WHERE c.id IS NULL',
      )
      .get().n;
    check(orphan === 0, 'нет векторов без чата', String(orphan));
  } finally {
    db.close();
  }

  console.log('');
  console.log(failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`);
  process.exitCode = failures === 0 ? 0 : 1;
};

const deleteCheck = async () => {
  console.log(`Delete check against ${BASE}`);

  const response = await fetch(`${BASE}/api/chats/s5-keyboard`, {
    method: 'DELETE',
  });
  check(response.status === 200, 'удаление чата — 200', String(response.status));

  const search = await postJson('/api/chats/search', { query: 'клавиша' });
  const found = (search.json?.results ?? []).some(
    (result) => result.chatId === 's5-keyboard',
  );
  check(!found, 'удалённый чат не находится', found ? 'найден' : 'нет');

  const db = openDb();
  try {
    const vectors = db
      .prepare('SELECT count(*) AS n FROM chat_embeddings WHERE chatId = ?')
      .get('s5-keyboard').n;
    check(vectors === 0, 'векторы удалённого чата убраны', String(vectors));

    const messages = db
      .prepare('SELECT count(*) AS n FROM messages WHERE chatId = ?')
      .get('s5-keyboard').n;
    check(messages === 0, 'сообщения удалённого чата убраны', String(messages));
  } finally {
    db.close();
  }

  const all = await getJson('/api/chats');
  check(
    !(all.json?.chats ?? []).some((chat) => chat.id === 's5-keyboard'),
    'удалённый чат отсутствует в списке',
  );

  console.log('');
  console.log(failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`);
  process.exitCode = failures === 0 ? 0 : 1;
};

const run = async () => {
  if (flag('--seed')) {
    seed();
    return;
  }

  if (flag('--delete')) {
    await deleteCheck();
    return;
  }

  await verify();
};

run().catch((err) => {
  console.error('CHECK ERROR', err);
  process.exitCode = 1;
});

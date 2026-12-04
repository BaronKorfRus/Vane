/**
 * Функциональная проверка импорта с iPhone внутри контейнера.
 *
 * Ходит в собранный маршрут /api/intake и проверяет поведение, которое
 * нельзя проверить юнит-тестами: одноразовую отдачу, повторное открытие,
 * лимиты и отказ на неподдерживаемый формат.
 *
 *   docker exec vane node /home/vane/intake-check.mjs
 *   docker exec vane node /home/vane/intake-check.mjs http://127.0.0.1:3000
 *
 * Контейнер обращается к себе по loopback, поэтому проверка доступа
 * считает запрос локальным (как и диагностика чтения страниц).
 */

const BASE = (process.argv[2] ?? 'http://127.0.0.1:3000').replace(/\/$/, '');

let failures = 0;

const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
};

/** Минимальный PNG 4x3: сигнатура, IHDR, IEND не нужен для проверки заголовка. */
const png = () => {
  const buf = Buffer.alloc(64);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'latin1');
  buf.writeUInt32BE(4, 16);
  buf.writeUInt32BE(3, 20);
  buf[24] = 8; // bit depth
  buf[25] = 6; // color type RGBA
  return buf;
};

/** Минимальный M4A: ftyp + M4A-бренд. */
const m4a = () => {
  const buf = Buffer.alloc(64);
  buf.writeUInt32BE(24, 0);
  buf.write('ftyp', 4, 'latin1');
  buf.write('M4A ', 8, 'latin1');
  return buf;
};

const multipart = (parts) => {
  const boundary = '----vane-check-' + Math.random().toString(16).slice(2);
  const chunks = [];

  for (const part of parts) {
    chunks.push(Buffer.from(`--${boundary}\r\n`));
    chunks.push(
      Buffer.from(
        `Content-Disposition: form-data; name="files"; filename="${part.name}"\r\n` +
          `Content-Type: ${part.type}\r\n\r\n`,
      ),
    );
    chunks.push(part.data);
    chunks.push(Buffer.from('\r\n'));
  }

  chunks.push(Buffer.from(`--${boundary}--\r\n`));

  return {
    body: Buffer.concat(chunks),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
};

const post = async (body, contentType) => {
  const res = await fetch(`${BASE}/api/intake`, {
    method: 'POST',
    headers: { 'content-type': contentType },
    body,
  });
  const json = await res.json().catch(() => ({}));
  return { res, json };
};

// 1. Импорт одной картинки: черновик создаётся, но поиск не начинается.
let token;
let manifest;
try {
  const { body, contentType } = multipart([
    { name: 'shot.png', type: 'image/png', data: png() },
  ]);
  const { res, json } = await post(body, contentType);

  check(res.status === 200, 'POST image → 200', `status ${res.status}`);
  check(typeof json.token === 'string' && json.token.length >= 32, 'token issued');
  check(
    JSON.stringify(json).includes('shot.png') === false,
    'response has no original filename',
  );
  check(
    !('search' in json) && !('chat' in json),
    'no search/chat started by import',
  );

  token = json.token;
} catch (err) {
  check(false, 'POST image', err.message);
}

// 2. Черновик читается ровно один раз.
try {
  const res = await fetch(`${BASE}/api/intake/${token}`);
  const json = await res.json();
  manifest = json;
  check(res.status === 200, 'GET draft → 200', `status ${res.status}`);
  check(json.items?.length === 1, 'manifest has one item');
  check(
    json.items[0].width === 4 && json.items[0].height === 3,
    'image dimensions preserved',
  );

  const again = await fetch(`${BASE}/api/intake/${token}`);
  check(again.status === 404, 'second GET of same draft → 404', `status ${again.status}`);
} catch (err) {
  check(false, 'GET draft', err.message);
}

// 3. Файл отдаётся один раз, повторно — 404.
try {
  const url = manifest.items[0].url;
  const first = await fetch(`${BASE}${url}`);
  const bytes = Buffer.from(await first.arrayBuffer());

  check(first.status === 200, 'attachment fetched once', `status ${first.status}`);
  check(
    first.headers.get('cache-control')?.includes('no-store') === true,
    'attachment is no-store',
  );
  check(bytes.length === 64, 'attachment bytes intact', `${bytes.length} bytes`);
  check(
    bytes.subarray(0, 4).toString('hex') === '89504e47',
    'attachment is the PNG we sent',
  );

  const second = await fetch(`${BASE}${url}`);
  check(second.status === 404, 'same attachment link → 404', `status ${second.status}`);
} catch (err) {
  check(false, 'attachment single delivery', err.message);
}

// 4. Аудио принимается и сохраняется для этапа диктовки.
try {
  const { body, contentType } = multipart([
    { name: 'note.m4a', type: 'audio/mp4', data: m4a() },
  ]);
  const { res, json } = await post(body, contentType);

  check(res.status === 200, 'POST M4A → 200', `status ${res.status}`);
  check(json.items?.[0]?.kind === 'audio/mp4', 'audio kind recorded');

  const draft = await fetch(`${BASE}/api/intake/${json.token}`);
  check(draft.status === 200, 'audio draft readable');

  const file = await fetch(`${BASE}${(await draft.json()).items[0].url}`);
  check(file.status === 200, 'audio attachment fetched');
} catch (err) {
  check(false, 'audio import', err.message);
}

// 5. Смешивать картинки и аудио нельзя.
try {
  const { body, contentType } = multipart([
    { name: 'shot.png', type: 'image/png', data: png() },
    { name: 'note.m4a', type: 'audio/mp4', data: m4a() },
  ]);
  const { res } = await post(body, contentType);
  check(res.status === 400, 'image + audio rejected', `status ${res.status}`);
} catch (err) {
  check(false, 'mixed import', err.message);
}

// 6. Чужие форматы отклоняются с понятным кодом.
try {
  const { body, contentType } = multipart([
    { name: 'doc.pdf', type: 'application/pdf', data: Buffer.from('%PDF-1.7') },
  ]);
  const { res } = await post(body, contentType);
  check(res.status === 415, 'PDF rejected with 415', `status ${res.status}`);
} catch (err) {
  check(false, 'unsupported type', err.message);
}

// 7. Лимит тела: 12 МиБ отклоняются.
try {
  const big = Buffer.alloc(12 * 1024 * 1024, 0x61);
  const { res } = await post(big, 'application/octet-stream');
  check(res.status === 413, 'oversized body → 413', `status ${res.status}`);
} catch (err) {
  // Обрыв соединения тоже корректный отказ.
  check(true, 'oversized body rejected (connection closed)', err.message);
}

// 8. Больше трёх картинок нельзя.
try {
  const parts = Array.from({ length: 4 }, (_, i) => ({
    name: `shot-${i}.png`,
    type: 'image/png',
    data: png(),
  }));
  const { body, contentType } = multipart(parts);
  const { res } = await post(body, contentType);
  check(res.status === 413, 'four images rejected', `status ${res.status}`);
} catch (err) {
  check(false, 'four images', err.message);
}

console.log('');
console.log(failures === 0 ? 'RESULT: OK' : `RESULT: FAIL (${failures})`);
process.exit(failures === 0 ? 0 : 1);

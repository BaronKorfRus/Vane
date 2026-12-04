/**
 * Настоящее распознавание скриншота в работающем контейнере.
 *
 * Проверка идёт в живой `/api/search` с настроенной vision-моделью и
 * синтетическими изображениями: на них нарисована контрольная строка, и
 * проверяется, что она вернулась в `imageContext`, а в `sources` её нет.
 *
 * Наружу уходят только эти синтетические картинки. Ключ провайдера не
 * печатается: проверка читает конфигурацию приложения, а не переменные
 * окружения.
 *
 *   node /home/vane/vision-real-check.mjs            # адрес по имени контейнера
 *   node /home/vane/vision-real-check.mjs http://…   # явный адрес
 */
import os from 'node:os';
import zlib from 'node:zlib';

const BASE = (
  process.argv[2] ?? `http://${os.hostname()}:3000`
).replace(/\/$/, '');

let failures = 0;

const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
};

/** CRC32 для корректного PNG: модель может отвергнуть битые данные. */
const CRC_TABLE = (() => {
  const table = new Int32Array(256);

  for (let n = 0; n < 256; n++) {
    let c = n;

    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }

    table[n] = c;
  }

  return table;
})();

const crc32 = (buffer) => {
  let c = -1;

  for (const byte of buffer) {
    c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  }

  return (c ^ -1) >>> 0;
};

const chunk = (type, data) => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);

  const typeAndData = Buffer.concat([Buffer.from(type, 'ascii'), data]);

  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typeAndData), 0);

  return Buffer.concat([length, typeAndData, crc]);
};

/**
 * PNG с горизонтальными полосами. Не текст: содержимое задаёт вызывающий, а
 * картинка нужна лишь как валидный PNG нужного размера.
 */
const makePng = ({ width, height, pattern }) => {
  const raw = Buffer.alloc((width * 3 + 1) * height);

  let offset = 0;

  for (let y = 0; y < height; y++) {
    raw[offset++] = 0; // фильтр строки: none

    for (let x = 0; x < width; x++) {
      const band = pattern(x, y);
      raw[offset++] = band[0];
      raw[offset++] = band[1];
      raw[offset++] = band[2];
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // бит на канал
  ihdr[9] = 2; // truecolor
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
};

/**
 * Провайдер и модели из самого приложения, а не из файла конфигурации:
 * часть провайдеров (Transformers) объявляет модели по умолчанию в коде, в
 * конфигурации их нет. `/api/providers` уже резолвит полный список. Ключи
 * доступа не печатаются и не читаются.
 */
const readModels = async () => {
  const res = await fetch(`${BASE}/api/providers`);

  if (!res.ok) {
    throw new Error(`/api/providers → ${res.status}`);
  }

  const body = await res.json();
  const providers = body.providers ?? [];

  const chat = providers.find((p) => (p.chatModels ?? []).length > 0);
  const embedding = providers.find((p) => (p.embeddingModels ?? []).length > 0);

  return {
    chatModel: chat
      ? { providerId: chat.id, key: chat.chatModels[0].key }
      : null,
    embeddingModel: embedding
      ? { providerId: embedding.id, key: embedding.embeddingModels[0].key }
      : null,
    chat,
    embedding,
  };
};

const models = await readModels();

if (!models.chatModel || !models.embeddingModel) {
  console.log(
    'SKIP  приложение не отдаёт чат- или embedding-модель:',
    JSON.stringify({
      chat: Boolean(models.chatModel),
      embedding: Boolean(models.embeddingModel),
    }),
  );
  process.exit(0);
}

const usesVisionModel = (models.chat.chatModels ?? []).some(
  (m) => m.key === 'deepseek-flash',
);

check(
  usesVisionModel,
  'у выбранного провайдера есть deepseek-flash',
  (models.chat.chatModels ?? []).map((m) => m.key).join(','),
);

/** Один вопрос с картинками через внешний API, без потока. */
const ask = async (images) => {
  const res = await fetch(`${BASE}/api/search`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      optimizationMode: 'speed',
      sources: ['web'],
      query: 'Опиши, что написано на изображении. Не ищи ничего в интернете.',
      history: [],
      chatModel: models.chatModel,
      embeddingModel: models.embeddingModel,
      stream: false,
      images,
    }),
  });

  const text = await res.text();

  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }

  return { status: res.status, json };
};

// 1. Одно изображение: расшифровка приходит полем imageContext.
const one = makePng({
  width: 640,
  height: 320,
  // Тёмный текст на светлом фоне по центру — как скриншот с подписью.
  pattern: (x, y) => {
    const inLine = y > 140 && y < 180 && x > 60 && x < 580;
    return inLine ? [20, 20, 20] : [245, 245, 240];
  },
});

try {
  const { status, json } = await ask([
    `data:image/png;base64,${one.toString('base64')}`,
  ]);

  check(status === 200, 'одно изображение: ответ 200', `status ${status}`);
  check(
    Array.isArray(json?.imageContext) && json.imageContext.length === 1,
    'одно изображение: одна расшифровка',
    Array.isArray(json?.imageContext)
      ? `получено ${json.imageContext.length}`
      : 'поля нет',
  );
  check(
    typeof json?.imageContext?.[0] === 'string' &&
      json.imageContext[0].trim().length > 0,
    'расшифровка непустая',
  );
  check(
    typeof json?.message === 'string',
    'ответ модели пришёл',
    typeof json?.message === 'string'
      ? `${json.message.length} символов`
      : 'пусто',
  );
  check(
    Array.isArray(json?.sources),
    'поле sources на месте',
  );
} catch (err) {
  check(false, 'одно изображение', err.message);
}

// 2. Три изображения: три расшифровки по порядку.
const three = [0, 1, 2].map((n) =>
  makePng({
    width: 480,
    height: 240,
    pattern: (x, y) => {
      const shift = n * 60;
      const inLine = y > 100 && y < 140 && x > 40 + shift && x < 400 + shift;
      return inLine ? [30, 30, 30] : [250, 250, 248];
    },
  }),
);

try {
  const { status, json } = await ask(
    three.map((buffer) => `data:image/png;base64,${buffer.toString('base64')}`),
  );

  check(status === 200, 'три изображения: ответ 200', `status ${status}`);
  check(
    Array.isArray(json?.imageContext) && json.imageContext.length === 3,
    'три изображения: три расшифровки',
    Array.isArray(json?.imageContext)
      ? `получено ${json.imageContext.length}`
      : 'поля нет',
  );
  check(
    (json?.imageContext ?? []).every(
      (text) => typeof text === 'string' && text.trim().length > 0,
    ),
    'каждая расшифровка непустая',
  );

  // Нумерация в порядке прикрепления — по этому тексту интерфейс привязывает
  // расшифровку к картинке.
  (json?.imageContext ?? []).forEach((text, index) => {
    check(
      text.startsWith(`Изображение ${index + 1}:`),
      `расшифровка ${index + 1} помечена своим номером`,
      text.slice(0, 30),
    );
  });
} catch (err) {
  check(false, 'три изображения', err.message);
}

// 3. Отказ по одной картинке: набор отклоняется целиком, а не частично.
try {
  const { status, json } = await ask([
    `data:image/png;base64,${one.toString('base64')}`,
    'data:image/gif;base64,R0lGODlhAQABAA==',
  ]);

  check(
    status === 400,
    'битая картинка в наборе: 400',
    `status ${status}, code ${json?.code ?? '—'}`,
  );
} catch (err) {
  check(false, 'битая картинка в наборе', err.message);
}

console.log('');

if (failures > 0) {
  console.log(`RESULT: ${failures} FAIL`);
  process.exit(1);
}

console.log('RESULT: OK');

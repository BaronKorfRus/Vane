/**
 * Настоящий сквозной путь `/api/chat` со скриншотом.
 *
 * Этот маршрут нельзя импортировать в проверках на хосте: он тянет нативный
 * SQLite. Поэтому успешный путь с изображением проверяется только здесь.
 *
 * Отправляется один синтетический PNG, на котором нет настоящего текста.
 * Проверяется, что:
 *   - запрос принимается (200, поток событий);
 *   - в потоке есть отдельный шаг с расшифровкой (`transcript`);
 *   - расшифровка непустая и помечена номером изображения;
 *   - текст ответа модели пришёл отдельно.
 *
 * Ключ провайдера не печатается: модели берутся из `/api/providers`.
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

/** PNG с полосами: валидный файл, но без настоящего текста внутри. */
const makePng = ({ width, height }) => {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  let offset = 0;

  for (let y = 0; y < height; y++) {
    raw[offset++] = 0;

    for (let x = 0; x < width; x++) {
      const dark = y % 40 < 20;
      raw[offset++] = dark ? 30 : 245;
      raw[offset++] = dark ? 30 : 245;
      raw[offset++] = dark ? 30 : 240;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
};

const readModels = async () => {
  const res = await fetch(`${BASE}/api/providers`);

  if (!res.ok) throw new Error(`/api/providers → ${res.status}`);

  const body = await res.json();
  const providers = body.providers ?? [];

  const chat = providers.find((p) => (p.chatModels ?? []).length > 0);
  const embedding = providers.find((p) => (p.embeddingModels ?? []).length > 0);

  if (!chat || !embedding) return null;

  return {
    chatModel: { providerId: chat.id, key: chat.chatModels[0].key },
    embeddingModel: { providerId: embedding.id, key: embedding.embeddingModels[0].key },
  };
};

const models = await readModels();

if (!models) {
  console.log('SKIP  приложение не отдаёт чат- или embedding-модель');
  process.exit(0);
}

const image = makePng({ width: 480, height: 240 });
const chatId = `vision-chat-${Date.now()}`;

const res = await fetch(`${BASE}/api/chat`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    message: { messageId: `${chatId}-m1`, chatId, content: 'Что на скриншоте?' },
    content: 'Что на скриншоте?',
    optimizationMode: 'speed',
    sources: ['web'],
    history: [],
    files: [],
    chatModel: models.chatModel,
    embeddingModel: models.embeddingModel,
    systemInstructions: '',
    images: [`data:image/png;base64,${image.toString('base64')}`],
  }),
});

check(res.status === 200, 'chat со скриншотом: 200', `status ${res.status}`);

const text = await res.text();

// Поток — по одному JSON на строку (не SSE с `data:`), см. маршрут.
const transcriptTexts = [];
const blockTypes = [];

for (const line of text.split('\n')) {
  const trimmed = line.trim();

  if (!trimmed) continue;

  let payload;
  try {
    payload = JSON.parse(trimmed);
  } catch {
    continue;
  }

  if (payload?.type !== 'block') continue;

  const block = payload.block;
  blockTypes.push(block?.type);

  if (block?.type !== 'research') continue;

  for (const step of block?.data?.subSteps ?? []) {
    if (step.type === 'transcript' && typeof step.text === 'string') {
      transcriptTexts.push(step.text);
    }
  }
}

check(
  transcriptTexts.length === 1,
  'chat: в потоке один шаг с расшифровкой',
  `найдено ${transcriptTexts.length}; блоки: ${blockTypes.join(',') || 'нет'}`,
);

const transcript = transcriptTexts[0] ?? '';

check(transcript.trim().length > 0, 'chat: расшифровка непустая');
check(
  transcript.startsWith('Изображение 1:'),
  'chat: расшифровка помечена номером изображения',
  transcript.slice(0, 40),
);

// Ответ модели пришёл отдельным текстовым блоком, а не внутри расшифровки.
check(
  blockTypes.includes('text'),
  'chat: текст ответа модели в потоке',
  blockTypes.join(','),
);

// Расшифровка должна пережить перезагрузку истории: читаем чат обратно через
// тот же API, которым пользуется интерфейс при открытии.
const reloaded = await fetch(`${BASE}/api/chats/${chatId}`);
check(reloaded.status === 200, 'чат читается после отправки', `status ${reloaded.status}`);

const chatBody = await reloaded.text();
let reloadedTranscript = '';

try {
  const parsed = JSON.parse(chatBody);
  const messages = parsed.messages ?? parsed.chat?.messages ?? [];

  for (const message of messages) {
    // Сохранённые шаги лежат в `responseBlocks` (см. /api/chats/{id}).
    const blocks = message.responseBlocks ?? message.blocks ?? [];

    for (const block of blocks) {
      if (block?.type !== 'research') continue;

      for (const step of block?.data?.subSteps ?? []) {
        if (step.type === 'transcript' && typeof step.text === 'string') {
          reloadedTranscript += step.text;
        }
      }
    }
  }
} catch {
  reloadedTranscript = '';
}

check(
  reloadedTranscript.trim().length > 0,
  'расшифровка сохранена в истории чата',
  reloadedTranscript ? `${reloadedTranscript.length} символов` : 'не найдена',
);
check(
  reloadedTranscript.startsWith('Изображение 1:'),
  'расшифровка в истории помечена номером изображения',
  reloadedTranscript.slice(0, 40),
);

console.log('');

if (failures > 0) {
  console.log(`RESULT: ${failures} FAIL`);
  process.exit(1);
}

console.log('RESULT: OK');

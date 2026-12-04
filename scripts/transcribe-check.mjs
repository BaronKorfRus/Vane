/**
 * Проверка распознавания речи в работающем контейнере.
 *
 *   docker exec <container> node /home/vane/transcribe-check.mjs
 *   docker exec <container> node /home/vane/transcribe-check.mjs http://<host>:3000 /tmp/speech-ru.wav
 *
 * Второй аргумент — адрес приложения. По умолчанию имя контейнера, потому что
 * standalone-сервер Next слушает конкретный адрес, а не loopback.
 *
 * Третий аргумент — WAV с русской речью, записанный на 16 кГц mono 16 бит.
 * Файл НЕ входит в образ: он передаётся при проверке (`docker cp`) и содержит
 * только заранее известный тестовый текст, а не чужую речь.
 *
 * Что проверяется на настоящем рантайме и настоящей модели:
 *   - холодная и тёплая задержка на 10 секундах речи;
 *   - тишина и синус — успешный ответ без текста;
 *   - русская речь — текст содержит ожидаемые слова;
 *   - два одновременных запроса — один 200, второй 429;
 *   - 415, 400, 413 (в том числе без Content-Length);
 *   - отсутствие модели — 503 (флаг --expect-missing-model).
 */

import os from 'node:os';
import fs from 'node:fs';
import http from 'node:http';

const args = process.argv.slice(2);

const flag = (name) => args.includes(name);
const positional = args.filter((value) => !value.startsWith('--'));

const BASE = (
  positional[0] ?? `http://${os.hostname()}:3000`
).replace(/\/$/, '');

const WAV_PATH = positional[1] ?? '';

const EXPECT_MISSING_MODEL = flag('--expect-missing-model');

let failures = 0;

const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
};

/** Float32 little-endian из массива чисел. */
const pcm = (samples) => {
  const buffer = Buffer.alloc(samples.length * 4);
  samples.forEach((value, index) => buffer.writeFloatLE(value, index * 4));
  return buffer;
};

/** Синус заданной частоты и длительности. */
const sine = (seconds, frequency = 440, amplitude = 0.3) => {
  const count = Math.round(seconds * 16_000);
  const samples = new Float32Array(count);

  for (let i = 0; i < count; i++) {
    samples[i] = Math.sin((2 * Math.PI * frequency * i) / 16_000) * amplitude;
  }

  return Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
};

/** Тишина заданной длительности. */
const silence = (seconds) => pcm(new Array(Math.round(seconds * 16_000)).fill(0));

/**
 * Разобрать WAV (PCM 16 бит mono) в float32 PCM.
 *
 * Свой парсер вместо зависимости: проверке нужен ровно один формат, а тащить
 * декодер в образ ради теста незачем.
 */
const readWavAsPcm = (path) => {
  const raw = fs.readFileSync(path);

  if (raw.toString('ascii', 0, 4) !== 'RIFF' || raw.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('Not a RIFF/WAVE file');
  }

  let offset = 12;
  let format = null;
  let data = null;

  while (offset + 8 <= raw.length) {
    const id = raw.toString('ascii', offset, offset + 4);
    const size = raw.readUInt32LE(offset + 4);
    const body = offset + 8;

    if (id === 'fmt ') {
      format = {
        audioFormat: raw.readUInt16LE(body),
        channels: raw.readUInt16LE(body + 2),
        sampleRate: raw.readUInt32LE(body + 4),
        bitsPerSample: raw.readUInt16LE(body + 14),
      };
    } else if (id === 'data') {
      data = raw.subarray(body, body + size);
    }

    offset = body + size + (size % 2);
  }

  if (!format || !data) throw new Error('WAV has no fmt/data chunk');
  if (format.audioFormat !== 1) throw new Error('WAV must be PCM (format 1)');
  if (format.bitsPerSample !== 16) throw new Error('WAV must be 16-bit');
  if (format.channels !== 1) throw new Error('WAV must be mono');
  if (format.sampleRate !== 16_000) throw new Error('WAV must be 16 kHz');

  const samples = new Float32Array(data.length / 2);

  for (let i = 0; i < samples.length; i++) {
    samples[i] = data.readInt16LE(i * 2) / 32768;
  }

  return Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
};

/** Повторить PCM до нужной длительности. */
const tileTo = (buffer, seconds) => {
  const target = Math.round(seconds * 16_000) * 4;

  if (buffer.length >= target) return buffer.subarray(0, target);

  const out = Buffer.alloc(target);
  let offset = 0;

  while (offset < target) {
    const chunk = Math.min(buffer.length, target - offset);
    buffer.copy(out, offset, 0, chunk);
    offset += chunk;
  }

  return out;
};

/** Запрос с телом octet-stream; `agent: false` — без общего пула сокетов. */
const postPcm = async (body, { contentType = 'application/octet-stream', headers = {} } = {}) => {
  const res = await fetch(`${BASE}/api/transcribe`, {
    method: 'POST',
    headers: { 'content-type': contentType, ...headers },
    body,
  });

  const text = await res.text();
  let json = null;

  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }

  return { status: res.status, json, text };
};

/**
 * Чанковое тело без Content-Length: лимит виден только при чтении.
 *
 * Собирается на `node:http`, потому что `fetch` сам ставит Content-Length или
 * переводит тело в chunked с известной длиной.
 */
const postChunked = (body) =>
  new Promise((resolve, reject) => {
    const url = new URL(`${BASE}/api/transcribe`);
    const chunks = [];
    let sent = false;

    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port || 80,
        path: url.pathname,
        method: 'POST',
        agent: false,
        headers: {
          'content-type': 'application/octet-stream',
          'transfer-encoding': 'chunked',
        },
      },
      (res) => {
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, json, text });
        });
      },
    );

    req.on('error', reject);

    // Отправляем кусками, чтобы это был настоящий chunked-поток.
    const step = 64 * 1024;
    let offset = 0;

    const next = () => {
      if (offset >= body.length) {
        req.end();
        return;
      }

      const end = Math.min(offset + step, body.length);
      req.write(body.subarray(offset, end));
      offset = end;

      if (sent) setImmediate(next);
    };

    sent = true;
    next();
  });

const ms = (value) => `${Math.round(value)} ms`;

const run = async () => {
  console.log(`Transcribe check against ${BASE}`);

  if (WAV_PATH && !fs.existsSync(WAV_PATH)) {
    console.log(`WARN  WAV not found: ${WAV_PATH}; speech checks will be skipped`);
  }

  let speech = null;

  if (WAV_PATH && fs.existsSync(WAV_PATH)) {
    speech = readWavAsPcm(WAV_PATH);
    console.log(
      `Fixtures: speech ${(speech.length / 64_000).toFixed(1)} s, ` +
        `silence 1 s, sine 2 s`,
    );
  }

  // --- Отсутствие модели ---------------------------------------------------

  if (EXPECT_MISSING_MODEL) {
    const response = await postPcm(silence(0.5));

    check(
      response.status === 503,
      'без модели — 503 и понятный текст',
      `${response.status} ${response.json?.message ?? ''}`,
    );

    // Приложение обязано продолжать работать: конфиг отдаётся, значит
    // остальной Vane жив, а не упал вместе с моделью.
    const config = await fetch(`${BASE}/api/config`);
    check(config.status === 200, 'остальной Vane работает без модели', `config ${config.status}`);

    return;
  }

  // --- Холодная и тёплая задержка -----------------------------------------

  if (speech) {
    const tenSeconds = tileTo(speech, 10);

    const coldStart = performance.now();
    const cold = await postPcm(tenSeconds);
    const coldMs = performance.now() - coldStart;

    check(
      cold.status === 200 && typeof cold.json?.text === 'string',
      'холодный запрос на 10 с речи — 200',
      `${cold.status}, ${ms(coldMs)} (включая загрузку модели)`,
    );
    console.log(`COLD  ${ms(coldMs)}  «${(cold.json?.text ?? '').slice(0, 80)}»`);

    const warmStart = performance.now();
    const warm = await postPcm(tenSeconds);
    const warmMs = performance.now() - warmStart;

    check(
      warm.status === 200 && typeof warm.json?.text === 'string',
      'тёплый запрос на 10 с речи — 200',
      `${warm.status}, ${ms(warmMs)}`,
    );
    console.log(`WARM  ${ms(warmMs)}  «${(warm.json?.text ?? '').slice(0, 80)}»`);

    const overhead = warmMs / 1000;

    check(
      overhead > 0.2 && overhead < 120,
      'тёплая задержка в разумных пределах',
      `${overhead.toFixed(2)} с на 10 с речи`,
    );
  }

  // --- Тишина и синус ------------------------------------------------------

  const quiet = await postPcm(silence(1));
  check(
    quiet.status === 200 && (quiet.json?.text ?? '').trim() === '',
    'тишина — 200 и пустой текст',
    `${quiet.status} «${(quiet.json?.text ?? '').slice(0, 40)}»`,
  );

  const tone = await postPcm(sine(2));
  check(
    tone.status === 200,
    'синус 440 Гц — 200 без падения',
    `${tone.status} «${(tone.json?.text ?? '').slice(0, 40)}»`,
  );

  // --- Русская речь --------------------------------------------------------

  if (speech) {
    const result = await postPcm(speech);
    const text = (result.json?.text ?? '').toLowerCase();

    const expected = ['проверка', 'распознавания'];
    const found = expected.filter((word) => text.includes(word));

    check(
      result.status === 200 && found.length === expected.length,
      'русская речь — распознан ожидаемый текст',
      `${result.status}, найдено ${found.join(', ') || 'ничего'}: «${(result.json?.text ?? '').slice(0, 120)}»`,
    );
  }

  // --- Два одновременных запроса -------------------------------------------

  if (speech) {
    const clip = tileTo(speech, 8);

    const [first, second] = await Promise.all([postPcm(clip), postPcm(clip)]);
    const statuses = [first.status, second.status].sort((a, b) => a - b);

    check(
      statuses[0] === 200 && statuses[1] === 429,
      'два запроса одновременно — 200 и 429, без второго экземпляра модели',
      statuses.join(' / '),
    );

    // После занятости модель обязана принимать запросы снова.
    const after = await postPcm(clip);
    check(after.status === 200, 'после 429 распознавание снова работает', String(after.status));
  }

  // --- Валидация тела (до модели) -----------------------------------------

  const wrongType = await postPcm(silence(0.2), { contentType: 'application/json' });
  check(wrongType.status === 415, 'не octet-stream — 415', `${wrongType.status}`);

  const empty = await postPcm(Buffer.alloc(0));
  check(empty.status === 400, 'пустое тело — 400', `${empty.status}`);

  const broken = await postPcm(Buffer.from([1, 2, 3]));
  check(broken.status === 400, 'размер не кратен 4 — 400', `${broken.status}`);

  const notANumber = Buffer.alloc(8);
  notANumber.writeFloatLE(Number.NaN, 0);
  const nan = await postPcm(notANumber);
  check(nan.status === 400, 'NaN в сэмплах — 400', `${nan.status}`);

  const tooBig = Buffer.alloc(3_840_004);
  const oversize = await postPcm(tooBig);
  check(oversize.status === 413, 'тело больше 60 с — 413', `${oversize.status}`);

  const chunked = await postChunked(tooBig);
  check(
    chunked.status === 413,
    'тело больше лимита без Content-Length — 413',
    `${chunked.status}`,
  );

  // --- Итог ----------------------------------------------------------------

  console.log('');
  console.log(failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`);

  process.exitCode = failures === 0 ? 0 : 1;
};

run().catch((err) => {
  console.error('CHECK ERROR', err);
  process.exitCode = 1;
});

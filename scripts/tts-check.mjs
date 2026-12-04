/**
 * Проверка локальной озвучки в работающем контейнере.
 *
 *   docker exec <container> node /home/vane/tts-check.mjs
 *   docker exec <container> node /home/vane/tts-check.mjs http://127.0.0.1:3000
 *
 * Проверяется на настоящем рантайме и настоящих весах:
 *   - WAV: RIFF/WAVE, PCM 16 бит, 48 кГц, mono, непустой;
 *   - холодный и прогретый синтез одного короткого абзаца;
 *   - лимиты тела, абзаца, типа и перегрузка очереди;
 *   - разметка ударений: «замок» на двери и на холме, «ё», числа;
 *   - обратное распознавание синтезированной фразы через /api/transcribe.
 *
 * Тексты синтетические: никаких рабочих ответов и данных пользователя.
 */

import { execFile } from 'node:child_process';
import os from 'node:os';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const BASE = (process.argv[2] ?? `http://${os.hostname()}:3000`).replace(
  /\/$/,
  '',
);

const PYTHON = process.env.TTS_PYTHON ?? '/opt/tts-venv/bin/python';
const WORKER = process.env.TTS_WORKER_SCRIPT ?? '/opt/tts/worker.py';

let failures = 0;

const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
};

const post = async (body, { contentType = 'application/json' } = {}) => {
  const res = await fetch(`${BASE}/api/tts`, {
    method: 'POST',
    headers: { 'content-type': contentType },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

  const buffer = Buffer.from(await res.arrayBuffer());

  return { status: res.status, headers: res.headers, buffer };
};

/** Разобрать WAV: RIFF/WAVE, fmt и data. */
const parseWav = (buffer) => {
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('not a RIFF/WAVE file');
  }

  let offset = 12;
  let format = null;
  let data = null;

  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const body = offset + 8;

    if (id === 'fmt ') {
      format = {
        audioFormat: buffer.readUInt16LE(body),
        channels: buffer.readUInt16LE(body + 2),
        sampleRate: buffer.readUInt32LE(body + 4),
        bitsPerSample: buffer.readUInt16LE(body + 14),
      };
    } else if (id === 'data') {
      data = buffer.subarray(body, body + size);
    }

    offset = body + size + (size % 2);
  }

  if (!format || !data) throw new Error('WAV has no fmt/data');
  return { format, data };
};

/** WAV 48 кГц PCM16 → PCM float32 16 кГц для /api/transcribe. */
const toPcm16k = ({ data }) => {
  const samples = data.length / 2;
  const out = new Float32Array(Math.floor((samples * 16_000) / 48_000));

  for (let i = 0; i < out.length; i++) {
    const at = Math.min(samples - 1, Math.floor((i * 48_000) / 16_000));
    out[i] = data.readInt16LE(at * 2) / 32768;
  }

  const buffer = Buffer.alloc(out.length * 4);
  out.forEach((value, index) => buffer.writeFloatLE(value, index * 4));
  return buffer;
};

/** Один вызов служебного режима worker.py и разбор JSON. */
const workerJson = async (...args) => {
  const { stdout } = await execFileAsync(PYTHON, [WORKER, ...args], {
    maxBuffer: 4 * 1024 * 1024,
    env: process.env,
  });

  return JSON.parse(stdout.trim().split('\n').pop());
};

const phrase = 'Проверка синтеза речи проходит успешно.';

const run = async () => {
  console.log(`TTS check against ${BASE}`);

  // --- Валидация запроса до синтеза ---------------------------------------

  const wrongType = await post('{}', { contentType: 'text/plain' });
  check(wrongType.status === 415, 'не JSON — 415', String(wrongType.status));

  const empty = await post({ text: '   ' });
  check(empty.status === 400, 'пустой текст — 400', String(empty.status));

  const longParagraph = await post({ text: 'слово '.repeat(120) });
  check(longParagraph.status === 413, 'абзац длиннее лимита — 413', String(longParagraph.status));

  const bigBody = await post(JSON.stringify({ text: 'x'.repeat(20 * 1024) }));
  check(bigBody.status === 413, 'тело больше лимита — 413', String(bigBody.status));

  const broken = await post('{"text": ');
  check(broken.status === 400, 'битый JSON — 400', String(broken.status));

  // --- Холодный и прогретый синтез ---------------------------------------

  const coldStart = performance.now();
  const cold = await post({ text: phrase });
  const coldMs = performance.now() - coldStart;

  check(cold.status === 200, 'холодный синтез — 200', `${cold.status}, ${Math.round(coldMs)} ms`);
  check(
    (cold.headers.get('content-type') ?? '').includes('audio/wav'),
    'ответ — audio/wav',
    cold.headers.get('content-type') ?? '',
  );
  check(
    (cold.headers.get('cache-control') ?? '') === 'no-store',
    'аудио не кешируется',
    cold.headers.get('cache-control') ?? '',
  );

  let wav = null;
  try {
    wav = parseWav(cold.buffer);
  } catch (err) {
    check(false, 'WAV разбирается', err.message);
  }

  if (wav) {
    check(wav.format.audioFormat === 1, 'WAV PCM', String(wav.format.audioFormat));
    check(wav.format.channels === 1, 'WAV mono', String(wav.format.channels));
    check(wav.format.sampleRate === 48_000, 'WAV 48 кГц', String(wav.format.sampleRate));
    check(wav.format.bitsPerSample === 16, 'WAV 16 бит', String(wav.format.bitsPerSample));
    check(
      wav.data.length > 48_000,
      'WAV непустой',
      `${(wav.data.length / 2 / 48_000).toFixed(2)} с`,
    );
  }

  console.log(`COLD ${Math.round(coldMs)} ms (включая загрузку модели)`);

  const warmStart = performance.now();
  const warm = await post({ text: phrase });
  const warmMs = performance.now() - warmStart;

  check(warm.status === 200, 'прогретый синтез — 200', `${warm.status}, ${Math.round(warmMs)} ms`);
  console.log(`WARM ${Math.round(warmMs)} ms`);

  // --- Перегрузка ---------------------------------------------------------

  const longText = phrase.repeat(12);
  const results = await Promise.all([
    post({ text: longText }),
    post({ text: longText }),
    post({ text: longText }),
  ]);
  const statuses = results.map((r) => r.status).sort((a, b) => a - b);

  check(
    statuses[0] === 200 && statuses[2] === 429,
    'три одновременных запроса — два 200 и 429',
    statuses.join(' / '),
  );

  const after = await post({ text: phrase });
  check(after.status === 200, 'после 429 синтез снова работает', String(after.status));

  // --- Разметка ударений и «ё» -------------------------------------------

  const door = await workerJson('--accent', 'На двери висит большой замок.');
  const hill = await workerJson('--accent', 'На холме стоит старинный замок.');

  const doorAccent = door.accented;
  const hillAccent = hill.accented;

  check(
    /зам\+ок/.test(doorAccent),
    '«замок» на двери: зам+ок',
    doorAccent,
  );
  check(
    /з\+амок/.test(hillAccent),
    '«замок» на холме: з+амок',
    hillAccent,
  );
  check(doorAccent !== hillAccent, 'омограф размечен по контексту');

  const yo = await workerJson('--accent', 'Все елки зеленые, а мой кот еще спит.');
  check(
    /ё/.test(yo.accented) && /\+ё/.test(yo.accented),
    '«ё» восстановлена и размечена',
    yo.accented,
  );

  const tech = await workerJson(
    '--accent',
    'Версия 2.6.1 вышла 3 марта 2026 года, рост 12,5 процента.',
  );
  check(
    ['2.6.1', '3', '2026', '12,5'].every((token) => tech.accented.includes(token)),
    'числа и версии не потеряны в тексте для синтеза',
    tech.accented,
  );

  // --- Обратное распознавание --------------------------------------------

  const techWav = await post({
    text: 'Версия 2.6.1 вышла 3 марта 2026 года, рост 12,5 процента.',
  });

  if (techWav.status === 200) {
    const parsed = parseWav(techWav.buffer);
    const pcm = toPcm16k(parsed);

    const res = await fetch(`${BASE}/api/transcribe`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: pcm,
    });

    const payload = await res.json().catch(() => null);
    const text = payload?.text ?? '';

    check(
      res.status === 200 && text.trim().length > 0,
      'речь распознаётся обратно',
      `${res.status}: «${text}»`,
    );
    console.log(`ASR «${text}»`);
  } else {
    check(false, 'эталонный WAV для распознавания', String(techWav.status));
  }

  // --- Итог ---------------------------------------------------------------

  console.log('');
  console.log(failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`);
  process.exitCode = failures === 0 ? 0 : 1;
};

run().catch((err) => {
  console.error('CHECK ERROR', err);
  process.exitCode = 1;
});

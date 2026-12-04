/**
 * `POST /api/transcribe` без Next: статусы, тело ответа, порядок проверок.
 *
 * Проверяется то, что спецификация закрепляет числами:
 *   415 — не octet-stream; 413 — тело больше 3 840 000 байт (в том числе без
 *   Content-Length); 400 — пустое/битое/невалидное тело; 429 — уже идёт другое
 *   распознавание; 503 — модели нет; 200 — текст, включая пустой.
 *
 * Отдельно проверяется порядок: невалидное тело не должно доходить до модели
 * вообще (иначе за распознавание мусора платят временем и памятью).
 *
 * Модель подменена, сервер не поднимается.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

/** Тело запроса как в проде: octet-stream, с локальным адресом. */
const request = (body, { contentType = 'application/octet-stream', host = '127.0.0.1:3000' } = {}) => {
  const headers = { host };

  if (contentType) headers['content-type'] = contentType;
  if (body) headers['content-length'] = String(body.length);

  return new Request('http://127.0.0.1:3000/api/transcribe', {
    method: 'POST',
    headers,
    body: body && body.length > 0 ? body : null,
  });
};

/**
 * Настоящий менеджер с подменённой моделью.
 *
 * Заглушка менеджера проверяла бы только маршрут, а не поведение блокировки:
 * 429 обязан приходить от реального `TranscriptionManager`, иначе тест
 * подтверждает собственную выдумку.
 */
const fakeManager = async (options = {}) => {
  const { TranscriptionManager } = await import('../src/lib/voice/manager.ts');
  const { PcmError } = await import('../src/lib/voice/errors.ts');

  const state = {
    calls: 0,
    lastSamples: null,
    /** Задержка перед ответом, чтобы удержать занятость. */
    gate: options.gate ?? null,
    /** Ошибка распознавания (502), если задана. */
    throws: options.throws ?? null,
  };

  const manager = new TranscriptionManager({
    modelPath: '/models/fake.gguf',
    idleTtlMs: 600_000,
    // Таймер не нужен: менеджер переживает тест.
    setTimeoutFn: () => 0,
    clearTimeoutFn: () => {},
    loadModel:
      options.loadError === 'not_configured'
        ? async () => {
            throw new PcmError('not_configured', 'no model');
          }
        : async () => ({
            async transcribe(samples) {
              state.calls += 1;
              state.lastSamples = samples;
              if (state.gate) await state.gate;
              if (state.throws) throw state.throws;
              return { text: options.text ?? 'привет' };
            },
            dispose() {},
          }),
  });

  return { state, manager };
};

const handle = async (req, manager) => {
  const { handleTranscribe } = await import(
    '../src/lib/voice/transcribe-request.ts'
  );

  return handleTranscribe(req, { manager });
};

const pcm = (samples) => {
  const buffer = Buffer.alloc(samples.length * 4);
  samples.forEach((value, index) => buffer.writeFloatLE(value, index * 4));
  return buffer;
};

const body = async (response) => await response.json();

test('валидный PCM возвращает текст', async () => {
  const fake = await fakeManager({ text: 'надиктованный вопрос' });
  const response = await handle(request(pcm([0, 0.1, -0.1])), fake.manager);

  assert.equal(response.status, 200);
  assert.deepEqual(await body(response), { text: 'надиктованный вопрос' });
  assert.equal(fake.state.calls, 1);
});

test('пустой текст — успех: тишина, а не ошибка', async () => {
  const fake = await fakeManager({ text: '' });
  const response = await handle(request(pcm([0, 0, 0])), fake.manager);

  assert.equal(response.status, 200);
  assert.deepEqual(await body(response), { text: '' });
});

test('не octet-stream — 415', async () => {
  const fake = await fakeManager();
  const response = await handle(
    request(pcm([0.1]), { contentType: 'application/json' }),
    fake.manager,
  );

  assert.equal(response.status, 415);
  assert.equal((await body(response)).code, 'unsupported_type');
  assert.equal(fake.state.calls, 0, 'тело с неверным типом дошло до модели');
});

test('пустое тело — 400 до модели', async () => {
  const fake = await fakeManager();
  const response = await handle(request(null), fake.manager);

  assert.equal(response.status, 400);
  assert.equal((await body(response)).code, 'invalid_request');
  assert.equal(fake.state.calls, 0);
});

test('битые сэмплы — 400 до модели', async () => {
  const fake = await fakeManager();

  for (const samples of [
    pcm([Number.NaN]),
    pcm([2]),
    // 3 байта: не кратное четырём.
    Buffer.from([1, 2, 3]),
  ]) {
    const response = await handle(request(samples), fake.manager);
    assert.equal(response.status, 400, `не 400 для ${samples.length} байт`);
  }

  assert.equal(fake.state.calls, 0, 'битое тело дошло до модели');
});

test('тело сверх лимита — 413, в том числе без Content-Length', async () => {
  const fake = await fakeManager();
  const tooBig = Buffer.alloc(3_840_004);

  const withLength = await handle(request(tooBig), fake.manager);
  assert.equal(withLength.status, 413);
  assert.equal((await body(withLength)).code, 'too_large');

  // Без длины: чанковое тело, размер виден только при чтении.
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(tooBig));
      controller.close();
    },
  });

  const chunked = new Request('http://127.0.0.1:3000/api/transcribe', {
    method: 'POST',
    headers: {
      host: '127.0.0.1:3000',
      'content-type': 'application/octet-stream',
      'transfer-encoding': 'chunked',
    },
    body: stream,
    duplex: 'half',
  });

  const withoutLength = await handle(chunked, fake.manager);
  assert.equal(withoutLength.status, 413);
  assert.equal(fake.state.calls, 0, 'слишком большое тело дошло до модели');
});

test('идущее распознавание — 429', async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });

  const fake = await fakeManager({ gate });
  const first = handle(request(pcm([0.1])), fake.manager);

  // Даём первому войти в manager.transcribe.
  await new Promise((resolve) => setTimeout(resolve, 20));

  const second = await handle(request(pcm([0.2])), fake.manager);
  assert.equal(second.status, 429);
  assert.equal((await body(second)).code, 'busy');

  release();
  const firstResponse = await first;
  assert.equal(firstResponse.status, 200);
});

test('модели нет — 503 с понятным текстом', async () => {
  const fake = await fakeManager({ loadError: 'not_configured' });

  const response = await handle(request(pcm([0.1])), fake.manager);

  assert.equal(response.status, 503);
  const payload = await body(response);
  assert.equal(payload.code, 'not_configured');
  assert.match(payload.message, /не настроено/i);
});

test('внешний клиент отклоняется тем же правилом, что импорт', async () => {
  const fake = await fakeManager();

  const response = await handle(
    new Request('http://vane.home.arpa/api/transcribe', {
      method: 'POST',
      headers: {
        host: 'vane.home.arpa',
        'content-type': 'application/octet-stream',
        'x-forwarded-for': '8.8.8.8',
      },
      body: pcm([0.1]),
    }),
    fake.manager,
  );

  assert.equal(response.status, 403);
  assert.equal(fake.state.calls, 0);
});

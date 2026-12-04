/**
 * `POST /api/tts` без Next: лимиты, коды и тело ответа.
 *
 * Тело и абзац проверяются до синтеза: пустой текст, битый JSON, слишком
 * большое тело и слишком длинный абзац не должны запускать модель. Перегрузка
 * и недоступность отдают 429/503 с понятным текстом, успех — WAV без кеша.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const loadHandler = async () => await import('../src/lib/tts/request.ts');

const request = (
  body,
  { contentType = 'application/json', host = '127.0.0.1:3000' } = {},
) => {
  const headers = { host };
  if (contentType) headers['content-type'] = contentType;

  const payload =
    typeof body === 'string' ? body : body === null ? null : JSON.stringify(body);
  if (payload !== null) headers['content-length'] = String(Buffer.byteLength(payload));

  return new Request('http://127.0.0.1:3000/api/tts', {
    method: 'POST',
    headers,
    body: payload,
  });
};

const fakeService = (impl) => ({
  calls: [],
  synthesize: async function (text) {
    this.calls.push(text);
    return impl(text);
  },
});

const handle = async (req, service) => {
  const { handleTts } = await loadHandler();
  return handleTts(req, { service });
};

const TINY_WAV = Buffer.from('RIFF....WAVEfmt ');

test('валидный текст возвращает WAV без кеша', async () => {
  const service = fakeService(async () => TINY_WAV);
  const response = await handle(request({ text: 'Привет, мир.' }), service);

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'audio/wav');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(
    Number(response.headers.get('content-length')),
    TINY_WAV.length,
  );
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), TINY_WAV);
  assert.deepEqual(service.calls, ['Привет, мир.']);
});

test('разметка вычищается до синтеза', async () => {
  const service = fakeService(async () => TINY_WAV);
  await handle(
    request({ text: 'Смотри [документацию](https://a.b) [1].' }),
    service,
  );

  assert.deepEqual(service.calls, ['Смотри документацию.']);
});

test('пустой текст — 400, синтез не запускается', async () => {
  const service = fakeService(async () => TINY_WAV);
  const response = await handle(request({ text: '   ' }), service);

  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, 'invalid_request');
  assert.equal(service.calls.length, 0);
});

test('текст не строкой — 400', async () => {
  const service = fakeService(async () => TINY_WAV);
  const response = await handle(request({ text: 42 }), service);

  assert.equal(response.status, 400);
  assert.equal(service.calls.length, 0);
});

test('битый JSON — 400, а не 500', async () => {
  const service = fakeService(async () => TINY_WAV);
  const response = await handle(request('{"text": '), service);

  assert.equal(response.status, 400);
  assert.equal(service.calls.length, 0);
});

test('не JSON — 415', async () => {
  const service = fakeService(async () => TINY_WAV);
  const response = await handle(
    request({ text: 'привет' }, { contentType: 'text/plain' }),
    service,
  );

  assert.equal(response.status, 415);
  assert.equal(service.calls.length, 0);
});

test('тело больше лимита — 413, в том числе без Content-Length', async () => {
  const service = fakeService(async () => TINY_WAV);
  const huge = 'x'.repeat(20 * 1024);

  const sized = await handle(request({ text: huge }), service);
  assert.equal(sized.status, 413);

  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(JSON.stringify({ text: huge })));
      controller.close();
    },
  });

  const chunked = new Request('http://127.0.0.1:3000/api/tts', {
    method: 'POST',
    headers: { host: '127.0.0.1:3000', 'content-type': 'application/json' },
    body: stream,
    duplex: 'half',
  });

  const withoutLength = await handle(chunked, service);
  assert.equal(withoutLength.status, 413);
  assert.equal(service.calls.length, 0);
});

test('абзац длиннее лимита — 413 до синтеза', async () => {
  const { MAX_TTS_TEXT_CHARS } = await import('../src/lib/tts/limits.ts');
  const service = fakeService(async () => TINY_WAV);

  const tooLong = 'слово '.repeat(Math.ceil((MAX_TTS_TEXT_CHARS + 10) / 6));
  const response = await handle(request({ text: tooLong }), service);

  assert.equal(response.status, 413);
  assert.equal(service.calls.length, 0);
});

test('ровно предел длины принимается', async () => {
  const { MAX_TTS_TEXT_CHARS } = await import('../src/lib/tts/limits.ts');
  const service = fakeService(async () => TINY_WAV);

  const response = await handle(
    request({ text: 'а'.repeat(MAX_TTS_TEXT_CHARS) }),
    service,
  );

  assert.equal(response.status, 200);
});

test('перегрузка — 429', async () => {
  const { TtsError } = await import('../src/lib/tts/limits.ts');
  const service = fakeService(async () => {
    throw new TtsError('busy', 'busy');
  });

  const response = await handle(request({ text: 'привет' }), service);
  assert.equal(response.status, 429);
  assert.equal((await response.json()).code, 'busy');
});

test('модели нет — 503 и понятный текст', async () => {
  const { TtsError } = await import('../src/lib/tts/limits.ts');
  const service = fakeService(async () => {
    throw new TtsError('unavailable', 'no model');
  });

  const response = await handle(request({ text: 'привет' }), service);
  assert.equal(response.status, 503);
  assert.match((await response.json()).message, /недоступна|модел/i);
});

test('таймаут — 504, ошибка синтеза — 502', async () => {
  const { TtsError } = await import('../src/lib/tts/limits.ts');

  for (const [code, status] of [
    ['timeout', 504],
    ['synthesis_failed', 502],
  ]) {
    const service = fakeService(async () => {
      throw new TtsError(code, code);
    });

    const response = await handle(request({ text: 'привет' }), service);
    assert.equal(response.status, status, `код ${code}`);
  }
});

test('внешний клиент отклоняется тем же правилом, что импорт', async () => {
  const service = fakeService(async () => TINY_WAV);

  const response = await handle(
    new Request('http://vane.home.arpa/api/tts', {
      method: 'POST',
      headers: {
        host: 'vane.home.arpa',
        'content-type': 'application/json',
        'x-forwarded-for': '8.8.8.8',
      },
      body: JSON.stringify({ text: 'привет' }),
    }),
    service,
  );

  assert.equal(response.status, 403);
  assert.equal(service.calls.length, 0);
});

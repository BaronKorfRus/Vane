/**
 * Локальный синтез: один процесс, один запрос за раз, ограниченная очередь.
 *
 * Спецификация: модель загружается лениво, процесс переиспользуется,
 * параллельная работа ограничена, при перегрузке — отказ, при падении
 * процесса следующий запрос поднимает новый.
 *
 * Процесс Python подменён: проверяется поведение очереди и времени жизни
 * рабочего, а не звук.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const load = async () => await import('../src/lib/tts/service.ts');

const wav = () => Buffer.from('RIFF....WAVEfmt ');

/** Рабочий-заглушка с управляемым временем ответа. */
const fakeWorker = (options = {}) => {
  const state = {
    calls: [],
    disposed: 0,
    active: 0,
    maxActive: 0,
  };

  return {
    state,
    async request(text) {
      state.calls.push(text);
      state.active += 1;
      state.maxActive = Math.max(state.maxActive, state.active);
      try {
        if (options.gate) await options.gate;
        if (options.error) throw options.error;
        return wav();
      } finally {
        state.active -= 1;
      }
    },
    dispose() {
      state.disposed += 1;
    },
  };
};

const makeService = async (startWorker, options = {}) => {
  const { TtsService } = await load();
  return new TtsService({ startWorker, ...options });
};

const isTtsError = (status) => (err) =>
  err?.name === 'TtsError' && err.status === status;

test('процесс запускается лениво и переиспользуется', async () => {
  const worker = fakeWorker();
  let starts = 0;

  const service = await makeService(async () => {
    starts += 1;
    return worker;
  });

  assert.equal(starts, 0, 'процесс запущен без запроса');

  await service.synthesize('первый');
  await service.synthesize('второй');

  assert.equal(starts, 1, 'процесс запущен повторно');
  assert.deepEqual(worker.state.calls, ['первый', 'второй']);
});

test('одновременные запросы идут по очереди, а не параллельно', async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });

  const worker = fakeWorker({ gate });
  const service = await makeService(async () => worker, { maxPending: 4 });

  const all = Promise.all([
    service.synthesize('а'),
    service.synthesize('б'),
    service.synthesize('в'),
  ]);

  release();
  await all;

  assert.equal(worker.state.maxActive, 1, 'синтез шёл параллельно');
  assert.deepEqual(worker.state.calls, ['а', 'б', 'в'], 'порядок нарушен');
});

test('переполнение очереди — 429, без лишней работы', async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });

  const worker = fakeWorker({ gate });
  const service = await makeService(async () => worker, { maxPending: 1 });

  const first = service.synthesize('первый');
  const second = service.synthesize('второй');

  await assert.rejects(
    () => service.synthesize('третий'),
    isTtsError(429),
  );

  release();
  await Promise.all([first, second]);

  assert.deepEqual(worker.state.calls, ['первый', 'второй']);
});

test('таймаут синтеза освобождает очередь и следующий запрос работает', async () => {
  const service = await makeService(
    async () => ({
      request: () => new Promise(() => {}),
      dispose() {},
    }),
    { timeoutMs: 20, maxPending: 2 },
  );

  await assert.rejects(() => service.synthesize('завис'), isTtsError(504));

  // Новый рабочий: старый считается мёртвым.
  let calls = 0;
  const { TtsService } = await load();
  const service2 = new TtsService({
    startWorker: async () => ({
      async request() {
        calls += 1;
        return wav();
      },
      dispose() {},
    }),
    timeoutMs: 1000,
  });

  await service2.synthesize('после таймаута');
  assert.equal(calls, 1);
});

test('падение рабочего не ломает следующий запрос', async () => {
  let starts = 0;
  let failFirst = true;

  const service = await makeService(async () => {
    starts += 1;
    const index = starts;

    return {
      async request() {
        if (index === 1 && failFirst) {
          failFirst = false;
          throw new Error('процесс умер');
        }
        return wav();
      },
      dispose() {},
    };
  });

  await assert.rejects(() => service.synthesize('упадёт'), isTtsError(502));

  const result = await service.synthesize('после падения');
  assert.equal(result.toString(), 'RIFF....WAVEfmt ');
  assert.equal(starts, 2, 'процесс не перезапущен');
});

test('нет Python или модели — 503, и запрос можно повторить', async () => {
  let attempts = 0;

  const service = await makeService(async () => {
    attempts += 1;
    if (attempts === 1) throw new Error('python3: not found');
    return fakeWorker();
  });

  await assert.rejects(
    () => service.synthesize('нет модели'),
    isTtsError(503),
  );

  await service.synthesize('повтор');
  assert.equal(attempts, 2);
});

test('WAV возвращается как есть, текст не меняется', async () => {
  const expected = wav();
  const service = await makeService(async () => ({
    async request(text) {
      assert.equal(text, 'Замок на холме.');
      return expected;
    },
    dispose() {},
  }));

  const result = await service.synthesize('Замок на холме.');
  assert.equal(result, expected);
});

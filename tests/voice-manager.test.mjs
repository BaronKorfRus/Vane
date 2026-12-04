/**
 * Один экземпляр модели, одно распознавание одновременно, ленивая загрузка и
 * выгрузка после простоя.
 *
 * Спецификация: параллельный запрос получает отказ «занято», модель грузится по
 * первому валидному запросу и переиспользуется, а через 10 минут простоя
 * освобождается. Проверяется именно поведение при конкуренции и простое: тест
 * «первый запрос вернул текст» прошёл бы и без блокировки.
 *
 * Модель и таймер подменены: наружу ничего не грузится, GGUF не нужен, а
 * выгрузку можно вызвать вручную.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

/** Подменённые часы таймера: хранит последний запрошенный обратный вызов. */
const makeScheduler = () => {
  const state = {
    /** Запланированные вызовы: { fn, delay, cancelled }. */
    timers: [],
    scheduled: [],
  };

  return {
    state,
    setTimeoutFn: (fn, delay) => {
      const timer = { fn, delay, cancelled: false };
      state.timers.push(timer);
      state.scheduled.push(delay);
      return timer;
    },
    clearTimeoutFn: (timer) => {
      if (timer) timer.cancelled = true;
    },
    /** Выполнить последний живой таймер (как будто простой истёк). */
    fireIdle: () => {
      const live = state.timers.filter((t) => !t.cancelled);
      const last = live[live.length - 1];
      assert.ok(last, 'таймер простоя не запланирован');
      last.fn();
    },
    /** Живых таймеров нет: значит, после запроса ничего не ждёт. */
    liveCount: () => state.timers.filter((t) => !t.cancelled).length,
  };
};

const makeManager = async ({ loadModel, scheduler, idleTtlMs = 600_000 }) => {
  const { TranscriptionManager } = await import(
    '../src/lib/voice/manager.ts'
  );

  return new TranscriptionManager({
    loadModel,
    modelPath: '/models/fake.gguf',
    idleTtlMs,
    setTimeoutFn: scheduler.setTimeoutFn,
    clearTimeoutFn: scheduler.clearTimeoutFn,
  });
};

/** Модель, считающая загрузки, запуски и освобождения. */
const countingModel = (state) => async () => {
  state.loads += 1;
  return {
    async transcribe(samples) {
      state.runs += 1;
      return { text: `samples=${samples.length}` };
    },
    dispose() {
      state.disposed += 1;
    },
  };
};

test('первый запрос грузит модель, второй переиспользует её', async () => {
  const scheduler = makeScheduler();
  const state = { loads: 0, runs: 0, disposed: 0 };

  const manager = await makeManager({
    loadModel: countingModel(state),
    scheduler,
  });

  const first = await manager.transcribe(new Float32Array(160));
  const second = await manager.transcribe(new Float32Array(320));

  assert.equal(first.text, 'samples=160');
  assert.equal(second.text, 'samples=320');
  assert.equal(state.loads, 1, 'модель загружена повторно');
  assert.equal(state.runs, 2);
});

test('параллельный запрос получает 429, а не второй экземпляр модели', async () => {
  const scheduler = makeScheduler();

  let releaseRun;
  const gate = new Promise((resolve) => {
    releaseRun = resolve;
  });

  let loads = 0;
  let runs = 0;

  const manager = await makeManager({
    scheduler,
    loadModel: async () => {
      loads += 1;
      return {
        async transcribe(samples) {
          runs += 1;
          await gate;
          return { text: `samples=${samples.length}` };
        },
        dispose() {},
      };
    },
  });

  const first = manager.transcribe(new Float32Array(10));

  // Даём первому дойти до удержания внутри transcribe.
  await new Promise((resolve) => setTimeout(resolve, 10));

  await assert.rejects(
    () => manager.transcribe(new Float32Array(20)),
    (err) => err?.name === 'PcmError' && err.status === 429,
  );

  releaseRun();
  const result = await first;

  assert.equal(result.text, 'samples=10');
  assert.equal(loads, 1, 'загружен второй экземпляр модели');
  assert.equal(runs, 1, 'второй запрос всё же дошёл до модели');
});

test('после простоя модель выгружается, следующий запрос грузит снова', async () => {
  const scheduler = makeScheduler();
  const state = { loads: 0, runs: 0, disposed: 0 };

  const manager = await makeManager({
    loadModel: countingModel(state),
    scheduler,
    idleTtlMs: 600_000,
  });

  await manager.transcribe(new Float32Array(8));
  assert.equal(state.loads, 1);
  assert.deepEqual(scheduler.state.scheduled, [600_000], 'неверная задержка');

  // Истёк простой: модель освобождается без нового запроса.
  scheduler.fireIdle();
  assert.equal(state.disposed, 1, 'модель не освобождена после простоя');

  await manager.transcribe(new Float32Array(8));
  assert.equal(state.loads, 2, 'после выгрузки модель не загрузилась заново');
});

test('таймер простоя ставится только после завершения запроса', async () => {
  const scheduler = makeScheduler();

  let releaseRun;
  const gate = new Promise((resolve) => {
    releaseRun = resolve;
  });

  const manager = await makeManager({
    scheduler,
    loadModel: async () => ({
      async transcribe() {
        await gate;
        return { text: 'готово' };
      },
      dispose() {},
    }),
  });

  const run = manager.transcribe(new Float32Array(4));

  // Даём дойти до удержания внутри transcribe.
  await new Promise((resolve) => setTimeout(resolve, 10));

  // Пока запрос идёт, таймера простоя быть не должно: иначе он отсчитывался
  // бы от старта и мог освободить модель прямо во время работы.
  assert.equal(
    scheduler.liveCount(),
    0,
    'таймер простоя запущен до завершения запроса',
  );

  releaseRun();
  await run;

  assert.deepEqual(scheduler.state.scheduled, [600_000]);
});

test('ошибка распознавания не ломает следующий запрос', async () => {
  const scheduler = makeScheduler();

  let calls = 0;

  const manager = await makeManager({
    scheduler,
    loadModel: async () => ({
      async transcribe() {
        calls += 1;
        if (calls === 1) throw new Error('модель упала');
        return { text: 'второй раз получилось' };
      },
      dispose() {},
    }),
  });

  await assert.rejects(
    () => manager.transcribe(new Float32Array(4)),
    (err) => err?.name === 'PcmError' && err.status === 502,
  );

  // Блокировка снята: следующий запрос проходит.
  const result = await manager.transcribe(new Float32Array(4));
  assert.equal(result.text, 'второй раз получилось');
});

test('нет модели — 503, и приложение продолжает работать', async () => {
  const scheduler = makeScheduler();

  const manager = await makeManager({
    scheduler,
    // Загрузка не удалась так же, как при отсутствующем файле.
    loadModel: async () => {
      throw new Error('ENOENT: /models/missing.gguf');
    },
  });

  await assert.rejects(
    () => manager.transcribe(new Float32Array(4)),
    (err) => err?.name === 'PcmError' && err.status === 503,
  );
});

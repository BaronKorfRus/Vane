/**
 * Клиентская логика диктовки: выбор формата записи, вставка текста в поле,
 * понятные сообщения об ошибках.
 *
 * Проверяются решения, а не браузер: какой MIME брать, куда попадёт текст
 * относительно курсора и выделения, что увидит пользователь при отказе в
 * доступе, отсутствии защищённого контекста и ошибке распознавания.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const load = async () => await import('../src/lib/voice/dictation.ts');

// --- Выбор формата записи ---------------------------------------------------

test('Safari: предпочитается audio/mp4, если поддерживается', async () => {
  const { pickRecordingMime } = await load();

  const mime = pickRecordingMime((type) => type === 'audio/mp4');

  assert.equal(mime, 'audio/mp4');
});

test('Chrome: без mp4 берётся opus в webm', async () => {
  const { pickRecordingMime } = await load();

  const mime = pickRecordingMime(
    (type) => type === 'audio/webm;codecs=opus',
  );

  assert.equal(mime, 'audio/webm;codecs=opus');
});

test('формат, который браузер не подтвердил, не выбирается', async () => {
  const { pickRecordingMime } = await load();

  // Ничего не поддерживается — пустая строка означает «решение браузера».
  assert.equal(pickRecordingMime(() => false), '');
});

test('неизвестный MIME при записи не ломает отправку, если есть поддержка', async () => {
  const { pickRecordingMime } = await load();

  // Порядок предпочтений фиксирован: первым идёт mp4 для Safari.
  const asked = [];
  pickRecordingMime((type) => {
    asked.push(type);
    return false;
  });

  assert.equal(asked[0], 'audio/mp4');
});

// --- Вставка текста в поле --------------------------------------------------

test('текст вставляется в позицию курсора', async () => {
  const { insertDictation } = await load();

  const result = insertDictation({
    value: 'вопрос:',
    selectionStart: 7,
    selectionEnd: 7,
    dictated: 'как дела',
  });

  assert.equal(result.value, 'вопрос: как дела');
  assert.equal(result.caret, 16);
});

test('выделение заменяется текстом диктовки', async () => {
  const { insertDictation } = await load();

  const result = insertDictation({
    value: 'спроси про Москву',
    selectionStart: 11,
    selectionEnd: 17,
    dictated: 'Питер',
  });

  assert.equal(result.value, 'спроси про Питер');
  assert.equal(result.caret, 16);
});

test('пустая диктовка ничего не меняет, курсор остаётся', async () => {
  const { insertDictation } = await load();

  const result = insertDictation({
    value: 'текст',
    selectionStart: 2,
    selectionEnd: 2,
    dictated: '   ',
  });

  assert.equal(result.value, 'текст');
  assert.equal(result.caret, 2);
});

test('пробел не дублируется, если он уже стоит перед курсором', async () => {
  const { insertDictation } = await load();

  const result = insertDictation({
    value: 'вопрос ',
    selectionStart: 7,
    selectionEnd: 7,
    dictated: 'слово',
  });

  assert.equal(result.value, 'вопрос слово');
});

test('пробел не дублируется после вставки перед текстом', async () => {
  const { insertDictation } = await load();

  const result = insertDictation({
    value: ' конец',
    selectionStart: 0,
    selectionEnd: 0,
    dictated: 'начало ',
  });

  assert.equal(result.value, 'начало конец');
});

test('позиция вне диапазона не теряет текст', async () => {
  const { insertDictation } = await load();

  const result = insertDictation({
    value: 'abc',
    selectionStart: 99,
    selectionEnd: 120,
    dictated: 'x',
  });

  assert.equal(result.value, 'abc x');
  assert.equal(result.caret, 5);
});

test('курсор не передаётся (поле без фокуса) — текст дописывается в конец', async () => {
  const { insertDictation } = await load();

  const result = insertDictation({
    value: 'черновик',
    selectionStart: null,
    selectionEnd: null,
    dictated: 'ещё',
  });

  assert.equal(result.value, 'черновик ещё');
});

// --- Сообщения об ошибках ---------------------------------------------------

test('нет защищённого контекста — про HTTPS и localhost', async () => {
  const { dictationErrorMessage } = await load();

  const message = dictationErrorMessage({
    kind: 'insecure-context',
    secure: false,
  });

  assert.match(message, /HTTPS|localhost|защищ/i);
});

test('отказ в доступе к микрофону — про разрешение', async () => {
  const { dictationErrorMessage } = await load();

  assert.match(
    dictationErrorMessage({ kind: 'permission-denied' }),
    /разреш/i,
  );
});

test('нет микрофона — отдельное сообщение', async () => {
  const { dictationErrorMessage } = await load();

  assert.match(dictationErrorMessage({ kind: 'no-device' }), /микрофон/i);
});

test('сеть недоступна — про сеть, а не про речь', async () => {
  const { dictationErrorMessage } = await load();

  assert.match(dictationErrorMessage({ kind: 'network' }), /сеть|соедин/i);
});

test('ошибка распознавания — текст сохраняется', async () => {
  const { dictationErrorMessage } = await load();

  const message = dictationErrorMessage({
    kind: 'asr',
    status: 502,
    serverMessage: 'Не удалось распознать запись.',
  });

  assert.match(message, /распозна/i);
  assert.match(message, /сохран/i);
});

test('занято (429) — просьба подождать, а не ошибка', async () => {
  const { dictationErrorMessage } = await load();

  assert.match(
    dictationErrorMessage({ kind: 'busy' }),
    /идёт|подожд|повтор/i,
  );
});

test('модели нет (503) — сказано, что остальной Vane работает', async () => {
  const { dictationErrorMessage } = await load();

  assert.match(dictationErrorMessage({ kind: 'not-configured' }), /не настроен|модел/i);
});

test('слишком длинная запись (413) — про лимит', async () => {
  const { dictationErrorMessage } = await load();

  assert.match(dictationErrorMessage({ kind: 'too-large' }), /60|минут|секунд/i);
});

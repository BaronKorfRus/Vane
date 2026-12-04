/**
 * Подготовка текста ответа к синтезу речи.
 *
 * Требования: убрать скрытую разметку, адреса и номера ссылок, сохранить
 * видимые слова, цифры, даты, версии, проценты и английские технические
 * термины. Длинный ответ делится на абзацы, чтобы воспроизведение начиналось
 * раньше, чем синтезирован весь текст.
 *
 * Проверяется именно текст, который уйдёт в синтез: если здесь потеряется
 * число или «ё», этого уже не исправить ни на сервере, ни в плеере.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const load = async () => await import('../src/lib/tts/text.ts');

const clean = async (input) => {
  const { cleanSpeechText } = await load();
  return cleanSpeechText(input);
};

const paragraphs = async (input) => {
  const { speechParagraphs } = await load();
  return speechParagraphs(input);
};

test('markdown-ссылка оставляет видимую подпись, адрес уходит', async () => {
  assert.equal(
    await clean('Смотри [документацию](https://example.com/docs) перед стартом.'),
    'Смотри документацию перед стартом.',
  );
});

test('номера источников в квадратных скобках удаляются', async () => {
  assert.equal(
    await clean('Ответ получен из источников [1] и [2, 3].'),
    'Ответ получен из источников и.',
  );
});

test('теги citation удаляются вместе с номером', async () => {
  assert.equal(
    await clean('Факт подтверждён<citation href="https://a.b">1</citation>.'),
    'Факт подтверждён.',
  );
});

test('блок размышлений не читается', async () => {
  assert.equal(
    await clean('<think>долгие рассуждения</think>Короткий ответ.'),
    'Короткий ответ.',
  );
});

test('блок кода не читается, инлайн-код остаётся словами', async () => {
  assert.equal(
    await clean('Пример:\n```ts\nconst x = 1;\n```\nВызовите `run()` один раз.'),
    'Пример: Вызовите run() один раз.',
  );
});

test('заголовки, списки и выделение превращаются в обычный текст', async () => {
  assert.equal(
    await clean('## Итог\n\n- **Первый** пункт\n- *Второй* пункт'),
    'Итог Первый пункт Второй пункт',
  );
});

test('голый адрес не читается', async () => {
  assert.equal(
    await clean('Подробности на https://example.com/page?a=1 сегодня.'),
    'Подробности на сегодня.',
  );
});

test('цифры, проценты и версии сохраняются дословно', async () => {
  assert.equal(
    await clean('Версия 2.6.1 выросла на 12,5 % и заняла 3 секунды.'),
    'Версия 2.6.1 выросла на 12,5 % и заняла 3 секунды.',
  );
});

test('даты сохраняются', async () => {
  assert.equal(
    await clean('Релиз 3 марта 2026 года, затем 01.04.2026.'),
    'Релиз 3 марта 2026 года, затем 01.04.2026.',
  );
});

test('английские технические термины сохраняются', async () => {
  assert.equal(
    await clean('FastAPI и PostgreSQL работают через Docker.'),
    'FastAPI и PostgreSQL работают через Docker.',
  );
});

test('«ё» не подменяется на «е»', async () => {
  assert.equal(
    await clean('Все ёлки зелёные, кот ещё спит.'),
    'Все ёлки зелёные, кот ещё спит.',
  );
});

test('пустой ответ и одна разметка не дают абзацев', async () => {
  assert.deepEqual(await paragraphs(''), []);
  assert.deepEqual(await paragraphs('## \n\n---\n\n[1]'), []);
});

test('абзацы делятся по пустой строке, одиночный перенос склеивается', async () => {
  assert.deepEqual(
    await paragraphs('Первый абзац\nпродолжение.\n\nВторой абзац.'),
    ['Первый абзац продолжение.', 'Второй абзац.'],
  );
});

test('длинный абзац режется по предложениям в пределах лимита', async () => {
  const { MAX_TTS_CHARS } = await load();

  const sentence = 'Это предложение про проверку длинного ответа. ';
  const text = sentence.repeat(40);
  const parts = await paragraphs(text);

  assert.ok(parts.length > 1, 'длинный абзац не разрезан');
  for (const part of parts) {
    assert.ok(
      part.length <= MAX_TTS_CHARS,
      `абзац ${part.length} символов при лимите ${MAX_TTS_CHARS}`,
    );
  }

  const joined = parts.join(' ').replace(/\s+/g, ' ').trim();
  assert.equal(joined, text.replace(/\s+/g, ' ').trim());
});

test('предложение длиннее лимита режется по словам без потери текста', async () => {
  const { MAX_TTS_CHARS } = await load();

  const text = 'слово '.repeat(400).trim();
  const parts = await paragraphs(text);

  assert.ok(parts.length > 1);
  for (const part of parts) {
    assert.ok(part.length <= MAX_TTS_CHARS);
  }

  assert.equal(parts.join(' '), text);
});

test('число абзацев ограничено, чтобы не читать бесконечно', async () => {
  const { MAX_TTS_PARAGRAPHS } = await load();

  const text = Array.from({ length: 80 }, (_, i) => `Абзац ${i}.`).join('\n\n');
  const parts = await paragraphs(text);

  assert.equal(parts.length, MAX_TTS_PARAGRAPHS);
});

test('нормализация не добавляет двойных пробелов', async () => {
  const result = await clean('  Много    пробелов   между   словами.  ');
  assert.equal(result, 'Много пробелов между словами.');
  assert.ok(!result.includes('  '));
});

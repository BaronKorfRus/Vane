/**
 * Регрессия по жалобе с реального iPhone (этап 6B): прикрепление фото
 * выглядело отдельной кнопкой рядом с меню вложений. Проверяем исходники
 * обоих полей ввода: прикрепить можно только через одно меню, отдельной
 * кнопки изображения нет, а вставка/превью/диктовка остались на месте.
 *
 * Тест читает файлы и ищет разметку, а не рендерит React: так проверка не
 * зависит от DOM-окружения и остаётся дешёвой.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

const read = (rel) =>
  fs.readFile(path.join(process.cwd(), rel), 'utf8');

const countMatches = (text, re) => (text.match(re) ?? []).length;

test('в поле на первом экране одно меню вложений и нет отдельной кнопки фото', async () => {
  const source = await read('src/components/EmptyChatMessageInput.tsx');

  assert.equal(
    countMatches(source, /<AttachmentMenu\b/g),
    1,
    'ожидается ровно один AttachmentMenu',
  );
  assert.equal(
    countMatches(source, /<ImageAttach\b/g),
    0,
    'отдельной кнопки изображения быть не должно',
  );
  assert.equal(
    countMatches(source, /<Attach\b/g),
    0,
    'старая скрепка документов заменена меню',
  );

  // Неизменное поведение: превью изображений остаётся отдельным блоком.
  assert.match(source, /<ImageAttachments\b/);
  // Диктовка остаётся рядом с меню.
  assert.match(source, /<DictationButton\b/);
});

test('в поле открытого чата одно меню вложений в обоих режимах', async () => {
  const source = await read('src/components/MessageInput.tsx');

  // Два места разметки: узкое поле (single) и нижняя панель (multi).
  assert.equal(
    countMatches(source, /<AttachmentMenu\b/g),
    2,
    'по одному меню на каждый режим поля',
  );
  assert.equal(
    countMatches(source, /<ImageAttach\b/g),
    0,
    'отдельной кнопки изображения быть не должно',
  );
  assert.equal(countMatches(source, /<AttachSmall\b/g), 0);

  assert.match(source, /<ImageAttachments\b/);
  assert.match(source, /<DictationButton\b/);
});

test('меню вложений содержит и файл, и изображение, и оба file input', async () => {
  const source = await read(
    'src/components/MessageInputActions/AttachmentMenu.tsx',
  );

  // Пункт изображения есть внутри меню.
  assert.match(source, /ImagePlus/);
  assert.match(source, /addImages/);
  assert.match(source, /accept="image\/png,image\/jpeg"/);

  // Пункт документа — прежний путь загрузки.
  assert.match(source, /\/api\/uploads/);
  assert.match(source, /accept="\.pdf,\.docx,\.txt"/);
  assert.match(source, /FileUp/);

  // Оба обработчика используют скрытые input, а не внешние кнопки.
  assert.equal(
    countMatches(source, /type="file"/g),
    2,
    'ровно два file input: документы и изображения',
  );
});

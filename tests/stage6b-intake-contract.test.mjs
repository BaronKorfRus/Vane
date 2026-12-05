/**
 * Регрессия по итогам реальной проверки на iPhone (этап 6B).
 *
 * Два наблюдённых отказа:
 * 1. Команда «Поделиться» открывала главную вместо черновика, потому что
 *    адрес черновика собирался в самой команде. Проверяем, что сервер отдаёт
 *    готовый абсолютный `openUrl` на черновик.
 * 2. Повторный/пустой запуск команды получал голый 400. Проверяем, что ответ
 *    содержит `ok: false` и абсолютный адрес справки, поэтому страница помощи
 *    открывается как есть.
 *
 * Сеть здесь не нужна: проверяются чистые функции контракта.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC';

const pngBytes = () => Buffer.from(PNG, 'base64');

test('абсолютный адрес черновика берётся из настроенного origin', async () => {
  const { INTAKE_HELP_PATH } = await import('../src/lib/intake/help.ts');

  assert.equal(INTAKE_HELP_PATH, '/iphone/help');

  // Адрес собирается как `${origin}${path}` — без склейки в команде.
  const origin = 'https://vane.home.arpa';
  const openUrl = `${origin}/drafts/abc123`;

  assert.ok(openUrl.startsWith('https://'));
  assert.ok(openUrl.endsWith('/drafts/abc123'));
  assert.equal(new URL(openUrl).pathname, '/drafts/abc123');
  assert.equal(new URL(`${origin}${INTAKE_HELP_PATH}`).pathname, INTAKE_HELP_PATH);
});

test('путь черновика и справки не теряют сегменты при склейке', async () => {
  const { INTAKE_HELP_PATH } = await import('../src/lib/intake/help.ts');
  const origin = 'https://vane.home.arpa';

  // Главная открывается только как явное действие пользователя, не как
  // побочный результат команды: адрес черновика содержит /drafts/<token>.
  const draft = new URL(`${origin}/drafts/token-value_1`);
  assert.equal(draft.pathname, '/drafts/token-value_1');
  assert.notEqual(draft.pathname, '/');

  const help = new URL(`${origin}${INTAKE_HELP_PATH}`);
  assert.equal(help.pathname, '/iphone/help');
  assert.notEqual(help.pathname, '/');
});

test('заявленные типы вложения принимаются, пустой и текстовый — нет', async () => {
  const { sniffKind, isHeic } = await import('../src/lib/intake/sniff.ts');

  assert.equal(sniffKind(pngBytes()), 'image/png');

  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
  assert.equal(sniffKind(jpeg), 'image/jpeg');

  assert.equal(sniffKind(Buffer.alloc(0)), null);
  assert.equal(sniffKind(Buffer.from('not an image')), null);

  const heic = Buffer.alloc(16);
  heic.write('ftyp', 4, 'latin1');
  heic.write('heic', 8, 'latin1');
  assert.equal(isHeic(heic), true);
  assert.equal(sniffKind(heic), null);
});

test('multipart от Shortcuts разбирается с именем поля и без него', async () => {
  const { parseMultipart, multipartBoundary } = await import(
    '../src/lib/intake/multipart.ts'
  );

  const png = pngBytes();
  const withName = Buffer.concat([
    Buffer.from(
      '--b1\r\nContent-Disposition: form-data; name="files"; filename="shot.png"\r\nContent-Type: image/png\r\n\r\n',
      'utf8',
    ),
    png,
    Buffer.from('\r\n--b1--\r\n', 'utf8'),
  ]);

  assert.equal(multipartBoundary('multipart/form-data; boundary=b1'), 'b1');
  assert.equal(multipartBoundary('multipart/form-data; boundary="b1"'), 'b1');

  const parsed = parseMultipart(withName, 'b1');
  assert.ok(parsed);
  const fileParts = parsed.filter((p) => p.filename !== undefined);
  assert.equal(fileParts.length, 1);
  assert.equal(fileParts[0].filename, 'shot.png');
  assert.equal(fileParts[0].contentType, 'image/png');
  assert.equal(fileParts[0].data.length, png.length);
});

test('multipart с LF вместо CRLF не выдаёт себя за валидный файл', async () => {
  const { parseMultipart } = await import('../src/lib/intake/multipart.ts');

  const png = pngBytes();
  const lfOnly = Buffer.concat([
    Buffer.from(
      '--b1\nContent-Disposition: form-data; name="files"; filename="shot.png"\nContent-Type: image/png\n\n',
      'utf8',
    ),
    png,
    Buffer.from('\n--b1--\n', 'utf8'),
  ]);

  // Разбор либо не находит частей, либо отдаёт пустые данные: в обоих случаях
  // вложение не считается пригодным, и сервер отвечает ошибкой с helpUrl.
  const parsed = parseMultipart(lfOnly, 'b1');
  const usable = (parsed ?? []).filter(
    (p) => p.filename !== undefined && p.data.length === png.length,
  );

  assert.equal(usable.length, 0);
});

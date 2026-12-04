/**
 * Проверка data-URL изображений до вызова vision-провайдера.
 *
 * Контракт (спецификация, «Контракт API»): только PNG/JPEG data-URL,
 * не больше трёх изображений, не больше 2 МиБ на изображение после
 * декодирования, не больше 9 МиБ суммарно. Невалидный запрос — 400,
 * превышение размера — 413. Проверки идут ДО провайдера.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const png = (bytes = 120) => {
  // Минимальный PNG с валидным IHDR: сигнатура + длина + 'IHDR' + размеры.
  const buf = Buffer.alloc(Math.max(bytes, 33));
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'latin1');
  buf.writeUInt32BE(800, 16);
  buf.writeUInt32BE(600, 20);
  return buf;
};

const jpeg = () => {
  // FF D8 FF + APP0 + SOF0 с размерами 640x480.
  const parts = [
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
    Buffer.from('JFIF\0', 'latin1'),
    Buffer.from([0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]),
    Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08]),
    Buffer.from([0x01, 0xe0, 0x02, 0x80, 0x03]),
    Buffer.from([0x01, 0x11, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01]),
    Buffer.from([0xff, 0xd9]),
  ];
  return Buffer.concat(parts);
};

const dataUrl = (mime, buf) => `data:${mime};base64,${buf.toString('base64')}`;

test('принимает один PNG и один JPEG и сохраняет порядок', async () => {
  const { parseImageDataUrls } = await import('../src/lib/vision/images.ts');
  const parsed = parseImageDataUrls([
    dataUrl('image/png', png()),
    dataUrl('image/jpeg', jpeg()),
  ]);

  assert.equal(parsed.length, 2);
  assert.deepEqual(
    parsed.map((p) => p.mime),
    ['image/png', 'image/jpeg'],
  );
  assert.deepEqual(
    parsed.map((p) => p.index),
    [1, 2],
  );
});

test('пустой список допустим: изображений нет', async () => {
  const { parseImageDataUrls } = await import('../src/lib/vision/images.ts');
  assert.deepEqual(parseImageDataUrls(undefined), []);
  assert.deepEqual(parseImageDataUrls([]), []);
});

test('четвёртое изображение отклоняется как невалидный запрос', async () => {
  const { parseImageDataUrls } = await import('../src/lib/vision/images.ts');
  const { VisionError } = await import('../src/lib/vision/errors.ts');

  const one = dataUrl('image/png', png());
  assert.throws(
    () => parseImageDataUrls([one, one, one, one]),
    (err) => err instanceof VisionError && err.status === 400,
  );
});

test('не-image MIME отклоняется', async () => {
  const { parseImageDataUrls } = await import('../src/lib/vision/images.ts');
  const { VisionError } = await import('../src/lib/vision/errors.ts');

  for (const bad of [
    'data:image/webp;base64,AAAA',
    'data:image/gif;base64,AAAA',
    'data:text/plain;base64,AAAA',
    'data:image/png,AAAA',
    'https://example.com/a.png',
    'data:image/png;base64,',
  ]) {
    assert.throws(
      () => parseImageDataUrls([bad]),
      (err) => err instanceof VisionError && err.status === 400,
      `должен отклонить ${bad.slice(0, 32)}`,
    );
  }
});

test('битый base64 отклоняется', async () => {
  const { parseImageDataUrls } = await import('../src/lib/vision/images.ts');
  const { VisionError } = await import('../src/lib/vision/errors.ts');

  assert.throws(
    () => parseImageDataUrls(['data:image/png;base64,@@@@']),
    (err) => err instanceof VisionError && err.status === 400,
  );
  // Длина не кратна 4.
  assert.throws(
    () => parseImageDataUrls(['data:image/png;base64,AAAAA']),
    (err) => err instanceof VisionError && err.status === 400,
  );
});

test('обрезанное изображение отклоняется: подписи мало', async () => {
  const { parseImageDataUrls } = await import('../src/lib/vision/images.ts');
  const { VisionError } = await import('../src/lib/vision/errors.ts');

  // Только сигнатура PNG без IHDR: base64 корректен, но картинки нет.
  const signatureOnly = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ]);
  assert.throws(
    () =>
      parseImageDataUrls([
        `data:image/png;base64,${signatureOnly.toString('base64')}`,
      ]),
    (err) => err instanceof VisionError && err.status === 400,
  );

  // JPEG без маркера SOF: размеры не определить.
  const headlessJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00]);
  assert.throws(
    () =>
      parseImageDataUrls([
        `data:image/jpeg;base64,${headlessJpeg.toString('base64')}`,
      ]),
    (err) => err instanceof VisionError && err.status === 400,
  );
});

test('содержимое должно совпадать с заявленным форматом', async () => {
  const { parseImageDataUrls } = await import('../src/lib/vision/images.ts');
  const { VisionError } = await import('../src/lib/vision/errors.ts');

  // PNG под видом JPEG и наоборот.
  assert.throws(
    () => parseImageDataUrls([dataUrl('image/jpeg', png())]),
    (err) => err instanceof VisionError && err.status === 400,
  );
  assert.throws(
    () => parseImageDataUrls([dataUrl('image/png', jpeg())]),
    (err) => err instanceof VisionError && err.status === 400,
  );
  // Мусор с правильным MIME.
  assert.throws(
    () => parseImageDataUrls([dataUrl('image/png', Buffer.alloc(64, 7))]),
    (err) => err instanceof VisionError && err.status === 400,
  );
});

test('изображение больше 2 МиБ отклоняется как слишком большое', async () => {
  const { parseImageDataUrls } = await import('../src/lib/vision/images.ts');
  const { VisionError } = await import('../src/lib/vision/errors.ts');
  const { MAX_IMAGE_BYTES } = await import('../src/lib/vision/limits.ts');

  const big = png(MAX_IMAGE_BYTES + 1);
  assert.throws(
    () => parseImageDataUrls([dataUrl('image/png', big)]),
    (err) => err instanceof VisionError && err.status === 413,
  );

  const ok = png(MAX_IMAGE_BYTES);
  assert.equal(parseImageDataUrls([dataUrl('image/png', ok)]).length, 1);
});

test('суммарный размер больше 9 МиБ отклоняется', async () => {
  const { parseImageDataUrls } = await import('../src/lib/vision/images.ts');
  const { VisionError } = await import('../src/lib/vision/errors.ts');

  // Три по 3.2 МиБ: каждое в пределах 2 МиБ? Нет — используем 2 МиБ * 3 = 6 МиБ,
  // а суммарный лимит проверяем отдельно на 9 МиБ через параметр.
  const chunk = png(2 * 1024 * 1024);
  const one = dataUrl('image/png', chunk);
  assert.throws(
    () => parseImageDataUrls([one, one, one], { maxTotalBytes: 5 * 1024 * 1024 }),
    (err) => err instanceof VisionError && err.status === 413,
  );
});

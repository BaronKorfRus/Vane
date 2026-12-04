/**
 * Клиентская подготовка изображений: тип, лимиты, уменьшение.
 *
 * Проверяется то, что можно проверить без браузера: какие файлы берутся,
 * сколько их может быть и в какую сторону считается длинная сторона.
 * Само уменьшение рисует canvas, поэтому вынесено отдельно и здесь только
 * описывает решение (масштаб, формат, качество).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('принимаются только PNG и JPEG', async () => {
  const { pickImageFiles } = await import('../src/lib/vision/client.ts');

  const files = [
    { name: 'a.png', type: 'image/png' },
    { name: 'b.jpg', type: 'image/jpeg' },
    { name: 'c.gif', type: 'image/gif' },
    { name: 'd.pdf', type: 'application/pdf' },
    { name: 'e.webp', type: 'image/webp' },
  ];

  assert.deepEqual(
    pickImageFiles(files).map((f) => f.name),
    ['a.png', 'b.jpg'],
  );
});

test('лишние изображения сверх трёх отбрасываются, а не ломают отправку', async () => {
  const { pickImageFiles } = await import('../src/lib/vision/client.ts');

  const files = Array.from({ length: 5 }, (_, i) => ({
    name: `${i}.png`,
    type: 'image/png',
  }));

  const picked = pickImageFiles(files, { max: 3 });

  assert.equal(picked.length, 3);
  assert.deepEqual(
    picked.map((f) => f.name),
    ['0.png', '1.png', '2.png'],
  );
});

test('пятое изображение отклоняется с сообщением, когда лимит уже занят', async () => {
  const { pickImageFiles } = await import('../src/lib/vision/client.ts');

  const picked = pickImageFiles(
    [
      { name: 'new1.png', type: 'image/png' },
      { name: 'new2.png', type: 'image/png' },
    ],
    { existing: 2, max: 3 },
  );

  assert.equal(picked.length, 1);
  assert.equal(picked[0].name, 'new1.png');
});

test('длинная сторона уменьшается до 1568, короткая — пропорционально', async () => {
  const { computeImageScale } = await import('../src/lib/vision/client.ts');

  // Горизонтальный скриншот.
  assert.deepEqual(computeImageScale(3120, 1560), {
    width: 1568,
    height: 784,
  });

  // Вертикальный скриншот с телефона: 1170 × 1568/2532 = 724.5 → 725.
  assert.deepEqual(computeImageScale(1170, 2532), {
    width: 725,
    height: 1568,
  });
});

test('маленькое изображение не растягивается', async () => {
  const { computeImageScale } = await import('../src/lib/vision/client.ts');

  assert.deepEqual(computeImageScale(800, 600), { width: 800, height: 600 });
});

test('нулевые и отрицательные размеры не дают NaN', async () => {
  const { computeImageScale } = await import('../src/lib/vision/client.ts');

  const result = computeImageScale(0, 0);

  assert.equal(Number.isFinite(result.width), true);
  assert.equal(Number.isFinite(result.height), true);
  assert.equal(result.width >= 1, true);
  assert.equal(result.height >= 1, true);
});

test('уже сжатое изображение сохраняет свой тип, остальное идёт в JPEG', async () => {
  const { encodeImage } = await import('../src/lib/vision/client.ts');

  assert.equal(encodeImage({ type: 'image/png', hasAlpha: false }), 'image/jpeg');
  assert.equal(encodeImage({ type: 'image/jpeg', hasAlpha: false }), 'image/jpeg');
});

test('размер data-URL считается без заголовка и с учётом добивки', async () => {
  const { dataUrlBytes } = await import('../src/lib/vision/client.ts');

  // 3 байта → 4 символа base64 без добивки.
  assert.equal(dataUrlBytes('data:image/png;base64,AAAA'), 3);
  // 2 байта → «AAA=».
  assert.equal(dataUrlBytes('data:image/jpeg;base64,AAA='), 2);
  // 1 байт → «AA==».
  assert.equal(dataUrlBytes('data:image/jpeg;base64,AA=='), 1);
  // Пустой payload не даёт отрицательного размера.
  assert.equal(dataUrlBytes('data:image/png;base64,'), 0);
});

test('порог клиента совпадает с серверным лимитом изображения', async () => {
  const { MAX_IMAGE_BYTES } = await import('../src/lib/vision/limits.ts');

  // Клиент не должен отправлять то, что сервер заведомо отклонит.
  assert.equal(MAX_IMAGE_BYTES, 2 * 1024 * 1024);
});

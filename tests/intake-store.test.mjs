import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  saveIntake,
  readIntake,
  claimIntake,
  readClaimedFile,
  purgeExpiredIntakes,
  intakeRoot,
  isValidToken,
  newToken,
} from '../src/lib/intake/store.ts';
import { INTAKE_TTL_MS, MAX_INTAKE_TOTAL_BYTES } from '../src/lib/intake/limits.ts';

const pngHeader = (width = 4, height = 3) => {
  const buf = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'latin1');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
};

const m4aHeader = () => {
  const buf = Buffer.alloc(24);
  buf.writeUInt32BE(24, 0);
  buf.write('ftyp', 4, 'latin1');
  buf.write('M4A ', 8, 'latin1');
  return buf;
};

/** Каждый тест — в своём каталоге данных. */
const withRoot = async (fn) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vane-store-'));
  const prev = process.env.DATA_DIR;
  process.env.DATA_DIR = dir;
  try {
    await fn(dir);
  } finally {
    if (prev === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prev;
    await fs.rm(dir, { recursive: true, force: true });
  }
};

test('токен: 32+ символа base64url, валидация строгая', () => {
  const token = newToken();
  assert.ok(isValidToken(token), token);
  assert.ok(token.length >= 32);
  assert.equal(isValidToken('short'), false);
  assert.equal(isValidToken('../../etc/passwd'), false);
  assert.equal(isValidToken('a'.repeat(32) + '/'), false);
});

test('сохранение картинок и повторное чтение метаданных', async () => {
  await withRoot(async () => {
    const images = [
      { kind: 'image/png', buffer: pngHeader(), width: 4, height: 3 },
    ];
    const result = await saveIntake(images);
    assert.equal(result.ok, true);
    assert.equal(result.meta.items.length, 1);
    assert.equal(result.meta.items[0].storedName, 'image-0.png');
    assert.ok(result.meta.expiresAt - result.meta.createdAt === INTAKE_TTL_MS);

    const meta = await readIntake(result.meta.token);
    assert.ok(meta);
    assert.equal(meta.items[0].bytes, 33);
  });
});

test('имена файлов на диске не содержат исходных имён клиента', async () => {
  await withRoot(async (dir) => {
    const result = await saveIntake([
      { kind: 'image/jpeg', buffer: pngHeader(), width: 1, height: 1 },
    ]);
    assert.equal(result.ok, true);

    const entries = await fs.readdir(
      path.join(dir, 'data', 'intake', result.meta.token),
    );
    assert.deepEqual(entries.sort(), ['image-0.jpg', 'meta.json']);
  });
});

test('claim атомарен: второй запрос не получает запись', async () => {
  await withRoot(async () => {
    const saved = await saveIntake([
      { kind: 'audio/mp4', buffer: m4aHeader() },
    ]);
    assert.equal(saved.ok, true);
    const token = saved.meta.token;

    const first = await claimIntake(token);
    const second = await claimIntake(token);

    assert.ok(first);
    assert.equal(second, null);
  });
});

test('после claim исходный токен больше не читается', async () => {
  await withRoot(async () => {
    const saved = await saveIntake([{ kind: 'image/png', buffer: pngHeader() }]);
    assert.equal(saved.ok, true);

    assert.ok(await readIntake(saved.meta.token));
    const claim = await claimIntake(saved.meta.token);
    assert.ok(claim);
    assert.equal(await readIntake(saved.meta.token), null);
    assert.equal(await claimIntake(saved.meta.token), null);
  });
});

test('файл забранной записи отдаётся один раз', async () => {
  await withRoot(async () => {
    const saved = await saveIntake([
      { kind: 'image/png', buffer: pngHeader(9, 8), width: 9, height: 8 },
    ]);
    assert.equal(saved.ok, true);

    const claim = await claimIntake(saved.meta.token);
    assert.ok(claim);
    const claimId = claim.dir.split('.claimed-').pop();

    const first = await readClaimedFile(saved.meta.token, claimId, 0);
    assert.ok(first);
    assert.equal(first.kind, 'image/png');
    assert.equal(first.width, 9);
    assert.equal(first.height, 8);

    const second = await readClaimedFile(saved.meta.token, claimId, 0);
    assert.equal(second, null);

    // Каталог удаляется, когда файлы кончились.
    const exists = await fs
      .stat(claim.dir)
      .then(() => true)
      .catch(() => false);
    assert.equal(exists, false);
  });
});

test('индекс вне набора не отдаётся', async () => {
  await withRoot(async () => {
    const saved = await saveIntake([{ kind: 'image/png', buffer: pngHeader() }]);
    const claim = await claimIntake(saved.meta.token);
    const claimId = claim.dir.split('.claimed-').pop();

    assert.equal(await readClaimedFile(saved.meta.token, claimId, 5), null);
    assert.equal(await readClaimedFile(saved.meta.token, 'not-a-claim', 0), null);
    assert.equal(await readClaimedFile('badtoken', claimId, 0), null);
  });
});

test('истёкшая запись не читается и не забирается', async () => {
  await withRoot(async (dir) => {
    const saved = await saveIntake([{ kind: 'image/png', buffer: pngHeader() }]);
    assert.equal(saved.ok, true);
    const token = saved.meta.token;

    // Сдвигаем срок в прошлое в метаданных.
    const metaPath = path.join(dir, 'data', 'intake', token, 'meta.json');
    const meta = JSON.parse(await fs.readFile(metaPath, 'utf8'));
    meta.expiresAt = Date.now() - 1;
    await fs.writeFile(metaPath, JSON.stringify(meta));

    assert.equal(await readIntake(token), null);
    assert.equal(await claimIntake(token), null);
  });
});

test('чистка удаляет просроченные записи', async () => {
  await withRoot(async (dir) => {
    const saved = await saveIntake([{ kind: 'image/png', buffer: pngHeader() }]);
    assert.equal(saved.ok, true);
    const token = saved.meta.token;

    const metaPath = path.join(dir, 'data', 'intake', token, 'meta.json');
    const meta = JSON.parse(await fs.readFile(metaPath, 'utf8'));
    meta.expiresAt = Date.now() - 1;
    await fs.writeFile(metaPath, JSON.stringify(meta));

    const removed = await purgeExpiredIntakes();
    assert.equal(removed, 1);

    const exists = await fs
      .stat(path.join(dir, 'data', 'intake', token))
      .then(() => true)
      .catch(() => false);
    assert.equal(exists, false);
  });
});

test('чистка не трогает живые записи', async () => {
  await withRoot(async () => {
    const saved = await saveIntake([{ kind: 'image/png', buffer: pngHeader() }]);
    assert.equal(saved.ok, true);

    assert.equal(await purgeExpiredIntakes(), 0);
    assert.ok(await readIntake(saved.meta.token));
  });
});

test('квота хранилища: при переполнении новая запись не создаётся', async () => {
  await withRoot(async () => {
    // Одна запись почти на всю квоту.
    const big = Buffer.alloc(MAX_INTAKE_TOTAL_BYTES - 1024, 0);
    pngHeader().copy(big, 0);
    big.writeUInt32BE(big.length, 8);

    const first = await saveIntake([{ kind: 'image/png', buffer: big }]);
    assert.equal(first.ok, true);

    const second = await saveIntake([
      { kind: 'image/png', buffer: Buffer.alloc(4096, 0) },
    ]);
    assert.equal(second.ok, false);
    assert.equal(second.status, 413);
  });
});

test('корень хранилища берётся из DATA_DIR', async () => {
  await withRoot(async (dir) => {
    assert.equal(intakeRoot(), dir);
  });
});

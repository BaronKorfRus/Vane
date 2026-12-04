import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  saveIntake,
  claimIntake,
  readClaimedFile,
  purgeExpiredIntakes,
} from '../src/lib/intake/store.ts';

const pngHeader = () => {
  const buf = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'latin1');
  buf.writeUInt32BE(2, 16);
  buf.writeUInt32BE(2, 20);
  return buf;
};

const withRoot = async (fn) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vane-race-'));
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

test('чистка не удаляет каталог незавершённой записи', async () => {
  await withRoot(async (dir) => {
    const base = path.join(dir, 'data', 'intake');
    await fs.mkdir(path.join(base, 'pending.staging-abcdef123456'), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(base, 'pending.staging-abcdef123456', 'image-0.png'),
      pngHeader(),
    );

    // Свежий staging-каталог не должен пострадать: запись ещё пишется.
    assert.equal(await purgeExpiredIntakes(), 0);

    const exists = await fs
      .stat(path.join(base, 'pending.staging-abcdef123456'))
      .then(() => true)
      .catch(() => false);
    assert.equal(exists, true);
  });
});

test('старый staging-каталог вычищается по возрасту', async () => {
  await withRoot(async (dir) => {
    const base = path.join(dir, 'data', 'intake');
    const staging = path.join(base, 'old.staging-abcdef123456');
    await fs.mkdir(staging, { recursive: true });

    // Состариваем каталог на 30 минут.
    const past = new Date(Date.now() - 30 * 60 * 1000);
    await fs.utimes(staging, past, past);

    assert.equal(await purgeExpiredIntakes(), 1);
    const exists = await fs
      .stat(staging)
      .then(() => true)
      .catch(() => false);
    assert.equal(exists, false);
  });
});

test('чистка во время сохранения не портит новую запись', async () => {
  await withRoot(async () => {
    // Параллельно: 20 сохранений и постоянная чистка.
    const saves = Array.from({ length: 20 }, () =>
      saveIntake([{ kind: 'image/png', buffer: pngHeader() }]),
    );

    let running = true;
    const purger = (async () => {
      while (running) {
        await purgeExpiredIntakes();
        await new Promise((r) => setTimeout(r, 1));
      }
    })();

    const results = await Promise.all(saves);
    running = false;
    await purger;

    assert.equal(results.filter((r) => r.ok).length, 20);

    // Каждая запись должна читаться и отдавать файл.
    for (const result of results) {
      const claim = await claimIntake(result.meta.token);
      assert.ok(claim, `claim failed for ${result.meta.token}`);
      const claimId = claim.dir.split('.claimed-').pop();
      const file = await readClaimedFile(result.meta.token, claimId, 0);
      assert.ok(file);
      assert.equal(file.buffer.length, 33);
    }
  });
});

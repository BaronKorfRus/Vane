import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  inspectShortcut,
  readShortcutStatus,
  publicOrigin,
  shortcutDir,
  shortcutFileName,
} from '../src/lib/iphone/shortcut.ts';

/** Подписанный контейнер: начинается с AEA1. */
const signedShortcut = () =>
  Buffer.concat([
    Buffer.from('AEA1', 'latin1'),
    Buffer.alloc(64, 0x42),
    Buffer.from('plist-inside-the-signed-archive', 'latin1'),
  ]);

/** Неподписанный экспорт: голый plist. */
const unsignedPlist = () =>
  Buffer.from(
    '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>WFWorkflowActions</key><array/></dict></plist>',
    'utf8',
  );

test('подписанный файл (AEA1) принимается', () => {
  const result = inspectShortcut(signedShortcut());
  assert.equal(result.signed, true);
});

test('неподписанный plist отклоняется с объяснением про AEA1', () => {
  const result = inspectShortcut(unsignedPlist());
  assert.equal(result.signed, false);
  assert.match(result.reason, /AEA1/);
  assert.match(result.reason, /неподписанный/i);
});

test('бинарный plist без подписи отклоняется', () => {
  const bin = Buffer.concat([Buffer.from('bplist00', 'latin1'), Buffer.alloc(32, 1)]);
  const result = inspectShortcut(bin);
  assert.equal(result.signed, false);
});

test('случайный бинарник отклоняется', () => {
  const result = inspectShortcut(Buffer.alloc(1024, 0x7f));
  assert.equal(result.signed, false);
});

test('слишком короткий файл отклоняется', () => {
  assert.equal(inspectShortcut(Buffer.from('AEA1')).signed, false);
  assert.equal(inspectShortcut(Buffer.alloc(0)).signed, false);
});

const withShortcut = async (buffer, origin = 'https://vane.home.arpa') => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vane-shortcut-'));
  const prevDir = process.env.VANE_SHORTCUT_DIR;
  const prevOrigin = process.env.VANE_PUBLIC_ORIGIN;
  process.env.VANE_SHORTCUT_DIR = dir;
  process.env.VANE_PUBLIC_ORIGIN = origin;

  if (buffer) {
    await fs.writeFile(path.join(dir, shortcutFileName), buffer);
  }

  try {
    const status = await readShortcutStatus(publicOrigin());
    return { status, dir };
  } finally {
    if (prevDir === undefined) delete process.env.VANE_SHORTCUT_DIR;
    else process.env.VANE_SHORTCUT_DIR = prevDir;
    if (prevOrigin === undefined) delete process.env.VANE_PUBLIC_ORIGIN;
    else process.env.VANE_PUBLIC_ORIGIN = prevOrigin;
    await fs.rm(dir, { recursive: true, force: true });
  }
};

test('статус: подписанный файл доступен к скачиванию', async () => {
  const { status } = await withShortcut(signedShortcut());
  assert.equal(status.available, true);
  assert.equal(status.fileName, 'Vane.shortcut');
});

test('статус: неподписанный файл не выдаётся как готовый', async () => {
  const { status } = await withShortcut(unsignedPlist());
  assert.equal(status.available, false);
  assert.equal(status.reason.includes('AEA1'), true);
});

test('статус: без VANE_PUBLIC_ORIGIN кнопка не показывается', async () => {
  const { status } = await withShortcut(signedShortcut(), '');
  assert.equal(status.available, false);
  assert.match(status.reason, /VANE_PUBLIC_ORIGIN/);
});

test('статус: отсутствующий файл объясняется', async () => {
  const { status } = await withShortcut(null);
  assert.equal(status.available, false);
  assert.match(status.reason, /не найден/);
});

test('publicOrigin убирает завершающий слэш', () => {
  const prev = process.env.VANE_PUBLIC_ORIGIN;
  process.env.VANE_PUBLIC_ORIGIN = 'https://vane.home.arpa/';
  try {
    assert.equal(publicOrigin(), 'https://vane.home.arpa');
  } finally {
    if (prev === undefined) delete process.env.VANE_PUBLIC_ORIGIN;
    else process.env.VANE_PUBLIC_ORIGIN = prev;
  }
});

test('shortcutDir по умолчанию лежит в DATA_DIR', () => {
  const prevDir = process.env.VANE_SHORTCUT_DIR;
  const prevData = process.env.DATA_DIR;
  delete process.env.VANE_SHORTCUT_DIR;
  process.env.DATA_DIR = '/srv/data';
  try {
    assert.equal(shortcutDir(), path.join('/srv/data', 'data', 'shortcuts'));
  } finally {
    if (prevDir === undefined) delete process.env.VANE_SHORTCUT_DIR;
    else process.env.VANE_SHORTCUT_DIR = prevDir;
    if (prevData === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevData;
  }
});

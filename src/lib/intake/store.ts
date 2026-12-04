/**
 * Одноразовое хранилище импортов с iPhone.
 *
 * Файлы лежат на диске по пути `${DATA_DIR}/data/intake/<token>/`, отдельно от
 * тома с чатами жить не обязаны: каталог данных тот же, но содержимое
 * удаляется само. В память файлы не кладутся — скриншот может быть крупным.
 *
 * Инварианты:
 *  - токен — 24 случайных байта base64url, в имени файла не участвует;
 *  - метаданные не содержат имени файла, которое прислал клиент;
 *  - `claim` атомарен: два запроса не получат одну запись;
 *  - запись живёт `INTAKE_TTL_MS` и удаляется фоновой чисткой;
 *  - суммарный размер ограничен `MAX_INTAKE_TOTAL_BYTES`.
 */

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  INTAKE_TTL_MS,
  MAX_INTAKE_TOTAL_BYTES,
  TOKEN_BYTES,
} from './limits';
import type { IntakeKind } from './sniff';

export type IntakeItem = {
  /** Порядковый номер в импорте, с 0. */
  index: number;
  kind: IntakeKind;
  bytes: number;
  /** Имя файла на диске внутри каталога токена. Без исходного имени. */
  storedName: string;
  /** Ширина/высота для изображений. */
  width?: number;
  height?: number;
};

export type IntakeMeta = {
  token: string;
  createdAt: number;
  expiresAt: number;
  items: IntakeItem[];
};

const IMAGE_STORED_NAME = (i: number, kind: IntakeKind): string =>
  `image-${i}.${kind === 'image/png' ? 'png' : 'jpg'}`;

const AUDIO_STORED_NAME = 'audio.m4a';

const tokenDir = (root: string, token: string): string =>
  path.join(root, 'data', 'intake', token);

/** Каталог хранилища импортов. */
export const intakeRoot = (): string =>
  process.env.DATA_DIR || process.cwd();

const VALID_TOKEN = /^[A-Za-z0-9_-]{32,64}$/;

export const isValidToken = (token: string): boolean => VALID_TOKEN.test(token);

export const newToken = (): string =>
  crypto.randomBytes(TOKEN_BYTES).toString('base64url');

/** Прочитать метаданные записи. `null` — нет, истекла или битая. */
export const readIntake = async (token: string): Promise<IntakeMeta | null> => {
  if (!isValidToken(token)) return null;

  const dir = tokenDir(intakeRoot(), token);
  try {
    const raw = await fs.readFile(path.join(dir, 'meta.json'), 'utf8');
    const meta = JSON.parse(raw) as IntakeMeta;
    if (meta.token !== token) return null;
    if (!Array.isArray(meta.items)) return null;
    if (Date.now() > meta.expiresAt) return null;
    return meta;
  } catch {
    return null;
  }
};

/** Суммарный размер всех каталогов импорта. */
const totalIntakeBytes = async (root: string): Promise<number> => {
  const base = path.join(root, 'data', 'intake');
  let entries: string[] = [];
  try {
    entries = await fs.readdir(base);
  } catch {
    return 0;
  }

  let total = 0;
  for (const entry of entries) {
    const dir = path.join(base, entry);
    let files: string[] = [];
    try {
      files = await fs.readdir(dir);
    } catch {
      continue;
    }
    for (const file of files) {
      try {
        total += (await fs.stat(path.join(dir, file))).size;
      } catch {
        // файл уже удалён — не считаем
      }
    }
  }
  return total;
};

export type SaveResult =
  | { ok: true; meta: IntakeMeta }
  | { ok: false; status: 413; message: string };

/**
 * Сохранить набор файлов в новую одноразовую запись.
 *
 * Вызывается только после проверки типа и размеров. Каталог создаётся
 * целиком и удаляется, если запись не удалось записать.
 */
export const saveIntake = async (
  files: { kind: IntakeKind; buffer: Buffer; width?: number; height?: number }[],
): Promise<SaveResult> => {
  const incoming = files.reduce((n, f) => n + f.buffer.length, 0);
  const root = intakeRoot();

  // Чистим просроченные записи до подсчёта квоты: они уже не нужны.
  await purgeExpiredIntakes();

  if ((await totalIntakeBytes(root)) + incoming > MAX_INTAKE_TOTAL_BYTES) {
    return {
      ok: false,
      status: 413,
      message: 'Intake storage is full, try again in a few minutes',
    };
  }

  const token = newToken();
  const createdAt = Date.now();
  const meta: IntakeMeta = {
    token,
    createdAt,
    expiresAt: createdAt + INTAKE_TTL_MS,
    items: files.map((file, index) => ({
      index,
      kind: file.kind,
      bytes: file.buffer.length,
      storedName:
        file.kind === 'audio/mp4'
          ? AUDIO_STORED_NAME
          : IMAGE_STORED_NAME(index, file.kind),
      width: file.width,
      height: file.height,
    })),
  };

  const dir = tokenDir(root, token);

  // Запись собирается в каталоге `.staging-*` и появляется под настоящим
  // токеном одним `rename`. Иначе параллельная чистка могла бы удалить
  // каталог между `mkdir` и записью `meta.json`.
  const staging = `${dir}.staging-${crypto.randomBytes(6).toString('hex')}`;
  await fs.mkdir(staging, { recursive: true });

  try {
    for (let i = 0; i < files.length; i++) {
      await fs.writeFile(
        path.join(staging, meta.items[i].storedName),
        files[i].buffer,
      );
    }
    // Метаданные пишутся последними: пока их нет, запись не видна.
    await fs.writeFile(
      path.join(staging, 'meta.json'),
      JSON.stringify(meta, null, 2),
    );

    await fs.rename(staging, dir);
  } catch (err) {
    await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined);
    throw err;
  }

  return { ok: true, meta };
};

export type ClaimResult = { meta: IntakeMeta; dir: string };

/**
 * Атомарно забрать запись.
 *
 * Переименование каталога — атомарная операция в пределах файловой системы:
 * ровно один вызов получит запись, остальные увидят, что её нет.
 *
 * Возвращает фактический каталог: после `rename` исходного пути уже нет,
 * поэтому читать файлы нужно из `dir`, а не по токену.
 */
export const claimIntake = async (token: string): Promise<ClaimResult | null> => {
  if (!isValidToken(token)) return null;

  const dir = tokenDir(intakeRoot(), token);
  const claimed = `${dir}.claimed-${crypto.randomBytes(6).toString('hex')}`;

  try {
    await fs.rename(dir, claimed);
  } catch {
    return null;
  }

  try {
    const raw = await fs.readFile(path.join(claimed, 'meta.json'), 'utf8');
    const meta = JSON.parse(raw) as IntakeMeta;
    if (meta.token !== token) throw new Error('token mismatch');
    if (Date.now() > meta.expiresAt) throw new Error('expired');
    return { meta, dir: claimed };
  } catch {
    await fs.rm(claimed, { recursive: true, force: true }).catch(() => undefined);
    return null;
  }
};

/** Удалить забранную запись после отдачи. */
export const dropClaimed = async (dir: string): Promise<void> => {
  await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
};

const CLAIM_ID = /^[a-f0-9]{12}$/;

/** Путь забранной записи по токену и идентификатору получения. */
export const claimedPath = (
  token: string,
  claimId: string,
): string | null => {
  if (!isValidToken(token) || !CLAIM_ID.test(claimId)) return null;
  return path.join(intakeRoot(), 'data', 'intake', `${token}.claimed-${claimId}`);
};

export type ClaimedFile = {
  buffer: Buffer;
  kind: IntakeKind;
  width?: number;
  height?: number;
};

/**
 * Прочитать один файл забранной записи.
 *
 * Файл удаляется сразу после чтения: ссылка одноразовая, повторная отдача
 * того же вложения невозможна. Каталог удаляется, когда опустел.
 */
export const readClaimedFile = async (
  token: string,
  claimId: string,
  index: number,
): Promise<ClaimedFile | null> => {
  const dir = claimedPath(token, claimId);
  if (!dir) return null;

  let meta: IntakeMeta;
  try {
    meta = JSON.parse(
      await fs.readFile(path.join(dir, 'meta.json'), 'utf8'),
    ) as IntakeMeta;
  } catch {
    return null;
  }

  if (meta.token !== token) return null;
  if (Date.now() > meta.expiresAt) {
    await dropClaimed(dir);
    return null;
  }

  const item = meta.items.find((it) => it.index === index);
  if (!item) return null;

  const filePath = path.join(dir, item.storedName);

  let buffer: Buffer;
  try {
    buffer = await fs.readFile(filePath);
  } catch {
    return null;
  }

  await fs.unlink(filePath).catch(() => undefined);

  // Каталог больше не нужен, если файлов не осталось.
  const remaining = await fs.readdir(dir).catch(() => ['meta.json']);
  if (remaining.filter((f) => f !== 'meta.json').length === 0) {
    await dropClaimed(dir);
  }

  return {
    buffer,
    kind: item.kind,
    width: item.width,
    height: item.height,
  };
};

/** Удалить просроченные записи. Возвращает число удалённых. */
export const purgeExpiredIntakes = async (): Promise<number> => {
  const base = path.join(intakeRoot(), 'data', 'intake');
  let entries: string[] = [];
  try {
    entries = await fs.readdir(base);
  } catch {
    return 0;
  }

  const now = Date.now();
  let removed = 0;

  for (const entry of entries) {
    const dir = path.join(base, entry);

    // Служебные каталоги: `.claimed-*` — забранная запись, `.staging-*` —
    // запись, которая ещё пишется. Их нельзя удалять по «нет meta.json»:
    // у staging метаданных ещё нет по определению, а у claimed запись уже
    // выдана. Обе удаляются только по возрасту.
    const isClaimed = entry.includes('.claimed-');
    const isStaging = entry.includes('.staging-');

    if (isClaimed || isStaging) {
      try {
        const stat = await fs.stat(dir);
        if (now - stat.mtimeMs > INTAKE_TTL_MS) {
          await fs.rm(dir, { recursive: true, force: true });
          removed++;
        }
      } catch {
        // уже удалён
      }
      continue;
    }

    const meta = await readIntake(entry).catch(() => null);
    if (meta) continue;

    try {
      await fs.rm(dir, { recursive: true, force: true });
      removed++;
    } catch {
      // гонка с claim: запись уже забрали
    }
  }

  return removed;
};

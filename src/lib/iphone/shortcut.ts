import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Публичный HTTPS-origin Vane.
 *
 * Берётся из окружения, чтобы один и тот же образ работал на стенде и в
 * рабочем контуре. Пустое значение — раздел «iPhone» покажет предупреждение.
 */
export const publicOrigin = (): string =>
  (process.env.VANE_PUBLIC_ORIGIN ?? '').trim().replace(/\/$/, '');

/**
 * Каталог с подписанным файлом команды.
 *
 * В репозитории его нет: подпись может сделать только Apple-среда, а сам
 * файл содержит адрес конкретного сервера. Поэтому файл лежит локально в
 * каталоге данных и в Git не попадает.
 */
export const shortcutDir = (): string =>
  process.env.VANE_SHORTCUT_DIR ||
  path.join(process.env.DATA_DIR || process.cwd(), 'data', 'shortcuts');

export const shortcutFileName = 'Vane.shortcut';

export type ShortcutStatus =
  | { available: true; fileName: string; bytes: number }
  | { available: false; fileName: string; reason: string };

/** Маркер подписанного архива Apple (Apple Encrypted Archive 1). */
const AEA_MAGIC = 'AEA1';

/**
 * Разбор заголовка файла.
 *
 * Корректная установка из файла на iPhone требует подписи: iOS отказывается
 * устанавливать неподписанный `.shortcut` (и даже с разрешёнными
 * «недоверенными» командами такой файл — черновик, а не готовая команда).
 *
 * Подписанный экспорт — контейнер Apple Encrypted Archive, начинающийся с
 * `AEA1`. Внутри лежит plist команды, но снаружи виден именно `AEA1`.
 * Поэтому признак подписи — `AEA1`, а plist дополнительно проверяется, чтобы
 * не отдать случайный бинарник с похожим именем.
 */
export type ShortcutInspection =
  | { signed: true; bytes: number }
  | { signed: false; reason: string };

export const inspectShortcut = (buffer: Buffer): ShortcutInspection => {
  if (buffer.length < 16) {
    return { signed: false, reason: 'Файл слишком мал для команды.' };
  }

  const head = buffer.subarray(0, 8).toString('latin1');

  if (!head.startsWith(AEA_MAGIC)) {
    const asText = buffer.subarray(0, 4096).toString('latin1');
    const looksLikePlist =
      asText.includes('<?xml') ||
      asText.includes('<plist') ||
      asText.startsWith('bplist00');

    if (looksLikePlist) {
      return {
        signed: false,
        reason:
          'Файл — неподписанный экспорт (plist), iOS его не установит. Экспортируйте команду из Apple Shortcuts: подписанный файл начинается с AEA1.',
      };
    }

    return {
      signed: false,
      reason:
        'Файл не похож на подписанный экспорт Apple Shortcuts: нет заголовка AEA1.',
    };
  }

  return { signed: true, bytes: buffer.length };
};

/**
 * Состояние готовности команды.
 *
 * Проверяется не только наличие файла, но и подпись: неподписанный .shortcut
 * iOS не установит, поэтому выдавать его за готовый нельзя.
 */
export const readShortcutStatus = async (
  publicOriginValue: string,
): Promise<ShortcutStatus> => {
  if (!publicOriginValue) {
    return {
      available: false,
      fileName: shortcutFileName,
      reason:
        'Не задан VANE_PUBLIC_ORIGIN: команда должна ссылаться на HTTPS-адрес Vane.',
    };
  }

  let buffer: Buffer;
  try {
    buffer = await fs.readFile(path.join(shortcutDir(), shortcutFileName));
  } catch {
    return {
      available: false,
      fileName: shortcutFileName,
      reason:
        'Файл команды не найден на сервере. Его нужно изготовить и подписать в Apple Shortcuts на Mac.',
    };
  }

  const inspection = inspectShortcut(buffer);

  if (!inspection.signed) {
    return {
      available: false,
      fileName: shortcutFileName,
      reason: inspection.reason,
    };
  }

  return {
    available: true,
    fileName: shortcutFileName,
    bytes: inspection.bytes,
  };
};

/**
 * Размеры изображения из заголовка — нужны для превью и для проверки
 * «картинка не мусор». Пиксели здесь не декодируются.
 */
import type { IntakeKind } from './sniff';

export type Dimensions = { width: number; height: number };

export const imageDimensions = (
  buf: Buffer,
  kind: IntakeKind,
): Dimensions | null => {
  if (kind === 'image/png') {
    if (buf.length < 24 || buf.toString('latin1', 12, 16) !== 'IHDR') return null;
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    if (!width || !height) return null;
    return { width, height };
  }

  if (kind === 'image/jpeg') {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) {
        i++;
        continue;
      }
      const marker = buf[i + 1];
      // Байты заполнения: несколько 0xFF подряд и 0xFF00 внутри данных.
      if (marker === 0xff || marker === 0x00) {
        i++;
        continue;
      }
      if (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        ![0xc4, 0xc8, 0xcc].includes(marker)
      ) {
        const height = buf.readUInt16BE(i + 5);
        const width = buf.readUInt16BE(i + 7);
        if (!width || !height) return null;
        return { width, height };
      }
      const length = buf.readUInt16BE(i + 2);
      if (length < 2) return null;
      i += 2 + length;
    }
  }

  return null;
};

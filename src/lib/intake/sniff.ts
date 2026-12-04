/**
 * Определение типа файла по содержимому.
 *
 * Заявленный `Content-Type` и расширение не считаются доказательством:
 * iPhone и Shortcuts присылают по-разному (`audio/mp4`, `audio/x-m4a`,
 * `application/octet-stream`). Тип определяется по сигнатуре, а заявленный
 * тип используется только как подсказка.
 */

export type IntakeKind = 'image/png' | 'image/jpeg' | 'audio/mp4';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const startsWith = (buf: Buffer, bytes: number[]): boolean =>
  buf.length >= bytes.length && bytes.every((b, i) => buf[i] === b);

/** JPEG: FF D8 FF. */
const isJpeg = (buf: Buffer): boolean =>
  buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;

const isPng = (buf: Buffer): boolean => startsWith(buf, PNG_SIGNATURE);

/** ISO BMFF (MP4/M4A): 4 байта размера, затем 'ftyp', затем бренд. */
const isoBrand = (buf: Buffer): string | null => {
  if (buf.length < 12) return null;
  if (buf.toString('latin1', 4, 8) !== 'ftyp') return null;
  return buf.toString('latin1', 8, 12);
};

const ISO_AUDIO_BRANDS = ['M4A ', 'M4B ', 'mp42', 'mp41', 'isom', 'iso2', 'dash'];

const isIsoBmff = (buf: Buffer): boolean => {
  const brand = isoBrand(buf);
  return brand !== null && ISO_AUDIO_BRANDS.includes(brand);
};

/**
 * HEIC/HEIF — самый частый формат фото с iPhone.
 *
 * Он не принимается в этапе 1 намеренно (спецификация ограничивает импорт
 * PNG/JPEG), но отдельное распознавание нужно, чтобы вместо общего
 * «неподдерживаемый файл» вернуть объяснение: скриншоты iPhone — PNG, а
 * фотографии — HEIC, и для фото нужен другой путь.
 */
export const isHeic = (buf: Buffer): boolean => {
  const brand = isoBrand(buf);
  if (!brand) return false;
  return ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1'].includes(
    brand,
  );
};

/** Распознать тип по содержимому. `null` — неподдерживаемый файл. */
export const sniffKind = (buf: Buffer): IntakeKind | null => {
  if (isPng(buf)) return 'image/png';
  if (isJpeg(buf)) return 'image/jpeg';
  if (isIsoBmff(buf)) return 'audio/mp4';
  return null;
};

/** Это изображение? */
export const isImageKind = (kind: IntakeKind): boolean =>
  kind === 'image/png' || kind === 'image/jpeg';

/**
 * Проверить, что PNG/JPEG действительно декодируется по структуре:
 * у PNG должен быть корректный IHDR, у JPEG — маркер SOF.
 *
 * Полное декодирование здесь не делается: это проверка «не мусор под видом
 * картинки» до передачи в vision на этапе 2. Декодирование пикселей —
 * отдельная проверка этапа 2.
 */
export const looksLikeDecodableImage = (buf: Buffer, kind: IntakeKind): boolean => {
  if (kind === 'image/png') {
    if (buf.length < 33) return false;
    // Первый чанк после сигнатуры всегда IHDR с ненулевыми размерами.
    if (buf.toString('latin1', 12, 16) !== 'IHDR') return false;
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    return width > 0 && height > 0 && width <= 65535 && height <= 65535;
  }

  if (kind === 'image/jpeg') {
    // Ищем маркер начала кадра (SOF0..SOF15, кроме DHT/JPG/DAC).
    // Перед маркером допустимы байты заполнения 0xFF — пропускаем их.
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) {
        i++;
        continue;
      }
      const marker = buf[i + 1];
      if (marker === 0xff || marker === 0x00) {
        i++;
        continue;
      }
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        const height = buf.readUInt16BE(i + 5);
        const width = buf.readUInt16BE(i + 7);
        return width > 0 && height > 0;
      }
      const length = buf.readUInt16BE(i + 2);
      if (length < 2) return false;
      i += 2 + length;
    }
    return false;
  }

  return false;
};

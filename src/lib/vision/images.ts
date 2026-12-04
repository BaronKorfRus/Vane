/**
 * Разбор и проверка изображений из запроса.
 *
 * Спецификация: принимаются только base64 data-URL PNG и JPEG, максимум три
 * штуки, до 2 МиБ каждое после декодирования, до 9 МиБ суммарно. Заявленный
 * MIME не считается доказательством — содержимое сверяется с сигнатурой.
 *
 * Проверки идут ДО вызова vision-провайдера, чтобы не платить за запрос,
 * который всё равно будет отклонён.
 */
import { VisionError } from './errors';
import { MAX_IMAGE_BYTES, MAX_IMAGES } from './limits';
import { imageDimensions } from '../intake/dimensions';
import { looksLikeDecodableImage } from '../intake/sniff';

export type ParsedImage = {
  /** Позиция в порядке прикрепления, с единицы: так её видит пользователь. */
  index: number;
  mime: 'image/png' | 'image/jpeg';
  buffer: Buffer;
  /** Полный data-URL: провайдеру он передаётся без пересборки. */
  dataUrl: string;
};

const DATA_URL = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/]+={0,2})$/;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const isPng = (buf: Buffer): boolean =>
  buf.length >= 8 && buf.subarray(0, 8).equals(PNG_SIGNATURE);

const isJpeg = (buf: Buffer): boolean =>
  buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;

/**
 * Строгий base64: Node прощает многое, поэтому проверяем длину и алфавит до
 * декодирования. `Buffer.from(x, 'base64')` молча отбрасывает мусор, из-за
 * чего испорченное изображение выглядело бы валидным.
 */
const decodeBase64 = (payload: string): Buffer => {
  if (payload.length === 0 || payload.length % 4 !== 0) {
    throw new VisionError('invalid_request', 'Invalid base64 payload');
  }

  const buffer = Buffer.from(payload, 'base64');

  // Пересборка должна дать ту же строку: иначе были символы вне алфавита.
  if (buffer.toString('base64') !== payload) {
    throw new VisionError('invalid_request', 'Invalid base64 payload');
  }

  return buffer;
};

export type ParseImagesOptions = {
  maxTotalBytes?: number;
};

export const parseImageDataUrls = (
  input: unknown,
  options: ParseImagesOptions = {},
): ParsedImage[] => {
  if (input === undefined || input === null) return [];

  if (!Array.isArray(input)) {
    throw new VisionError('invalid_request', 'images must be an array');
  }

  if (input.length > MAX_IMAGES) {
    throw new VisionError(
      'invalid_request',
      `At most ${MAX_IMAGES} images per request`,
    );
  }

  const parsed: ParsedImage[] = [];
  let total = 0;

  input.forEach((value, position) => {
    if (typeof value !== 'string') {
      throw new VisionError('invalid_request', 'Image must be a data URL');
    }

    const match = DATA_URL.exec(value);

    if (!match) {
      throw new VisionError(
        'invalid_request',
        'Only PNG and JPEG base64 data URLs are accepted',
      );
    }

    const mime = match[1] as 'image/png' | 'image/jpeg';
    const buffer = decodeBase64(match[2]);

    if (buffer.length > MAX_IMAGE_BYTES) {
      throw new VisionError(
        'too_large',
        `Image exceeds ${MAX_IMAGE_BYTES} bytes`,
      );
    }

    const matchesClaim = mime === 'image/png' ? isPng(buffer) : isJpeg(buffer);

    if (!matchesClaim) {
      throw new VisionError(
        'invalid_request',
        'Image content does not match the declared format',
      );
    }

    // Сигнатуры мало: обрезанный файл провайдер не распознает, а платить за
    // запрос уже придётся. Структура (IHDR у PNG, SOF у JPEG) и ненулевые
    // размеры проверяются тем же кодом, что и импорт с iPhone.
    if (!looksLikeDecodableImage(buffer, mime) || !imageDimensions(buffer, mime)) {
      throw new VisionError(
        'invalid_request',
        'Image is truncated or has no readable dimensions',
      );
    }

    total += buffer.length;

    if (options.maxTotalBytes !== undefined && total > options.maxTotalBytes) {
      throw new VisionError('too_large', 'Total images size exceeds the limit');
    }

    parsed.push({ index: position + 1, mime, buffer, dataUrl: value });
  });

  return parsed;
};

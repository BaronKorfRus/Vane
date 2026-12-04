/**
 * Клиентская сторона прикрепления изображений.
 *
 * Чистые решения (какие файлы брать, до какого размера уменьшать, в каком
 * формате кодировать) вынесены из компонентов, чтобы их можно было проверить
 * без браузера. Сами canvas-операции остаются в `downscaleBrowserImage`.
 *
 * Изображение НЕ загружается в `/api/uploads`: оно уменьшается в браузере и
 * уходит в теле запроса как data-URL. Так на сервер попадает только то, что
 * действительно нужно vision-модели.
 */
import { CLIENT_JPEG_QUALITY, CLIENT_MAX_IMAGE_EDGE, MAX_IMAGES } from './limits';

export type PickedFile = { name: string; type: string };

export type PickOptions = {
  /** Сколько изображений уже прикреплено. */
  existing?: number;
  max?: number;
};

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg']);

/** PNG и JPEG из выбора или вставки; лишние сверх лимита отбрасываются. */
export const pickImageFiles = <T extends PickedFile>(
  files: T[],
  { existing = 0, max = MAX_IMAGES }: PickOptions = {},
): T[] => {
  const room = Math.max(0, max - existing);

  return files.filter((file) => IMAGE_TYPES.has(file.type)).slice(0, room);
};

export type ScaledSize = { width: number; height: number };

/**
 * Размер после уменьшения: длинная сторона не больше 1568 px, пропорции
 * сохраняются, маленькое изображение не растягивается.
 */
export const computeImageScale = (
  width: number,
  height: number,
  limit = CLIENT_MAX_IMAGE_EDGE,
): ScaledSize => {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    // Нулевые размеры бывают у файла, который браузер не смог прочитать:
    // пусть получится минимальный валидный размер, а не NaN в data-URL.
    return { width: 1, height: 1 };
  }

  const longest = Math.max(width, height);

  if (longest <= limit) {
    return { width, height };
  }

  const ratio = limit / longest;

  return {
    width: Math.max(1, Math.round(width * ratio)),
    height: Math.max(1, Math.round(height * ratio)),
  };
};

/**
 * Формат отправки. PNG с прозрачностью сохраняет PNG — иначе прозрачные
 * участки стали бы чёрными; остальное идёт в JPEG q0.85, как в спецификации.
 */
export const encodeImage = ({
  type,
  hasAlpha,
}: {
  type: string;
  hasAlpha: boolean;
}): 'image/png' | 'image/jpeg' =>
  type === 'image/png' && hasAlpha ? 'image/png' : 'image/jpeg';

export const JPEG_QUALITY = CLIENT_JPEG_QUALITY;

/**
 * Уменьшение и кодирование в браузере.
 *
 * Через `createImageBitmap` и canvas: исходный файл не меняется, в памяти
 * остаётся только уменьшенная копия. Ошибки чтения пробрасываются — вызывающий
 * код показывает сообщение и не отправляет изображение.
 */
export const downscaleBrowserImage = async (
  file: Blob,
): Promise<{ dataUrl: string; mime: 'image/png' | 'image/jpeg' }> => {
  const bitmap = await createImageBitmap(file);

  try {
    const { width, height } = computeImageScale(bitmap.width, bitmap.height);

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;

    const context = canvas.getContext('2d');

    if (!context) {
      throw new Error('Canvas is not available');
    }

    context.drawImage(bitmap, 0, 0, width, height);

    const mime = encodeImage({
      type: file.type,
      hasAlpha: file.type === 'image/png' && hasAlphaPixels(context, width, height),
    });

    return {
      dataUrl: canvas.toDataURL(mime, JPEG_QUALITY),
      mime,
    };
  } finally {
    bitmap.close?.();
  }
};

/** Есть ли в изображении хоть один пиксель с прозрачностью. */
const hasAlphaPixels = (
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
): boolean => {
  const { data } = context.getImageData(0, 0, width, height);

  for (let i = 3; i < data.length; i += 4) {
    if (data[i] !== 255) return true;
  }

  return false;
};

import { NextResponse } from 'next/server';
import { checkIntakeAccess } from '@/lib/intake/access';
import { BodyTooLargeError, readBodyWithLimit } from '@/lib/intake/body';
import { imageDimensions } from '@/lib/intake/dimensions';
import { publicOrigin } from '@/lib/iphone/shortcut';
import {
  MAX_AUDIO_BYTES,
  MAX_BODY_BYTES,
  MAX_IMAGE_BYTES,
  MAX_IMAGES,
} from '@/lib/intake/limits';
import {
  multipartBoundary,
  parseMultipart,
} from '@/lib/intake/multipart';
import {
  isHeic,
  isImageKind,
  looksLikeDecodableImage,
  sniffKind,
  type IntakeKind,
} from '@/lib/intake/sniff';
import { purgeExpiredIntakes, saveIntake } from '@/lib/intake/store';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

type Accepted = {
  kind: IntakeKind;
  buffer: Buffer;
  width?: number;
  height?: number;
};

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  NextResponse.json(body, {
    status,
    headers: {
      'cache-control': 'no-store',
      ...headers,
    },
  });

/**
 * Импорт вложения с iPhone: один M4A или до трёх PNG/JPEG.
 *
 * Ответ — одноразовый токен черновика. Файлы лежат на сервере до первого
 * получения или до истечения TTL. Само получение — GET /api/intake/[token].
 *
 * Поиск здесь не запускается: это только черновик.
 */
export const POST = async (req: Request) => {
  const access = checkIntakeAccess(req);
  if (!access.ok) {
    return json({ message: access.message }, access.status);
  }

  let raw: Buffer;
  try {
    raw = await readBodyWithLimit(req, MAX_BODY_BYTES);
  } catch (err) {
    if (err instanceof BodyTooLargeError) {
      return json(
        { message: `Body exceeds ${MAX_BODY_BYTES} bytes` },
        413,
      );
    }
    throw err;
  }

  if (raw.length === 0) {
    return json({ message: 'Empty body' }, 400);
  }

  const contentType = req.headers.get('content-type') ?? '';
  let parts: { data: Buffer }[];

  if (/^multipart\/form-data/i.test(contentType)) {
    const boundary = multipartBoundary(contentType);
    const parsed = boundary ? parseMultipart(raw, boundary) : null;
    if (!parsed) {
      return json({ message: 'Malformed multipart body' }, 400);
    }

    // В multipart попадают и обычные текстовые поля формы (например, имя
    // команды). Файлами считаются только части с `filename`; остальное
    // игнорируется, а не превращается в «неподдерживаемый файл».
    parts = parsed.filter((p) => p.filename !== undefined && p.data.length > 0);
  } else if (
    /^image\/(png|jpeg)$/i.test(contentType) ||
    /^audio\/(mp4|x-m4a|m4a)$/i.test(contentType) ||
    /^application\/octet-stream$/i.test(contentType)
  ) {
    // Shortcuts умеет отправлять тело файла напрямую, без multipart.
    parts = [{ data: raw }];
  } else {
    return json({ message: 'Unsupported content type' }, 415);
  }

  if (parts.length === 0) {
    return json({ message: 'No files in request' }, 400);
  }

  const images: Accepted[] = [];
  const audios: Accepted[] = [];
  let totalBytes = 0;

  for (const part of parts) {
    const kind = sniffKind(part.data);

    if (!kind) {
      if (isHeic(part.data)) {
        return json(
          {
            message:
              'HEIC/HEIF не принимается. Скриншот iPhone сохраняется как PNG; для фотографии выберите формат «Самое совместимое» или сделайте снимок экрана.',
          },
          415,
        );
      }

      return json(
        { message: 'Unsupported file: only PNG, JPEG and M4A are accepted' },
        415,
      );
    }

    const limit = isImageKind(kind) ? MAX_IMAGE_BYTES : MAX_AUDIO_BYTES;
    if (part.data.length > limit) {
      return json(
        {
          message: isImageKind(kind)
            ? `Image exceeds ${MAX_IMAGE_BYTES} bytes`
            : `Audio exceeds ${MAX_AUDIO_BYTES} bytes`,
        },
        413,
      );
    }

    totalBytes += part.data.length;
    if (totalBytes > MAX_BODY_BYTES) {
      return json({ message: `Total size exceeds ${MAX_BODY_BYTES} bytes` }, 413);
    }

    if (isImageKind(kind)) {
      if (!looksLikeDecodableImage(part.data, kind)) {
        return json({ message: 'Image is not decodable' }, 415);
      }
      const dims = imageDimensions(part.data, kind);
      if (!dims) {
        return json({ message: 'Cannot read image dimensions' }, 415);
      }
      images.push({ kind, buffer: part.data, ...dims });
    } else {
      audios.push({ kind, buffer: part.data });
    }
  }

  if (images.length > MAX_IMAGES) {
    return json(
      { message: `At most ${MAX_IMAGES} images per draft` },
      413,
    );
  }

  if (audios.length > 1) {
    return json({ message: 'At most one audio file per draft' }, 413);
  }

  if (images.length > 0 && audios.length > 0) {
    return json(
      { message: 'Send either images or one audio file, not both' },
      400,
    );
  }

  try {
    await purgeExpiredIntakes();
    const result = await saveIntake(
      audios.length > 0 ? audios : images,
    );

    if (!result.ok) {
      return json({ message: result.message }, result.status);
    }

    return json({
      token: result.meta.token,
      expiresAt: new Date(result.meta.expiresAt).toISOString(),
      items: result.meta.items.map((item) => ({
        index: item.index,
        kind: item.kind,
        bytes: item.bytes,
        width: item.width,
        height: item.height,
      })),
      // Относительный путь для браузера и абсолютный URL для Shortcuts:
      // команда открывает страницу черновика в Safari, поэтому ей нужен
      // полный адрес, собранный из настроенного HTTPS-origin.
      draftPath: `/drafts/${result.meta.token}`,
      draftUrl: publicOrigin()
        ? `${publicOrigin()}/drafts/${result.meta.token}`
        : null,
    });
  } catch (err) {
    console.error('Intake save failed:', err);
    return json({ message: 'Failed to store the draft' }, 500);
  }
};

export const GET = async () =>
  json(
    {
      message:
        'POST a PNG/JPEG/M4A to create a one-time draft; fetch it once at /api/intake/<token>',
    },
    405,
    { allow: 'POST' },
  );

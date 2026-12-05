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
import { INTAKE_HELP_PATH } from '@/lib/intake/help';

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
 * Абсолютный адрес для команды «Поделиться».
 *
 * Основа — настроенный `VANE_PUBLIC_ORIGIN`; если он пуст, берём origin самого
 * запроса (за Nginx это `X-Forwarded-*`). Команда должна получить готовый
 * адрес и открыть его как есть: склейка `origin + путь` в самой команде —
 * источник прошлой ошибки, когда открывалась главная без черновика.
 */
const absoluteUrl = (req: Request, pathname: string): string => {
  const configured = publicOrigin();
  if (configured) return `${configured}${pathname}`;

  const host =
    req.headers.get('x-forwarded-host') ?? req.headers.get('host') ?? '';
  const proto = (
    req.headers.get('x-forwarded-proto') ??
    new URL(req.url).protocol.replace(':', '')
  )
    .trim()
    .toLowerCase();

  return host ? `${proto}://${host}${pathname}` : pathname;
};

/**
 * Ошибка импорта: короткое сообщение и куда идти дальше.
 *
 * `openUrl` указывает на страницу помощи: команда открывает его, когда
 * черновик не создан, поэтому пользователь видит инструкцию, а не пустую
 * главную страницу. Страница статическая и токена не содержит.
 */
const failure = (req: Request, message: string, status: number) => {
  const help = absoluteUrl(req, INTAKE_HELP_PATH);
  return json(
    { ok: false, message, helpUrl: help, openUrl: help },
    status,
  );
};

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
    // Тело пустое — обычно повторный запуск команды, когда вложение уже
    // отправлено. Отвечаем не голым 400, а текстом и адресом справки.
    return failure(
      req,
      'Вложение не пришло: команда получила пустой файл. Поделитесь файлом из «Фото» или «Файлов» ещё раз.',
      400,
    );
  }

  const contentType = req.headers.get('content-type') ?? '';
  let parts: { data: Buffer }[];

  if (/^multipart\/form-data/i.test(contentType)) {
    const boundary = multipartBoundary(contentType);
    const parsed = boundary ? parseMultipart(raw, boundary) : null;
    if (!parsed) {
      return failure(
        req,
        'Не удалось прочитать вложение из «Поделиться». Поделитесь файлом ещё раз; если ошибка повторяется — откройте справку.',
        400,
      );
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
    return failure(
      req,
      `Команда отправила файл с типом «${contentType || 'без типа'}». Vane принимает изображения PNG/JPEG и аудио M4A; откройте справку по установке команды.`,
      415,
    );
  }

  if (parts.length === 0) {
    // Текстовые поля пришли, а файла нет: команда не передала вложение.
    return failure(
      req,
      'В запросе нет файла: команда «Поделиться» не передала вложение. Проверьте, что файл выбран в команде, и повторите.',
      400,
    );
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
        return failure(
          req,
          'Изображение не читается: файл повреждён или это не PNG/JPEG. Поделитесь скриншотом ещё раз.',
          415,
        );
      }
      const dims = imageDimensions(part.data, kind);
      if (!dims) {
        return failure(
          req,
          'Не удалось определить размер изображения. Поделитесь скриншотом ещё раз.',
          415,
        );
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
      ok: true,
      token: result.meta.token,
      expiresAt: new Date(result.meta.expiresAt).toISOString(),
      items: result.meta.items.map((item) => ({
        index: item.index,
        kind: item.kind,
        bytes: item.bytes,
        width: item.width,
        height: item.height,
      })),
      // Относительный путь для браузера и абсолютный адрес для команды.
      // `openUrl` — единственное поле, которое открывает Shortcuts: это
      // готовый абсолютный адрес, склеивать его с origin в команде не нужно.
      draftPath: `/drafts/${result.meta.token}`,
      openUrl: absoluteUrl(req, `/drafts/${result.meta.token}`),
      draftUrl: absoluteUrl(req, `/drafts/${result.meta.token}`),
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

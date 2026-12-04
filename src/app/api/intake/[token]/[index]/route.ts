import { NextResponse } from 'next/server';
import { checkIntakeAccess } from '@/lib/intake/access';
import { readClaimedFile } from '@/lib/intake/store';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Одноразовая отдача файла черновика.
 *
 * Ссылка содержит токен и идентификатор получения. Файл удаляется сразу
 * после чтения, поэтому второй запрос по той же ссылке получает 404.
 * `no-store` обязателен: иначе браузер или прокси сохранит вложение.
 */
export const GET = async (
  req: Request,
  ctx: { params: Promise<{ token: string; index: string }> },
) => {
  const access = checkIntakeAccess(req);
  if (!access.ok) {
    return NextResponse.json(
      { message: access.message },
      { status: access.status, headers: { 'cache-control': 'no-store' } },
    );
  }

  const { token, index } = await ctx.params;
  const claimId = new URL(req.url).searchParams.get('claim') ?? '';
  const parsedIndex = Number(index);

  if (!Number.isInteger(parsedIndex) || parsedIndex < 0) {
    return NextResponse.json(
      { message: 'Invalid attachment index' },
      { status: 400, headers: { 'cache-control': 'no-store' } },
    );
  }

  const file = await readClaimedFile(token, claimId, parsedIndex);

  if (!file) {
    return NextResponse.json(
      { message: 'Attachment not found, already fetched, or expired' },
      { status: 404, headers: { 'cache-control': 'no-store' } },
    );
  }

  const downloadName = file.kind === 'audio/mp4' ? 'audio.m4a' : `image-${parsedIndex}`;

  return new NextResponse(new Uint8Array(file.buffer), {
    status: 200,
    headers: {
      'content-type': file.kind,
      'content-length': String(file.buffer.length),
      'cache-control': 'no-store, no-cache, must-revalidate, private',
      'content-disposition': `inline; filename="${downloadName}"`,
      'x-content-type-options': 'nosniff',
    },
  });
};

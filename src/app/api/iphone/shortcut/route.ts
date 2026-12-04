import fs from 'node:fs/promises';
import path from 'node:path';
import { NextResponse } from 'next/server';
import {
  publicOrigin,
  readShortcutStatus,
  shortcutDir,
  shortcutFileName,
} from '@/lib/iphone/shortcut';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Отдать подписанный файл команды.
 *
 * Неподписанный файл не отдаётся никогда: iOS его не установит, а
 * пользователь получил бы «готовую» команду, которая не работает.
 */
export const GET = async () => {
  const origin = publicOrigin();
  const status = await readShortcutStatus(origin);

  if (!status.available) {
    return NextResponse.json(
      { message: status.reason, fileName: status.fileName },
      { status: 503, headers: { 'cache-control': 'no-store' } },
    );
  }

  const filePath = path.join(shortcutDir(), shortcutFileName);

  try {
    const buffer = await fs.readFile(filePath);
    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'content-type': 'application/octet-stream',
        'content-length': String(buffer.length),
        'content-disposition': `attachment; filename="${shortcutFileName}"`,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
    });
  } catch {
    return NextResponse.json(
      { message: 'Shortcut could not be read' },
      { status: 503, headers: { 'cache-control': 'no-store' } },
    );
  }
};

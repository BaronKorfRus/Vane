import { NextResponse } from 'next/server';
import { publicOrigin, readShortcutStatus } from '@/lib/iphone/shortcut';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Состояние раздела «iPhone»: адрес сервера и готовность команды.
 * Секретов здесь нет.
 */
export const GET = async () => {
  const origin = publicOrigin();
  const shortcut = await readShortcutStatus(origin);

  return NextResponse.json(
    {
      origin: origin || null,
      shortcut: {
        available: shortcut.available,
        fileName: shortcut.fileName,
        reason: shortcut.available ? undefined : shortcut.reason,
      },
    },
    { headers: { 'cache-control': 'no-store' } },
  );
};

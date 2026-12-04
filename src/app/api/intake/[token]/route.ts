import { NextResponse } from 'next/server';
import { checkIntakeAccess } from '@/lib/intake/access';
import { claimIntake } from '@/lib/intake/store';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Получить одноразовый черновик.
 *
 * Первый GET атомарно забирает запись и возвращает манифест. Файлы отдаются
 * отдельными одноразовыми ссылками внутри этого манифеста: так превью
 * работает без base64 в JSON и без второго «забора» черновика.
 *
 * Повторный GET того же токена возвращает 404/410 — запись уже забрана.
 */
export const GET = async (
  req: Request,
  ctx: { params: Promise<{ token: string }> },
) => {
  const access = checkIntakeAccess(req);
  if (!access.ok) {
    return NextResponse.json(
      { message: access.message },
      { status: access.status, headers: { 'cache-control': 'no-store' } },
    );
  }

  const { token } = await ctx.params;
  const claim = await claimIntake(token);

  if (!claim) {
    return NextResponse.json(
      { message: 'Draft not found, already used, or expired' },
      { status: 404, headers: { 'cache-control': 'no-store' } },
    );
  }

  const claimId = claim.dir.split('.claimed-').pop() ?? '';

  return NextResponse.json(
    {
      token,
      claim: claimId,
      expiresAt: new Date(claim.meta.expiresAt).toISOString(),
      items: claim.meta.items.map((item) => ({
        index: item.index,
        kind: item.kind,
        bytes: item.bytes,
        width: item.width,
        height: item.height,
        url: `/api/intake/${token}/${item.index}?claim=${claimId}`,
      })),
    },
    { headers: { 'cache-control': 'no-store' } },
  );
};

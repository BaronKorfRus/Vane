import db from '@/lib/db';
import { chats, messages } from '@/lib/db/schema';
import { sql } from 'drizzle-orm';

/**
 * Список чатов.
 *
 * Без параметров — прежний полный список в прежнем порядке. С `limit` —
 * недавние чаты по времени последнего запроса (уточнение в старом чате
 * поднимает его наверх); лимит ограничен, чтобы панель не тянула всю историю.
 */
export const GET = async (req: Request) => {
  try {
    const url = new URL(req.url);
    const rawLimit = url.searchParams.get('limit');

    if (rawLimit === null) {
      let chats = await db.query.chats.findMany();
      chats = chats.reverse();
      return Response.json({ chats: chats }, { status: 200 });
    }

    const parsed = Number(rawLimit);
    const limit = Number.isInteger(parsed)
      ? Math.min(Math.max(parsed, 1), 50)
      : 10;

    const chatRows = await db.query.chats.findMany();
    const lastQuery = await db
      .select({
        chatId: messages.chatId,
        lastAt: sql<string>`max(${messages.createdAt})`,
      })
      .from(messages)
      .groupBy(messages.chatId);

    const lastAt = new Map(
      lastQuery.map((row) => [row.chatId, row.lastAt ?? ''] as const),
    );

    const recent = [...chatRows]
      .sort((a, b) => {
        const aTime = lastAt.get(a.id) || a.createdAt;
        const bTime = lastAt.get(b.id) || b.createdAt;
        return bTime.localeCompare(aTime);
      })
      .slice(0, limit);

    return Response.json({ chats: recent }, { status: 200 });
  } catch (err) {
    console.error('Error in getting chats: ', err);
    return Response.json(
      { message: 'An error has occurred.' },
      { status: 500 },
    );
  }
};

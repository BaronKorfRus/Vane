/**
 * Хранилище сообщений поискового агента.
 *
 * Вынесено за интерфейс по двум причинам:
 *   1. агент проверяется без SQLite и без нативной сборки `better-sqlite3`;
 *   2. повторная генерация должна читать сохранённый шаг расшифровки ДО
 *      замены ответа — это правило проще удержать, когда запись и чтение
 *      идут через один объект.
 *
 * Реализация по умолчанию (`createDbMessageStore`) подключается лениво:
 * импорт `better-sqlite3` происходит только когда она действительно нужна.
 */
import type { Block } from '@/lib/types';

export type StoredMessage = {
  id: number;
  responseBlocks: Block[] | null;
};

export type MessageStore = {
  /** Найти сообщение; повторная генерация идёт по нему. */
  findMessage(chatId: string, messageId: string): Promise<StoredMessage | undefined>;
  /** Начать (или перезапустить) ответ: очистить блоки и пометить answering. */
  beginAnswer(input: {
    chatId: string;
    messageId: string;
    backendId: string;
    query: string;
  }): Promise<void>;
  /** Прочитать блоки, сохранённые прошлым ответом, до их замены. */
  readBlocks(chatId: string, messageId: string): Promise<Block[]>;
  /**
   * Расшифровки прошлых ходов чата — строго до `upToMessageId`.
   *
   * Нужны только модели ответа на уточняющий вопрос: текст со скриншота уже
   * сохранён в шагах прошлых ответов, второго vision-вызова нет, а в поиск
   * эти строки не идут.
   */
  readChatTranscripts(
    chatId: string,
    upToMessageId?: string,
  ): Promise<string[]>;
  /** Сохранить готовый ответ. */
  finishAnswer(input: {
    chatId: string;
    messageId: string;
    blocks: Block[];
  }): Promise<void>;
};

/** Реализация на SQLite приложения. Импорт нативный, поэтому ленивый. */
export const createDbMessageStore = async (): Promise<MessageStore> => {
  const [{ default: db }, { messages }, { and, eq, gt }] = await Promise.all([
    import('@/lib/db'),
    import('@/lib/db/schema'),
    import('drizzle-orm'),
  ]);

  return {
    findMessage: (chatId, messageId) =>
      db.query.messages.findFirst({
        where: and(
          eq(messages.chatId, chatId),
          eq(messages.messageId, messageId),
        ),
      }),

    beginAnswer: async ({ chatId, messageId, backendId, query }) => {
      const exists = await db.query.messages.findFirst({
        where: and(
          eq(messages.chatId, chatId),
          eq(messages.messageId, messageId),
        ),
      });

      if (!exists) {
        await db.insert(messages).values({
          chatId,
          messageId,
          backendId,
          query,
          createdAt: new Date().toISOString(),
          status: 'answering',
          responseBlocks: [],
        });
        return;
      }

      // Повторная генерация: всё, что было после этого сообщения, относится
      // к отброшенной ветке.
      await db
        .delete(messages)
        .where(and(eq(messages.chatId, chatId), gt(messages.id, exists.id)))
        .execute();

      await db
        .update(messages)
        .set({ status: 'answering', backendId, responseBlocks: [] })
        .where(
          and(
            eq(messages.chatId, chatId),
            eq(messages.messageId, messageId),
          ),
        )
        .execute();

      // Ответ и все последующие сообщения заменены: старые векторы этого чата
      // больше не соответствуют истории и удаляются вместе с ней.
      void import('@/lib/history-index/singleton')
        .then(({ scheduleReindexChat }) => scheduleReindexChat(chatId))
        .catch((err) =>
          console.error('History reindex after rewrite failed:', err),
        );
    },

    readBlocks: async (chatId, messageId) => {
      const row = await db.query.messages.findFirst({
        where: and(
          eq(messages.chatId, chatId),
          eq(messages.messageId, messageId),
        ),
      });

      return (row?.responseBlocks ?? []) as Block[];
    },

    readChatTranscripts: async (chatId, upToMessageId) => {
      const rows = await db.query.messages.findMany({
        where: eq(messages.chatId, chatId),
        orderBy: messages.id,
      });

      const transcripts: string[] = [];

      for (const row of rows) {
        // Уточняющий вопрос ссылается на прошлые ходы, но не на свой же
        // ответ: его блоки ещё не сохранены, а при повторной генерации они
        // читаются отдельно. Иначе расшифровка попала бы в вложение дважды.
        if (upToMessageId && row.messageId === upToMessageId) break;

        for (const block of (row.responseBlocks ?? []) as Block[]) {
          if (block.type !== 'research') continue;

          for (const step of block.data.subSteps) {
            if (step.type === 'transcript' && step.text.trim().length > 0) {
              transcripts.push(step.text);
            }
          }
        }
      }

      return transcripts;
    },

    finishAnswer: async ({ chatId, messageId, blocks }) => {
      await db
        .update(messages)
        .set({ status: 'completed', responseBlocks: blocks })
        .where(
          and(
            eq(messages.chatId, chatId),
            eq(messages.messageId, messageId),
          ),
        )
        .execute();

      // Индекс обновляется в фоне: ответ уже отдан клиенту, задерживать его
      // расчётом вектора нельзя.
      void import('@/lib/history-index/singleton')
        .then(({ scheduleIndexMessage }) =>
          scheduleIndexMessage(chatId, messageId),
        )
        .catch((err) => console.error('History index update failed:', err));
    },
  };
};

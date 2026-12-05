/**
 * SQLite-хранилище индекса истории.
 *
 * Векторы лежат рядом с чатами; сравнение прямое, без внешней vector DB.
 * Все записи одного сообщения заменяются одной транзакцией, удаление чата
 * убирает его векторы в той же транзакции, что и сам чат.
 */
import { and, desc, eq, sql } from 'drizzle-orm';
import db from '@/lib/db';
import { chats, messages, chatEmbeddings } from '@/lib/db/schema';
import {
  buildDocuments,
  type HistoryDocument,
  type IndexableChat,
  type IndexableMessage,
} from './text';

export type StoredRow = {
  kind: string;
  chunk: number;
  text: string;
  revision: string;
  vector: Float32Array;
};

export type NewRow = {
  chatId: string;
  messageId: string;
  kind: string;
  chunk: number;
  text: string;
  revision: string;
  model: string;
  dim: number;
  vector: Buffer;
  updatedAt: string;
};

export type StoredVector = {
  chatId: string;
  text: string;
  vector: Float32Array;
};

const toChat = (row: typeof chats.$inferSelect): IndexableChat => ({
  id: row.id,
  title: row.title,
  createdAt: row.createdAt,
});

const toMessage = (
  row: typeof messages.$inferSelect,
): IndexableMessage => ({
  chatId: row.chatId,
  messageId: row.messageId,
  query: row.query,
  responseBlocks: row.responseBlocks as unknown[] | null,
  createdAt: row.createdAt,
});

const toVector = (buffer: Buffer): Float32Array => {
  const copy = new Float32Array(buffer.byteLength / 4);
  copy.set(
    new Float32Array(buffer.buffer, buffer.byteOffset, buffer.byteLength / 4),
  );
  return copy;
};

/** Документы всей истории для текстового поиска. */
export const collectDocuments = async (
  chatLimit = 1000,
  messageLimit = 5000,
): Promise<HistoryDocument[]> => {
  const chatRows = await db.query.chats.findMany({
    orderBy: desc(chats.createdAt),
    limit: chatLimit,
  });

  const messageRows = await db.query.messages.findMany({
    orderBy: desc(messages.id),
    limit: messageLimit,
  });

  const byChat = new Map<string, IndexableMessage[]>();

  for (const row of messageRows) {
    const list = byChat.get(row.chatId) ?? [];
    list.push(toMessage(row));
    byChat.set(row.chatId, list);
  }

  return chatRows.flatMap((chat) =>
    buildDocuments(toChat(chat), byChat.get(chat.id) ?? []),
  );
};

export const readChat = async (
  chatId: string,
): Promise<IndexableChat | undefined> => {
  const row = await db.query.chats.findFirst({ where: eq(chats.id, chatId) });
  return row ? toChat(row) : undefined;
};

export const readMessage = async (
  chatId: string,
  messageId: string,
): Promise<IndexableMessage | undefined> => {
  const row = await db.query.messages.findFirst({
    where: and(eq(messages.chatId, chatId), eq(messages.messageId, messageId)),
  });
  return row ? toMessage(row) : undefined;
};

export const listChats = async (
  limit: number,
  offset: number,
): Promise<IndexableChat[]> => {
  const rows = await db.query.chats.findMany({
    orderBy: desc(chats.createdAt),
    limit,
    offset,
  });
  return rows.map(toChat);
};

export const listMessages = async (
  limit: number,
  offset: number,
): Promise<IndexableMessage[]> => {
  const rows = await db.query.messages.findMany({
    orderBy: desc(messages.id),
    limit,
    offset,
  });
  return rows.map(toMessage);
};

export const listMessagesByChat = async (
  chatId: string,
): Promise<IndexableMessage[]> => {
  const rows = await db.query.messages.findMany({
    where: eq(messages.chatId, chatId),
    orderBy: messages.id,
  });
  return rows.map(toMessage);
};

/** Текущие строки одного сообщения (или заголовка при пустом messageId). */
export const readRows = async (
  chatId: string,
  messageId: string,
  model: string,
): Promise<StoredRow[]> => {
  const rows = await db
    .select({
      kind: chatEmbeddings.kind,
      chunk: chatEmbeddings.chunk,
      text: chatEmbeddings.text,
      revision: chatEmbeddings.revision,
      vector: chatEmbeddings.vector,
    })
    .from(chatEmbeddings)
    .where(
      and(
        eq(chatEmbeddings.chatId, chatId),
        eq(chatEmbeddings.messageId, messageId),
        eq(chatEmbeddings.model, model),
      ),
    );

  return rows.map((row) => ({
    kind: row.kind,
    chunk: row.chunk,
    text: row.text,
    revision: row.revision,
    vector: toVector(row.vector),
  }));
};

/** Заменить все строки сообщения одной транзакцией. */
export const replaceRows = async (
  chatId: string,
  messageId: string,
  model: string,
  rows: NewRow[],
): Promise<void> => {
  db.transaction((tx) => {
    tx.delete(chatEmbeddings)
      .where(
        and(
          eq(chatEmbeddings.chatId, chatId),
          eq(chatEmbeddings.messageId, messageId),
          eq(chatEmbeddings.model, model),
        ),
      )
      .run();

    if (rows.length > 0) {
      tx.insert(chatEmbeddings).values(rows).run();
    }
  });
};

export const deleteTargetRows = async (
  chatId: string,
  messageId: string,
  model: string,
): Promise<void> => {
  await db
    .delete(chatEmbeddings)
    .where(
      and(
        eq(chatEmbeddings.chatId, chatId),
        eq(chatEmbeddings.messageId, messageId),
        eq(chatEmbeddings.model, model),
      ),
    )
    .execute();
};

export const deleteChatRows = async (chatId: string): Promise<void> => {
  await db
    .delete(chatEmbeddings)
    .where(eq(chatEmbeddings.chatId, chatId))
    .execute();
};

/** Векторы текущей модели для смыслового поиска. */
export const getCurrentVectors = async (
  model: string,
  limit = 20_000,
): Promise<StoredVector[]> => {
  const rows = await db
    .select({
      chatId: chatEmbeddings.chatId,
      text: chatEmbeddings.text,
      vector: chatEmbeddings.vector,
    })
    .from(chatEmbeddings)
    .where(eq(chatEmbeddings.model, model))
    .limit(limit);

  return rows.map((row) => ({
    chatId: row.chatId,
    text: row.text,
    vector: toVector(row.vector),
  }));
};

/** Сколько целей индексирования и сколько уже имеют строки текущей модели. */
export const countTargets = async (
  model: string,
): Promise<{ total: number; indexed: number }> => {
  const [chatCount] = await db
    .select({ value: sql<number>`count(*)` })
    .from(chats);
  const [messageCount] = await db
    .select({ value: sql<number>`count(*)` })
    .from(messages);
  const [indexed] = await db
    .select({
      value: sql<number>`count(distinct ${chatEmbeddings.chatId} || ':' || ${chatEmbeddings.messageId})`,
    })
    .from(chatEmbeddings)
    .where(eq(chatEmbeddings.model, model));

  return {
    total: Number(chatCount?.value ?? 0) + Number(messageCount?.value ?? 0),
    indexed: Number(indexed?.value ?? 0),
  };
};

/** Удалить векторы чата в той же транзакции, что и сам чат. */
export const deleteChatWithVectors = async (chatId: string): Promise<void> => {
  db.transaction((tx) => {
    tx.delete(chatEmbeddings)
      .where(eq(chatEmbeddings.chatId, chatId))
      .run();
    tx.delete(messages).where(eq(messages.chatId, chatId)).run();
    tx.delete(chats).where(eq(chats.id, chatId)).run();
  });
};

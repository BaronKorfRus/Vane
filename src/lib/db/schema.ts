import { sql } from 'drizzle-orm';
import { text, integer, sqliteTable, blob } from 'drizzle-orm/sqlite-core';
import { Block } from '../types';
import { SearchSources } from '../agents/search/types';

export const messages = sqliteTable('messages', {
  id: integer('id').primaryKey(),
  messageId: text('messageId').notNull(),
  chatId: text('chatId').notNull(),
  backendId: text('backendId').notNull(),
  query: text('query').notNull(),
  createdAt: text('createdAt').notNull(),
  responseBlocks: text('responseBlocks', { mode: 'json' })
    .$type<Block[]>()
    .default(sql`'[]'`),
  status: text({ enum: ['answering', 'completed', 'error'] }).default(
    'answering',
  ),
});

interface DBFile {
  name: string;
  fileId: string;
}

export const chats = sqliteTable('chats', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  createdAt: text('createdAt').notNull(),
  sources: text('sources', {
    mode: 'json',
  })
    .$type<SearchSources[]>()
    .default(sql`'[]'`),
  files: text('files', { mode: 'json' })
    .$type<DBFile[]>()
    .default(sql`'[]'`),
});

/**
 * Векторы поиска по истории.
 *
 * `messageId` пустой для заголовка чата; `kind` — title/query/answer.
 * `revision` — хеш текста: перед записью считается заново, чтобы не
 * сохранить устаревший вектор. `model` позволяет перестроить индекс при
 * смене модели, не удаляя старые строки заранее.
 */
export const chatEmbeddings = sqliteTable('chat_embeddings', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  chatId: text('chatId').notNull(),
  messageId: text('messageId').notNull(),
  kind: text('kind').notNull(),
  chunk: integer('chunk').notNull(),
  text: text('text').notNull(),
  revision: text('revision').notNull(),
  model: text('model').notNull(),
  dim: integer('dim').notNull(),
  vector: blob('vector', { mode: 'buffer' }).notNull(),
  updatedAt: text('updatedAt').notNull(),
});
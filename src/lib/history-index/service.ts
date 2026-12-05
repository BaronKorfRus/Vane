/**
 * Фоновый индекс истории: разметка старых чатов порциями и поиск.
 *
 * Один экземпляр на процесс, одна модель, последовательные вычисления.
 * Текстовый поиск работает всегда; смысловой — пока модель и векторы готовы.
 * Перед записью вектора текст перечитывается: если сообщение изменилось или
 * удалено, устаревший вектор не сохраняется.
 */
import {
  buildDocuments,
  combineResults,
  TextMatchAccumulator,
  type HistoryDocument,
  type IndexableChat,
  type IndexableMessage,
  type SearchResult,
  type SemanticCandidate,
} from './text';
import { HISTORY_MODEL_DIMENSIONS } from './model';
import type { NewRow, StoredRow, StoredVector } from './store';

export type HistoryStoreLike = {
  streamDocuments(
    pageSize: number,
    onBatch: (documents: HistoryDocument[]) => void,
  ): Promise<void>;
  getChatsByIds(ids: string[]): Promise<IndexableChat[]>;
  streamVectors(
    model: string,
    pageSize: number,
    onBatch: (rows: StoredVector[]) => void,
  ): Promise<void>;
  readChat(chatId: string): Promise<IndexableChat | undefined>;
  readMessage(
    chatId: string,
    messageId: string,
  ): Promise<IndexableMessage | undefined>;
  listChats(limit: number, offset: number): Promise<IndexableChat[]>;
  listMessages(limit: number, offset: number): Promise<IndexableMessage[]>;
  listMessagesByChat(chatId: string): Promise<IndexableMessage[]>;
  readRows(
    chatId: string,
    messageId: string,
    model: string,
  ): Promise<StoredRow[]>;
  replaceRows(
    chatId: string,
    messageId: string,
    model: string,
    rows: NewRow[],
  ): Promise<void>;
  deleteTargetRows(
    chatId: string,
    messageId: string,
    model: string,
  ): Promise<void>;
  deleteChatRows(chatId: string): Promise<void>;
  countTargets(model: string): Promise<{ total: number; indexed: number }>;
};

export type IndexState =
  | 'idle'
  | 'loading'
  | 'indexing'
  | 'ready'
  | 'unavailable';

export type IndexStatus = {
  state: IndexState;
  done: number;
  total: number;
  model: string;
  error?: string;
};

export type HistoryServiceDeps = {
  store: HistoryStoreLike;
  modelKey: string;
  embedPassages: (texts: string[]) => Promise<Float32Array[]>;
  embedQuery: (text: string) => Promise<Float32Array>;
  batchSize?: number;
  yieldFn?: () => Promise<void>;
};

const keyOf = (kind: string, chunk: number): string => `${kind}:${chunk}`;

const toBuffer = (vector: Float32Array): Buffer =>
  Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength);

const dot = (a: Float32Array, b: Float32Array): number => {
  let sum = 0;
  const length = Math.min(a.length, b.length);

  for (let i = 0; i < length; i++) sum += a[i] * b[i];
  return sum;
};

/** Уступка event loop между целями: индексация не должна держать CPU. */
const defaultYield = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));

export class HistoryIndexService {
  private state: IndexState = 'idle';
  private done = 0;
  private total = 0;
  private error?: string;

  private started = false;
  private tail: Promise<unknown> = Promise.resolve();

  private readonly store: HistoryStoreLike;
  private readonly modelKey: string;
  private readonly embedPassages: (texts: string[]) => Promise<Float32Array[]>;
  private readonly embedQuery: (text: string) => Promise<Float32Array>;
  private readonly batchSize: number;
  private readonly yieldFn: () => Promise<void>;

  constructor(deps: HistoryServiceDeps) {
    this.store = deps.store;
    this.modelKey = deps.modelKey;
    this.embedPassages = deps.embedPassages;
    this.embedQuery = deps.embedQuery;
    this.batchSize = deps.batchSize ?? 8;
    this.yieldFn = deps.yieldFn ?? defaultYield;
  }

  getStatus(): IndexStatus {
    return {
      state: this.state,
      done: this.done,
      total: this.total,
      model: this.modelKey,
      ...(this.error ? { error: this.error } : {}),
    };
  }

  /** Запустить первичную индексацию один раз; не блокирует вызывающего. */
  ensureStarted(): void {
    if (this.started) return;

    this.started = true;
    void this.runBackfill();
  }

  /** Обновить индекс сообщения после сохранения ответа. */
  async indexMessage(chatId: string, messageId: string): Promise<void> {
    this.ensureStarted();

    await this.enqueue(async () => {
      await this.indexTitleInternal(chatId);
      await this.indexMessageInternal(chatId, messageId);
    });
  }

  /** Перестроить чат после rewrite: старые и удалённые строки не остаются. */
  async reindexChat(chatId: string): Promise<void> {
    this.ensureStarted();

    await this.enqueue(async () => {
      await this.store.deleteChatRows(chatId);

      const chat = await this.store.readChat(chatId);
      if (!chat) return;

      await this.indexTitleInternal(chatId);

      const messages = await this.store.listMessagesByChat(chatId);
      for (const message of messages) {
        await this.indexMessageInternal(chatId, message.messageId);
      }
    });
  }

  /** Текстовый поиск всегда; смысловой — если модель и векторы доступны. */
  async search(query: string): Promise<{
    results: SearchResult[];
    status: IndexStatus;
  }> {
    this.ensureStarted();

    // Текст: страницы по всей истории, в памяти — лучший документ на чат.
    const accumulator = new TextMatchAccumulator(query);
    await this.store.streamDocuments(200, (documents) => {
      for (const document of documents) accumulator.add(document);
    });
    const textResults = accumulator.results();

    let semantic: SemanticCandidate[] = [];

    if (this.state === 'indexing' || this.state === 'ready') {
      try {
        const vector = await this.enqueue(() => this.embedQuery(query));

        const best = new Map<
          string,
          { similarity: number; text: string }
        >();

        await this.store.streamVectors(this.modelKey, 500, (rows) => {
          for (const row of rows) {
            const similarity = dot(vector, row.vector);
            const current = best.get(row.chatId);

            if (!current || similarity > current.similarity) {
              best.set(row.chatId, { similarity, text: row.text });
            }
          }
        });

        // Метаданные только для верхних кандидатов: старые чаты не теряют
        // заголовок из-за лимита в 1000 строк.
        const ranked = [...best.entries()]
          .sort((a, b) => b[1].similarity - a[1].similarity)
          .slice(0, 50);

        const chats = await this.store.getChatsByIds(
          ranked.map(([chatId]) => chatId),
        );
        const chatMap = new Map(chats.map((chat) => [chat.id, chat]));

        semantic = ranked.map(([chatId, value]) => {
          const chat = chatMap.get(chatId);

          return {
            chatId,
            title: chat?.title ?? '',
            createdAt: chat?.createdAt ?? '',
            fragment: value.text,
            similarity: value.similarity,
          };
        });
      } catch (err) {
        this.markUnavailable(err);
      }
    }

    return {
      results: combineResults({
        query,
        textResults,
        semantic,
      }),
      status: this.getStatus(),
    };
  }

  /** Сбросить состояние (проверки). */
  reset(): void {
    this.state = 'idle';
    this.done = 0;
    this.total = 0;
    this.error = undefined;
    this.started = false;
    this.tail = Promise.resolve();
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.tail.then(work, work);
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private markUnavailable(err: unknown): void {
    this.state = 'unavailable';
    this.error = err instanceof Error ? err.message : String(err);
  }

  private async runBackfill(): Promise<void> {
    this.state = 'loading';
    this.done = 0;
    this.error = undefined;

    try {
      const { total } = await this.store.countTargets(this.modelKey);
      this.total = total;

      this.state = 'indexing';

      for (let offset = 0; ; offset += this.batchSize) {
        const batch = await this.store.listChats(this.batchSize, offset);
        if (batch.length === 0) break;

        for (const chat of batch) {
          await this.enqueue(() => this.indexTitleInternal(chat.id));
          this.done = Math.min(this.done + 1, this.total || this.done + 1);
          await this.yieldFn();
        }
      }

      for (let offset = 0; ; offset += this.batchSize) {
        const batch = await this.store.listMessages(this.batchSize, offset);
        if (batch.length === 0) break;

        for (const message of batch) {
          await this.enqueue(() =>
            this.indexMessageInternal(message.chatId, message.messageId),
          );
          this.done = Math.min(this.done + 1, this.total || this.done + 1);
          await this.yieldFn();
        }
      }

      this.state = 'ready';
      this.done = this.total;
    } catch (err) {
      this.markUnavailable(err);
    }
  }

  private async indexTitleInternal(chatId: string): Promise<void> {
    const chat = await this.store.readChat(chatId);

    if (!chat) {
      await this.store.deleteTargetRows(chatId, '', this.modelKey);
      return;
    }

    const [doc] = buildDocuments(chat, []);
    if (!doc) return;

    const existing = await this.store.readRows(chatId, '', this.modelKey);
    const current = existing.find(
      (row) => row.kind === 'title' && row.chunk === 0,
    );

    if (current?.revision === doc.revision) return;

    const [vector] = await this.embedPassages([doc.text]);

    // Пока считали вектор, заголовок могли изменить.
    const fresh = await this.store.readChat(chatId);
    if (!fresh) {
      await this.store.deleteTargetRows(chatId, '', this.modelKey);
      return;
    }

    const [freshDoc] = buildDocuments(fresh, []);
    if (!freshDoc || freshDoc.revision !== doc.revision) return;

    await this.store.replaceRows(chatId, '', this.modelKey, [
      this.newRow(doc, vector),
    ]);
  }

  private async indexMessageInternal(
    chatId: string,
    messageId: string,
  ): Promise<void> {
    const chat = await this.store.readChat(chatId);
    const message = await this.store.readMessage(chatId, messageId);

    if (!chat || !message) {
      await this.store.deleteTargetRows(chatId, messageId, this.modelKey);
      return;
    }

    const documents = buildDocuments(chat, [message]).filter(
      (doc) => doc.kind !== 'title',
    );

    if (documents.length === 0) {
      await this.store.deleteTargetRows(chatId, messageId, this.modelKey);
      return;
    }

    const existing = await this.store.readRows(
      chatId,
      messageId,
      this.modelKey,
    );
    const existingByKey = new Map(
      existing.map((row) => [keyOf(row.kind, row.chunk), row]),
    );

    const vectors = new Map<string, Float32Array>();

    for (const doc of documents) {
      const row = existingByKey.get(keyOf(doc.kind, doc.chunk));
      if (row && row.revision === doc.revision) {
        vectors.set(keyOf(doc.kind, doc.chunk), row.vector);
      }
    }

    const missing = documents.filter(
      (doc) => !vectors.has(keyOf(doc.kind, doc.chunk)),
    );

    for (let i = 0; i < missing.length; i += this.batchSize) {
      const batch = missing.slice(i, i + this.batchSize);
      const embedded = await this.embedPassages(batch.map((doc) => doc.text));

      embedded.forEach((vector, index) => {
        const doc = batch[index];
        vectors.set(keyOf(doc.kind, doc.chunk), vector);
      });
    }

    // Сверка ревизии после расчёта: текст мог измениться или исчезнуть.
    const freshChat = await this.store.readChat(chatId);
    const freshMessage = await this.store.readMessage(chatId, messageId);

    if (!freshChat || !freshMessage) {
      await this.store.deleteTargetRows(chatId, messageId, this.modelKey);
      return;
    }

    const freshDocs = buildDocuments(freshChat, [freshMessage]).filter(
      (doc) => doc.kind !== 'title',
    );
    const freshByKey = new Map(
      freshDocs.map((doc) => [keyOf(doc.kind, doc.chunk), doc.revision]),
    );

    for (const doc of documents) {
      if (freshByKey.get(keyOf(doc.kind, doc.chunk)) !== doc.revision) {
        // Устарело целиком: не пишем ни одной строки этого сообщения.
        return;
      }
    }

    const rows: NewRow[] = documents.map((doc) =>
      this.newRow(doc, vectors.get(keyOf(doc.kind, doc.chunk))!),
    );

    await this.store.replaceRows(chatId, messageId, this.modelKey, rows);
  }

  private newRow(
    doc: {
      chatId: string;
      messageId: string;
      kind: string;
      chunk: number;
      text: string;
      revision: string;
    },
    vector: Float32Array,
  ): NewRow {
    return {
      chatId: doc.chatId,
      messageId: doc.messageId,
      kind: doc.kind,
      chunk: doc.chunk,
      text: doc.text,
      revision: doc.revision,
      model: this.modelKey,
      dim: HISTORY_MODEL_DIMENSIONS,
      vector: toBuffer(vector),
      updatedAt: new Date().toISOString(),
    };
  }
}

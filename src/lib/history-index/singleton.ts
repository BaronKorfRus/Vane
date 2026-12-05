/**
 * Процессный индекс истории.
 *
 * Держится на `globalThis`, чтобы dev-перезагрузка Next не подняла второй
 * экземпляр модели. Запуск индексации — ленивый и однократный.
 */
import { HistoryIndexService } from './service';
import { HISTORY_MODEL_KEY, embedTexts } from './model';
import * as historyStore from './store';

const GLOBAL_KEY = Symbol.for('vane.history.index');

type Host = typeof globalThis & {
  [GLOBAL_KEY]?: HistoryIndexService;
};

export const getHistoryIndex = (): HistoryIndexService => {
  const host = globalThis as Host;

  if (!host[GLOBAL_KEY]) {
    host[GLOBAL_KEY] = new HistoryIndexService({
      store: historyStore,
      modelKey: HISTORY_MODEL_KEY,
      embedPassages: (texts) => embedTexts(texts, 'passage'),
      embedQuery: async (text) => {
        const [vector] = await embedTexts([text], 'query');
        return vector;
      },
    });
  }

  return host[GLOBAL_KEY]!;
};

/** Запустить фоновую индексацию (вызывается при старте сервера). */
export const startHistoryIndex = (): void => {
  getHistoryIndex().ensureStarted();
};

/** Обновить индекс после сохранения ответа, не задерживая поток. */
export const scheduleIndexMessage = (
  chatId: string,
  messageId: string,
): void => {
  void getHistoryIndex()
    .indexMessage(chatId, messageId)
    .catch((err) => console.error('History index update failed:', err));
};

/** Перестроить чат после rewrite/удаления части сообщений. */
export const scheduleReindexChat = (chatId: string): void => {
  void getHistoryIndex()
    .reindexChat(chatId)
    .catch((err) => console.error('History reindex failed:', err));
};

/** Только для проверок. */
export const resetHistoryIndex = (): void => {
  const host = globalThis as Host;
  host[GLOBAL_KEY] = undefined;
  delete host[GLOBAL_KEY];
};

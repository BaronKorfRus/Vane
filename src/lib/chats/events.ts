/**
 * Событие «список чатов изменился».
 *
 * Панель недавних чатов обновляется после сохранения запроса и после
 * удаления, не дожидаясь перезагрузки страницы.
 */
export const CHATS_CHANGED_EVENT = 'vane:chats-changed';

export const notifyChatsChanged = (): void => {
  if (typeof window === 'undefined') return;

  window.dispatchEvent(new Event(CHATS_CHANGED_EVENT));
};

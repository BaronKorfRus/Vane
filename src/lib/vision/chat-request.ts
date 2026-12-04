/**
 * Тело запроса к `/api/chat`.
 *
 * Вынесено из хука, потому что это контракт с сервером, а не деталь React:
 * какие поля уходят, когда изображений нет, и что считается историей при
 * повторной генерации. Здесь же собираются позиции реплик с изображениями —
 * от них зависит, попадёт ли пересказ скриншота в поиск.
 */
import type { ChatTurnMessage } from '@/lib/types';
import {
  historyEntriesBefore,
  imageTurnPositions,
  type HistoryMessageShape,
} from './history';
import type { ModelProviderRef } from './wire-types';

export type BuildChatBodyInput = {
  message: string;
  messageId: string;
  chatId: string;
  history: [string, string][];
  /** Форма сообщений в том же порядке, что и `history`. */
  shapes: HistoryMessageShape[];
  fileIds: string[];
  sources: string[];
  optimizationMode: string;
  chatModel: ModelProviderRef;
  embeddingModel: ModelProviderRef;
  systemInstructions?: string | null;
  /** Изображения текущего вопроса: data-URL PNG/JPEG. */
  images?: string[];
  rewrite?: boolean;
  /** Индекс перегенерируемого сообщения; при `rewrite` обязателен. */
  rewriteIndex?: number;
};

export type ChatRequestBody = {
  content: string;
  message: { messageId: string; chatId: string; content: string };
  chatId: string;
  files: string[];
  sources: string[];
  optimizationMode: string;
  history: [string, string][];
  historyImageContext?: number[];
  reuseSavedImageContext?: boolean;
  images?: string[];
  chatModel: ModelProviderRef;
  embeddingModel: ModelProviderRef;
  systemInstructions?: string | null;
};

export const buildChatRequestBody = ({
  message,
  messageId,
  chatId,
  history,
  shapes,
  fileIds,
  sources,
  optimizationMode,
  chatModel,
  embeddingModel,
  systemInstructions,
  images,
  rewrite = false,
  rewriteIndex,
}: BuildChatBodyInput): ChatRequestBody => {
  const cut = rewrite
    ? historyEntriesBefore(
        shapes,
        rewriteIndex === undefined ? shapes.length : rewriteIndex,
      )
    : undefined;

  const relevantShapes =
    rewrite && rewriteIndex !== undefined
      ? shapes.slice(0, Math.max(0, rewriteIndex))
      : shapes;

  // Ответы, ещё не попавшие в историю (последняя реплика в процессе), не
  // должны давать позиций за её пределами: сервер справедливо отклонит их
  // как выход за границы истории.
  const imagePositions = imageTurnPositions(relevantShapes).filter(
    (position) => position < history.length,
  );

  const body: ChatRequestBody = {
    content: message,
    message: { messageId, chatId, content: message },
    chatId,
    files: fileIds,
    sources,
    optimizationMode,
    history: rewrite ? history.slice(0, cut) : history,
    historyImageContext: imagePositions,
    chatModel,
    embeddingModel,
    systemInstructions,
  };

  // Поле появляется только при изображениях: запрос без них сохраняет
  // прежнюю форму, и сервер не различает «нет картинок» и «пустой список».
  // При перегенерации картинки тоже не отправляются: расшифровка уже есть в
  // сохранённом ответе, второй vision-вызов не нужен.
  if (images && images.length > 0 && !rewrite) {
    body.images = images;
  }

  if (rewrite) {
    body.reuseSavedImageContext = true;
  } else {
    // Пустой список позиций не нужен: он ничего не исключает.
    if (body.historyImageContext && body.historyImageContext.length === 0) {
      delete body.historyImageContext;
    }
  }

  return body;
};

/** История из сообщений в формате сервера; нужна и агенту, и проверкам. */
export const toChatTurnMessages = (
  history: [string, string][],
): ChatTurnMessage[] =>
  history.map(([role, content]) => ({
    role: role === 'human' ? 'user' : 'assistant',
    content,
  }));

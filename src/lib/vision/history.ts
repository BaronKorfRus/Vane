/**
 * Как сообщения чата ложатся в историю запроса.
 *
 * История, которую видит сервер, — плоский список пар «реплика/ответ»:
 * у каждого сообщения сначала вопрос пользователя, затем ответ модели, если
 * текст есть. Отсюда считаются две вещи:
 *
 *   1. позиции вопросов с изображениями — чтобы сервер исключил ответы-
 *      пересказы из истории поиска;
 *   2. точка отсечения истории при повторной генерации — чтобы не потерять
 *      предыдущие реплики и не отправить лишние.
 *
 * Считать по индексу массива нельзя: сообщение без ответа занимает одну
 * запись, а не две, и `2 × i` даёт неверный номер.
 */
import type { Block } from '@/lib/types';

export type HistoryMessageShape = {
  /** У сообщения есть текст ответа — значит, в истории две записи. */
  hasResponseText: boolean;
  /** В ответе есть распознанный текст изображений. */
  hasImages: boolean;
};

export const shapeOfBlocks = (blocks: Block[]): HistoryMessageShape => ({
  hasResponseText: blocks.some(
    (block) =>
      block.type === 'text' &&
      typeof block.data === 'string' &&
      block.data.trim().length > 0,
  ),
  hasImages: blocks.some(
    (block) =>
      block.type === 'research' &&
      block.data.subSteps.some((step) => step.type === 'transcript'),
  ),
});

export const imageTurnPositions = (
  shapes: HistoryMessageShape[],
): number[] => {
  const positions: number[] = [];
  let cursor = 0;

  for (const shape of shapes) {
    if (shape.hasImages) {
      positions.push(cursor);
    }

    cursor += 1;

    if (shape.hasResponseText) {
      cursor += 1;
    }
  }

  return positions;
};

/** Сколько записей истории идёт до сообщения `messageIndex`. */
export const historyEntriesBefore = (
  shapes: HistoryMessageShape[],
  messageIndex: number,
): number => {
  const limit = Math.max(0, Math.min(messageIndex, shapes.length));
  let cursor = 0;

  for (let i = 0; i < limit; i++) {
    cursor += shapes[i].hasResponseText ? 2 : 1;
  }

  return cursor;
};

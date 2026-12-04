/**
 * Ответ на ошибку vision-пути.
 *
 * Оба маршрута (`/api/chat` и `/api/search`) обязаны отвечать одинаково:
 * код из спецификации, текст для пользователя и машиночитаемый `code`, по
 * которому клиент решает, сохранять ли черновик. Логика вынесена сюда, чтобы
 * маршруты не разошлись в статусах.
 *
 * Сообщение провайдера наружу не уходит: в нём может быть адрес запроса.
 */
import { VisionError, visionErrorMessage, type VisionErrorCode } from './errors';

export type VisionErrorResponse = {
  status: number;
  body: { message: string; code: VisionErrorCode };
};

export const visionErrorResponse = (
  err: VisionError,
): VisionErrorResponse => ({
  status: err.status,
  body: {
    message: visionErrorMessage(err.code),
    code: err.code,
  },
});

/** Удобная проверка в маршруте: ошибка vision или обычная. */
export const isVisionError = (err: unknown): err is VisionError =>
  err instanceof VisionError;

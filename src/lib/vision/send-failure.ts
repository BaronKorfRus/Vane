/**
 * Текст отказа отправки для интерфейса.
 *
 * Сервер отвечает ошибкой до начала потока и присылает `{ message, code }`.
 * Клиент не должен молча проглотить ответ без тела, показать сырой стек или
 * стереть черновик: текст всегда осмысленный, а статус виден, если сервер
 * ничего не объяснил.
 *
 * Чтение тела живёт здесь, а не в хуке: ответ может оказаться не JSON или
 * оборваться на середине, и это не должно превращаться в исключение.
 */

const messageFromBody = (body: unknown): string | undefined => {
  if (!body || typeof body !== 'object') return undefined;

  const message = (body as { message?: unknown }).message;

  return typeof message === 'string' && message.trim().length > 0
    ? message
    : undefined;
};

export const describeSendFailure = async (
  response: Response,
): Promise<string> => {
  const body = await response.json().catch(() => null);
  const message = messageFromBody(body);

  if (message) return message;

  return `Не удалось отправить сообщение (${response.status}). Черновик сохранён.`;
};

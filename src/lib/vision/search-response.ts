/**
 * Форма ответа `/api/search` без потока.
 *
 * Спецификация: запрос с изображениями дополняет обычный JSON полем
 * `imageContext`, а запрос без вложений сохраняет прежнюю форму. Отсюда
 * единственное правило, которое легко нарушить незаметно: поле не должно
 * появляться пустым. Клиент, который проверяет его наличие, начал бы
 * показывать пустую расшифровку на каждом обычном запросе.
 */
export type SearchJsonResponse = {
  message: string;
  sources: unknown[];
  imageContext?: string[];
};

export const buildSearchJson = ({
  message,
  sources,
  imageContext,
}: {
  message: string;
  sources: unknown[];
  imageContext?: string[];
}): SearchJsonResponse => {
  const transcripts = (imageContext ?? []).filter(
    (text) => typeof text === 'string' && text.trim().length > 0,
  );

  return transcripts.length > 0
    ? { message, sources, imageContext: transcripts }
    : { message, sources };
};

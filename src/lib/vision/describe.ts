/**
 * Один vision-запрос на весь набор изображений.
 *
 * Изображения уходят как мультимодальные части последнего пользовательского
 * сообщения в порядке прикрепления; модель возвращает по записи на картинку.
 * `UserMessage.content` и `query` в БД остаются строками — мультимодальные
 * части существуют только здесь, внутри этого вызова.
 *
 * Ошибки размечены по контракту: 503 — модель не настроена, 502 — провайдер
 * вернул ошибку или негодный ответ, 504 — таймаут, 499 — отмена клиентом.
 */
import type BaseLLM from '@/lib/models/base/llm';
import type { Message } from '@/lib/types';
import { VisionError } from './errors';
import { VISION_MAX_TOKENS, VISION_TIMEOUT_MS } from './limits';
import { parseVisionTranscript, type ImageTranscript } from './transcript';
import type { ParsedImage } from './images';

/**
 * Части мультимодального сообщения. В проекте у сообщений `content: string`,
 * поэтому тип объявлен локально: `Message` намеренно остаётся строковым.
 */
type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

type MultimodalMessage = {
  role: 'user';
  content: ContentPart[];
};

const VISION_PROMPT = `Ты распознаёшь текст на изображениях (скриншотах).
На вход приходит несколько изображений в порядке прикрепления.
Для КАЖДОГО изображения верни отдельную запись с его номером (с единицы) и полным текстом, который на нём виден.
Правила:
- сохраняй исходный порядок и структуру текста, важные подписи, заголовки, элементы интерфейса и значения;
- не пересказывай и не интерпретируй, не добавляй сведений, которых нет на изображении;
- если изображение не содержит текста, так и напиши одной фразой;
- верни только JSON-массив без пояснений: [{"index": 1, "text": "..."}].
Не пропускай изображения и не объединяй их в одну запись.`;

export type DescribeImagesInput = {
  images: ParsedImage[];
  /** Vision-модель. `null` означает «не настроена» и даёт 503. */
  llm: BaseLLM<any> | null | undefined;
  signal: AbortSignal;
  timeoutMs?: number;
};

const buildMessage = (images: ParsedImage[]): MultimodalMessage => ({
  role: 'user',
  content: [
    { type: 'text', text: `${VISION_PROMPT}\n\nИзображений: ${images.length}.` },
    ...images.map<ContentPart>((image) => ({
      type: 'image_url',
      image_url: { url: image.dataUrl },
    })),
  ],
});

/** Гонка с таймаутом и отменой: провайдер может не поддерживать signal. */
const withDeadline = async <T>(
  run: () => Promise<T>,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<T> => {
  if (signal.aborted) {
    throw new VisionError('aborted', 'Vision request was aborted');
  }

  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;

  const guard = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new VisionError('timeout', 'Vision provider timed out'));
    }, timeoutMs);

    onAbort = () => {
      reject(new VisionError('aborted', 'Vision request was aborted'));
    };

    signal.addEventListener('abort', onAbort, { once: true });
  });

  try {
    return await Promise.race([run(), guard]);
  } finally {
    if (timer) clearTimeout(timer);
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
};

export const describeImages = async ({
  images,
  llm,
  signal,
  timeoutMs = VISION_TIMEOUT_MS,
}: DescribeImagesInput): Promise<ImageTranscript[]> => {
  if (!llm) {
    throw new VisionError(
      'not_configured',
      'Vision model (deepseek-flash) is not configured',
    );
  }

  const message = buildMessage(images);

  let output: { content: string; additionalInfo?: Record<string, any> };

  try {
    output = await withDeadline(
      () =>
        llm.generateText({
          // Мультимодальные части передаются намеренно: базовый тип ждёт
          // строку, но OpenAI-совместимый провайдер принимает массив частей.
          messages: [message as unknown as Message],
          options: { maxTokens: VISION_MAX_TOKENS, temperature: 0 },
        }),
      signal,
      timeoutMs,
    );
  } catch (err) {
    if (err instanceof VisionError) throw err;

    // Текст ошибки провайдера не пробрасывается клиенту: там может быть
    // адрес запроса. Ключ в лог не попадает — его не печатает и провайдер.
    throw new VisionError('provider_error', 'Vision provider request failed', {
      cause: err,
    });
  }

  return parseVisionTranscript({
    content: output.content,
    expected: images.length,
    finishReason: output.additionalInfo?.finishReason ?? null,
  });
};

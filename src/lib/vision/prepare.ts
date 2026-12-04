/**
 * Подготовка контекста изображений для маршрутов.
 *
 * Оба маршрута (`/api/chat` для UI и `/api/search` для внешнего API) делают
 * одно и то же до открытия потока и до запуска поиска:
 *   1. проверяют изображения;
 *   2. находят vision-модель;
 *   3. одним запросом получают расшифровки;
 *   4. возвращают их по порядку прикрепления.
 *
 * Любая ошибка — `VisionError` с кодом из спецификации, поэтому маршрут может
 * просто отдать JSON и не начинать поток. Проверки идут до провайдера, чтобы
 * не платить за заведомо отклонённый запрос.
 */
import { describeImages } from './describe';
import { VisionError } from './errors';
import { parseImageDataUrls } from './images';
import { MAX_JSON_BODY_BYTES } from './limits';
import { resolveVisionModel } from './model';
import { formatTranscriptEntry } from './transcript';

type RegistryLike = Parameters<typeof resolveVisionModel>[0];

/**
 * Реестр моделей можно передать сразу или лениво.
 *
 * Ленивый вариант нужен маршрутам: они читают реестр только после того, как
 * изображения прошли проверку, поэтому заведомо отклонённый запрос не трогает
 * провайдеров и отвечает 400, а не 500 из-за конфигурации моделей.
 */
type RegistrySource =
  | RegistryLike
  | null
  | (() => Promise<RegistryLike | null>);

export type PrepareVisionInput = {
  /** Сырое поле `images` из тела запроса. */
  images: unknown;
  registry: RegistrySource;
  signal: AbortSignal;
  timeoutMs?: number;
  /** Подмена для проверок: настоящий провайдер не вызывается. */
  describe?: typeof describeImages;
};

/** Расшифровки в порядке прикрепления, по строке на изображение. */
export type VisionContext = string[];

export const prepareVisionContext = async ({
  images,
  registry,
  signal,
  timeoutMs,
  describe = describeImages,
}: PrepareVisionInput): Promise<VisionContext> => {
  // Проверки идут до провайдера: заведомо отклонённый запрос не должен
  // стоить денег. Ошибка пробрасывается как есть — маршрут отдаст JSON.
  const parsed = parseImageDataUrls(images, {
    maxTotalBytes: MAX_JSON_BODY_BYTES,
  });

  if (parsed.length === 0) return [];

  const source = typeof registry === 'function' ? await registry() : registry;

  if (!source) {
    throw new VisionError(
      'not_configured',
      'Vision model is not configured: no model registry',
    );
  }

  const llm = await resolveVisionModel(source);

  // Провайдер не вызываетcя без модели: 503 вместо оплаченного запроса,
  // который всё равно не сможет распознать изображение.
  if (!llm) {
    throw new VisionError(
      'not_configured',
      'Vision model (deepseek-flash) is not configured',
    );
  }

  const transcripts = await describe({
    images: parsed,
    llm,
    signal,
    timeoutMs,
  });

  return transcripts
    .sort((a, b) => a.index - b.index)
    .map(formatTranscriptEntry);
};

/**
 * Поиск штатной vision-модели.
 *
 * `deepseek-flash` берётся из существующего провайдера DeepSeek, независимо
 * от модели основного чата. Если такой модели нет — возвращается `null`, и
 * маршрут отвечает 503, а не падает.
 */
import type ModelRegistry from '@/lib/models/registry';
import type BaseLLM from '@/lib/models/base/llm';
import { VISION_MODEL_KEY } from './limits';

type RegistryLike = {
  activeProviders: {
    id: string;
    name: string;
    provider: {
      getModelList: () => Promise<{ chat: { key: string; name: string }[] }>;
      loadChatModel: (key: string) => Promise<BaseLLM<any>>;
    };
  }[];
};

/** Приоритет отдаётся провайдеру с этим именем или id. */
const isDeepSeekProvider = (provider: { id: string; name: string }): boolean =>
  /deepseek/i.test(provider.id) || /deepseek/i.test(provider.name);

export const resolveVisionModel = async (
  registry: ModelRegistry | RegistryLike,
): Promise<BaseLLM<any> | null> => {
  const candidates = (registry as RegistryLike).activeProviders ?? [];

  // Сначала штатный DeepSeek: у копии провайдера с тем же ключом может не
  // быть baseURL, настроенного под vision.
  const ordered = [
    ...candidates.filter(isDeepSeekProvider),
    ...candidates.filter((p) => !isDeepSeekProvider(p)),
  ];

  for (const provider of ordered) {
    try {
      const list = await provider.provider.getModelList();
      const hasModel = (list.chat ?? []).some(
        (model) => model.key === VISION_MODEL_KEY,
      );

      if (!hasModel) continue;

      return await provider.provider.loadChatModel(VISION_MODEL_KEY);
    } catch (err) {
      // Один сломанный провайдер не должен делать видение недоступным,
      // если у другого модель есть.
      console.error(
        `Vision: provider ${provider.id} skipped: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  return null;
};

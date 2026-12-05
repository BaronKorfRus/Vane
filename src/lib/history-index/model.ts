/**
 * Модель смыслового поиска по истории.
 *
 * Отдельная от эмбеддингов веб-поиска: другой basename, закреплённая ревизия,
 * q8 и локальный каталог. Transformers.js загружается лениво, поэтому
 * текстовый поиск и остальной Vane работают, даже если модель недоступна.
 */
export const HISTORY_MODEL_ID = 'Xenova/multilingual-e5-small';
export const HISTORY_MODEL_REVISION =
  '761b726dd34fb83930e26aab4e9ac3899aa1fa78';
export const HISTORY_MODEL_QUANTIZATION = 'q8';
export const HISTORY_MODEL_DIMENSIONS = 384;

/** Ключ версии в SQLite: смена модели перестраивает индекс. */
export const HISTORY_MODEL_KEY = `${HISTORY_MODEL_ID}@${HISTORY_MODEL_REVISION}#${HISTORY_MODEL_QUANTIZATION}`;

export const HISTORY_PREFIX = {
  query: 'query: ',
  passage: 'passage: ',
} as const;

export type EmbedKind = keyof typeof HISTORY_PREFIX;

type FeaturePipeline = (
  texts: string[],
  options: { pooling: 'mean'; normalize: boolean },
) => Promise<{ data: Float32Array; dims: number[] }>;

let pipelinePromise: Promise<FeaturePipeline> | null = null;

const modelDirectory = (): string => {
  const value =
    process.env.HISTORY_INDEX_MODEL_DIR?.trim() || '/opt/vane-models';

  return value.endsWith('/') || value.endsWith('\\') ? value : `${value}/`;
};

/** Ленивая загрузка ONNX-пайплайна из локального каталога. */
export const loadHistoryPipeline = async (): Promise<FeaturePipeline> => {
  if (!pipelinePromise) {
    pipelinePromise = (async () => {
      const { env, pipeline } = await import('@huggingface/transformers');

      // Только локальные веса: ни модели, ни токенизатор не тянутся из сети.
      env.allowRemoteModels = false;
      env.allowLocalModels = true;
      env.localModelPath = modelDirectory();

      const pipe = await pipeline(
        'feature-extraction',
        process.env.HISTORY_INDEX_MODEL_NAME?.trim() || 'e5',
        { dtype: HISTORY_MODEL_QUANTIZATION },
      );

      return pipe as unknown as FeaturePipeline;
    })().catch((err: unknown) => {
      pipelinePromise = null;
      throw err;
    });
  }

  return pipelinePromise;
};

/** 384-мерные нормализованные векторы с префиксами E5. */
export const embedTexts = async (
  texts: string[],
  kind: EmbedKind,
): Promise<Float32Array[]> => {
  if (texts.length === 0) return [];

  const pipe = await loadHistoryPipeline();
  const prefixed = texts.map((text) => `${HISTORY_PREFIX[kind]}${text}`);
  const output = await pipe(prefixed, { pooling: 'mean', normalize: true });

  const dim = output.dims[output.dims.length - 1];

  if (dim !== HISTORY_MODEL_DIMENSIONS) {
    throw new Error(
      `History model returned ${dim} dimensions, expected ${HISTORY_MODEL_DIMENSIONS}`,
    );
  }

  const vectors: Float32Array[] = [];

  for (let i = 0; i < texts.length; i++) {
    vectors.push(output.data.slice(i * dim, (i + 1) * dim));
  }

  return vectors;
};

/** Сбросить пайплайн (проверки и смена каталога модели). */
export const resetHistoryPipeline = (): void => {
  pipelinePromise = null;
};

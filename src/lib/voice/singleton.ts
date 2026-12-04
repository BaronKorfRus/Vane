/**
 * Процессный менеджер распознавания.
 *
 * Создаётся один раз и переживает запросы (в dev-режиме Next перезагружает
 * модули, поэтому экземпляр держится на `globalThis`). Модель при этом
 * остаётся одной на процесс: повторные импорты не создают вторую копию.
 */
import { TranscriptionManager } from './manager';
import { loadTranscribeModel, transcriptionLanguage } from './runtime';
import { DEFAULT_MODEL_PATH, MODEL_IDLE_TTL_MS } from './limits';

const GLOBAL_KEY = Symbol.for('vane.transcription.manager');

type Host = typeof globalThis & {
  [GLOBAL_KEY]?: TranscriptionManager;
};

export const modelPath = (): string => {
  const value = (process.env.TRANSCRIBE_MODEL_PATH ?? '').trim();
  return value.length > 0 ? value : DEFAULT_MODEL_PATH;
};

export const getTranscriptionManager = (): TranscriptionManager => {
  const host = globalThis as Host;

  if (!host[GLOBAL_KEY]) {
    const path = modelPath();

    host[GLOBAL_KEY] = new TranscriptionManager({
      modelPath: path,
      idleTtlMs: MODEL_IDLE_TTL_MS,
      loadModel: () =>
        loadTranscribeModel({ modelPath: path, language: transcriptionLanguage() }),
    });
  }

  return host[GLOBAL_KEY]!;
};

/** Только для проверок: сбросить singleton между тестами. */
export const resetTranscriptionManager = (): void => {
  const host = globalThis as Host;
  delete host[GLOBAL_KEY];
};

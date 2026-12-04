/**
 * Процессный синтез речи.
 *
 * Один экземпляр на процесс: в dev-режиме Next перезагружает модули, поэтому
 * сервис держится на `globalThis`, чтобы не поднять второй Python и вторую
 * копию модели.
 */
import { TtsService } from './service';
import { startPythonWorker } from './worker';

const GLOBAL_KEY = Symbol.for('vane.tts.service');

type Host = typeof globalThis & {
  [GLOBAL_KEY]?: TtsService;
};

export const getTtsService = (): TtsService => {
  const host = globalThis as Host;

  if (!host[GLOBAL_KEY]) {
    host[GLOBAL_KEY] = new TtsService({ startWorker: startPythonWorker });
  }

  return host[GLOBAL_KEY]!;
};

/** Только для проверок: сбросить singleton между тестами. */
export const resetTtsService = (): void => {
  const host = globalThis as Host;
  host[GLOBAL_KEY]?.dispose();
  delete host[GLOBAL_KEY];
};

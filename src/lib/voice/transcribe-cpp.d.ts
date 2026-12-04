/**
 * Типы `transcribe-cpp` для сборки и тестов.
 *
 * Пакет — необязательная зависимость: он содержит нативную библиотеку под
 * Linux и ставится только в образе. На Windows и в проверках его нет, поэтому
 * объявление минимальное — ровно то, что использует Vane. Если пакет
 * установлен, его собственные типы совместимы с этими.
 */
declare module 'transcribe-cpp' {
  export type TranscribePcmLike =
    | Float32Array
    | number[]
    | ArrayBuffer
    | Buffer;

  export type TranscribeOptions = {
    task?: 'transcribe' | 'translate' | 'instruct';
    language?: string;
    targetLanguage?: string;
  };

  export type TranscriptionResult = {
    text: string;
    language: string;
    aborted: boolean;
    truncated: boolean;
  };

  export type ModelOptions = {
    backend?: 'auto' | 'cpu' | 'cpu_accel' | 'cuda' | 'rocm' | 'vulkan' | 'metal';
    noMmap?: boolean;
  };

  export type SessionOptions = {
    nThreads?: number;
    nCtx?: number;
  };

  export class Session {
    readonly limits: {
      effectiveNCtx: number;
      effectiveMaxAudioMs: number;
      maxKvBytes: number;
    };
    run(pcm: TranscribePcmLike, opts?: TranscribeOptions): Promise<TranscriptionResult>;
    dispose(): void;
    [Symbol.dispose](): void;
  }

  export class TranscribeModel {
    static load(path: string, opts?: ModelOptions): Promise<TranscribeModel>;
    createSession(opts?: SessionOptions): Session;
    transcribe(
      pcm: TranscribePcmLike,
      opts?: TranscribeOptions,
    ): Promise<TranscriptionResult>;
    dispose(): void;
    [Symbol.dispose](): void;
  }

  export function version(): {
    version: string;
    commit: string;
    headerHash: string;
  };
}

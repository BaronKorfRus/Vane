'use client';

/**
 * Запись с микрофона и распознавание.
 *
 * Крючок держит одно намерение: «пользователь сказал — вставить текст».
 * Наружу отдаёт состояние для кнопки (пишем/распознаём) и два действия:
 * начать/остановить запись и отменить её.
 *
 * Важные правила, закреплённые спецификацией:
 *   - запись останавливается сама на 60 секундах;
 *   - отмена не оставляет «поздний» результат: поколение растёт, и ответ на
 *     отменённую запись отбрасывается, даже если сервер уже ответил;
 *   - при смене чата крючок сбрасывается, поэтому текст не уедет в другой чат;
 *   - ошибки доступа, сети и распознавания превращаются в понятное сообщение,
 *     а не в исключение.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  clampToMaxDuration,
  decodeToPcm,
  encodePcm,
  fitsPcmLimit,
  isSilent,
} from './audio';
import {
  dictationErrorMessage,
  pickRecordingMime,
  type DictationError,
} from './dictation';
import { MAX_PCM_BYTES, MAX_RECORDING_MS, PCM_SAMPLE_RATE } from './limits';
import { transcribePcm } from './transcribe';

export type DictationPhase = 'idle' | 'recording' | 'transcribing';

export type DictationOptions = {
  /**
   * Куда отдать текст. Возвращает `true`, если текст принят (тогда крючок
   * считает намерение исполненным).
   */
  onText: (text: string) => void;
  /** Сообщение об ошибке для показа рядом с полем. */
  onError?: (message: string) => void;
  /**
   * Ключ текущего чата/черновика. При его смене запись отменяется, а результат
   * в полёте отбрасывается: текст не должен уехать в другой чат.
   */
  resetKey?: string;
};

export type DictationController = {
  phase: DictationPhase;
  /** Секунды записи; во время распознавания — сколько было записано. */
  elapsed: number;
  /** Ошибка в виде, пригодном для показа. */
  error: string | null;
  /** Доступна ли запись в этом контексте. */
  available: boolean;
  start: () => Promise<void>;
  stop: () => void;
  cancel: () => void;
  /** Сбросить ошибку (например, при новом вводе). */
  clearError: () => void;
};

/** Проверка защищённого контекста и поддержки записи. */
const checkSupport = (): DictationError | null => {
  if (typeof window === 'undefined') return { kind: 'unsupported' };

  if (!window.isSecureContext) {
    return { kind: 'insecure-context', secure: false };
  }

  const hasRecorder = typeof window.MediaRecorder !== 'undefined';
  const hasCapture = Boolean(navigator.mediaDevices?.getUserMedia);

  if (!hasRecorder || !hasCapture) return { kind: 'unsupported' };

  return null;
};

/** Ошибка `getUserMedia` → понятный вид. */
const captureError = (err: unknown): DictationError => {
  const name = (err as { name?: string })?.name;

  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return { kind: 'permission-denied' };
  }

  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return { kind: 'no-device' };
  }

  return { kind: 'unsupported' };
};

/**
 * Декодировать записанный/вложенный звук и распознать.
 *
 * Вынесено из крючка: тот же путь используют страница черновика и импорт
 * аудиофайла, и он не зависит от состояния React.
 */
export const transcribeAudioBlob = async (
  blob: Blob,
): Promise<{ ok: true; text: string } | { ok: false; error: DictationError }> => {
  let samples: Float32Array;

  try {
    samples = await decodeToPcm(blob);
  } catch {
    return { ok: false, error: { kind: 'empty-audio' } };
  }

  const clamped = clampToMaxDuration(samples, PCM_SAMPLE_RATE);

  if (isSilent(clamped)) {
    return { ok: false, error: { kind: 'empty-audio' } };
  }

  if (!fitsPcmLimit(clamped.length)) {
    return { ok: false, error: { kind: 'too-large' } };
  }

  const pcm = encodePcm(clamped);

  if (pcm.byteLength > MAX_PCM_BYTES) {
    return { ok: false, error: { kind: 'too-large' } };
  }

  const result = await transcribePcm(pcm);

  return result.ok ? result : { ok: false, error: result.error };
};

export const useDictation = ({
  onText,
  onError,
  resetKey,
}: DictationOptions): DictationController => {
  const [phase, setPhase] = useState<DictationPhase>('idle');
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [available, setAvailable] = useState(false);

  /** Номер текущей записи: растёт при старте и отмене. */
  const generation = useRef(0);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const stopTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** Последние функции обратного вызова, чтобы таймеры видели актуальные. */
  const callbacks = useRef({ onText, onError });
  callbacks.current = { onText, onError };

  useEffect(() => {
    setAvailable(checkSupport() === null);
  }, []);

  const clearTimers = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (stopTimeoutRef.current) {
      clearTimeout(stopTimeoutRef.current);
      stopTimeoutRef.current = null;
    }
  }, []);

  /** Освободить микрофон: индикатор записи в браузере не должен гореть дальше. */
  const releaseStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  }, []);

  const fail = useCallback((kind: DictationError) => {
    setError(dictationErrorMessage(kind));
    callbacks.current.onError?.(dictationErrorMessage(kind));
    setPhase('idle');
  }, []);

  /** Декодировать и отправить, отбросив результат отменённой записи. */
  const processBlob = useCallback(
    async (blob: Blob, ticket: number) => {
      if (ticket !== generation.current) return;

      setPhase('transcribing');

      const result = await transcribeAudioBlob(blob);

      // Пока шло распознавание, запись отменили или начали новую.
      if (ticket !== generation.current) return;

      if (result.ok === false) {
        fail(result.error);
        return;
      }

      if (result.text.trim().length === 0) {
        fail({ kind: 'empty-audio' });
        return;
      }

      callbacks.current.onText(result.text);
      setPhase('idle');
      setElapsed(0);
    },
    [fail],
  );

  const stop = useCallback(() => {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state === 'inactive') return;

    clearTimers();
    // `onstop` заберёт blob и запустит распознавание.
    recorder.stop();
  }, [clearTimers]);

  const cancel = useCallback(() => {
    // Новое поколение делает все ответы в полёте недействительными.
    generation.current += 1;

    clearTimers();

    const recorder = recorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      // Обработчик остановки проверит поколение и не отправит звук.
      recorder.stop();
    }

    recorderRef.current = null;
    chunksRef.current = [];
    releaseStream();

    setPhase('idle');
    setElapsed(0);
  }, [clearTimers, releaseStream]);

  const start = useCallback(async () => {
    if (phase !== 'idle') return;

    const support = checkSupport();
    if (support) {
      fail(support);
      return;
    }

    setError(null);
    generation.current += 1;
    const ticket = generation.current;

    let stream: MediaStream;

    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          // Модель ждёт 16 кГц mono; браузер всё равно ресемплирует, но
          // эхоподавление и усиление мешают распознаванию тихой речи.
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });
    } catch (err) {
      fail(captureError(err));
      return;
    }

    // Отмена/смена чата, пока ждали разрешение: микрофон уже не нужен.
    if (ticket !== generation.current) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }

    streamRef.current = stream;

    const mimeType = pickRecordingMime((type) =>
      MediaRecorder.isTypeSupported(type),
    );

    let recorder: MediaRecorder;

    try {
      recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    } catch {
      releaseStream();
      fail({ kind: 'unsupported' });
      return;
    }

    recorderRef.current = recorder;
    chunksRef.current = [];

    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) {
        chunksRef.current.push(event.data);
      }
    };

    recorder.onstop = () => {
      clearTimers();
      releaseStream();

      const chunks = chunksRef.current;
      chunksRef.current = [];
      recorderRef.current = null;

      // Отмена или новая запись: звук не отправляем.
      if (ticket !== generation.current) return;

      if (chunks.length === 0) {
        fail({ kind: 'empty-audio' });
        return;
      }

      void processBlob(new Blob(chunks, { type: recorder.mimeType }), ticket);
    };

    recorder.onerror = () => {
      clearTimers();
      releaseStream();
      recorderRef.current = null;

      if (ticket !== generation.current) return;
      fail({ kind: 'unsupported' });
    };

    setPhase('recording');
    setElapsed(0);

    const startedAt = Date.now();

    timerRef.current = setInterval(() => {
      const seconds = Math.min(
        Math.floor((Date.now() - startedAt) / 1000),
        MAX_RECORDING_MS / 1000,
      );
      setElapsed(seconds);
    }, 250);

    // Предел 60 секунд: запись останавливается сама, а не по таймауту сервера.
    stopTimeoutRef.current = setTimeout(() => {
      const active = recorderRef.current;
      if (active && active.state === 'recording') active.stop();
    }, MAX_RECORDING_MS);

    recorder.start();
  }, [phase, fail, processBlob, clearTimers, releaseStream]);

  // Размонтирование (переход между чатами) обрывает запись и гасит микрофон.
  useEffect(
    () => () => {
      generation.current += 1;
      clearTimers();
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          // Уже остановлен — ничего не делаем.
        }
      }
      releaseStream();
    },
    [clearTimers, releaseStream],
  );

  const clearError = useCallback(() => setError(null), []);

  // Смена чата/черновика: запись и распознавание не должны переехать в другой
  // чат. Ключ сравнивается с предыдущим, чтобы первый рендер ничего не сбрасывал.
  const resetKeyRef = useRef(resetKey);

  useEffect(() => {
    if (resetKeyRef.current === resetKey) return;

    resetKeyRef.current = resetKey;
    cancel();
    setError(null);
  }, [resetKey, cancel]);

  return {
    phase,
    elapsed,
    error,
    available,
    start,
    stop,
    cancel,
    clearError,
  };
};

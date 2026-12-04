'use client';

/**
 * Воспроизведение локальной озвучки.
 *
 * Один общий плеер на вкладку: одновременно звучит только один ответ.
 * Абзацы синтезируются по очереди — первый начинает играть раньше, чем
 * готов последний, — и идут через ОДИН элемент `Audio`. Это важно для Safari:
 * элемент, разблокированный нажатием, продолжает играть и после смены `src`,
 * а новые элементы браузер мог бы заблокировать.
 *
 * Состояние живёт вне React (`useSyncExternalStore`), чтобы остановку можно
 * было вызвать откуда угодно: кнопка, смена чата, размонтирование.
 */
import { useEffect, useState } from 'react';
import { speechParagraphs } from './text';

export type SpeechPhase = 'idle' | 'loading' | 'playing';

export type SpeechSnapshot = {
  /** `messageId` ответа, который сейчас читается. */
  key: string | null;
  phase: SpeechPhase;
  error: string | null;
};

const IDLE: SpeechSnapshot = { key: null, phase: 'idle', error: null };

let snapshot: SpeechSnapshot = IDLE;
const listeners = new Set<() => void>();

/** Поколение: любой ответ старого поколения отбрасывается. */
let session = 0;

let player: HTMLAudioElement | null = null;
let controller: AbortController | null = null;
let objectUrl: string | null = null;
let unlocked = false;

const publish = (next: SpeechSnapshot) => {
  snapshot = next;
  for (const listener of listeners) listener();
};

export const subscribeSpeech = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const getSpeechSnapshot = (): SpeechSnapshot => snapshot;

/** Короткий беззвучный WAV — им элемент разблокируется внутри нажатия. */
const silentWav = (): string => {
  const samples = 160;
  const bytes = new Uint8Array(44 + samples * 2);
  const view = new DataView(bytes.buffer);

  const write = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };

  write(0, 'RIFF');
  view.setUint32(4, 36 + samples * 2, true);
  write(8, 'WAVE');
  write(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, 16_000, true);
  view.setUint32(28, 32_000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, 'data');
  view.setUint32(40, samples * 2, true);

  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);

  return `data:audio/wav;base64,${btoa(binary)}`;
};

const getPlayer = (): HTMLAudioElement => {
  if (!player) {
    player = new Audio();
    player.preload = 'auto';
  }
  return player;
};

/**
 * Разблокировать элемент внутри пользовательского нажатия.
 *
 * Safari не даёт запускать звук асинхронно после `fetch`. Беззвучный WAV,
 * запущенный прямо в обработчике кнопки, помечает элемент как разрешённый, и
 * дальше смена `src` на настоящий WAV играет уже без блокировки.
 */
export const unlockSpeech = (): void => {
  if (unlocked || typeof window === 'undefined') return;

  try {
    const element = getPlayer();
    element.src = silentWav();
    const played = element.play();
    if (played && typeof played.catch === 'function') {
      played.catch(() => undefined);
    }
    unlocked = true;
  } catch {
    // Блокировка останется: ошибка воспроизведения покажется пользователю.
  }
};

const pausePlayer = () => {
  if (!player) return;

  try {
    player.pause();
    player.removeAttribute('src');
    player.load();
  } catch {
    // Элемент мог быть уже размонтирован.
  }
};

/** Остановить чтение и отменить всё, что ещё в полёте. */
export const stopSpeech = (): void => {
  session += 1;

  controller?.abort();
  controller = null;

  pausePlayer();

  if (objectUrl) {
    URL.revokeObjectURL(objectUrl);
    objectUrl = null;
  }

  if (snapshot !== IDLE) publish(IDLE);
};

const playToEnd = (element: HTMLAudioElement): Promise<void> =>
  new Promise((resolve, reject) => {
    const cleanup = () => {
      element.removeEventListener('ended', onEnded);
      element.removeEventListener('error', onError);
    };

    const onEnded = () => {
      cleanup();
      resolve();
    };

    const onError = () => {
      cleanup();
      reject(new Error('Audio playback failed'));
    };

    element.addEventListener('ended', onEnded);
    element.addEventListener('error', onError);

    const played = element.play();

    if (played && typeof played.catch === 'function') {
      played.catch((err: Error) => {
        cleanup();
        reject(err);
      });
    }
  });

const errorText = (message: string | undefined): string =>
  message && message.trim().length > 0
    ? message
    : 'Не удалось озвучить ответ. Текст ответа не изменён.';

/**
 * Прочитать ответ по абзацам.
 *
 * `key` — идентификатор ответа, чтобы кнопка знала своё состояние. Повторный
 * вызов для другого ответа сначала останавливает текущий.
 */
export const speakParagraphs = async (
  key: string,
  markdown: string,
): Promise<void> => {
  const paragraphs = speechParagraphs(markdown);

  if (paragraphs.length === 0) {
    publish({ key, phase: 'idle', error: 'В ответе нет текста для озвучки.' });
    return;
  }

  stopSpeech();

  const ticket = session;
  publish({ key, phase: 'loading', error: null });

  const element = getPlayer();

  try {
    for (const paragraph of paragraphs) {
      if (ticket !== session) return;

      controller = new AbortController();

      const response = await fetch('/api/tts', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: paragraph }),
        signal: controller.signal,
      });

      if (ticket !== session) return;

      if (!response.ok) {
        let message: string | undefined;
        try {
          const payload = (await response.json()) as { message?: string };
          message = payload?.message;
        } catch {
          message = undefined;
        }
        throw new Error(errorText(message));
      }

      const blob = await response.blob();
      if (ticket !== session) return;

      controller = null;

      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = URL.createObjectURL(blob);
      element.src = objectUrl;

      publish({ key, phase: 'playing', error: null });

      await playToEnd(element);
    }

    if (ticket !== session) return;
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
      objectUrl = null;
    }
    publish(IDLE);
  } catch (err) {
    if (ticket !== session) return;
    if ((err as Error)?.name === 'AbortError') return;

    const message = (err as Error)?.message ?? '';
    const blocked =
      (err as Error)?.name === 'NotAllowedError' ||
      /not allowed|autoplay/i.test(message);

    publish({
      key,
      phase: 'idle',
      error: blocked
        ? 'Браузер не разрешил воспроизведение. Нажмите динамик ещё раз.'
        : errorText(message),
    });
  } finally {
    if (controller) {
      controller = null;
    }
  }
};

export type SpeechController = SpeechSnapshot & {
  /** Активен ли этот ответ. */
  active: boolean;
  start: () => void;
  stop: () => void;
};

/** Состояние плеера для одного ответа. */
export const useLocalSpeech = (key: string, markdown: string): SpeechController => {
  const [state, setState] = useState<SpeechSnapshot>(getSpeechSnapshot);

  useEffect(() => {
    setState(getSpeechSnapshot());

    return subscribeSpeech(() => setState(getSpeechSnapshot()));
  }, []);

  const active = state.key === key;

  return {
    ...state,
    active,
    start: () => {
      unlockSpeech();
      void speakParagraphs(key, markdown);
    },
    stop: stopSpeech,
  };
};

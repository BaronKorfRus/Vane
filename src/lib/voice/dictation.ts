/**
 * Клиентская логика диктовки без браузерных вызовов.
 *
 * Здесь только решения, которые можно проверить тестом: какой формат записи
 * просить у браузера, как вставить распознанный текст в поле и что сказать
 * пользователю при отказе. Сама запись, декодирование и ресемплинг — в
 * `record.ts` и `transcribe.ts`.
 */
import { MAX_RECORDING_MS } from './limits';

/**
 * Порядок форматов записи.
 *
 * Первым идёт `audio/mp4`: Safari (в том числе WebView на iPhone) не умеет
 * писать в webm, а MP4/AAC поддерживает. Дальше — opus в webm для Chromium.
 * `MediaRecorder.isTypeSupported` — единственный надёжный способ спросить:
 * свойство `mimeType` есть не везде, а обещать неподдерживаемый формат значит
 * получить пустой blob.
 */
export const RECORDING_MIME_PREFERENCES = [
  'audio/mp4',
  'audio/mp4;codecs=mp4a.40.2',
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/ogg;codecs=opus',
] as const;

/**
 * Первый поддержанный формат или пустая строка — тогда браузер решает сам.
 */
export const pickRecordingMime = (
  isSupported: (type: string) => boolean,
): string => {
  for (const type of RECORDING_MIME_PREFERENCES) {
    if (isSupported(type)) return type;
  }

  return '';
};

export type InsertDictationInput = {
  value: string;
  /** Курсор; `null` — поле не в фокусе, текст дописывается в конец. */
  selectionStart: number | null;
  selectionEnd: number | null;
  dictated: string;
};

export type InsertDictationResult = {
  value: string;
  caret: number;
};

const clamp = (value: number, min: number, max: number): number =>
  Math.min(Math.max(value, min), max);

/**
 * Вставить распознанный текст в поле вместо выделения.
 *
 * Пробелы по краям вставки согласуются с соседними символами: двойных пробелов
 * и слипшихся слов не появляется. Пустая диктовка (тишина) ничего не меняет —
 * курсор остаётся на месте, поле не «дёргается».
 */
export const insertDictation = ({
  value,
  selectionStart,
  selectionEnd,
  dictated,
}: InsertDictationInput): InsertDictationResult => {
  const text = dictated.trim();

  const start =
    selectionStart === null ? value.length : clamp(selectionStart, 0, value.length);
  const end =
    selectionEnd === null ? start : clamp(selectionEnd, start, value.length);

  if (text.length === 0) {
    return { value, caret: start };
  }

  const before = value.slice(0, start);
  const after = value.slice(end);

  const needsLeading =
    before.length > 0 &&
    !/\s$/.test(before) &&
    !/^[.,!?;:)\]…]/.test(text);

  const needsTrailing =
    after.length > 0 && !/^\s/.test(after) && !/[(\[«„—–-]$/.test(before);

  const insertion =
    (needsLeading ? ' ' : '') + text + (needsTrailing ? ' ' : '');

  return {
    value: before + insertion + after,
    caret: before.length + insertion.length,
  };
};

export type DictationError =
  | { kind: 'insecure-context'; secure?: boolean }
  | { kind: 'unsupported' }
  | { kind: 'permission-denied' }
  | { kind: 'no-device' }
  | { kind: 'network' }
  | { kind: 'busy' }
  | { kind: 'not-configured' }
  | { kind: 'too-large' }
  | { kind: 'empty-audio' }
  | { kind: 'asr'; status: number; serverMessage?: string };

/**
 * Текст для пользователя.
 *
 * Ошибка обязана объяснять, что делать. Текст в поле ввода при этом не
 * теряется: ни одна ветка не предлагает начать заново.
 */
export const dictationErrorMessage = (error: DictationError): string => {
  switch (error.kind) {
    case 'insecure-context':
      return 'Микрофон доступен только на защищённой странице: откройте Vane по HTTPS или через localhost.';
    case 'unsupported':
      return 'Этот браузер не поддерживает запись с микрофона. Можно приложить готовый аудиофайл.';
    case 'permission-denied':
      return 'Нет разрешения на микрофон. Разрешите доступ в настройках браузера и попробуйте снова.';
    case 'no-device':
      return 'Микрофон не найден. Подключите его и повторите.';
    case 'network':
      return 'Нет связи с Vane: проверьте сеть или VPN. Запись не отправлена, текст в поле сохранён.';
    case 'busy':
      return 'Распознавание уже идёт. Подождите результат и повторите.';
    case 'not-configured':
      return 'Распознавание речи не настроено: модель не найдена. Остальной Vane работает как обычно.';
    case 'too-large':
      return `Запись длиннее ${MAX_RECORDING_MS / 1000} секунд. Сократите её и повторите.`;
    case 'empty-audio':
      return 'В записи нет звука. Проверьте микрофон и попробуйте снова.';
    case 'asr':
      return error.serverMessage && error.serverMessage.trim().length > 0
        ? `Не удалось распознать запись: ${error.serverMessage} Текст в поле сохранён.`
        : 'Не удалось распознать запись. Текст в поле сохранён, попробуйте ещё раз.';
  }
};

/** Статус сервера → вид ошибки для сообщения. */
export const dictationErrorFromStatus = (
  status: number,
  serverMessage?: string,
): DictationError => {
  if (status === 429) return { kind: 'busy' };
  if (status === 503) return { kind: 'not-configured' };
  if (status === 413) return { kind: 'too-large' };
  if (status === 415 || status === 400) return { kind: 'empty-audio' };

  return { kind: 'asr', status, serverMessage };
};

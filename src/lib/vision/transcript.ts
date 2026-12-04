/**
 * Разбор ответа vision-модели.
 *
 * Модель возвращает по одной записи на изображение. Валидация строгая,
 * потому что от неё зависит, пойдёт ли запрос в поиск:
 *   - записей должно быть ровно столько, сколько изображений;
 *   - номера должны идти 1..N без повторов и пропусков;
 *   - текст каждой записи непустой;
 *   - оборванный по бюджету ответ (finish_reason=length) отклоняется целиком:
 *     усечённая расшифровка выглядит правдоподобно, но это не текст картинки.
 *
 * Любая проблема — `VisionError('provider_error')`, то есть 502 и «поиск не
 * запускается», как требует спецификация.
 */
import { VisionError } from './errors';

export type ImageTranscript = {
  index: number;
  text: string;
};

export type VisionParseInput = {
  /** Сырой текст ответа модели. */
  content: string;
  /** Ожидаемое число изображений. */
  expected: number;
  /** Причина завершения от провайдера, если известна. */
  finishReason?: string | null;
};

const providerError = (message: string): VisionError =>
  new VisionError('provider_error', message);

/**
 * Модель просят вернуть JSON, но формат ответа у DeepSeek не гарантирован,
 * поэтому разбирается и JSON, и нумерованный текст вида `1. ...`.
 */
const parseEntries = (content: string): { index: number; text: string }[] => {
  const trimmed = content.trim();

  const fromJson = (): { index: number; text: string }[] | null => {
    const start = trimmed.indexOf('[');
    const end = trimmed.lastIndexOf(']');

    if (start === -1 || end <= start) return null;

    try {
      const parsed = JSON.parse(trimmed.slice(start, end + 1));

      if (!Array.isArray(parsed)) return null;

      return parsed.map((entry) => {
        if (!entry || typeof entry !== 'object') return { index: NaN, text: '' };

        const rawIndex =
          (entry as any).index ?? (entry as any).image ?? (entry as any).number;

        return {
          index: Number(rawIndex),
          text: typeof (entry as any).text === 'string'
            ? (entry as any).text
            : typeof (entry as any).description === 'string'
              ? (entry as any).description
              : '',
        };
      });
    } catch {
      return null;
    }
  };

  const json = fromJson();
  if (json) return json;

  // Нумерованный текст: строка начинается с номера и разделителя.
  const lines = trimmed.split(/\r?\n/);
  const entries: { index: number; text: string }[] = [];
  let current: { index: number; text: string } | null = null;

  for (const line of lines) {
    const match = /^\s*(?:\[)?(\d+)(?:\])?\s*[.):\-–—]\s*(.*)$/.exec(line);

    if (match) {
      if (current) entries.push(current);
      current = { index: Number(match[1]), text: match[2].trim() };
    } else if (current) {
      current.text = `${current.text}\n${line.trim()}`.trim();
    }
  }

  if (current) entries.push(current);

  return entries;
};

export const parseVisionTranscript = ({
  content,
  expected,
  finishReason,
}: VisionParseInput): ImageTranscript[] => {
  if (finishReason === 'length') {
    throw providerError('Vision answer was truncated by the token budget');
  }

  if (!content || content.trim().length === 0) {
    throw providerError('Vision model returned an empty answer');
  }

  const entries = parseEntries(content);

  if (entries.length === 0) {
    throw providerError('Vision answer has no numbered entries');
  }

  if (entries.length !== expected) {
    throw providerError(
      `Vision answer has ${entries.length} entries for ${expected} images`,
    );
  }

  const seen = new Set<number>();

  for (const entry of entries) {
    if (!Number.isInteger(entry.index)) {
      throw providerError('Vision answer has a non-numeric image number');
    }

    if (entry.index < 1 || entry.index > expected) {
      throw providerError(
        `Vision answer references image ${entry.index}, expected 1..${expected}`,
      );
    }

    if (seen.has(entry.index)) {
      throw providerError(`Vision answer repeats image ${entry.index}`);
    }

    seen.add(entry.index);

    if (!entry.text || entry.text.trim().length === 0) {
      throw providerError(`Vision answer has an empty description for image ${entry.index}`);
    }
  }

  // Номера без пропусков: раз повторов нет, длины совпадают, а каждый номер в
  // диапазоне, пропуск невозможен, но проверяем явно — от этого зависит
  // привязка расшифровки к картинке в интерфейсе.
  for (let i = 1; i <= expected; i++) {
    if (!seen.has(i)) {
      throw providerError(`Vision answer is missing image ${i}`);
    }
  }

  return entries
    .slice()
    .sort((a, b) => a.index - b.index)
    .map((entry) => ({ index: entry.index, text: entry.text.trim() }));
};

/** Заголовок одной записи: по нему видно, к какому изображению относится текст. */
export const formatTranscriptEntry = ({ index, text }: ImageTranscript): string =>
  `Изображение ${index}:\n${text}`;

/** Собрать ответ в один текстовый шаг для блока исследования. */
export const formatTranscriptStep = (transcripts: ImageTranscript[]): string =>
  transcripts.map(formatTranscriptEntry).join('\n\n');

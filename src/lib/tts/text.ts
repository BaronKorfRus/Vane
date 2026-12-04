/**
 * Текст ответа → то, что читает синтез.
 *
 * Ответ Vane — Markdown с тегами цитат и служебными блоками. В озвучку должен
 * уходить только видимый смысл: слова, числа, даты, версии, проценты и
 * технические термины. Адреса, номера ссылок, разметка и блоки размышлений —
 * не должны читаться вслух.
 *
 * Подготовка детерминированная и чистая: её можно проверить тестом и её же
 * повторяет сервер, чтобы клиент не мог прислать разметку в обход.
 */

/** Предел одного абзаца: короткая фраза синтезируется быстро и играет сразу. */
export const MAX_TTS_CHARS = 600;

/** Предел тела запроса `/api/tts`: JSON с абзацем до 600 символов. */
export const MAX_TTS_BODY_BYTES = 8 * 1024;

/** Сколько абзацев максимум читается из одного ответа. */
export const MAX_TTS_PARAGRAPHS = 30;

/**
 * Убрать из фрагмента всё, чего не должно быть в речи.
 *
 * Порядок важен: сначала целиком вырезаются блоки (размышления, код), потом
 * ссылки и теги, и только затем одиночная разметка — иначе адрес внутри
 * ссылки успел бы превратиться в слова.
 */
export const cleanSpeechText = (markdown: string): string => {
  let text = markdown.replace(/\r\n?/g, '\n');

  // Скрытые рассуждения модели не читаются.
  text = text.replace(/<think>[\s\S]*?<\/think>/gi, ' ');
  text = text.replace(/<think>[\s\S]*$/gi, ' ');
  text = text.replace(/<\/think>/gi, ' ');

  // Блоки кода: синтаксис вслух бессмысленен.
  text = text.replace(/```[\s\S]*?```/g, ' ');
  text = text.replace(/```[\s\S]*$/g, ' ');

  // Картинки: остаётся подпись, если она есть.
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');

  // Ссылки: видимая подпись остаётся, адрес уходит.
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');

  // Теги цитат вместе с их номерами.
  text = text.replace(/<citation\b[^>]*>[\s\S]*?<\/citation>/gi, ' ');
  text = text.replace(/<\/?citation\b[^>]*>/gi, ' ');

  // Номера источников: [1], [2, 3].
  text = text.replace(/\[\s*\d+(?:\s*,\s*\d+)*\s*\]/g, ' ');

  // Прочие HTML-теги.
  text = text.replace(/<\/?[a-zA-Z][^>]*>/g, ' ');

  // Голые адреса.
  text = text.replace(/\bhttps?:\/\/\S+/gi, ' ');
  text = text.replace(/\bwww\.\S+/gi, ' ');

  // Построчная разметка: заголовки, цитаты, списки, линейки.
  text = text.replace(/^\s{0,3}#{1,6}\s*/gm, '');
  text = text.replace(/^\s{0,3}>\s?/gm, '');
  text = text.replace(/^\s{0,3}(?:[-*+]|\d+[.)])\s+/gm, '');
  text = text.replace(/^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/gm, ' ');

  // Одиночная разметка выделения и инлайн-код.
  text = text.replace(/`+/g, '');
  text = text.replace(/(\*\*|__|~~)/g, '');
  text = text.replace(/(^|[\s(])[*_](?=\S)/g, '$1');
  text = text.replace(/(\S)[*_](?=[\s).,;:!?]|$)/g, '$1');

  // Пробелы и переносы.
  text = text
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Удалённые теги и номера оставляют пробел перед знаком — в речи он лишний.
  text = text.replace(/\s+([.,;:!?…])/g, '$1');
  text = text.replace(/\s+([)\]»"])/g, '$1');

  return text;
};

/**
 * Разбить длинный абзац по предложениям, не превышая лимит.
 *
 * Если одно предложение длиннее лимита (длинный список через запятую),
 * оно режется по словам — лучше произнести двумя кусками, чем отказать.
 */
const splitLongParagraph = (
  paragraph: string,
  maxChars: number,
): string[] => {
  if (paragraph.length <= maxChars) return [paragraph];

  const sentences = paragraph.match(/[^.!?…]+[.!?…]+["»)]?\s*|[^.!?…]+$/g) ?? [
    paragraph,
  ];

  const parts: string[] = [];
  let current = '';

  const push = () => {
    if (current.trim().length > 0) parts.push(current.trim());
    current = '';
  };

  for (const sentence of sentences) {
    const piece = sentence.trim();
    if (!piece) continue;

    if (piece.length > maxChars) {
      push();

      let rest = piece;
      while (rest.length > maxChars) {
        const cut = rest.lastIndexOf(' ', maxChars);
        const at = cut > 0 ? cut : maxChars;
        parts.push(rest.slice(0, at).trim());
        rest = rest.slice(at).trim();
      }

      current = rest;
      continue;
    }

    const candidate = current ? `${current} ${piece}` : piece;

    if (candidate.length > maxChars) {
      push();
      current = piece;
    } else {
      current = candidate;
    }
  }

  push();

  return parts.filter((part) => part.length > 0);
};

/**
 * Готовые абзацы для последовательного синтеза.
 *
 * Сначала вырезаются блоки кода и размышлений целиком (чтобы их содержимое не
 * склеилось с соседним текстом), потом текст делится по пустым строкам.
 */
export const speechParagraphs = (
  markdown: string,
  {
    maxChars = MAX_TTS_CHARS,
    maxParagraphs = MAX_TTS_PARAGRAPHS,
  }: { maxChars?: number; maxParagraphs?: number } = {},
): string[] => {
  if (!markdown || markdown.trim().length === 0) return [];

  const withoutBlocks = markdown
    .replace(/\r\n?/g, '\n')
    .replace(/<think>[\s\S]*?<\/think>/gi, '\n\n')
    .replace(/<think>[\s\S]*$/gi, '\n\n')
    .replace(/```[\s\S]*?```/g, '\n\n')
    .replace(/```[\s\S]*$/g, '\n\n');

  const chunks = withoutBlocks
    .split(/\n\s*\n+/)
    .map(cleanSpeechText)
    .filter((chunk) => chunk.length > 0);

  const result: string[] = [];

  for (const chunk of chunks) {
    for (const part of splitLongParagraph(chunk, maxChars)) {
      if (result.length >= maxParagraphs) return result;
      result.push(part);
    }
  }

  return result;
};

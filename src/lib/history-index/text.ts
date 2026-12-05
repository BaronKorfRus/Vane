/**
 * Подготовка истории и ранжирование поиска.
 *
 * Здесь нет базы и модели: только видимый текст ответов, фрагменты и правила
 * сравнения. Так точную фразу, регистр и порог смыслового совпадения можно
 * проверить тестом без SQLite и ONNX.
 */
import crypto from 'node:crypto';

/** Предел одного фрагмента: модель E5 принимает около 512 токенов. */
export const MAX_CHUNK_CHARS = 700;

/** Сколько фрагментов ответа максимум индексируется. */
export const MAX_ANSWER_CHUNKS = 10;

/** Предел поисковой строки. */
export const MAX_QUERY_CHARS = 500;

/** Один ответ на один чат в выдаче. */
export const MAX_RESULTS = 20;

/**
 * Порог смыслового сходства.
 *
 * E5 с префиксами query:/passage: даёт близкие значения и для нерелевантных
 * пар: на синтетической пробе «2.6.1» лучший результат был 0,803, а реальные
 * совпадения — 0,837–0,881. Поэтому порог 0,82 дополняется проверкой отрыва
 * от второго кандидата: сырой косинус сам по себе не гарантирует смысла.
 */
export const MIN_SEMANTIC_SIMILARITY = 0.82;

/** Ниже этого сходства отрыв от второго кандидата обязателен. */
export const MARGINAL_SIMILARITY = 0.84;

/** Минимальный отрыв лучшего кандидата от второго при маргинальном сходстве. */
export const MIN_SEMANTIC_MARGIN = 0.02;

const STOPWORDS = new Set([
  'а',
  'без',
  'бы',
  'в',
  'во',
  'вот',
  'вы',
  'для',
  'до',
  'его',
  'ее',
  'если',
  'есть',
  'же',
  'за',
  'и',
  'из',
  'или',
  'им',
  'их',
  'к',
  'как',
  'ко',
  'ли',
  'мне',
  'может',
  'мы',
  'на',
  'над',
  'не',
  'но',
  'о',
  'об',
  'он',
  'она',
  'они',
  'от',
  'по',
  'при',
  'с',
  'со',
  'так',
  'то',
  'у',
  'что',
  'это',
  'я',
]);

const cleanVisibleText = (markdown: string): string => {
  let text = markdown.replace(/\r\n?/g, '\n');

  text = text.replace(/<think>[\s\S]*?<\/think>/gi, ' ');
  text = text.replace(/<think>[\s\S]*$/gi, ' ');
  text = text.replace(/```[\s\S]*?```/g, (block) =>
    block.replace(/^```[^\n]*\n?/, '').replace(/```$/, ''),
  );

  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  text = text.replace(/<citation\b[^>]*>[\s\S]*?<\/citation>/gi, ' ');
  text = text.replace(/<\/?citation\b[^>]*>/gi, ' ');
  text = text.replace(/\[\s*\d+(?:\s*,\s*\d+)*\s*\]/g, ' ');
  text = text.replace(/<\/?[a-zA-Z][^>]*>/g, ' ');

  text = text.replace(/^\s{0,3}#{1,6}\s*/gm, '');
  text = text.replace(/^\s{0,3}>\s?/gm, '');
  text = text.replace(/^\s{0,3}(?:[-*+]|\d+[.)])\s+/gm, '');
  text = text.replace(/`+/g, '');
  text = text.replace(/(\*\*|__|~~)/g, '');
  text = text.replace(/(^|[\s(])[*_](?=\S)/g, '$1');
  text = text.replace(/(\S)[*_](?=[\s).,;:!?]|$)/g, '$1');

  return text
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
};

/** Видимый текст ответа: только текстовые блоки, без источников и шагов. */
export const extractVisibleText = (blocks: unknown[]): string => {
  const parts: string[] = [];

  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue;

    const { type, data } = block as { type?: unknown; data?: unknown };

    if (type !== 'text' || typeof data !== 'string') continue;

    const cleaned = cleanVisibleText(data);
    if (cleaned.length > 0) parts.push(cleaned);
  }

  return parts.join(' ');
};

export const normalizeSearchText = (value: string): string =>
  value.normalize('NFKC').toLocaleLowerCase('ru').replace(/\s+/g, ' ').trim();

/** Слова и коды: «2.6.1», «Node.js» и «POST /api/tts» остаются целыми. */
export const tokenize = (value: string): string[] =>
  normalizeSearchText(value).match(
    /[\p{L}\p{N}]+(?:[._:+#/-][\p{L}\p{N}]+)*/gu,
  ) ?? [];

const significantTokens = (value: string): string[] =>
  tokenize(value).filter(
    (token) =>
      !STOPWORDS.has(token) && (token.length >= 3 || /\d/.test(token)),
  );

export type DocKind = 'title' | 'query' | 'answer';

export type IndexableChat = {
  id: string;
  title: string;
  createdAt: string;
};

export type IndexableMessage = {
  chatId: string;
  messageId: string;
  query: string;
  responseBlocks: unknown[] | null;
  createdAt: string;
};

export type HistoryDocument = {
  chatId: string;
  chatTitle: string;
  messageId: string;
  kind: DocKind;
  chunk: number;
  text: string;
  createdAt: string;
  revision: string;
};

export const revisionFor = (
  kind: DocKind,
  chunk: number,
  text: string,
): string =>
  crypto
    .createHash('sha256')
    .update(`${kind}\u0000${chunk}\u0000${normalizeSearchText(text)}`)
    .digest('hex');

/** Разбить длинный текст по предложениям, затем по словам. */
export const chunkText = (
  text: string,
  maxChars = MAX_CHUNK_CHARS,
): string[] => {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length === 0) return [];
  if (normalized.length <= maxChars) return [normalized];

  const sentences =
    normalized.match(/[^.!?…]+[.!?…]+["»)]?\s*|[^.!?…]+$/g) ?? [normalized];

  const chunks: string[] = [];
  let current = '';

  const push = () => {
    if (current.trim().length > 0) chunks.push(current.trim());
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
        chunks.push(rest.slice(0, at).trim());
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
  return chunks.filter((chunk) => chunk.length > 0);
};

/** Документы одного чата: заголовок, вопросы и видимые ответы. */
export const buildDocuments = (
  chat: IndexableChat,
  messages: IndexableMessage[],
): HistoryDocument[] => {
  const docs: HistoryDocument[] = [];
  const title = chat.title.replace(/\s+/g, ' ').trim();

  if (title.length > 0) {
    docs.push({
      chatId: chat.id,
      chatTitle: title,
      messageId: '',
      kind: 'title',
      chunk: 0,
      text: title,
      createdAt: chat.createdAt,
      revision: revisionFor('title', 0, title),
    });
  }

  for (const message of messages) {
    const query = message.query.replace(/\s+/g, ' ').trim();

    if (query.length > 0) {
      docs.push({
        chatId: chat.id,
        chatTitle: title,
        messageId: message.messageId,
        kind: 'query',
        chunk: 0,
        text: query,
        createdAt: message.createdAt,
        revision: revisionFor('query', 0, query),
      });
    }

    const answer = extractVisibleText(message.responseBlocks ?? []);
    const chunks = chunkText(answer).slice(0, MAX_ANSWER_CHUNKS);

    chunks.forEach((chunk, index) => {
      docs.push({
        chatId: chat.id,
        chatTitle: title,
        messageId: message.messageId,
        kind: 'answer',
        chunk: index,
        text: chunk,
        createdAt: message.createdAt,
        revision: revisionFor('answer', index, chunk),
      });
    });
  }

  return docs;
};

export type ScoredDocument = {
  score: number;
  exact: boolean;
};

/** Оценить документ: точная фраза выше совпадения по значимым словам. */
export const scoreDocument = (
  query: string,
  doc: Pick<HistoryDocument, 'text' | 'kind'>,
): ScoredDocument | null => {
  const normalizedQuery = normalizeSearchText(query);
  const normalizedText = normalizeSearchText(doc.text);

  if (normalizedQuery.length < 2 || normalizedText.length === 0) return null;

  const exactIndex = normalizedText.indexOf(normalizedQuery);
  const exact = normalizedQuery.length >= 3 && exactIndex >= 0;

  const tokens = significantTokens(query);
  const allTokens =
    tokens.length > 0 && tokens.every((token) => normalizedText.includes(token));

  if (!exact && !allTokens) return null;

  const kindBonus =
    doc.kind === 'title' ? 300 : doc.kind === 'query' ? 200 : 0;

  const lengthPenalty = Math.min(normalizedText.length / 50, 120);

  const score = exact
    ? 10_000 + kindBonus - Math.min(exactIndex, 500) - lengthPenalty
    : 5_000 + kindBonus + Math.min(tokens.length, 10) * 10 - lengthPenalty;

  return { score, exact };
};

/** Короткое окно вокруг совпадения для показа под заголовком. */
export const pickFragment = (text: string, query: string): string => {
  const normalized = text.replace(/\s+/g, ' ').trim();
  const max = 240;

  if (normalized.length <= max) return normalized;

  const tokens = significantTokens(query);
  const lowered = normalized.toLocaleLowerCase('ru');
  let index = lowered.indexOf(normalizeSearchText(query));
  let needleLength = normalizeSearchText(query).length;

  if (index < 0) {
    for (const token of tokens) {
      index = lowered.indexOf(token);
      needleLength = token.length;
      if (index >= 0) break;
    }
  }

  if (index < 0) return `${normalized.slice(0, max - 1)}…`;

  const start = Math.max(0, index - 70);
  const end = Math.min(normalized.length, index + Math.max(needleLength + 140, 180));

  return `${start > 0 ? '…' : ''}${normalized.slice(start, end).trim()}${
    end < normalized.length ? '…' : ''
  }`;
};

export type SearchResult = {
  chatId: string;
  title: string;
  createdAt: string;
  fragment: string;
  kind: DocKind;
  match: 'exact' | 'tokens' | 'semantic';
  score: number;
  similarity?: number;
};

/**
 * Документ ответа для текстового поиска — весь видимый текст, без ограничения
 * в 10 фрагментов. Индекс векторов режет длинные ответы, но точная фраза в
 * хвосте должна находиться.
 */
export const answerTextDocument = (
  chat: IndexableChat,
  message: IndexableMessage,
): HistoryDocument | null => {
  const text = extractVisibleText(message.responseBlocks ?? []);

  if (text.length === 0) return null;

  return {
    chatId: chat.id,
    chatTitle: chat.title.replace(/\s+/g, ' ').trim(),
    messageId: message.messageId,
    kind: 'answer',
    chunk: 0,
    text,
    createdAt: message.createdAt,
    revision: revisionFor('answer', 0, text),
  };
};

/**
 * Накопитель текстовых совпадений.
 *
 * История читается страницами: в памяти держится только лучший документ на
 * чат и не больше `capacity` чатов. Точная фраза ищется по всему видимому
 * тексту, а не по первым десяти фрагментам.
 */
export class TextMatchAccumulator {
  private readonly best = new Map<
    string,
    { doc: HistoryDocument; scored: ScoredDocument }
  >();

  private readonly query: string;
  private readonly limit: number;
  private readonly capacity: number;

  constructor(query: string, limit = MAX_RESULTS) {
    this.query = query;
    this.limit = limit;
    this.capacity = Math.max(limit * 8, 32);
  }

  get size(): number {
    return this.best.size;
  }

  add(doc: HistoryDocument): void {
    if (this.query.trim().length < 2) return;

    const scored = scoreDocument(this.query, doc);
    if (!scored) return;

    const current = this.best.get(doc.chatId);

    if (
      !current ||
      scored.score > current.scored.score ||
      (scored.score === current.scored.score &&
        doc.text.length < current.doc.text.length)
    ) {
      this.best.set(doc.chatId, { doc, scored });
    }

    if (this.best.size > this.capacity) this.prune();
  }

  results(): SearchResult[] {
    return [...this.best.values()]
      .sort((a, b) => b.scored.score - a.scored.score)
      .slice(0, this.limit)
      .map(({ doc, scored }) => ({
        chatId: doc.chatId,
        title: doc.chatTitle,
        createdAt: doc.createdAt,
        fragment: pickFragment(doc.text, this.query),
        kind: doc.kind,
        match: scored.exact ? 'exact' : 'tokens',
        score: scored.score,
      }));
  }

  private prune(): void {
    const kept = [...this.best.entries()]
      .sort((a, b) => b[1].scored.score - a[1].scored.score)
      .slice(0, this.capacity);

    this.best.clear();
    for (const [chatId, value] of kept) this.best.set(chatId, value);
  }
}

/** Текстовые совпадения: один лучший фрагмент на чат. */
export const selectTextResults = (
  query: string,
  docs: HistoryDocument[],
  limit = MAX_RESULTS,
): SearchResult[] => {
  const accumulator = new TextMatchAccumulator(query, limit);
  for (const doc of docs) accumulator.add(doc);
  return accumulator.results();
};

export type SemanticCandidate = {
  chatId: string;
  title: string;
  createdAt: string;
  fragment: string;
  similarity: number;
};

/**
 * Соединить текстовые и смысловые результаты.
 *
 * Текст всегда впереди; смысл добавляет только те чаты, которых ещё нет, и
 * только если сходство выше порога и не выглядит случайным (отрыв от второго
 * кандидата при маргинальном значении).
 */
export const combineResults = ({
  query,
  textResults,
  semantic,
  limit = MAX_RESULTS,
}: {
  query: string;
  textResults: SearchResult[];
  semantic: SemanticCandidate[];
  limit?: number;
}): SearchResult[] => {
  if (!/\p{L}/u.test(query)) return textResults.slice(0, limit);

  const known = new Set(textResults.map((item) => item.chatId));
  const best = new Map<string, SemanticCandidate>();

  for (const candidate of semantic) {
    if (known.has(candidate.chatId)) continue;

    const current = best.get(candidate.chatId);
    if (!current || candidate.similarity > current.similarity) {
      best.set(candidate.chatId, candidate);
    }
  }

  const ranked = [...best.values()].sort(
    (a, b) => b.similarity - a.similarity,
  );

  if (ranked.length === 0) return textResults.slice(0, limit);
  if (ranked[0].similarity < MIN_SEMANTIC_SIMILARITY) {
    return textResults.slice(0, limit);
  }

  if (
    ranked.length >= 2 &&
    ranked[0].similarity < MARGINAL_SIMILARITY &&
    ranked[0].similarity - ranked[1].similarity < MIN_SEMANTIC_MARGIN
  ) {
    return textResults.slice(0, limit);
  }

  const semanticResults: SearchResult[] = ranked
    .filter((candidate) => candidate.similarity >= MIN_SEMANTIC_SIMILARITY)
    .map((candidate) => ({
      chatId: candidate.chatId,
      title: candidate.title,
      createdAt: candidate.createdAt,
      fragment: candidate.fragment.slice(0, 240),
      kind: 'answer' as const,
      match: 'semantic' as const,
      score: Math.round(candidate.similarity * 1000),
      similarity: candidate.similarity,
    }));

  return [...textResults, ...semanticResults].slice(0, limit);
};

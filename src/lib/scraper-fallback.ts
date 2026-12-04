import { isIP } from 'node:net';
import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Фоллбек чтения страниц через Firecrawl API.
 *
 * Зачем: локальный Playwright + Readability не справляется с значительной
 * частью сайтов (403, антибот-заглушки, пустой Readability). Пустая страница
 * означает, что факты не извлечены и модель отвечает из общих знаний.
 *
 * Всё в одном файле намеренно: модуль компилируется внутри образа Vane и
 * тестируется через `node --test` без сборки. Дробление на несколько файлов
 * требует либо extensionless-импортов (не резолвит node --test), либо '.ts'
 * в импортах (ломает tsc на `yarn build`).
 */

// ---------------------------------------------------------------------------
// Политика: нужен ли фоллбек
// ---------------------------------------------------------------------------

export type FailReason =
  | 'timeout'
  | 'http4xx'
  | 'http5xx'
  | 'thin'
  | 'antibot';

/** Результат локальной попытки прочитать страницу. Никогда не бросает наружу. */
export type LocalAttempt = {
  /** Чистый текст Readability без обёртки. По нему меряется порог. */
  rawText: string;
  /** Готовый content в формате Vane: "# title - url\n\n<текст>". */
  content: string;
  title: string;
  /** HTTP-статус, 0 если запрос не состоялся. */
  status: number;
  /** true, если goto бросил исключение. */
  threw: boolean;
};

export type FallbackDecision = { run: boolean; reason: FailReason | null };

/**
 * Маркеры страниц-заглушек. Регистр не важен.
 * Список меняется кодом, а не настройками — он часть эвристики.
 */
const ANTIBOT_MARKERS = [
  'just a moment',
  'access denied',
  'please enable javascript',
  'enable cookies',
  'attention required',
  'checking your browser',
  '403 forbidden',
  'are you a robot',
  'cf-browser-verification',
];

/**
 * Нужно ли идти в Firecrawl. Порядок проверок — часть контракта:
 * первый сработавший пункт задаёт reason, склейки значений не бывает.
 */
export const decideFallback = (
  attempt: LocalAttempt,
  opts: { minChars: number },
): FallbackDecision => {
  if (attempt.threw) return { run: true, reason: 'timeout' };
  if (attempt.status >= 500) return { run: true, reason: 'http5xx' };
  if (attempt.status >= 400) return { run: true, reason: 'http4xx' };

  if (attempt.rawText.length < opts.minChars) {
    return { run: true, reason: 'thin' };
  }

  const lowered = attempt.rawText.toLowerCase();
  if (ANTIBOT_MARKERS.some((marker) => lowered.includes(marker))) {
    return { run: true, reason: 'antibot' };
  }

  return { run: false, reason: null };
};

const PRIVATE_HOST_SUFFIXES = ['.local', '.internal', '.lan'];

const isPrivateIpv4 = (ip: string): boolean => {
  const [a, b] = ip.split('.').map(Number);
  if (a === 127 || a === 10 || a === 0) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  return false;
};

const isPrivateIpv6 = (ip: string): boolean => {
  const normalized = ip.toLowerCase();
  if (normalized === '::1') return true;
  return (
    normalized.startsWith('fc') ||
    normalized.startsWith('fd') ||
    normalized.startsWith('fe80')
  );
};

/**
 * Адрес нельзя отдавать стороннему сервису.
 * Защищает от раскрытия внутреннего имени, а не от доступа к локальной сети:
 * Firecrawl резолвит адрес со своей стороны.
 */
export const isPrivateUrl = (rawUrl: string): boolean => {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return true;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return true;

  const host = parsed.hostname.toLowerCase();

  if (host === 'localhost') return true;
  if (PRIVATE_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    return true;
  }

  const bareHost =
    host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;

  const version = isIP(bareHost);
  if (version === 4) return isPrivateIpv4(bareHost);
  if (version === 6) return isPrivateIpv6(bareHost);

  return false;
};

// ---------------------------------------------------------------------------
// Бюджет: учёт кредитов
// ---------------------------------------------------------------------------

export type BudgetState = {
  periodEnd: string | null;
  spent: number;
  day: string;
  daySpent: number;
  disabledUntil: string | null;
  disabledReason: string | null;
};

export type BudgetVerdict = 'ok' | 'day' | 'month' | 'circuit';

export type BudgetOptions = {
  dailyCredits: number;
  monthlyCredits: number;
  now?: () => Date;
};

const utcDay = (date: Date): string => date.toISOString().slice(0, 10);

const nextMonthStart = (iso: string): string => {
  const d = new Date(iso);
  return new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1, 0, 0, 0, 0),
  ).toISOString();
};

const emptyState = (day: string): BudgetState => ({
  periodEnd: null,
  spent: 0,
  day,
  daySpent: 0,
  disabledUntil: null,
  disabledReason: null,
});

/** Минимальный асинхронный мьютекс: сериализует чтение-изменение-запись. */
export class Mutex {
  private tail: Promise<void> = Promise.resolve();

  runExclusive = async <T>(fn: () => Promise<T>): Promise<T> => {
    const run = this.tail.then(fn, fn);
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
}

/**
 * Учёт кредитов Firecrawl: дневной лимит, месячный лимит, circuit breaker.
 * Все публичные методы fail open: сломанный файл учёта не должен выключать
 * фоллбек навсегда.
 */
export class Budget {
  private readonly filePath: string;
  private readonly opts: Required<BudgetOptions>;
  private readonly mutex = new Mutex();

  constructor(filePath: string, opts: BudgetOptions) {
    this.filePath = filePath;
    this.opts = { now: () => new Date(), ...opts };
  }

  private read = async (): Promise<BudgetState> => {
    const day = utcDay(this.opts.now());
    let parsed: Partial<BudgetState> = {};

    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      parsed = JSON.parse(raw) as Partial<BudgetState>;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      // Файла ещё нет — нормальный первый запуск; битый JSON ловится ниже.
      if (code !== 'ENOENT' && !(err instanceof SyntaxError)) throw err;
    }

    const state: BudgetState = { ...emptyState(day), ...parsed };

    // Периода ещё нет — считаем периодом календарный месяц UTC.
    // Без этого исчерпанная квота выключила бы фоллбек навсегда.
    if (!state.periodEnd) {
      const now = this.opts.now();
      state.periodEnd = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 0, 0, 0),
      ).toISOString();
    }

    // Период сменился — счётчик и breaker обнуляются.
    const nowIso = this.opts.now().toISOString();
    if (state.periodEnd && nowIso >= state.periodEnd) {
      state.spent = 0;
      state.disabledUntil = null;
      state.disabledReason = null;
      state.periodEnd = nextMonthStart(state.periodEnd);
    }

    // Сменились сутки — дневной счётчик обнуляется.
    if (state.day !== day) {
      state.day = day;
      state.daySpent = 0;
    }

    return state;
  };

  private write = async (state: BudgetState): Promise<void> => {
    const dir = path.dirname(this.filePath);
    const tmp = path.join(
      dir,
      `.${path.basename(this.filePath)}.${process.pid}.tmp`,
    );
    await fs.writeFile(tmp, JSON.stringify(state, null, 2), 'utf8');
    await fs.rename(tmp, this.filePath);
  };

  /** Можно ли тратить. Ничего не пишет на диск. */
  check = async (): Promise<BudgetVerdict> => {
    try {
      return await this.mutex.runExclusive(async () => {
        const state = await this.read();
        const nowIso = this.opts.now().toISOString();

        if (state.disabledUntil && nowIso <= state.disabledUntil) {
          return 'circuit' as const;
        }
        if (state.daySpent >= this.opts.dailyCredits) return 'day' as const;
        if (state.spent >= this.opts.monthlyCredits) return 'month' as const;
        return 'ok' as const;
      });
    } catch {
      return 'ok';
    }
  };

  /** Списать кредиты за фактический вызов. */
  charge = async (credits: number): Promise<void> => {
    try {
      await this.mutex.runExclusive(async () => {
        const state = await this.read();
        state.daySpent += credits;
        state.spent += credits;
        await this.write(state);
      });
    } catch {
      // fail open: потерять учёт лучше, чем потерять качество ответа
    }
  };

  /** Circuit breaker: выключить фоллбек до конца периода. */
  trip = async (reason: string): Promise<void> => {
    try {
      await this.mutex.runExclusive(async () => {
        const state = await this.read();
        state.disabledUntil = state.periodEnd ?? '9999-12-31T23:59:59.999Z';
        state.disabledReason = reason;
        await this.write(state);
      });
    } catch {
      // fail open
    }
  };
}

// ---------------------------------------------------------------------------
// Клиент Firecrawl
// ---------------------------------------------------------------------------

export type FirecrawlResult = {
  markdown: string;
  title: string;
  credits: number;
};

export type FirecrawlOptions = {
  apiKey: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
  retryDelays?: number[];
  /** Причина отказа для лога: сеть, HTTP-статус или пустой ответ. */
  onFailure?: (reason: string) => void;
};

export type QuotaError = Error & { kind: 'quota' };

const FIRECRAWL_ENDPOINT = 'https://api.firecrawl.dev/v2/scrape';
const DEFAULT_RETRY_DELAYS = [2000, 4000, 8000];

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

const quotaError = (): QuotaError =>
  Object.assign(new Error('firecrawl quota exhausted'), {
    kind: 'quota' as const,
  });

/**
 * Прочитать страницу через Firecrawl.
 * @throws QuotaError при ответе 402 — единственное исключение: вызывающий
 * обязан выключить фоллбек, а не повторять запрос.
 */
export const scrapeWithFirecrawl = async (
  url: string,
  opts: FirecrawlOptions,
): Promise<FirecrawlResult | null> => {
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const retryDelays = opts.retryDelays ?? DEFAULT_RETRY_DELAYS;

  for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
    let response: Response;
    try {
      response = await fetchImpl(FIRECRAWL_ENDPOINT, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${opts.apiKey}`,
        },
        body: JSON.stringify({
          url,
          formats: ['markdown'],
          onlyMainContent: true,
        }),
        signal: AbortSignal.timeout(opts.timeoutMs),
      });
    } catch {
      opts.onFailure?.('network');
      return null;
    }

    if (response.status === 402) throw quotaError();

    if (response.status === 429) {
      if (attempt < retryDelays.length) {
        await sleep(retryDelays[attempt]);
        continue;
      }
      opts.onFailure?.('http429');
      return null;
    }

    if (!response.ok) {
      opts.onFailure?.(`http${response.status}`);
      return null;
    }

    let body: {
      success?: boolean;
      code?: string;
      error?: string;
      data?: {
        markdown?: string;
        metadata?: { title?: string; creditsUsed?: number };
      };
    };
    try {
      body = await response.json();
    } catch {
      opts.onFailure?.('bad-json');
      return null;
    }

    // Firecrawl умеет отдавать 200 с success:false (например, SCRAPE_ALL_ENGINES_FAILED).
    if (!body.success || !body.data) {
      opts.onFailure?.(body.code ? `code:${body.code}` : 'unsuccessful');
      return null;
    }

    const markdown = body.data.markdown ?? '';
    if (!markdown) {
      opts.onFailure?.('empty');
      return null;
    }

    return {
      markdown,
      title: body.data.metadata?.title?.trim() || url,
      credits: body.data.metadata?.creditsUsed ?? 1,
    };
  }

  return null;
};

/**
 * Привести markdown к виду, сравнимому с текстом Readability:
 * убирает заголовки, выделение, ссылки — остаётся проза.
 */
export const normalizeForCompare = (markdown: string): string =>
  markdown
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

// ---------------------------------------------------------------------------
// Конфигурация
// ---------------------------------------------------------------------------

export type FallbackConfig = {
  apiKey: string;
  enabled: boolean;
  dailyCredits: number;
  monthlyCredits: number;
  minLocalChars: number;
  timeoutMs: number;
  budgetFile: string;
};

const num = (raw: string | undefined, fallback: number): number => {
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
};

export const readConfig = (
  env: NodeJS.ProcessEnv = process.env,
): FallbackConfig => ({
  apiKey: (env.FIRECRAWL_API_KEY ?? '').trim(),
  enabled: (env.FIRECRAWL_FALLBACK ?? 'on').toLowerCase() !== 'off',
  dailyCredits: num(env.FIRECRAWL_DAILY_CREDITS, 40),
  monthlyCredits: num(env.FIRECRAWL_MONTHLY_CREDITS, 950),
  minLocalChars: num(env.FIRECRAWL_MIN_LOCAL_CHARS, 500),
  timeoutMs: num(env.FIRECRAWL_TIMEOUT_MS, 60000),
  budgetFile:
    env.FIRECRAWL_BUDGET_FILE ??
    path.join(process.env.DATA_DIR || '/home/vane', 'data', 'firecrawl-usage.json'),
});

// ---------------------------------------------------------------------------
// Логирование (одна строка на вызов, формат фиксирован — по нему считают расход)
// ---------------------------------------------------------------------------

export type LogFields = {
  url: string;
  reason?: string;
  credits?: number;
  ms?: number;
  outcome: 'ok' | 'used-local' | 'error' | 'skipped';
  budget?: string;
  detail?: string;
};

export const formatLogLine = (f: LogFields): string => {
  const parts = [`firecrawl fallback url=${f.url}`];
  if (f.reason) parts.push(`reason=${f.reason}`);
  if (f.credits !== undefined) parts.push(`credits=${f.credits}`);
  if (f.ms !== undefined) parts.push(`ms=${f.ms}`);
  parts.push(`outcome=${f.outcome}`);
  if (f.budget) parts.push(`budget=${f.budget}`);
  if (f.detail) parts.push(`detail=${f.detail}`);
  return parts.join(' ');
};

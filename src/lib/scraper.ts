import { JSDOM } from 'jsdom';
import { Readability } from '@mozilla/readability';
import { Mutex } from 'async-mutex';
import {
  Budget,
  decideFallback,
  formatLogLine,
  isPrivateUrl,
  normalizeForCompare,
  readConfig,
  scrapeWithFirecrawl,
  type LocalAttempt,
} from './scraper-fallback';

const config = readConfig();

const budget = new Budget(config.budgetFile, {
  dailyCredits: config.dailyCredits,
  monthlyCredits: config.monthlyCredits,
});

class Scraper {
  private static browser: any | undefined;
  private static IDLE_KILL_TIMEOUT = 30000;
  private static NAVIGATION_TIMEOUT = 20000;
  private static idleTimeout: NodeJS.Timeout | undefined;
  private static browserMutex = new Mutex();
  private static userCount = 0;

  /** Диагностика последней попытки — для scrape-check.js, на поведение не влияет. */
  static lastAttempt:
    | {
        url: string;
        localChars: number;
        status: number;
        reason: string | null;
        firecrawlChars: number | null;
        chosen: 'local' | 'firecrawl';
      }
    | undefined;

  private static async initBrowser() {
    await this.browserMutex.runExclusive(async () => {
      if (!this.browser) {
        const { chromium } = await import('playwright');
        this.browser = await chromium.launch({
          headless: true,
          channel: 'chromium-headless-shell',
          args: [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-dev-shm-usage',
            '--disable-gpu',
            '--disable-blink-features=AutomationControlled',
          ],
        });
      }

      if (this.idleTimeout) clearTimeout(this.idleTimeout);
    });
  }

  private static scheduleIdleKill() {
    if (this.idleTimeout) clearTimeout(this.idleTimeout);

    this.idleTimeout = setTimeout(async () => {
      await this.browserMutex.runExclusive(async () => {
        if (this.browser && this.userCount === 0) {
          {
            await this.browser.close();
            this.browser = undefined;
          }
        }
      });
    }, this.IDLE_KILL_TIMEOUT);
  }

  /** Локальная попытка. Никогда не бросает: ошибка превращается во флаг threw. */
  private static async attemptLocal(url: string): Promise<LocalAttempt> {
    await this.initBrowser();

    if (!this.browser) {
      return {
        rawText: '',
        content: `# ${url}\n\nError scraping content.`,
        title: 'Failed to scrape',
        status: 0,
        threw: true,
      };
    }

    const context = await this.browser.newContext({
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36',
    });

    await context.addInitScript(() => {
      Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
    });

    const page = await context.newPage();

    this.userCount++;

    try {
      const response = await page.goto(url, {
        waitUntil: 'domcontentloaded',
        timeout: this.NAVIGATION_TIMEOUT,
      });

      await page
        .waitForLoadState('load', { timeout: 5000 })
        .catch(() => undefined);
      await page.waitForTimeout(500);

      const html = await page.content();

      const dom = new JSDOM(html, {
        url,
      });

      const parsed = new Readability(dom.window.document).parse();

      const title = await page.title();
      const rawText = parsed?.textContent?.trim() ?? '';

      return {
        rawText,
        content: `
        # ${title ?? 'No title'} - ${url}
        ${rawText || 'No content available'}
        `,
        title,
        status: response?.status() ?? 0,
        threw: false,
      };
    } catch (err) {
      console.log(`Error scraping ${url}:`, err);

      return {
        rawText: '',
        content: `# ${url}\n\nError scraping content.`,
        title: 'Failed to scrape',
        status: 0,
        threw: true,
      };
    } finally {
      this.userCount--;

      await context.close().catch(() => undefined);

      if (this.userCount === 0) {
        this.scheduleIdleKill();
      }
    }
  }

  /** Обёртка Firecrawl-результата в тот же формат, что отдаёт локальная попытка. */
  private static wrapFirecrawl(
    url: string,
    title: string,
    markdown: string,
  ): { content: string; title: string } {
    return {
      content: `
        # ${title} - ${url}
        ${markdown}
        `,
      title,
    };
  }

  static async scrape(
    url: string,
  ): Promise<{ content: string; title: string }> {
    const local = await this.attemptLocal(url);
    const localResult = { content: local.content, title: local.title };
    const decision = decideFallback(local, {
      minChars: config.minLocalChars,
    });

    const note = (
      fields: Omit<Parameters<typeof formatLogLine>[0], 'url'>,
    ): void => {
      console.log(formatLogLine({ ...fields, url }));
    };

    const record = (chosen: 'local' | 'firecrawl', fcChars: number | null) => {
      this.lastAttempt = {
        url,
        localChars: local.rawText.length,
        status: local.status,
        reason: decision.reason,
        firecrawlChars: fcChars,
        chosen,
      };
    };

    // Локально всё хорошо — платный API не трогаем.
    if (!decision.run) {
      record('local', null);
      return localResult;
    }

    if (!config.enabled) {
      note({ reason: decision.reason ?? undefined, outcome: 'skipped', detail: 'disabled' });
      record('local', null);
      return localResult;
    }

    if (!config.apiKey) {
      note({ reason: decision.reason ?? undefined, outcome: 'skipped', detail: 'no-key' });
      record('local', null);
      return localResult;
    }

    // Приватные адреса наружу не отдаём никогда.
    if (isPrivateUrl(url)) {
      note({ reason: decision.reason ?? undefined, outcome: 'skipped', detail: 'private' });
      record('local', null);
      return localResult;
    }

    const verdict = await budget.check();
    if (verdict !== 'ok') {
      note({ reason: decision.reason ?? undefined, outcome: 'skipped', budget: verdict });
      record('local', null);
      return localResult;
    }

    const startedAt = Date.now();
    let failureDetail: string | undefined;

    try {
      const scraped = await scrapeWithFirecrawl(url, {
        apiKey: config.apiKey,
        timeoutMs: config.timeoutMs,
        onFailure: (reason) => {
          failureDetail = reason;
        },
      });

      if (!scraped) {
        note({
          reason: decision.reason ?? undefined,
          ms: Date.now() - startedAt,
          outcome: 'error',
          detail: failureDetail ?? 'no-result',
        });
        record('local', null);
        return localResult;
      }

      await budget.charge(scraped.credits);

      // Сравниваем нормализованные длины: markdown против plain text.
      const localLen = normalizeForCompare(local.rawText).length;
      const firecrawlLen = normalizeForCompare(scraped.markdown).length;

      if (firecrawlLen > localLen) {
        note({
          reason: decision.reason ?? undefined,
          credits: scraped.credits,
          ms: Date.now() - startedAt,
          outcome: 'ok',
        });
        record('firecrawl', firecrawlLen);
        return this.wrapFirecrawl(url, scraped.title, scraped.markdown);
      }

      note({
        reason: decision.reason ?? undefined,
        credits: scraped.credits,
        ms: Date.now() - startedAt,
        outcome: 'used-local',
      });
      record('local', firecrawlLen);
      return localResult;
    } catch (err) {
      // Квота исчерпана — выключаем фоллбек до конца периода.
      if ((err as { kind?: string }).kind === 'quota') {
        await budget.trip('402');
        note({
          reason: decision.reason ?? undefined,
          ms: Date.now() - startedAt,
          outcome: 'error',
          detail: 'quota',
        });
      } else {
        note({
          reason: decision.reason ?? undefined,
          ms: Date.now() - startedAt,
          outcome: 'error',
          detail: 'exception',
        });
      }
      record('local', null);
      return localResult;
    }
  }
}

export default Scraper;

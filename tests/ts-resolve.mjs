/**
 * Загрузчик для `node --test` с TypeScript-исходниками приложения.
 *
 * Node 24 умеет срезать типы, но:
 *   - требует явных расширений в относительных импортах, а Next.js
 *     (`moduleResolution: bundler`) их не пишет;
 *   - не знает алиас `@/` → `src/`;
 *   - не поддерживает parameter properties (`constructor(protected x: T)`),
 *     которые используют базовые классы моделей;
 *   - оставляет в коде type-only импорты вида `import { SomeType }`, из-за
 *     чего Node падает на рантайме.
 *
 * Поэтому файлы под `src/` транспилируются компилятором TypeScript — он
 * разбирается со всеми четырьмя пунктами. Результат кешируется по
 * `mtime`+`size`, чтобы повторные запуски не пересобирали всё заново.
 * Исходники приложения при этом не меняются.
 */
import path from 'node:path';
import { readFile, stat, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

const SRC_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'src',
);

const CACHE_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'node_modules',
  '.cache',
  'vane-ts-loader',
);

let compiler;

const isSourceTs = (url) => {
  if (!url.startsWith('file:')) return false;

  const filePath = fileURLToPath(url);

  return (
    filePath.startsWith(SRC_ROOT) &&
    /\.(ts|tsx)$/.test(filePath) &&
    !filePath.endsWith('.d.ts')
  );
};

const cachePathFor = (filePath, version) =>
  path.join(
    CACHE_DIR,
    `${createHash('sha1').update(`${filePath}:${version}`).digest('hex')}.mjs`,
  );

/** Попробовать вариант спецификатора с расширением и индексом каталога. */
const withExtensions = async (specifier, context, next) => {
  const attempts = [
    `${specifier}.ts`,
    `${specifier}.tsx`,
    `${specifier}/index.ts`,
    `${specifier}/index.tsx`,
  ];

  let lastError;
  for (const attempt of attempts) {
    try {
      return await next(attempt, context);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
};

export async function resolve(specifier, context, next) {
  if (specifier.startsWith('@/')) {
    const target = pathToFileURL(
      path.join(SRC_ROOT, specifier.slice(2)),
    ).href;
    return withExtensions(target, context, next);
  }

  try {
    return await next(specifier, context);
  } catch (err) {
    const isRelative = specifier.startsWith('./') || specifier.startsWith('../');
    if (!isRelative || path.extname(specifier)) throw err;
    return withExtensions(specifier, context, next);
  }
}

export async function load(url, context, next) {
  if (!isSourceTs(url)) return next(url, context);

  const filePath = fileURLToPath(url);
  const info = await stat(filePath);
  const version = `${info.mtimeMs}:${info.size}`;
  const cachePath = cachePathFor(filePath, version);

  let output;
  try {
    output = await readFile(cachePath, 'utf8');
  } catch {
    compiler ??= await import('typescript');

    const source = await readFile(filePath, 'utf8');

    output = compiler.default.transpileModule(source, {
      fileName: filePath,
      compilerOptions: {
        module: compiler.default.ModuleKind.ESNext,
        target: compiler.default.ScriptTarget.ES2022,
        jsx: compiler.default.JsxEmit.ReactJSX,
        // Совпадает с tsconfig приложения: type-only импорты выкидываются.
        verbatimModuleSyntax: false,
        esModuleInterop: true,
      },
    }).outputText;

    await mkdir(CACHE_DIR, { recursive: true });
    await writeFile(cachePath, output, 'utf8').catch(() => undefined);
  }

  return { format: 'module', source: output, shortCircuit: true };
}

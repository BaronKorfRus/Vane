/**
 * Загрузчик для `node --test` с TypeScript-исходниками.
 *
 * Node 24 умеет срезать типы, но требует явных расширений в относительных
 * импортах, а Next.js (`moduleResolution: bundler`) их не пишет. Кроме того,
 * приложение использует алиас `@/` → `src/`. Этот хук повторяет оба правила,
 * не меняя исходники приложения.
 */
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SRC_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'src',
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

/**
 * Запуск фоновой индексации истории при старте сервера.
 *
 * Next вызывает `register` один раз на процесс. Индексация идёт порциями и не
 * блокирует запуск: текстовый поиск доступен сразу, смысловой — по мере
 * готовности.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;

  try {
    const { startHistoryIndex } = await import(
      '@/lib/history-index/singleton'
    );
    startHistoryIndex();
  } catch (err) {
    console.error('History index failed to start:', err);
  }
}

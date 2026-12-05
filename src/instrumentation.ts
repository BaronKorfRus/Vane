export const register = async () => {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    try {
      console.log('Running database migrations...');
      await import('./lib/db/migrate');
      console.log('Database migrations completed successfully');
    } catch (error) {
      console.error('Failed to run database migrations:', error);
    }

    await import('./lib/config/index');

    // Фоновая индексация истории: не блокирует запуск, текстовый поиск
    // доступен сразу, смысловой — по мере готовности.
    try {
      const { startHistoryIndex } = await import(
        './lib/history-index/singleton'
      );
      startHistoryIndex();
    } catch (error) {
      console.error('Failed to start history index:', error);
    }
  }
};

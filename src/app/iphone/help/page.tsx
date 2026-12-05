import Link from 'next/link';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Импорт с iPhone — Vane',
};

/**
 * Справка по импорту с iPhone.
 *
 * Открывается, когда команда «Поделиться» не смогла получить адрес черновика
 * (или её запустили без файла). Вместо пустой главной страницы пользователь
 * видит, что именно проверить, и куда вернуться. Токена здесь нет: страница
 * статическая и ничего не раскрывает.
 */
const IPhoneHelpPage = () => {
  return (
    <div className="mx-auto flex min-h-screen w-full max-w-screen-sm flex-col justify-center gap-5 p-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-medium text-black/80 dark:text-white/80">
          Вложение не дошло
        </h1>
        <p className="text-xs text-black/50 dark:text-white/50">
          Черновик не открылся. Ниже — что проверить; сама команда ничего не
          отправила в чат.
        </p>
      </div>

      <ol className="flex list-decimal flex-col gap-3 pl-5 text-sm text-black/70 dark:text-white/70">
        <li>
          Поделитесь файлом из «Фото» или «Файлов» ещё раз: команда принимает
          один скриншот (PNG/JPEG) или одну запись (M4A).
        </li>
        <li>
          Если файл отправляется, но вместо черновика открывается эта страница,
          команда устарела. Удалите её и скачайте заново: Vane → Настройки →
          iPhone → «Скачать команду», затем откройте файл в «Командах».
        </li>
        <li>
          Скриншот iPhone сохраняется в PNG. Фотография в HEIC не принимается:
          при съёмке выберите «Самое совместимое» или сделайте снимок экрана.
        </li>
      </ol>

      <div className="flex flex-wrap gap-3">
        <Link
          href="/"
          className="rounded-full bg-sky-500 px-3 py-2 text-xs text-white transition hover:bg-sky-600"
        >
          Открыть Vane
        </Link>
        <Link
          href="/"
          className="rounded-full border border-light-200 px-3 py-2 text-xs text-black/60 transition hover:text-black dark:border-dark-200 dark:text-white/60 dark:hover:text-white"
        >
          Настройки → iPhone
        </Link>
      </div>
    </div>
  );
};

export default IPhoneHelpPage;

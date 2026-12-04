'use client';

import { useEffect, useState } from 'react';
import { Download, ShieldCheck } from 'lucide-react';

/**
 * Настройки → iPhone.
 *
 * Раздел показывает адрес Vane, объясняет установку команды и отдаёт файл
 * Vane.shortcut. Файл собирается на сервере из подписанного шаблона; если
 * подписанного шаблона на сервере нет, раздел честно об этом говорит и даёт
 * инструкцию, а не выдаёт неподписанный файл за готовый.
 *
 * Пропсы не используются: раздел читает состояние из собственного маршрута.
 * Они объявлены необязательными, потому что SettingsDialogue передаёт всем
 * разделам одинаковый набор (`fields`, `values`).
 */
type Status = {
  origin: string | null;
  shortcut: {
    available: boolean;
    fileName: string;
    reason?: string;
  };
};

const IPhone = (_props?: {
  fields?: unknown;
  values?: unknown;
}) => {
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const load = async () => {
      try {
        const res = await fetch('/api/iphone/status', {
          headers: { accept: 'application/json' },
        });
        if (!res.ok) throw new Error(`status ${res.status}`);
        setStatus(await res.json());
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Не удалось загрузить');
      }
    };
    void load();
  }, []);

  return (
    <div className="flex-1 space-y-6 overflow-y-auto px-6 py-6">
      <div className="flex flex-col gap-1">
        <h3 className="text-sm font-medium text-black dark:text-white">
          Vane на iPhone
        </h3>
        <p className="text-xs text-black/50 dark:text-white/50">
          Скриншот или запись из «Фото» и «Диктофона» попадает в новый черновик
          Vane через «Поделиться».
        </p>
      </div>

      <div className="rounded-lg border border-light-200 dark:border-dark-200 p-4">
        <p className="text-xs text-black/50 dark:text-white/50">Адрес Vane</p>
        <p className="mt-1 break-all font-mono text-sm text-black/80 dark:text-white/80">
          {status?.origin ?? '—'}
        </p>
        <p className="mt-2 text-[11px] text-black/50 dark:text-white/50">
          Адрес берётся из настроенного HTTPS-origin. Если он пуст, задайте
          <code className="mx-1 rounded bg-light-200 px-1 dark:bg-dark-200">
            VANE_PUBLIC_ORIGIN
          </code>
          в окружении контейнера.
        </p>
      </div>

      <div className="rounded-lg border border-light-200 dark:border-dark-200 p-4">
        <div className="flex items-start justify-between gap-4">
          <div className="flex flex-col gap-1">
            <p className="text-sm text-black/80 dark:text-white/80">
              Команда «Vane»
            </p>
            <p className="text-[11px] text-black/50 dark:text-white/50">
              Принимает изображение или файл M4A, отправляет его в Vane и
              открывает новый черновик.
            </p>
          </div>

          {status?.shortcut.available ? (
            <a
              href="/api/iphone/shortcut"
              className="flex shrink-0 items-center gap-1 rounded-full bg-sky-500 px-3 py-2 text-xs text-white transition hover:bg-sky-600"
              download={status.shortcut.fileName}
            >
              <Download size={14} />
              Скачать команду
            </a>
          ) : null}
        </div>

        {status && !status.shortcut.available && (
          <div className="mt-3 flex items-start gap-2 rounded-md bg-light-100 p-3 dark:bg-dark-100">
            <ShieldCheck size={14} className="mt-[2px] shrink-0 text-amber-500" />
            <div className="flex flex-col gap-1">
              <p className="text-[11px] text-black/70 dark:text-white/70">
                Подписанного файла на сервере нет, поэтому скачать команду
                отсюда нельзя: неподписанный `.shortcut` iOS не установит.
              </p>
              <p className="text-[11px] text-black/50 dark:text-white/50">
                {status.shortcut.reason ??
                  'Положите подписанный Apple Shortcuts файл на сервер и перезагрузите раздел.'}
              </p>
            </div>
          </div>
        )}
      </div>

      <ol className="list-decimal space-y-1 pl-4 text-[11px] text-black/60 dark:text-white/60">
        <li>Скачайте команду на iPhone и откройте файл в приложении «Команды».</li>
        <li>Подтвердите установку и разрешения, которые запросит iOS.</li>
        <li>
          В «Фото» или «Диктофоне» нажмите «Поделиться» → «Vane». Откроется
          новый черновик с вложением.
        </li>
        <li>Введите вопрос и отправьте его сами — поиск не стартует автоматически.</li>
      </ol>

      {error && (
        <p className="text-[11px] text-red-500">Не удалось проверить: {error}</p>
      )}
    </div>
  );
};

export default IPhone;

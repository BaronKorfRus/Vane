'use client';

import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';
import { stopSpeech } from '@/lib/tts/player';

/**
 * Оболочка страниц.
 *
 * Здесь же гасится озвучка при уходе из чата: `Layout` живёт всё время, пока
 * приложение открыто, поэтому смена маршрута видна надёжнее, чем размонтирование
 * отдельного сообщения или чата. Переход «/» → «/c/<id>» после отправки нового
 * вопроса сменой чата не считается — иначе только что начатая озвучка
 * обрывалась бы при сохранении чата.
 */
const Layout = ({ children }: { children: React.ReactNode }) => {
  const pathname = usePathname();
  const previousPathname = useRef(pathname);

  useEffect(() => {
    const from = previousPathname.current;
    previousPathname.current = pathname;

    if (from !== pathname && from.startsWith('/c/')) {
      stopSpeech();
    }
  }, [pathname]);

  return (
    <main className="lg:pl-[312px] bg-light-primary dark:bg-dark-primary min-h-screen">
      <div className="max-w-screen-lg lg:mx-auto mx-4">{children}</div>
    </main>
  );
};

export default Layout;

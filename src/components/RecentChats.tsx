'use client';

import { MoreHorizontal } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { cn } from '@/lib/utils';
import { CHATS_CHANGED_EVENT } from '@/lib/chats/events';

type RecentChat = {
  id: string;
  title: string;
};

const RECENT_LIMIT = 10;

/**
 * Недавние чаты в левой панели на компьютере.
 *
 * Порядок задаёт сервер: по времени последнего запроса. Список обновляется
 * после сохранения запроса, удаления чата и перехода между чатами. На
 * телефоне панели нет — история доступна через Library в нижнем меню.
 */
const RecentChats = () => {
  const pathname = usePathname();
  const [chats, setChats] = useState<RecentChat[]>([]);

  const activeId = pathname.startsWith('/c/') ? pathname.slice(3) : null;

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      try {
        const res = await fetch(`/api/chats?limit=${RECENT_LIMIT}`, {
          cache: 'no-store',
        });

        if (!res.ok) return;

        const data = await res.json();
        if (cancelled) return;

        setChats(
          Array.isArray(data.chats)
            ? data.chats.map((chat: RecentChat) => ({
                id: chat.id,
                title: chat.title,
              }))
            : [],
        );
      } catch {
        // Сеть недоступна: оставляем прошлый список, страницу не ломаем.
      }
    };

    void load();

    const onChanged = () => {
      void load();
    };

    window.addEventListener(CHATS_CHANGED_EVENT, onChanged);

    return () => {
      cancelled = true;
      window.removeEventListener(CHATS_CHANGED_EVENT, onChanged);
    };
  }, [pathname]);

  return (
    <aside
      className="hidden lg:fixed lg:inset-y-0 lg:left-[72px] lg:z-40 lg:flex lg:w-[240px] lg:flex-col border-r border-light-200 dark:border-dark-200 bg-light-secondary dark:bg-dark-secondary px-3 py-8"
      aria-label="Недавние чаты"
    >
      <p className="px-2 pb-3 text-[11px] uppercase tracking-wide text-black/40 dark:text-white/40">
        Недавние
      </p>

      <nav className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto">
        {chats.map((chat) => (
          <Link
            key={chat.id}
            href={`/c/${chat.id}`}
            title={chat.title}
            className={cn(
              'truncate rounded-lg px-2 py-1.5 text-[13px] transition duration-150',
              chat.id === activeId
                ? 'bg-light-200 text-black/80 dark:bg-dark-200 dark:text-white/80'
                : 'text-black/60 hover:bg-light-200 hover:text-black/80 dark:text-white/60 dark:hover:bg-dark-200 dark:hover:text-white/80',
            )}
          >
            {chat.title}
          </Link>
        ))}

        {chats.length === 0 && (
          <p className="px-2 py-1.5 text-[12px] text-black/40 dark:text-white/40">
            Пока пусто
          </p>
        )}
      </nav>

      <Link
        href="/library"
        aria-label="Открыть всю историю"
        title="Открыть всю историю"
        className="mt-3 flex items-center justify-center rounded-lg border border-light-200 py-2 text-black/60 transition hover:bg-light-200 hover:text-black/80 dark:border-dark-200 dark:text-white/60 dark:hover:bg-dark-200 dark:hover:text-white/80"
      >
        <MoreHorizontal size={18} />
      </Link>
    </aside>
  );
};

export default RecentChats;

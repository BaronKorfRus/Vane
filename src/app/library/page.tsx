'use client';

import DeleteChat from '@/components/DeleteChat';
import { formatTimeDifference } from '@/lib/utils';
import { CHATS_CHANGED_EVENT } from '@/lib/chats/events';
import {
  BookOpenText,
  ClockIcon,
  FileText,
  Globe2Icon,
  LoaderCircle,
  Search,
} from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';

export interface Chat {
  id: string;
  title: string;
  createdAt: string;
  sources: string[];
  files: { fileId: string; name: string }[];
}

type IndexStatus = {
  state: 'idle' | 'loading' | 'indexing' | 'ready' | 'unavailable';
  done: number;
  total: number;
  model: string;
};

type HistoryResult = {
  chatId: string;
  title: string;
  createdAt: string;
  fragment: string;
  kind: string;
  match: 'exact' | 'tokens' | 'semantic';
  similarity?: number;
};

const Page = () => {
  const [chats, setChats] = useState<Chat[]>([]);
  const [loading, setLoading] = useState(true);

  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<HistoryResult[]>([]);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [indexStatus, setIndexStatus] = useState<IndexStatus | null>(null);
  const [statusTick, setStatusTick] = useState(0);

  const searchSeq = useRef(0);
  const trimmedQuery = query.trim();

  const fetchChats = async () => {
    const res = await fetch(`/api/chats`, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
    });

    if (!res.ok) return;

    const data = await res.json();
    setChats(Array.isArray(data.chats) ? data.chats : []);
  };

  useEffect(() => {
    const load = async () => {
      setLoading(true);
      try {
        await fetchChats();
      } finally {
        setLoading(false);
      }
    };

    void load();

    const onChanged = () => {
      void fetchChats();
    };

    window.addEventListener(CHATS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(CHATS_CHANGED_EVENT, onChanged);
  }, []);

  // Состояние индекса: опрашивается, пока модель готовит старую историю.
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const poll = async () => {
      try {
        const res = await fetch('/api/chats/search', { cache: 'no-store' });
        if (!res.ok) return;

        const data = await res.json();
        if (cancelled) return;

        const status = data.index as IndexStatus;
        setIndexStatus(status);
        setStatusTick((tick) => tick + 1);

        if (status.state === 'loading' || status.state === 'indexing') {
          timer = setTimeout(poll, 1500);
        }
      } catch {
        // Следующая попытка — по действию пользователя.
      }
    };

    void poll();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, []);

  // Поиск с задержкой; поздний ответ старого запроса отбрасывается.
  useEffect(() => {
    if (trimmedQuery.length === 0) {
      searchSeq.current += 1;
      setResults([]);
      setSearchError(null);
      setSearching(false);
      return;
    }

    const seq = searchSeq.current + 1;
    searchSeq.current = seq;
    setSearching(true);

    const timer = setTimeout(async () => {
      try {
        const res = await fetch('/api/chats/search', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: trimmedQuery }),
        });

        const data = await res.json().catch(() => null);

        if (seq !== searchSeq.current) return;

        if (!res.ok) {
          setSearchError(
            typeof data?.message === 'string'
              ? data.message
              : 'Не удалось выполнить поиск.',
          );
          setResults([]);
          return;
        }

        setSearchError(null);
        setResults(Array.isArray(data.results) ? data.results : []);

        if (data.index) setIndexStatus(data.index);
      } catch {
        if (seq !== searchSeq.current) return;
        setSearchError('Нет связи с Vane. Показана обычная история.');
        setResults([]);
      } finally {
        if (seq === searchSeq.current) setSearching(false);
      }
    }, 250);

    return () => clearTimeout(timer);
  }, [trimmedQuery, statusTick]);

  const indexLabel = (() => {
    if (!indexStatus || indexStatus.state === 'ready') return null;

    if (indexStatus.state === 'unavailable') {
      return 'Смысловой поиск недоступен: показаны только текстовые совпадения.';
    }

    if (indexStatus.state === 'loading') {
      return 'Готовлю смысловой поиск по истории…';
    }

    return `Смысловой поиск: проиндексировано ${indexStatus.done} из ${indexStatus.total}. Текстовые совпадения уже доступны.`;
  })();

  const showingSearch = trimmedQuery.length > 0;

  return (
    <div>
      <div className="flex flex-col pt-10 border-b border-light-200/20 dark:border-dark-200/20 pb-6 px-2">
        <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-3">
          <div className="flex items-center justify-center">
            <BookOpenText size={45} className="mb-2.5" />
            <div className="flex flex-col">
              <h1
                className="text-5xl font-normal p-2 pb-0"
                style={{ fontFamily: 'PP Editorial, serif' }}
              >
                Library
              </h1>
              <div className="px-2 text-sm text-black/60 dark:text-white/60 text-center lg:text-left">
                Past chats, sources, and uploads.
              </div>
            </div>
          </div>

          <div className="flex items-center justify-center lg:justify-end gap-2 text-xs text-black/60 dark:text-white/60">
            <span className="inline-flex items-center gap-1 rounded-full border border-black/20 dark:border-white/20 px-2 py-0.5">
              <BookOpenText size={14} />
              {loading
                ? 'Loading…'
                : showingSearch
                  ? `${results.length} ${results.length === 1 ? 'chat' : 'chats'}`
                  : `${chats.length} ${chats.length === 1 ? 'chat' : 'chats'}`}
            </span>
          </div>
        </div>

        <div className="mt-5 flex flex-col gap-2">
          <div className="flex items-center gap-2 rounded-xl border border-light-200 dark:border-dark-200 bg-light-secondary dark:bg-dark-secondary px-3 py-2">
            <Search size={16} className="shrink-0 text-black/40 dark:text-white/40" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Поиск по истории"
              aria-label="Поиск по истории"
              className="w-full bg-transparent text-sm text-black outline-none placeholder:text-black/40 dark:text-white dark:placeholder:text-white/40"
            />
            {searching && (
              <LoaderCircle
                size={15}
                className="shrink-0 animate-spin text-sky-500"
                aria-hidden="true"
              />
            )}
          </div>

          {indexLabel && (
            <p className="px-1 text-[11px] text-black/50 dark:text-white/50">
              {indexLabel}
            </p>
          )}

          {searchError && (
            <p className="px-1 text-[11px] text-amber-600 dark:text-amber-400">
              {searchError}
            </p>
          )}
        </div>
      </div>

      {loading ? (
        <div className="flex flex-row items-center justify-center min-h-[60vh]">
          <svg
            aria-hidden="true"
            className="w-8 h-8 text-light-200 fill-light-secondary dark:text-[#202020] animate-spin dark:fill-[#ffffff3b]"
            viewBox="0 0 100 101"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
          >
            <path
              d="M100 50.5908C100.003 78.2051 78.1951 100.003 50.5908 100C22.9765 99.9972 0.997224 78.018 1 50.4037C1.00281 22.7993 22.8108 0.997224 50.4251 1C78.0395 1.00281 100.018 22.8108 100 50.4251ZM9.08164 50.594C9.06312 73.3997 27.7909 92.1272 50.5966 92.1457C73.4023 92.1642 92.1298 73.4365 92.1483 50.6308C92.1669 27.8251 73.4392 9.0973 50.6335 9.07878C27.8278 9.06026 9.10003 27.787 9.08164 50.594Z"
              fill="currentColor"
            />
            <path
              d="M93.9676 39.0409C96.393 38.4037 97.8624 35.9116 96.9801 33.5533C95.1945 28.8227 92.871 24.3692 90.0681 20.348C85.6237 14.1775 79.4473 9.36872 72.0454 6.45794C64.6435 3.54717 56.3134 2.65431 48.3133 3.89319C45.869 4.27179 44.3768 6.77534 45.014 9.20079C45.6512 11.6262 48.1343 13.0956 50.5786 12.717C56.5073 11.8281 62.5542 12.5399 68.0406 14.7911C73.527 17.0422 78.2187 20.7487 81.5841 25.4923C83.7976 28.5886 85.4467 32.059 86.4416 35.7474C87.1273 38.1189 89.5423 39.6781 91.9676 39.0409Z"
              fill="currentFill"
            />
          </svg>
        </div>
      ) : showingSearch ? (
        <div className="pt-6 pb-28 px-2">
          {results.length === 0 ? (
            <div className="flex flex-col items-center justify-center min-h-[50vh] px-2 text-center">
              <div className="flex items-center justify-center w-12 h-12 rounded-2xl border border-light-200 dark:border-dark-200 bg-light-secondary dark:bg-dark-secondary">
                <Search className="text-black/70 dark:text-white/70" />
              </div>
              <p className="mt-2 text-black/70 dark:text-white/70 text-sm">
                По запросу «{trimmedQuery}» ничего не найдено.
              </p>
              <p className="mt-1 text-black/50 dark:text-white/50 text-xs">
                Попробуйте точную фразу, код или другие слова.
              </p>
            </div>
          ) : (
            <div className="rounded-2xl border border-light-200 dark:border-dark-200 overflow-hidden bg-light-primary dark:bg-dark-primary">
              {results.map((result, index) => (
                <div
                  key={result.chatId}
                  className={
                    'group flex flex-col gap-2 p-4 hover:bg-light-secondary dark:hover:bg-dark-secondary transition-colors duration-200 ' +
                    (index !== results.length - 1
                      ? 'border-b border-light-200 dark:border-dark-200'
                      : '')
                  }
                >
                  <div className="flex items-start justify-between gap-3">
                    <Link
                      href={`/c/${result.chatId}`}
                      className="flex-1 text-black dark:text-white text-base lg:text-lg font-medium leading-snug line-clamp-2 group-hover:text-[#24A0ED] transition duration-200"
                      title={result.title}
                    >
                      {result.title}
                    </Link>
                    <span className="shrink-0 rounded-full border border-black/15 px-2 py-0.5 text-[10px] uppercase tracking-wide text-black/50 dark:border-white/20 dark:text-white/50">
                      {result.match === 'semantic' ? 'по смыслу' : 'точное'}
                    </span>
                  </div>

                  <p className="text-sm leading-relaxed text-black/70 dark:text-white/70">
                    {result.fragment}
                  </p>

                  <span className="inline-flex items-center gap-1 text-xs text-black/50 dark:text-white/50">
                    <ClockIcon size={13} />
                    {formatTimeDifference(new Date(), result.createdAt)} Ago
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : chats.length === 0 ? (
        <div className="flex flex-col items-center justify-center min-h-[70vh] px-2 text-center">
          <div className="flex items-center justify-center w-12 h-12 rounded-2xl border border-light-200 dark:border-dark-200 bg-light-secondary dark:bg-dark-secondary">
            <BookOpenText className="text-black/70 dark:text-white/70" />
          </div>
          <p className="mt-2 text-black/70 dark:text-white/70 text-sm">
            No chats found.
          </p>
          <p className="mt-1 text-black/70 dark:text-white/70 text-sm">
            <Link href="/" className="text-sky-400">
              Start a new chat
            </Link>{' '}
            to see it listed here.
          </p>
        </div>
      ) : (
        <div className="pt-6 pb-28 px-2">
          <div className="rounded-2xl border border-light-200 dark:border-dark-200 overflow-hidden bg-light-primary dark:bg-dark-primary">
            {chats.map((chat, index) => {
              const sourcesLabel =
                chat.sources.length === 0
                  ? null
                  : chat.sources.length <= 2
                    ? chat.sources
                        .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
                        .join(', ')
                    : `${chat.sources
                        .slice(0, 2)
                        .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
                        .join(', ')} + ${chat.sources.length - 2}`;

              return (
                <div
                  key={chat.id}
                  className={
                    'group flex flex-col gap-2 p-4 hover:bg-light-secondary dark:hover:bg-dark-secondary transition-colors duration-200 ' +
                    (index !== chats.length - 1
                      ? 'border-b border-light-200 dark:border-dark-200'
                      : '')
                  }
                >
                  <div className="flex items-start justify-between gap-3">
                    <Link
                      href={`/c/${chat.id}`}
                      className="flex-1 text-black dark:text-white text-base lg:text-lg font-medium leading-snug line-clamp-2 group-hover:text-[#24A0ED] transition duration-200"
                      title={chat.title}
                    >
                      {chat.title}
                    </Link>
                    <div className="pt-0.5 shrink-0">
                      <DeleteChat
                        chatId={chat.id}
                        chats={chats}
                        setChats={setChats}
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-black/70 dark:text-white/70">
                    <span className="inline-flex items-center gap-1 text-xs">
                      <ClockIcon size={14} />
                      {formatTimeDifference(new Date(), chat.createdAt)} Ago
                    </span>

                    {sourcesLabel && (
                      <span className="inline-flex items-center gap-1 text-xs border border-black/20 dark:border-white/20 rounded-full px-2 py-0.5">
                        <Globe2Icon size={14} />
                        {sourcesLabel}
                      </span>
                    )}
                    {chat.files.length > 0 && (
                      <span className="inline-flex items-center gap-1 text-xs border border-black/20 dark:border-white/20 rounded-full px-2 py-0.5">
                        <FileText size={14} />
                        {chat.files.length}{' '}
                        {chat.files.length === 1 ? 'file' : 'files'}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};

export default Page;

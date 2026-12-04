'use client';

import { LoaderCircle, Mic, Square, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { DictationController } from '@/lib/voice/useDictation';

/**
 * Кнопка диктовки для поля ввода.
 *
 * Одна кнопка, три состояния: «Надиктовать» → «Стоп» (с секундами) →
 * «Распознаю». Пока идёт запись, рядом появляется отмена: она обрывает и
 * запись, и уже начатое распознавание, не трогая набранный текст.
 *
 * Кнопка лежит внутри `<form>` композера, поэтому у всех кнопок здесь
 * `type="button"` — иначе «Стоп» отправлял бы сообщение.
 */
const DictationButton = ({
  dictation,
  className,
}: {
  dictation: DictationController;
  className?: string;
}) => {
  const { phase, elapsed, available, start, stop, cancel } = dictation;

  if (!available) return null;

  const recording = phase === 'recording';
  const transcribing = phase === 'transcribing';

  const label = recording
    ? `Стоп (${elapsed} с)`
    : transcribing
      ? 'Распознаю'
      : 'Надиктовать';

  return (
    <div className={cn('flex flex-row items-center gap-1', className)}>
      <button
        type="button"
        onClick={() => {
          if (recording) stop();
          else if (!transcribing) void start();
        }}
        disabled={transcribing}
        aria-label={label}
        title={label}
        className={cn(
          'flex items-center gap-1 rounded-full p-2 transition duration-100',
          recording
            ? 'bg-red-500 text-white hover:bg-red-500/85'
            : 'text-black/60 hover:bg-light-200/60 dark:text-white/60 dark:hover:bg-dark-200/60',
          transcribing && 'opacity-70',
        )}
      >
        {recording ? (
          <Square size={15} className="fill-current" />
        ) : transcribing ? (
          <LoaderCircle size={16} className="animate-spin" />
        ) : (
          <Mic size={16} />
        )}
        {recording && (
          <span className="text-[11px] font-medium tabular-nums">{elapsed} с</span>
        )}
      </button>

      {(recording || transcribing) && (
        <button
          type="button"
          onClick={cancel}
          aria-label="Отменить диктовку"
          title="Отменить"
          className="rounded-full p-1.5 text-black/40 transition hover:bg-light-200/60 hover:text-black/70 dark:text-white/40 dark:hover:bg-dark-200/60 dark:hover:text-white/70"
        >
          <X size={14} />
        </button>
      )}
    </div>
  );
};

export default DictationButton;

/** Сообщение об ошибке диктовки рядом с полем. */
export const DictationError = ({
  dictation,
}: {
  dictation: DictationController;
}) => {
  if (!dictation.error) return null;

  return (
    <p className="flex items-start gap-1 px-2 pt-1 text-[11px] text-amber-600 dark:text-amber-400">
      <span className="flex-1">{dictation.error}</span>
      <button
        type="button"
        onClick={dictation.clearError}
        aria-label="Скрыть сообщение"
        className="shrink-0 opacity-60 hover:opacity-100"
      >
        <X size={12} />
      </button>
    </p>
  );
};

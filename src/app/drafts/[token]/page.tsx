'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  ArrowRight,
  Image as ImageIcon,
  LoaderCircle,
  Mic,
  Trash2,
  X,
} from 'lucide-react';
import {
  deleteDraft,
  fetchDraft,
  purgeExpiredDrafts,
  putDraftQuestion,
  removeDraftItem,
  type DraftRecord,
} from '@/lib/intake/client';
import { useChat } from '@/lib/hooks/useChat';
import { downscaleBrowserImage } from '@/lib/vision/client';
import { MAX_IMAGES } from '@/lib/vision/limits';
import { insertDictation, dictationErrorMessage } from '@/lib/voice/dictation';
import { transcribeAudioBlob, useDictation } from '@/lib/voice/useDictation';
import DictationButton, {
  DictationError,
} from '@/components/MessageInputActions/DictationButton';

/**
 * Черновик, открытый из «Поделиться» на iPhone.
 *
 * Вложение уже прикреплено и видно, поиск сам не начинается: вопрос вводит
 * пользователь и отправляет сам.
 *
 * Картинки уменьшаются здесь и уходят в общий путь отправки — тот же, что у
 * поля ввода: один vision-вызов, тот же шаг расшифровки, та же обработка
 * ошибок. Ошибка распознавания не удаляет черновик: текст и вложения остаются
 * для повтора. Аудио ждёт этапа диктовки и остаётся в черновике.
 */
const DraftPage = () => {
  const params = useParams<{ token: string }>();
  const router = useRouter();
  const token = params?.token ?? '';
  const { sendMessageWithImages, chatId } = useChat();

  const [record, setRecord] = useState<DraftRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Предупреждение рядом с формой: страницу оно не заменяет. */
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [question, setQuestion] = useState('');
  const [sending, setSending] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const caretRef = useRef<{ start: number; end: number } | null>(null);
  const pendingCaretRef = useRef<number | null>(null);

  const rememberCaret = () => {
    const input = textareaRef.current;

    caretRef.current = input
      ? { start: input.selectionStart, end: input.selectionEnd }
      : null;
  };

  /** Вставить текст с микрофона в позицию курсора черновика. */
  const dictation = useDictation({
    onText: (text) => {
      const caret = caretRef.current;

      setQuestion((current) => {
        const result = insertDictation({
          value: current,
          selectionStart: caret?.start ?? null,
          selectionEnd: caret?.end ?? null,
          dictated: text,
        });

        pendingCaretRef.current = result.caret;
        return result.value;
      });
    },
  });

  useEffect(() => {
    const caret = pendingCaretRef.current;
    if (caret === null) return;

    pendingCaretRef.current = null;

    const input = textareaRef.current;
    if (!input) return;

    input.focus();
    input.setSelectionRange(caret, caret);
    caretRef.current = { start: caret, end: caret };
  }, [question]);

  const load = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    try {
      await purgeExpiredDrafts();
      const result = await fetchDraft(token);
      if (!result.ok) {
        setError(
          result.status === 404 || result.status === 410
            ? 'Черновик уже открыт или истёк. Поделитесь файлом из приложения ещё раз.'
            : result.message,
        );
        return;
      }
      setRecord(result.record);
      setQuestion(result.record.question ?? '');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Не удалось открыть черновик',
      );
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  // Вопрос сохраняется с задержкой: запись идёт в IndexedDB, где лежат и
  // файлы вложений, поэтому сохранять на каждое нажатие слишком дорого.
  useEffect(() => {
    if (loading || !record) return;
    const timer = setTimeout(() => {
      void putDraftQuestion(token, question).catch(() => undefined);
    }, 500);
    return () => clearTimeout(timer);
  }, [question, token, record, loading]);

  const images = useMemo(
    () => (record?.items ?? []).filter((i) => i.kind !== 'audio/mp4'),
    [record],
  );
  const audio = useMemo(
    () => (record?.items ?? []).find((i) => i.kind === 'audio/mp4'),
    [record],
  );

  const previews = useMemo(() => {
    if (!record) return [] as { url: string; item: DraftRecord['items'][number] }[];
    return images
      .map((item) => {
        const blob = record.blobs[item.index];
        return blob ? { url: URL.createObjectURL(blob), item } : null;
      })
      .filter(
        (entry): entry is { url: string; item: DraftRecord['items'][number] } =>
          entry !== null,
      );
  }, [record, images]);

  useEffect(
    () => () => {
      for (const preview of previews) URL.revokeObjectURL(preview.url);
    },
    [previews],
  );

  /**
   * Расшифровка вложенного M4A в редактируемый текст.
   *
   * Тот же путь, что у микрофона: `decodeToPcm` → `transcribePcm`. Пользователь
   * нажимает кнопку сам — автоматически ничего не отправляется. После успеха
   * текст попадает в поле, где его можно править; файл остаётся в черновике.
   */
  const [audioBusy, setAudioBusy] = useState(false);
  const [audioNotice, setAudioNotice] = useState<string | null>(null);

  const transcribeDraftAudio = async () => {
    if (!record || !audio || audioBusy) return;

    const blob = record.blobs[audio.index];
    if (!blob) {
      setAudioNotice('Аудио не найдено в черновике.');
      return;
    }

    setAudioBusy(true);
    setAudioNotice(null);

    try {
      const result = await transcribeAudioBlob(blob);

      if (!result.ok) {
        setAudioNotice(dictationErrorMessage(result.error));
        return;
      }

      const text = result.text.trim();

      if (!text) {
        setAudioNotice('В записи не распознана речь.');
        return;
      }

      // Текст дописывается в конец поля черновика: пользователь мог уже
      // начать печатать вопрос, и затирать его нельзя.
      setQuestion((current) => {
        const joined = current.trim().length > 0 ? `${current.trim()} ${text}` : text;
        pendingCaretRef.current = joined.length;
        return joined;
      });
    } finally {
      setAudioBusy(false);
    }
  };

  const clearDraft = async () => {
    await deleteDraft(token).catch(() => undefined);
    setRecord(null);
    router.push('/');
  };

  /**
   * Отправка вопроса вместе с изображениями черновика.
   *
   * Изображения уменьшаются здесь и уходят в общий путь отправки — тот же,
   * что у поля ввода: один vision-вызов, тот же шаг расшифровки и та же
   * обработка ошибок. Текст без изображений отправляется как обычный поиск.
   */
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = question.trim();
    if ((!text && previews.length === 0) || sending) return;

    setSending(true);
    setNotice(null);

    try {
      await putDraftQuestion(token, text).catch(() => undefined);

      const blobs = previews
        .map((preview) => record?.blobs[preview.item.index])
        .filter((blob): blob is Blob => blob !== undefined)
        .slice(0, MAX_IMAGES);

      const prepared: string[] = [];

      for (const blob of blobs) {
        try {
          const { dataUrl } = await downscaleBrowserImage(blob);
          prepared.push(dataUrl);
        } catch (err) {
          // Одно изображение не должно срывать отправку остальных: оно
          // пропускается, а пользователь видит предупреждение.
          setNotice(
            err instanceof Error
              ? `Одно изображение не удалось подготовить: ${err.message}`
              : 'Одно изображение не удалось подготовить.',
          );
        }
      }

      const sent = await sendMessageWithImages(text, prepared);

      if (!sent) {
        // Ошибку показал общий путь отправки, черновик и текст остались.
        return;
      }

      // Ответ принят сервером: одноразовый черновик больше не нужен, а
      // пользователь переходит в сам чат, а не остаётся на странице черновика.
      await deleteDraft(token).catch(() => undefined);
      router.push(chatId ? `/c/${chatId}` : '/');
    } finally {
      setSending(false);
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <LoaderCircle className="animate-spin text-sky-500" size={20} />
      </div>
    );
  }

  if (error) {
    return (
      <div className="mx-auto flex min-h-screen max-w-screen-sm flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-sm text-black/70 dark:text-white/70">{error}</p>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <Link href="/" className="text-sm text-sky-500 hover:underline">
            Открыть Vane
          </Link>
          <Link
            href="/iphone/help"
            className="text-sm text-black/50 hover:underline dark:text-white/50"
          >
            Что проверить
          </Link>
        </div>
      </div>
    );
  }

  const hasImages = previews.length > 0;

  return (
    <div className="mx-auto flex min-h-screen w-full max-w-screen-sm flex-col justify-center gap-6 p-4">
      <div className="flex flex-col gap-1">
        <h2 className="text-2xl font-medium text-black/80 dark:text-white/80">
          Черновик с iPhone
        </h2>
        <p className="text-xs text-black/50 dark:text-white/50">
          Вложение уже прикреплено. Поиск не запускается, пока вы не отправите
          вопрос.
        </p>
      </div>

      {hasImages && (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-2">
            {previews.map((preview, i) => (
              <div
                key={preview.item.index}
                className="relative h-24 w-24 overflow-hidden rounded-lg border border-light-200 dark:border-dark-200"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={preview.url}
                  alt={`Вложение ${i + 1}`}
                  className="h-full w-full object-cover"
                />
                <button
                  type="button"
                  onClick={async () => {
                    const next = await removeDraftItem(token, preview.item.index);
                    if (!next) {
                      // Не отправляем молча на главную: объясняем, почему
                      // вложение убрать не удалось, и оставляем ссылку.
                      setError(
                        'Черновик истёк или уже открыт в другой вкладке. Поделитесь файлом из приложения ещё раз.',
                      );
                      return;
                    }
                    setRecord(next);
                  }}
                  className="absolute right-1 top-1 rounded-full bg-black/60 p-1 text-white"
                  aria-label="Убрать вложение"
                >
                  <X size={12} />
                </button>
              </div>
            ))}
          </div>
          <p className="flex items-start gap-1 text-[11px] text-black/50 dark:text-white/50">
            <ImageIcon size={12} className="mt-[2px] shrink-0" />
            При отправке Vane передаст изображение внешней vision-модели и
            сохранит распознанный текст в истории чата. Не отправляйте чужие
            скриншоты и документы.
          </p>
        </div>
      )}

      {audio && (
        <div className="flex flex-col gap-2 rounded-lg border border-light-200 p-3 dark:border-dark-200">
          <div className="flex items-start gap-2">
            <Mic size={16} className="mt-[2px] shrink-0 text-sky-500" />
            <div className="flex flex-col gap-1">
              <p className="text-xs text-black/70 dark:text-white/70">
                Аудио сохранено в черновике ({(audio.bytes / 1024).toFixed(0)} КБ).
              </p>
              <p className="text-[11px] text-black/50 dark:text-white/50">
                Расшифровка идёт на этом устройстве до отправки. Звук уходит
                только на локальный Vane, не в интернет.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void transcribeDraftAudio()}
            disabled={audioBusy}
            className="flex items-center justify-center gap-1 self-start rounded-full bg-sky-500 px-3 py-1.5 text-[11px] text-white transition disabled:bg-[#e0e0dc] disabled:text-black/40 dark:disabled:bg-[#ececec21] dark:disabled:text-white/40"
          >
            {audioBusy ? (
              <LoaderCircle size={13} className="animate-spin" />
            ) : (
              <Mic size={13} />
            )}
            {audioBusy ? 'Распознаю…' : 'Распознать аудио в текст'}
          </button>

          {audioNotice && (
            <p className="text-[11px] text-amber-600 dark:text-amber-400">
              {audioNotice}
            </p>
          )}
        </div>
      )}

      <form onSubmit={submit} className="flex flex-col gap-3">
        <textarea
          ref={textareaRef}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onSelect={rememberCaret}
          onClick={rememberCaret}
          onKeyUp={rememberCaret}
          rows={4}
          placeholder="Введите вопрос по вложению…"
          className="w-full resize-none rounded-2xl border border-light-200 bg-light-secondary px-4 py-3 text-sm text-black placeholder:text-black/50 focus:outline-none dark:border-dark-200 dark:bg-dark-secondary dark:text-white dark:placeholder:text-white/50"
        />

        <DictationError dictation={dictation} />

        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={clearDraft}
              className="flex items-center gap-1 text-xs text-black/50 hover:text-black/80 dark:text-white/50 dark:hover:text-white/80"
            >
              <Trash2 size={13} />
              Закрыть черновик
            </button>
            <DictationButton dictation={dictation} />
          </div>

          <button
            type="submit"
            disabled={(!question.trim() && previews.length === 0) || sending}
            className="flex items-center gap-1 rounded-full bg-sky-500 px-3 py-2 text-xs text-white transition disabled:bg-[#e0e0dc] disabled:text-black/40 dark:disabled:bg-[#ececec21] dark:disabled:text-white/40"
          >
            {sending ? (
              <LoaderCircle size={14} className="animate-spin" />
            ) : (
              <ArrowRight size={14} />
            )}
            Отправить
          </button>
        </div>

        {notice && (
          <p className="text-[11px] text-amber-600 dark:text-amber-400">
            {notice}
          </p>
        )}
      </form>
    </div>
  );
};

export default DraftPage;

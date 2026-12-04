import { cn } from '@/lib/utils';
import { ArrowUp } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import TextareaAutosize from 'react-textarea-autosize';
import AttachSmall from './MessageInputActions/AttachSmall';
import ImageAttach, {
  ImageAttachments,
} from './MessageInputActions/ImageAttach';
import DictationButton, {
  DictationError,
} from './MessageInputActions/DictationButton';
import { useChat } from '@/lib/hooks/useChat';
import { insertDictation } from '@/lib/voice/dictation';
import { useDictation } from '@/lib/voice/useDictation';

const MessageInput = () => {
  const { loading, sendMessage, images, chatId } = useChat();

  const [copilotEnabled, setCopilotEnabled] = useState(false);
  const [message, setMessage] = useState('');
  const [textareaRows, setTextareaRows] = useState(1);
  const [mode, setMode] = useState<'multi' | 'single'>('single');

  const canSend = message.trim().length > 0 || images.length > 0;

  useEffect(() => {
    if (textareaRows >= 2 && message && mode === 'single') {
      setMode('multi');
    } else if (!message && mode === 'multi') {
      setMode('single');
    }
  }, [textareaRows, mode, message]);

  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  /**
   * Позиция курсора на момент начала записи.
   *
   * В ref, а не в состоянии: обновление на каждое движение каретки
   * перерисовывало бы композер без нужды. `null` — поле не в фокусе, текст
   * дописывается в конец.
   *
   * Запоминается при старте записи, а не при её остановке: пока пользователь
   * говорит, он мог кликнуть в другое место, но текст должен попасть туда,
   * где был курсор, когда он начал диктовать.
   */
  const caretRef = useRef<{ start: number; end: number } | null>(null);

  const rememberCaret = () => {
    const input = inputRef.current;

    caretRef.current = input
      ? { start: input.selectionStart, end: input.selectionEnd }
      : null;
  };

  /** Куда встанет курсор после вставки; заполняется в обновлении состояния. */
  const pendingCaretRef = useRef<number | null>(null);

  const dictation = useDictation({
    resetKey: chatId ?? 'new',
    onText: (text) => {
      const caret = caretRef.current;

      setMessage((current) => {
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

  // Курсор ставится после того, как React применит новое значение поля.
  useEffect(() => {
    const caret = pendingCaretRef.current;
    if (caret === null) return;

    pendingCaretRef.current = null;

    const input = inputRef.current;
    if (!input) return;

    input.focus();
    input.setSelectionRange(caret, caret);
    caretRef.current = { start: caret, end: caret };
  }, [message]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const activeElement = document.activeElement;

      const isInputFocused =
        activeElement?.tagName === 'INPUT' ||
        activeElement?.tagName === 'TEXTAREA' ||
        activeElement?.hasAttribute('contenteditable');

      if (e.key === '/' && !isInputFocused) {
        e.preventDefault();
        inputRef.current?.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  const submit = async () => {
    if (loading) return;

    // Текст очищается только после успешной отправки: при отказе
    // распознавания черновик с вложениями должен остаться на месте.
    const sent = await sendMessage(message);
    if (sent) setMessage('');
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.shiftKey && !loading) {
          e.preventDefault();
          void submit();
        }
      }}
      className={cn(
        'relative bg-light-secondary dark:bg-dark-secondary p-4 flex items-center overflow-visible border border-light-200 dark:border-dark-200 shadow-sm shadow-light-200/10 dark:shadow-black/20 transition-all duration-200 focus-within:border-light-300 dark:focus-within:border-dark-300',
        mode === 'multi' ? 'flex-col rounded-2xl' : 'flex-row rounded-full',
      )}
    >
      <ImageAttachments />
      {mode === 'single' && <AttachSmall />}
      {mode === 'single' && <ImageAttach />}
      {mode === 'single' && <DictationButton dictation={dictation} />}
      <TextareaAutosize
        ref={inputRef}
        value={message}
        onChange={(e) => setMessage(e.target.value)}
        onSelect={rememberCaret}
        onClick={rememberCaret}
        onKeyUp={rememberCaret}
        onHeightChange={(height, props) => {
          setTextareaRows(Math.ceil(height / props.rowHeight));
        }}
        className="transition bg-transparent dark:placeholder:text-white/50 placeholder:text-sm text-sm dark:text-white resize-none focus:outline-none w-full px-2 max-h-24 lg:max-h-36 xl:max-h-48 flex-grow flex-shrink"
        placeholder="Ask a follow-up"
      />
      {mode === 'single' && (
        <button
          disabled={!canSend || loading}
          className="bg-[#24A0ED] text-white disabled:text-black/50 dark:disabled:text-white/50 hover:bg-opacity-85 transition duration-100 disabled:bg-[#e0e0dc79] dark:disabled:bg-[#ececec21] rounded-full p-2"
        >
          <ArrowUp className="bg-background" size={17} />
        </button>
      )}
      {mode === 'multi' && (
        <div className="flex flex-row items-center justify-between w-full pt-2">
          <div className="flex flex-row items-center space-x-1">
            <AttachSmall />
            <ImageAttach />
            <DictationButton dictation={dictation} />
          </div>
          <button
            disabled={!canSend || loading}
            className="bg-[#24A0ED] text-white disabled:text-black/50 dark:disabled:text-white/50 hover:bg-opacity-85 transition duration-100 disabled:bg-[#e0e0dc79] dark:disabled:bg-[#ececec21] rounded-full p-2"
          >
            <ArrowUp className="bg-background" size={17} />
          </button>
        </div>
      )}
      <div className="absolute left-0 right-0 top-full">
        <DictationError dictation={dictation} />
      </div>
    </form>
  );
};

export default MessageInput;

import { ArrowRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import TextareaAutosize from 'react-textarea-autosize';
import Sources from './MessageInputActions/Sources';
import Optimization from './MessageInputActions/Optimization';
import Attach from './MessageInputActions/Attach';
import ImageAttach, {
  ImageAttachments,
} from './MessageInputActions/ImageAttach';
import DictationButton, {
  DictationError,
} from './MessageInputActions/DictationButton';
import { useChat } from '@/lib/hooks/useChat';
import { insertDictation } from '@/lib/voice/dictation';
import { useDictation } from '@/lib/voice/useDictation';
import ModelSelector from './MessageInputActions/ChatModelSelector';

const EmptyChatMessageInput = () => {
  const { sendMessage, images } = useChat();

  /* const [copilotEnabled, setCopilotEnabled] = useState(false); */
  const [message, setMessage] = useState('');

  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  /**
   * Курсор на момент старта записи и курсор после вставки.
   *
   * Первый — потому что за время диктовки фокус мог уйти, а текст должен
   * попасть туда, где пользователь начал говорить. Второй — чтобы поставить
   * каретку после вставленного фрагмента, когда React применит значение.
   */
  const caretRef = useRef<{ start: number; end: number } | null>(null);
  const pendingCaretRef = useRef<number | null>(null);

  const rememberCaret = () => {
    const input = inputRef.current;

    caretRef.current = input
      ? { start: input.selectionStart, end: input.selectionEnd }
      : null;
  };

  const dictation = useDictation({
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

    inputRef.current?.focus();

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  const submit = async () => {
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
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          void submit();
        }
      }}
      className="w-full"
    >
      <div className="flex flex-col bg-light-secondary dark:bg-dark-secondary px-3 pt-5 pb-3 rounded-2xl w-full border border-light-200 dark:border-dark-200 shadow-sm shadow-light-200/10 dark:shadow-black/20 transition-all duration-200 focus-within:border-light-300 dark:focus-within:border-dark-300">
        <ImageAttachments />
        <TextareaAutosize
          ref={inputRef}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          onSelect={rememberCaret}
          onClick={rememberCaret}
          onKeyUp={rememberCaret}
          minRows={2}
          className="px-2 bg-transparent placeholder:text-[15px] placeholder:text-black/50 dark:placeholder:text-white/50 text-sm text-black dark:text-white resize-none focus:outline-none w-full max-h-24 lg:max-h-36 xl:max-h-48"
          placeholder="Ask anything..."
        />
        <DictationError dictation={dictation} />
        <div className="flex flex-row items-center justify-between mt-4">
          <Optimization />
          <div className="flex flex-row items-center space-x-2">
            <div className="flex flex-row items-center space-x-1">
              <Sources />
              <ModelSelector />
              <Attach />
              <ImageAttach />
              <DictationButton dictation={dictation} />
            </div>
            <button
              disabled={message.trim().length === 0 && images.length === 0}
              className="bg-sky-500 text-white disabled:text-black/50 dark:disabled:text-white/50 disabled:bg-[#e0e0dc] dark:disabled:bg-[#ececec21] hover:bg-opacity-85 transition duration-100 rounded-full p-2"
            >
              <ArrowRight className="bg-background" size={17} />
            </button>
          </div>
        </div>
      </div>
    </form>
  );
};

export default EmptyChatMessageInput;

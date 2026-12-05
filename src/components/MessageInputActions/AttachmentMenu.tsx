'use client';

/**
 * Единое меню вложений для обоих полей ввода.
 *
 * Раньше рядом стояли две кнопки: скрепка для документов и отдельная кнопка
 * изображения. Пользователь читает это как два разных места, хотя действие
 * одно — «прикрепить». Здесь оба типа файлов живут пунктами одного меню,
 * поэтому отдельной кнопки изображения больше нет.
 *
 * Что остаётся неизменным:
 * - документы уходят прежним путём в `/api/uploads` с моделью эмбеддингов;
 * - изображения идут через `addImages` (уменьшение в браузере, PNG/JPEG),
 *   как при вставке `Ctrl+V`/`Cmd+V`;
 * - превью изображений и подсказка о внешней vision-модели показывает
 *   `ImageAttachments` отдельно, чтобы меню не разрасталось.
 */
import {
  Popover,
  PopoverButton,
  PopoverPanel,
} from '@headlessui/react';
import {
  FileUp,
  ImagePlus,
  LoaderCircle,
  Paperclip,
  Plus,
  Trash,
} from 'lucide-react';
import { useRef, useState } from 'react';
import { useChat } from '@/lib/hooks/useChat';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';

type Variant = 'default' | 'compact';

/**
 * @param variant `default` — поле на первом экране, `compact` — компактная
 *   панель внутри открытого чата. Меняется только вид кнопки и панели,
 *   поведение одно и то же.
 */
const AttachmentMenu = ({ variant = 'default' }: { variant?: Variant }) => {
  const {
    files,
    setFiles,
    setFileIds,
    fileIds,
    images,
    imagesLoading,
    addImages,
    maxImages,
  } = useChat();

  const [loading, setLoading] = useState(false);
  const documentInputRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);

  const compact = variant === 'compact';
  const attachedCount = files.length + images.length;

  const handleDocuments = async (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const selectedFiles = event.target.files;

    if (!selectedFiles?.length) return;

    setLoading(true);

    try {
      const data = new FormData();

      for (let i = 0; i < selectedFiles.length; i++) {
        data.append('files', selectedFiles[i]);
      }

      const embeddingModelProvider = localStorage.getItem(
        'embeddingModelProviderId',
      );
      const embeddingModel = localStorage.getItem('embeddingModelKey');

      if (!embeddingModelProvider || !embeddingModel) {
        throw new Error('Please select an embedding model before uploading.');
      }

      data.append('embedding_model_provider_id', embeddingModelProvider);
      data.append('embedding_model_key', embeddingModel);

      const res = await fetch('/api/uploads', { method: 'POST', body: data });
      const resData = await res.json().catch(() => ({}));

      if (!res.ok) {
        throw new Error(resData.message || 'Failed to upload file(s).');
      }

      if (!Array.isArray(resData.files)) {
        throw new Error('Invalid upload response from server.');
      }

      setFiles([...files, ...resData.files]);
      setFileIds([
        ...fileIds,
        ...resData.files.map((file: { fileId: string }) => file.fileId),
      ]);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to upload file(s).');
    } finally {
      setLoading(false);
      event.target.value = '';
    }
  };

  const handleImages = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const selected = event.target.files;

    if (!selected?.length) return;

    await addImages(selected);
    // Сброс, чтобы выбор того же файла снова сработал.
    event.target.value = '';
  };

  const busy = loading || imagesLoading;

  const buttonClass = compact
    ? 'flex flex-row items-center justify-between space-x-1 p-1 text-black/50 dark:text-white/50 rounded-xl hover:bg-light-secondary dark:hover:bg-dark-secondary active:scale-95 transition duration-200 hover:text-black dark:hover:text-white'
    : 'flex items-center justify-center active:border-none hover:bg-light-200 hover:dark:bg-dark-200 p-2 rounded-lg focus:outline-none headless-open:text-black dark:headless-open:text-white text-black/50 dark:text-white/50 active:scale-95 transition duration-200 hover:text-black dark:hover:text-white';

  return (
    <Popover className={compact ? 'max-w-[15rem] md:max-w-md lg:max-w-lg' : 'relative w-full max-w-[15rem] md:max-w-md lg:max-w-lg'}>
      <PopoverButton
        type="button"
        aria-label="Вложения"
        disabled={busy}
        title="Прикрепить файл или изображение"
        className={cn(buttonClass, 'relative')}
      >
        {busy ? (
          <LoaderCircle
            size={compact ? 20 : 16}
            className="animate-spin text-sky-500"
          />
        ) : (
          <Paperclip size={compact ? 16 : 16} />
        )}
        {attachedCount > 0 && (
          <span className="absolute -right-0.5 -top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-sky-500 px-1 text-[9px] font-medium leading-none text-white">
            {attachedCount}
          </span>
        )}
      </PopoverButton>

      <PopoverPanel
        className={cn(
          'absolute z-10 w-64 md:w-[350px]',
          compact ? 'bottom-14 left-0' : 'right-0',
        )}
        static={false}
      >
        <div className="flex max-h-[320px] w-full flex-col overflow-y-auto rounded-md border border-light-200 bg-light-primary dark:border-dark-200 dark:bg-dark-primary">
          <div className="flex items-center justify-between px-3 py-2">
            <h4 className="text-sm font-medium text-black/70 dark:text-white/70">
              Вложения
            </h4>
            {(files.length > 0 || images.length > 0) && (
              <button
                type="button"
                onClick={() => {
                  setFiles([]);
                  setFileIds([]);
                }}
                className="flex flex-row items-center space-x-1 text-black/70 transition duration-200 hover:text-black dark:text-white/70 dark:hover:text-white"
              >
                <Trash size={13} />
                <span className="text-xs">Очистить файлы</span>
              </button>
            )}
          </div>

          <div className="mx-2 h-[0.5px] bg-white/10" />

          <div className="flex flex-col p-1">
            <button
              type="button"
              onClick={() => documentInputRef.current?.click()}
              disabled={loading}
              className="flex items-center gap-2 rounded-md px-2 py-2 text-left text-black/70 transition hover:bg-light-200 disabled:opacity-50 dark:text-white/70 dark:hover:bg-dark-200"
            >
              <Plus size={15} />
              <FileUp size={15} />
              <span className="text-xs">Добавить файл (PDF, DOCX, TXT)</span>
            </button>

            <button
              type="button"
              onClick={() => imageInputRef.current?.click()}
              disabled={imagesLoading || images.length >= maxImages}
              className="flex items-center gap-2 rounded-md px-2 py-2 text-left text-black/70 transition hover:bg-light-200 disabled:opacity-40 dark:text-white/70 dark:hover:bg-dark-200"
            >
              <ImagePlus size={15} />
              <span className="text-xs">
                {images.length >= maxImages
                  ? `Не больше ${maxImages} изображений`
                  : 'Добавить изображение (PNG, JPEG)'}
              </span>
            </button>
          </div>

          {files.length > 0 && (
            <>
              <div className="mx-2 h-[0.5px] bg-white/10" />
              <div className="flex flex-col">
                {files.map((file, i) => (
                  <div
                    key={`${file.fileId}-${i}`}
                    className="flex flex-row items-center justify-start space-x-3 p-3"
                  >
                    <div className="flex h-9 w-9 items-center justify-center rounded-md bg-light-100 dark:bg-dark-100">
                      <FileUp
                        size={16}
                        className="text-black/70 dark:text-white/70"
                      />
                    </div>
                    <p className="text-xs text-black/70 dark:text-white/70">
                      {file.fileName.length > 25
                        ? file.fileName.replace(/\.\w+$/, '').substring(0, 25) +
                          '...' +
                          file.fileExtension
                        : file.fileName}
                    </p>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </PopoverPanel>

      <input
        ref={documentInputRef}
        type="file"
        onChange={handleDocuments}
        accept=".pdf,.docx,.txt"
        multiple
        hidden
      />
      <input
        ref={imageInputRef}
        type="file"
        onChange={handleImages}
        accept="image/png,image/jpeg"
        multiple
        hidden
      />
    </Popover>
  );
};

export default AttachmentMenu;

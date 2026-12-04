'use client';

import { ImagePlus, LoaderCircle, X } from 'lucide-react';
import { useRef } from 'react';
import { cn } from '@/lib/utils';
import { useChat } from '@/lib/hooks/useChat';

/**
 * Прикрепление изображений к сообщению.
 *
 * Одна кнопка на оба поля ввода: файл выбирается диалогом или вставляется
 * `Ctrl+V`/`Cmd+V` (обработчик вставки живёт на уровне документа, поэтому
 * работает и без фокуса в поле). Документы идут прежним путём в `/api/uploads`
 * и здесь не участвуют.
 *
 * Рядом с превью сказано, что изображение распознаётся внешним провайдером:
 * отправка скриншота в чужую модель — не очевидная вещь, о ней надо
 * предупредить до отправки.
 */
const ImageAttach = ({ compact = false }: { compact?: boolean }) => {
  const { images, imagesLoading, addImages, maxImages } = useChat();
  const inputRef = useRef<HTMLInputElement | null>(null);

  if (imagesLoading) {
    return (
      <div className="flex items-center justify-center p-2">
        <LoaderCircle size={16} className="animate-spin text-sky-500" />
      </div>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        disabled={images.length >= maxImages}
        title={
          images.length >= maxImages
            ? `Не больше ${maxImages} изображений`
            : 'Прикрепить изображение (PNG или JPEG)'
        }
        aria-label="Прикрепить изображение"
        className={cn(
          'flex items-center justify-center rounded-lg p-2 text-black/50 transition duration-200 hover:bg-light-200 hover:text-black disabled:opacity-40 dark:text-white/50 dark:hover:bg-dark-200 dark:hover:text-white',
          compact && 'rounded-xl p-1',
        )}
      >
        <input
          ref={inputRef}
          type="file"
          accept="image/png,image/jpeg"
          multiple
          hidden
          onChange={async (event) => {
            const files = event.target.files;
            if (!files?.length) return;
            await addImages(files);
            // Сброс, чтобы выбор того же файла снова сработал.
            event.target.value = '';
          }}
        />
        <ImagePlus size={compact ? 20 : 16} />
      </button>
    </>
  );
};

/** Превью прикреплённых изображений с удалением и пояснением о провайдере. */
export const ImageAttachments = () => {
  const { images, removeImage, maxImages } = useChat();

  if (images.length === 0) return null;

  return (
    <div className="flex w-full flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        {images.map((image, index) => (
          <div
            key={image.id}
            className="relative h-16 w-16 overflow-hidden rounded-lg border border-light-200 dark:border-dark-200"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={image.dataUrl}
              alt={`Изображение ${index + 1}`}
              className="h-full w-full object-cover"
            />
            <button
              type="button"
              onClick={() => removeImage(image.id)}
              aria-label="Убрать изображение"
              className="absolute right-0.5 top-0.5 rounded-full bg-black/60 p-0.5 text-white transition hover:bg-black/80"
            >
              <X size={11} />
            </button>
          </div>
        ))}
        <span className="text-[11px] text-black/40 dark:text-white/40">
          {images.length}/{maxImages}
        </span>
      </div>
      <p className="text-[11px] text-black/50 dark:text-white/50">
        При отправке Vane передаст изображение внешней vision-модели и сохранит
        распознанный текст в истории чата. Не прикрепляйте чужие скриншоты и
        документы.
      </p>
    </div>
  );
};

export default ImageAttach;

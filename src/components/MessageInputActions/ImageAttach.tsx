'use client';

import { X } from 'lucide-react';
import { useChat } from '@/lib/hooks/useChat';

/**
 * Превью прикреплённых изображений.
 *
 * Кнопка выбора изображения переехала в общее меню вложений
 * (`AttachmentMenu`): отдельный контрол рядом с меню читался как второе место
 * для того же действия. Здесь остаётся только то, что меню не должно
 * раздувать, — сами превью, удаление и предупреждение о внешней модели.
 *
 * Вставка `Ctrl+V`/`Cmd+V` и уменьшение изображений не изменились: они живут
 * в `useImageAttachments`, а меню и черновик пользуются одним и тем же хуком.
 */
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

export default ImageAttachments;

'use client';

/**
 * Общий путь прикрепления изображений для обоих полей ввода.
 *
 * Один хук на первый экран и на открытый чат: выбор файла, `Ctrl+V`/`Cmd+V`
 * и передача изображений из черновика коротких команд идут через один и тот
 * же список. Документы этим путём не идут — у них прежняя загрузка в
 * `/api/uploads`.
 *
 * Изображения уменьшаются в браузере и хранятся как data-URL: в запросе
 * уходит только уменьшенная копия, предварительной загрузки нет.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  downscaleBrowserImage,
  pickImageFiles,
} from '@/lib/vision/client';
import { MAX_IMAGES } from '@/lib/vision/limits';

export type AttachedImage = {
  /** Стабильный ключ для списка и удаления. */
  id: string;
  name: string;
  dataUrl: string;
  mime: 'image/png' | 'image/jpeg';
};

const IMAGE_TYPE_SET = new Set(['image/png', 'image/jpeg']);

export const useImageAttachments = () => {
  const [images, setImages] = useState<AttachedImage[]>([]);
  const [loading, setLoading] = useState(false);

  // Длинная цепочка добавлений (три скриншота подряд) должна видеть свежий
  // список, а не тот, что был на момент вызова.
  const imagesRef = useRef<AttachedImage[]>([]);
  imagesRef.current = images;

  const addFiles = useCallback(async (files: File[] | FileList) => {
    const list = Array.from(files);
    const picked = pickImageFiles(list, { existing: imagesRef.current.length });

    if (picked.length === 0) {
      // Файл неподходящего типа — не молчим: иначе выглядит, будто вставка
      // не сработала.
      const hasNonImage = list.some(
        (file) => !IMAGE_TYPE_SET.has(file.type),
      );

      toast(
        hasNonImage
          ? 'Можно прикрепить PNG или JPEG, до трёх штук.'
          : `К сообщению можно приложить не больше ${MAX_IMAGES} изображений.`,
      );
      return [];
    }

    setLoading(true);

    try {
      const prepared = await Promise.all(
        picked.map(async (file) => {
          const { dataUrl, mime } = await downscaleBrowserImage(file);

          return {
            id: crypto.randomUUID(),
            name: file.name || 'screenshot.png',
            dataUrl,
            mime,
          } satisfies AttachedImage;
        }),
      );

      setImages((previous) => [...previous, ...prepared].slice(0, MAX_IMAGES));

      return prepared;
    } catch (err) {
      toast(
        err instanceof Error
          ? `Не удалось подготовить изображение: ${err.message}`
          : 'Не удалось подготовить изображение.',
      );
      return [];
    } finally {
      setLoading(false);
    }
  }, []);

  const removeImage = useCallback((id: string) => {
    setImages((previous) => previous.filter((image) => image.id !== id));
  }, []);

  const clearImages = useCallback(() => setImages([]), []);

  /**
   * Вставка из буфера: берутся изображения, текст идёт как обычно.
   *
   * В буфере может быть и текст, и картинка — тогда вставка не отменяется,
   * иначе текст потерялся бы. `preventDefault` нужен только когда в буфере
   * одни файлы: иначе браузер вставит имя файла в поле ввода.
   */
  const handlePaste = useCallback(
    async (event: ClipboardEvent | React.ClipboardEvent) => {
      const clipboard = event.clipboardData;
      const items = clipboard?.items;

      if (!items) return false;

      const files = Array.from(items)
        .filter((item) => item.kind === 'file' && IMAGE_TYPE_SET.has(item.type))
        .map((item) => item.getAsFile())
        .filter((file): file is File => file !== null);

      if (files.length === 0) {
        // В буфере был файл, но не PNG/JPEG: молчать нельзя, иначе выглядит,
        // будто вставка не сработала.
        const hasUnsupportedFile = Array.from(items).some(
          (item) => item.kind === 'file',
        );

        if (hasUnsupportedFile) {
          toast('Можно прикрепить PNG или JPEG, до трёх штук.');
        }

        return false;
      }

      const hasText = Array.from(items).some(
        (item) => item.kind === 'string' && item.type === 'text/plain',
      );

      if (!hasText) {
        event.preventDefault();
      }

      await addFiles(files);
      return true;
    },
    [addFiles],
  );

  const dataUrls = useMemo(
    () => images.map((image) => image.dataUrl),
    [images],
  );

  return {
    images,
    dataUrls,
    loading,
    addFiles,
    removeImage,
    clearImages,
    handlePaste,
    maxImages: MAX_IMAGES,
  };
};

/**
 * Подписка на `paste` на уровне документа.
 *
 * React-события вставки не приходят, если фокус не в поле ввода, а
 * пользователь ждёт, что `Ctrl+V` работает, пока открыт чат. Обработчик
 * пропускает вставку мимо, если она не про изображения.
 *
 * Перехват в фазе захвата: вставка текста в поле ввода обрабатывается раньше,
 * и обработчик должен увидеть событие до того, как поле вставит имя файла.
 */
export const useDocumentPaste = (
  onPaste: (event: ClipboardEvent) => void,
  enabled = true,
) => {
  useEffect(() => {
    if (!enabled) return;

    const handler = (event: ClipboardEvent) => onPaste(event);

    document.addEventListener('paste', handler, true);

    return () => document.removeEventListener('paste', handler, true);
  }, [onPaste, enabled]);
};

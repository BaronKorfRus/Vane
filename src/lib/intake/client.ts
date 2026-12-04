/**
 * Клиентское хранилище импортированного черновика.
 *
 * Зачем IndexedDB, а не память: Safari перезагружает вкладку, когда
 * возвращается из другого приложения, а ссылка на вложение одноразовая.
 * Поэтому файлы забираются с сервера ОДИН раз и лежат локально до истечения
 * срока черновика.
 *
 * Этап 1 использует это для превью изображений и для сохранения аудио.
 * Этап 3 забирает аудио отсюда в общий путь диктовки.
 */

export type DraftItem = {
  index: number;
  kind: 'image/png' | 'image/jpeg' | 'audio/mp4';
  bytes: number;
  width?: number;
  height?: number;
};

/** Элемент манифеста: та же запись плюс одноразовая ссылка на файл. */
export type DraftManifestItem = DraftItem & { url: string };

export type DraftRecord = {
  token: string;
  expiresAt: number;
  items: DraftItem[];
  /** Файлы лежат как Blob: картинки для превью, аудио для этапа 3. */
  blobs: Record<number, Blob>;
  question: string;
  savedAt: number;
};

const DB_NAME = 'vane-drafts';
const DB_VERSION = 1;
const STORE = 'drafts';

const openDb = (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is not available'));
      return;
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: 'token' });
        store.createIndex('expiresAt', 'expiresAt');
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

export const putDraft = async (record: DraftRecord): Promise<void> => {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
};

/**
 * Убрать одно вложение из черновика.
 *
 * Черновик остаётся, файл удаляется из локальной копии; если файлов не
 * осталось, запись удаляется целиком и возвращается `null`.
 */
export const removeDraftItem = async (
  token: string,
  index: number,
): Promise<DraftRecord | null> => {
  const record = await getDraft(token).catch(() => null);
  if (!record) return null;

  const items = record.items.filter((item) => item.index !== index);
  const blobs = { ...record.blobs };
  delete blobs[index];

  if (items.length === 0) {
    await deleteDraft(token);
    return null;
  }

  const next: DraftRecord = { ...record, items, blobs };
  await putDraft(next);
  return next;
};

/**
 * Сохранить текст вопроса в существующем черновике.
 *
 * Вызывается на каждое изменение поля: если Safari перезагрузит вкладку,
 * пользователь вернётся к уже набранному вопросу, а не к пустому полю.
 * Отсутствие записи — не ошибка: черновик мог истечь.
 */
export const putDraftQuestion = async (
  token: string,
  question: string,
): Promise<void> => {
  const record = await getDraft(token).catch(() => null);
  if (!record) return;
  await putDraft({ ...record, question });
};

export const getDraft = async (token: string): Promise<DraftRecord | null> => {
  const db = await openDb();
  const record = await new Promise<DraftRecord | undefined>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const request = tx.objectStore(STORE).get(token);
    request.onsuccess = () => resolve(request.result as DraftRecord | undefined);
    request.onerror = () => reject(request.error);
  });
  db.close();

  if (!record) return null;
  if (Date.now() > record.expiresAt) {
    await deleteDraft(token);
    return null;
  }

  return record;
};

export const deleteDraft = async (token: string): Promise<void> => {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(token);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
};

/** Удалить все просроченные черновики. */
export const purgeExpiredDrafts = async (): Promise<void> => {
  const db = await openDb();
  const tokens = await new Promise<string[]>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const request = tx.objectStore(STORE).getAll();
    request.onsuccess = () =>
      resolve((request.result as DraftRecord[]).map((r) => r.token));
    request.onerror = () => reject(request.error);
  });
  db.close();

  const now = Date.now();
  for (const token of tokens) {
    const record = await getDraft(token);
    if (!record || now > record.expiresAt) await deleteDraft(token);
  }
};

export type FetchDraftResult =
  | { ok: true; record: DraftRecord }
  | { ok: false; status: number; message: string };

/**
 * Забрать одноразовый черновик с сервера.
 *
 * Сначала проверяем локальную копию: повторное открытие страницы не должно
 * тратить одноразовые ссылки.
 */
export const fetchDraft = async (
  token: string,
  mode: 'reuse' | 'fresh' = 'reuse',
): Promise<FetchDraftResult> => {
  if (mode === 'reuse') {
    const cached = await getDraft(token).catch(() => null);
    if (cached && Object.keys(cached.blobs).length > 0) {
      return { ok: true, record: cached };
    }
  }

  const res = await fetch(`/api/intake/${token}`, {
    headers: { accept: 'application/json' },
  });

  const body = await res.json().catch(() => ({}));

  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      message: body?.message ?? 'Draft is no longer available',
    };
  }

  const manifestItems: DraftManifestItem[] = body.items ?? [];
  const blobs: Record<number, Blob> = {};

  // Ссылки на файлы одноразовые, поэтому забираем их параллельно и не
  // теряем удачные: если одно вложение оборвалось, черновик сохраняется с
  // остальными, а не превращается в «черновик уже использован».
  const downloaded = await Promise.allSettled(
    manifestItems.map(async (item) => {
      const fileRes = await fetch(item.url);
      if (!fileRes.ok) {
        throw new Error(`attachment ${item.index}: status ${fileRes.status}`);
      }
      return { index: item.index, blob: await fileRes.blob() };
    }),
  );

  for (const result of downloaded) {
    if (result.status === 'fulfilled') {
      blobs[result.value.index] = result.value.blob;
    }
  }

  if (manifestItems.length > 0 && Object.keys(blobs).length === 0) {
    return {
      ok: false,
      status: 502,
      message: 'Attachment is no longer available',
    };
  }

  // В локальном хранилище ссылки не нужны: файлы уже забраны как Blob.
  // Элементы без файла отбрасываются — превью без Blob всё равно не покажешь.
  const items: DraftItem[] = manifestItems
    .filter((item) => blobs[item.index] !== undefined)
    .map(({ index, kind, bytes, width, height }) => ({
      index,
      kind,
      bytes,
      width,
      height,
    }));

  const record: DraftRecord = {
    token,
    expiresAt: new Date(body.expiresAt).getTime(),
    items,
    blobs,
    question: '',
    savedAt: Date.now(),
  };

  await putDraft(record);

  return { ok: true, record };
};

/**
 * `POST /api/chats/search` — поиск по истории; `GET` — состояние индекса.
 *
 * Всё локально: SQLite и ONNX на CPU. Ни история, ни запрос не уходят во
 * внешние сервисы.
 */
import { getHistoryIndex } from '@/lib/history-index/singleton';
import {
  handleHistorySearch,
  handleHistoryStatus,
} from '@/lib/history-index/request';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = async (req: Request): Promise<Response> =>
  handleHistorySearch(req, { service: getHistoryIndex() });

export const GET = async (req: Request): Promise<Response> =>
  handleHistoryStatus(req, { service: getHistoryIndex() });

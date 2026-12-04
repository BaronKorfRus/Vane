/**
 * `POST /api/tts` — локальная озвучка русского ответа.
 *
 * Тело: `{ "text": "абзац" }`, не больше лимита. Ответ: `audio/wav`.
 * Синтез идёт на CPU в отдельном Python-процессе Silero + RUAccent, без
 * внешней сети после подготовки весов.
 */
import { getTtsService } from '@/lib/tts/singleton';
import { handleTts } from '@/lib/tts/request';

export const runtime = 'nodejs';

// Процесс синтеза живёт дольше запроса и не должен кешироваться.
export const dynamic = 'force-dynamic';

export const POST = async (req: Request): Promise<Response> =>
  handleTts(req, { service: getTtsService() });

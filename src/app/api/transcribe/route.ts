/**
 * `POST /api/transcribe` — распознавание диктовки.
 *
 * Тело: application/octet-stream, PCM 16 кГц mono float32 little-endian,
 * не больше 60 секунд (3 840 000 байт). Ответ: `{ "text": "..." }`.
 *
 * Вся логика и все статусы — в `handleTranscribe`: маршрут только передаёт
 * запрос и процессный менеджер модели. Так проверка не требует Next.
 */
import { getTranscriptionManager } from '@/lib/voice/singleton';
import { handleTranscribe } from '@/lib/voice/transcribe-request';

export const runtime = 'nodejs';

// Модель держится в памяти процесса и грузится лениво: маршрут не должен
// кешироваться и не должен запускаться на edge-рантайме.
export const dynamic = 'force-dynamic';

export const POST = async (req: Request): Promise<Response> =>
  handleTranscribe(req, { manager: getTranscriptionManager() });

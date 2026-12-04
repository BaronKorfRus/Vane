import { z } from 'zod';
import ModelRegistry from '@/lib/models/registry';
import { ModelWithProvider } from '@/lib/models/types';
import SearchAgent from '@/lib/agents/search';
import SessionManager from '@/lib/session';
import { ChatTurnMessage } from '@/lib/types';
import { SearchSources } from '@/lib/agents/search/types';
import db from '@/lib/db';
import { eq } from 'drizzle-orm';
import { chats } from '@/lib/db/schema';
import UploadManager from '@/lib/uploads/manager';
import { readJsonBody } from '@/lib/vision/request';
import { prepareVisionContext } from '@/lib/vision/prepare';
import { parseHistoryImageContext } from '@/lib/vision/context';
import { isVisionError, visionErrorResponse } from '@/lib/vision/respond';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const messageSchema = z.object({
  messageId: z.string().min(1, 'Message ID is required'),
  chatId: z.string().min(1, 'Chat ID is required'),
  /**
   * Текст вопроса. Может быть пустым, если прикреплены изображения: тогда
   * вопрос — это сам скриншот, а расшифровка приходит шагом распознавания.
   */
  content: z.string(),
});

const chatModelSchema: z.ZodType<ModelWithProvider> = z.object({
  providerId: z.string({ message: 'Chat model provider id must be provided' }),
  key: z.string({ message: 'Chat model key must be provided' }),
});

const embeddingModelSchema: z.ZodType<ModelWithProvider> = z.object({
  providerId: z.string({
    message: 'Embedding model provider id must be provided',
  }),
  key: z.string({ message: 'Embedding model key must be provided' }),
});

const bodySchema = z.object({
  message: messageSchema,
  optimizationMode: z.enum(['speed', 'balanced', 'quality'], {
    message: 'Optimization mode must be one of: speed, balanced, quality',
  }),
  sources: z.array(z.string()).optional().default([]),
  history: z
    .array(z.tuple([z.string(), z.string()]))
    .optional()
    .default([]),
  files: z.array(z.string()).optional().default([]),
  chatModel: chatModelSchema,
  embeddingModel: embeddingModelSchema,
  systemInstructions: z.string().nullable().optional().default(''),
  /**
   * Изображения текущего вопроса: base64 data-URL PNG/JPEG, не больше трёх.
   * Проверяются и распознаются до открытия потока, поэтому ошибка приходит
   * обычным HTTP-статусом, а не внутри SSE.
   */
  images: z.array(z.string()).optional(),
  /**
   * Позиции пользовательских реплик в `history`, к которым прикреплялись
   * изображения. Их ответы исключаются из истории поиска, чтобы расшифровка
   * не уходила в веб.
   */
  historyImageContext: z.array(z.number().int().min(0)).optional(),
  /** Повторная генерация: брать расшифровку из сохранённого ответа. */
  reuseSavedImageContext: z.boolean().optional(),
});

type Body = z.infer<typeof bodySchema>;

const safeValidateBody = (data: unknown) => {
  const result = bodySchema.safeParse(data);

  if (!result.success) {
    return {
      success: false,
      error: result.error.issues.map((e: any) => ({
        path: e.path.join('.'),
        message: e.message,
      })),
    };
  }

  return {
    success: true,
    data: result.data,
  };
};

const ensureChatExists = async (input: {
  id: string;
  sources: SearchSources[];
  query: string;
  fileIds: string[];
}) => {
  try {
    const exists = await db.query.chats
      .findFirst({
        where: eq(chats.id, input.id),
      })
      .execute();

    if (!exists) {
      await db.insert(chats).values({
        id: input.id,
        createdAt: new Date().toISOString(),
        sources: input.sources,
        title: input.query,
        files: input.fileIds.map((id) => {
          return {
            fileId: id,
            name: UploadManager.getFile(id)?.name || 'Uploaded File',
          };
        }),
      });
    }
  } catch (err) {
    console.error('Failed to check/save chat:', err);
  }
};

export const POST = async (req: Request) => {
  try {
    // Тело читается с жёстким лимитом 9 МиБ и без доверия Content-Length:
    // изображения в data-URL делают тело крупным, а `req.json()` прочитал бы
    // даже заведомо чрезмерный запрос целиком.
    const reqBody = await readJsonBody(req);

    const parseBody = safeValidateBody(reqBody);

    if (!parseBody.success) {
      return Response.json(
        { message: 'Invalid request body', error: parseBody.error },
        { status: 400 },
      );
    }

    const body = parseBody.data as Body;
    const { message } = body;

    // Сообщение только с изображением — законный запрос: текст со скриншота
    // появится после распознавания. Пустой текст без картинок по-прежнему
    // отклоняется.
    const hasImages = Array.isArray(body.images) && body.images.length > 0;

    if (message.content === '' && !hasImages) {
      return Response.json(
        {
          message: 'Please provide a message to process',
        },
        { status: 400 },
      );
    }

    const registry = new ModelRegistry();

    const history: ChatTurnMessage[] = body.history.map((msg) => {
      if (msg[0] === 'human') {
        return {
          role: 'user',
          content: msg[1],
        };
      } else {
        return {
          role: 'assistant',
          content: msg[1],
        };
      }
    });

    // Позиции реплик с изображениями проверяются здесь, а не в агенте:
    // агент запускается уже после открытия потока, и ошибка стала бы 500
    // внутри SSE вместо 400 до поиска. Проверка идёт до реестра моделей,
    // поэтому неверная позиция — это 400, а не 500 из-за конфигурации.
    const historyImageContext = parseHistoryImageContext(
      body.historyImageContext,
      body.history.map((msg) => [msg[0], msg[1]] as [string, string]),
    );

    // Изображения проверяются и распознаются ДО открытия потока и до поиска:
    // при ошибке клиент получает JSON со статусом из спецификации, а не
    // оборванный SSE, и поиск по нераспознанному скриншоту не начинается.
    // Реестр моделей читается только после проверки изображений, поэтому
    // невалидный скриншот отвечает 400, а не 500 из-за конфигурации моделей.
    const imageContext = await prepareVisionContext({
      images: body.images,
      registry: async () => registry,
      signal: req.signal,
    });

    const [llm, embedding] = await Promise.all([
      registry.loadChatModel(body.chatModel.providerId, body.chatModel.key),
      registry.loadEmbeddingModel(
        body.embeddingModel.providerId,
        body.embeddingModel.key,
      ),
    ]);

    const agent = new SearchAgent();
    const session = SessionManager.createSession();

    const responseStream = new TransformStream();
    const writer = responseStream.writable.getWriter();
    const encoder = new TextEncoder();

    const disconnect = session.subscribe((event: string, data: any) => {
      if (event === 'data') {
        if (data.type === 'block') {
          writer.write(
            encoder.encode(
              JSON.stringify({
                type: 'block',
                block: data.block,
              }) + '\n',
            ),
          );
        } else if (data.type === 'updateBlock') {
          writer.write(
            encoder.encode(
              JSON.stringify({
                type: 'updateBlock',
                blockId: data.blockId,
                patch: data.patch,
              }) + '\n',
            ),
          );
        } else if (data.type === 'researchComplete') {
          writer.write(
            encoder.encode(
              JSON.stringify({
                type: 'researchComplete',
              }) + '\n',
            ),
          );
        }
      } else if (event === 'end') {
        writer.write(
          encoder.encode(
            JSON.stringify({
              type: 'messageEnd',
            }) + '\n',
          ),
        );
        writer.close();
        session.removeAllListeners();
      } else if (event === 'error') {
        writer.write(
          encoder.encode(
            JSON.stringify({
              type: 'error',
              data: data.data,
            }) + '\n',
          ),
        );
        writer.close();
        session.removeAllListeners();
      }
    });

    agent.searchAsync(session, {
      chatHistory: history,
      followUp: message.content,
      chatId: body.message.chatId,
      messageId: body.message.messageId,
      imageContext,
      historyImageContext,
      reuseSavedImageContext: body.reuseSavedImageContext,
      config: {
        llm,
        embedding: embedding,
        sources: body.sources as SearchSources[],
        mode: body.optimizationMode,
        fileIds: body.files,
        systemInstructions: body.systemInstructions || 'None',
      },
    });

    ensureChatExists({
      id: body.message.chatId,
      sources: body.sources as SearchSources[],
      fileIds: body.files,
      // Вопрос из одного скриншота не имеет текста: заголовок чата не должен
      // оказаться пустым в списке.
      query: body.message.content || 'Скриншот',
    });

    req.signal.addEventListener('abort', () => {
      disconnect();
      writer.close();
    });

    return new Response(responseStream.readable, {
      headers: {
        'Content-Type': 'text/event-stream',
        Connection: 'keep-alive',
        'Cache-Control': 'no-cache, no-transform',
      },
    });
  } catch (err) {
    // Ошибки изображений отдаются с кодом из спецификации: клиент различает
    // «невалидно», «слишком большое», «не распознано», «модель не настроена»
    // и «таймаут», и может показать черновик с вложениями для повторной
    // отправки. Всё остальное остаётся 500.
    if (isVisionError(err)) {
      const { status, body } = visionErrorResponse(err);
      console.error(`Vision request failed (${err.code}): ${err.message}`);
      return Response.json(body, { status });
    }

    console.error('An error occurred while processing chat request:', err);
    return Response.json(
      { message: 'An error occurred while processing chat request' },
      { status: 500 },
    );
  }
};

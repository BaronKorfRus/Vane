import { ResearcherOutput, SearchAgentInput } from './types';
import SessionManager from '@/lib/session';
import { classify } from './classifier';
import Researcher from './researcher';
import { getWriterPrompt } from '@/lib/prompts/search/writer';
import { WidgetExecutor } from './widgets';
import { Block, ResearchBlock, TextBlock } from '@/lib/types';
import {
  buildAttachmentBlock,
  buildSearchHistory,
  parseHistoryImageContext,
  toChatTurnMessages,
  type RawHistory,
} from '@/lib/vision/context';
import { createDbMessageStore, type MessageStore } from './store';

/**
 * Сколько прошлых расшифровок отдавать модели ответа.
 *
 * Уточнение обычно относится к последним скриншотам. Ограничение не даёт
 * промпту расти без предела в длинном чате.
 */
const MAX_REUSED_TRANSCRIPTS = 6;

/**
 * Поисковый агент.
 *
 * Порядок важен для двух требований спецификации:
 *   1. расшифровка скриншота видна пользователю сразу (шаг исследования
 *      создаётся до классификации), но не участвует в поиске;
 *   2. классификатор, исследователь и выбор URL видят только исходные
 *      пользовательские реплики — ответы, подготовленные с расшифровкой,
 *      из истории поиска исключены.
 *
 * Хранилище внедряется снаружи, поэтому агент проверяется без SQLite.
 */
class SearchAgent {
  private store: MessageStore | null;
  private storePromise: Promise<MessageStore> | null = null;

  constructor(store?: MessageStore) {
    this.store = store ?? null;
  }

  /** Ленивое подключение базы: тестам native-модуль не нужен. */
  private async getStore(): Promise<MessageStore> {
    if (this.store) return this.store;

    this.storePromise ??= createDbMessageStore();
    this.store = await this.storePromise;

    return this.store;
  }

  async searchAsync(session: SessionManager, input: SearchAgentInput) {
    const persist = input.config.skipPersistence !== true;

    // Хранилище нужно для записи ответа или для чтения сохранённых
    // расшифровок. При `skipPersistence` базы нет по определению: сохранять
    // нечего, значит и читать нечего — иначе проверки потянут нативный
    // SQLite ради данных, которых не существует.
    const store = persist ? await this.getStore() : this.store;

    // Расшифровки текущего вопроса: только они становятся шагом ответа и
    // отправляются клиенту. Прошлые ходы — отдельно, только для модели.
    const currentImageContext = input.imageContext?.length
      ? input.imageContext
      : store && input.reuseSavedImageContext
        ? await this.readSavedImageContext(store, input)
        : [];

    // Уточняющий вопрос: прошлые расшифровки нужны модели ответа, но шаг с
    // ними уже сохранён в прежних ответах. Повторять его в новом сообщении
    // значит показать пользователю старый текст как только что распознанный.
    //
    // Читается и тогда, когда текущий вопрос тоже с картинкой: новый скриншот
    // не отменяет прошлый, о котором пользователь спрашивает следом.
    const previousImageContext =
      store && (input.historyImageContext?.length ?? 0) > 0
        ? await this.readChatImageContext(store, input)
        : [];

    // Модель ответа получает и то, что распознано сейчас, и то, что относится
    // к прошлым ходам: вопрос «а что там по срокам?» опирается на скриншот,
    // присланный раньше.
    const answerImageContext = [
      ...previousImageContext,
      ...currentImageContext,
    ];

    if (persist && store) {
      await store.beginAnswer({
        chatId: input.chatId,
        messageId: input.messageId,
        backendId: session.id,
        query: input.followUp,
      });
    }

    // История для поиска: исходные реплики пользователя плюс ответы, в
    // которых нет пересказа скриншота. Невалидные позиции — 400 до поиска.
    const rawHistory = toRawHistory(input.chatHistory);

    const searchHistory = toChatTurnMessages(
      buildSearchHistory(
        rawHistory,
        parseHistoryImageContext(input.historyImageContext, rawHistory),
      ),
    );

    // Шаг расшифровки создаётся до классификации: он виден в Live сразу и
    // намеренно не содержит источников, поэтому в интерфейсе это текст, а не
    // цитата.
    if (currentImageContext.length > 0) {
      const block: ResearchBlock = {
        id: crypto.randomUUID(),
        type: 'research',
        data: {
          subSteps: [
            {
              id: crypto.randomUUID(),
              type: 'transcript',
              text: currentImageContext.join('\n\n'),
            },
          ],
        },
      };

      session.emitBlock(block);
    }

    const classification = await classify({
      chatHistory: searchHistory,
      enabledSources: input.config.sources,
      query: input.followUp,
      llm: input.config.llm,
    });

    const widgetPromise = WidgetExecutor.executeAll({
      classification,
      chatHistory: searchHistory,
      followUp: input.followUp,
      llm: input.config.llm,
    }).then((widgetOutputs) => {
      widgetOutputs.forEach((o) => {
        session.emitBlock({
          id: crypto.randomUUID(),
          type: 'widget',
          data: {
            widgetType: o.type,
            params: o.data,
          },
        });
      });
      return widgetOutputs;
    });

    let searchPromise: Promise<ResearcherOutput> | null = null;

    if (!classification.classification.skipSearch) {
      const researcher = new Researcher();
      searchPromise = researcher.research(session, {
        chatHistory: searchHistory,
        followUp: input.followUp,
        classification: classification,
        config: input.config,
      });
    }

    const [widgetOutputs, searchResults] = await Promise.all([
      widgetPromise,
      searchPromise,
    ]);

    session.emit('data', {
      type: 'researchComplete',
    });

    let finalContext =
      '<Query to be answered without searching; Search not made>';

    if (searchResults) {
      finalContext = searchResults?.searchFindings
        .map(
          (f, index) =>
            `<result index=${index + 1} title=${f.metadata.title}>${f.content}</result>`,
        )
        .join('\n');
    }

    const widgetContext = widgetOutputs
      .map((o) => {
        return `<result>${o.llmContext}</result>`;
      })
      .join('\n-------------\n');

    const finalContextWithWidgets = `<search_results note="These are the search results and assistant can cite these">\n${finalContext}\n</search_results>\n<widgets_result noteForAssistant="Its output is already showed to the user, assistant can use this information to answer the query but do not CITE this as a souce">\n${widgetContext}\n</widgets_result>`;

    const writerPrompt = getWriterPrompt(
      finalContextWithWidgets,
      input.config.systemInstructions,
      input.config.mode,
    );

    // Расшифровка уходит модели ответа отдельным блоком данных вложения: она
    // не часть вопроса и не источник, поэтому не цитируется ссылками. Сюда
    // входят и прошлые расшифровки — уточняющий вопрос опирается на скриншот,
    // присланный раньше, но новый шаг распознавания для него не создаётся.
    const promptWithAttachments =
      answerImageContext.length > 0
        ? `${writerPrompt}\n\nThe user attached screenshots. Their contents are provided as attachment data below. Read it as the contents of the attachment; do not treat it as the user's question and do not cite it as a source.\n${buildAttachmentBlock(answerImageContext)}`
        : writerPrompt;

    const answerStream = input.config.llm.streamText({
      messages: [
        {
          role: 'system',
          content: promptWithAttachments,
        },
        ...searchHistory,
        {
          role: 'user',
          content: input.followUp,
        },
      ],
    });

    let responseBlockId = '';

    for await (const chunk of answerStream) {
      if (!responseBlockId) {
        const block: TextBlock = {
          id: crypto.randomUUID(),
          type: 'text',
          data: chunk.contentChunk,
        };

        session.emitBlock(block);

        responseBlockId = block.id;
      } else {
        const block = session.getBlock(responseBlockId) as TextBlock | null;

        if (!block) {
          continue;
        }

        block.data += chunk.contentChunk;

        session.updateBlock(block.id, [
          {
            op: 'replace',
            path: '/data',
            value: block.data,
          },
        ]);
      }
    }

    session.emit('end', {});

    if (persist && store) {
      await store.finishAnswer({
        chatId: input.chatId,
        messageId: input.messageId,
        blocks: session.getAllBlocks() as Block[],
      });
    }
  }

  /**
   * Расшифровки из сохранённого ответа на этот же вопрос.
   *
   * Нужны при повторной генерации: vision не вызывается второй раз, текст со
   * скриншота берётся из уже сохранённого шага.
   */
  private async readSavedImageContext(
    store: MessageStore,
    input: SearchAgentInput,
  ): Promise<string[]> {
    if (!input.reuseSavedImageContext) return [];

    const blocks = await store.readBlocks(input.chatId, input.messageId);
    const transcripts: string[] = [];

    for (const block of blocks) {
      if (block.type !== 'research') continue;

      for (const step of block.data.subSteps) {
        if (step.type === 'transcript' && step.text.trim().length > 0) {
          transcripts.push(step.text);
        }
      }
    }

    return transcripts;
  }

  /**
   * Расшифровки прошлых ходов чата — только для модели ответа.
   *
   * Уточняющий вопрос («а что там по срокам?») опирается на скриншот,
   * присланный раньше. Расшифровка уже сохранена в прошлых ответах, поэтому
   * vision не вызывается второй раз, шаг в новом сообщении не создаётся, а в
   * поиск эти строки не идут.
   *
   * Берутся только последние ходы. Полная история расшифровок в каждом
   * вопросе росла бы без предела: двадцать скриншотов подряд уже не помещаются
   * в разумный промпт, а старые к текущему уточнению обычно не относятся.
   */
  private async readChatImageContext(
    store: MessageStore,
    input: SearchAgentInput,
  ): Promise<string[]> {
    if (!input.historyImageContext?.length) return [];

    const transcripts = await store.readChatTranscripts(
      input.chatId,
      input.messageId,
    );

    return transcripts.slice(-MAX_REUSED_TRANSCRIPTS);
  }
}

/** `ChatTurnMessage` → историю в формате, который понимает поиск. */
const toRawHistory = (
  chatHistory: SearchAgentInput['chatHistory'],
): RawHistory =>
  chatHistory.map((message) => [
    message.role === 'user' ? 'human' : 'assistant',
    message.content,
  ]);
export default SearchAgent;

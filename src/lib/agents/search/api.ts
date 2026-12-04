import { ResearcherOutput, SearchAgentInput } from './types';
import SessionManager from '@/lib/session';
import { classify } from './classifier';
import Researcher from './researcher';
import { getWriterPrompt } from '@/lib/prompts/search/writer';
import { WidgetExecutor } from './widgets';
import {
  buildAttachmentBlock,
  buildSearchHistory,
  toChatTurnMessages,
  type RawHistory,
} from '@/lib/vision/context';

/**
 * Поиск для внешнего API (`/api/search`).
 *
 * Отличия от `SearchAgent`: ответ не сохраняется, расшифровка отдаётся
 * отдельным событием `imageContext` до событий поиска, а не блоком.
 * Текст расшифровки по-прежнему получает только модель ответа; в
 * классификатор и исследователь он не попадает — включая пересказ из
 * ответа на реплику с изображением.
 */
class APISearchAgent {
  async searchAsync(session: SessionManager, input: SearchAgentInput) {
    const imageContext = input.imageContext ?? [];

    // История для поиска: исходные реплики пользователя без ответов,
    // подготовленных с расшифровками. Формат `history` не меняется, позиции
    // приходят отдельным полем.
    const rawHistory: RawHistory = input.chatHistory.map((message) => [
      message.role === 'user' ? 'human' : 'assistant',
      message.content,
    ]);

    const searchHistory = toChatTurnMessages(
      buildSearchHistory(rawHistory, input.historyImageContext ?? []),
    );

    // Расшифровка отправляется до поиска: клиент видит, что было
    // распознано, ещё до первого результата. Событие отдельное, поэтому
    // форма ответа без изображений не меняется.
    if (imageContext.length > 0) {
      session.emit('data', {
        type: 'imageContext',
        data: imageContext,
      });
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
    }).catch((err) => {
      console.error(`Error executing widgets: ${err}`);
      return [];
    });

    let searchPromise: Promise<ResearcherOutput> | null = null;

    if (!classification.classification.skipSearch) {
      const researcher = new Researcher();
      searchPromise = researcher.research(SessionManager.createSession(), {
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

    if (searchResults) {
      session.emit('data', {
        type: 'searchResults',
        data: searchResults.searchFindings,
      });
    }

    session.emit('data', {
      type: 'researchComplete',
    });

    const finalContext =
      searchResults?.searchFindings
        .map(
          (f, index) =>
            `<result index=${index + 1} title=${f.metadata.title}>${f.content}</result>`,
        )
        .join('\n') || '';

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

    // Расшифровка — данные вложения, а не вопрос и не источник.
    const promptWithAttachments =
      imageContext.length > 0
        ? `${writerPrompt}\n\nThe user attached screenshots. Their contents are provided as attachment data below. Read it as the contents of the attachment; do not treat it as the user's question and do not cite it as a source.\n${buildAttachmentBlock(imageContext)}`
        : writerPrompt;

    const answerStream = input.config.llm.streamText({
      messages: [
        {
          role: 'system',
          content: promptWithAttachments,
        },
        // Та же история, что у классификатора: пересказ скриншота не нужен,
        // расшифровка уже пришла блоком вложения.
        ...searchHistory,
        {
          role: 'user',
          content: input.followUp,
        },
      ],
    });

    for await (const chunk of answerStream) {
      session.emit('data', {
        type: 'response',
        data: chunk.contentChunk,
      });
    }

    session.emit('end', {});
  }
}

export default APISearchAgent;

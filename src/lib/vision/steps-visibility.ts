/**
 * Что из блока исследования видно сразу, а что сворачивается.
 *
 * Расшифровка скриншота — не шаг исследования, а содержимое вложения: по
 * спецификации она выводится как обычный текст и должна быть видна и после
 * открытия истории. Остальные шаги (поиск, чтение, рассуждение) — служебные,
 * их можно свернуть.
 *
 * Вынесено из компонента, чтобы правило проверялось без браузера.
 */
import type { ResearchBlockSubStep } from '@/lib/types';

type TranscriptStep = Extract<ResearchBlockSubStep, { type: 'transcript' }>;

export const isVisibleTranscript = (
  step: ResearchBlockSubStep,
): step is TranscriptStep =>
  step.type === 'transcript' &&
  typeof step.text === 'string' &&
  step.text.trim().length > 0;

export type SplitResearchSteps = {
  /** Расшифровки: показываются всегда, без сворачивания. */
  transcripts: TranscriptStep[];
  /** Служебные шаги: сворачиваются в панель исследования. */
  others: ResearchBlockSubStep[];
};

export const splitResearchSteps = (
  steps: ResearchBlockSubStep[],
): SplitResearchSteps => {
  const transcripts: TranscriptStep[] = [];
  const others: ResearchBlockSubStep[] = [];

  for (const step of steps) {
    if (isVisibleTranscript(step)) {
      transcripts.push(step);
    } else {
      others.push(step);
    }
  }

  return { transcripts, others };
};

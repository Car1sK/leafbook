import type { Language } from './language.js';

export type TranscriptMessage = { id: string; role: 'user' | 'assistant' | 'text'; text: string };
export type TranscriptPreview = { messages: TranscriptMessage[]; truncated: boolean; redactions: number };
export type RecentCodexThread = { threadId: string; title: string; updatedAt: number };
export type CompanionTarget = { label: string; ticket: string };
export type CompanionSource = { title: string; url: string; excerpt: string };
export type CompanionIdea = {
  kind: 'discovery' | 'expansion';
  title: string;
  quote: string;
  role: TranscriptMessage['role'];
  assistantQuote?: string;
  method: string;
  application: string;
  explanation: string;
  example: string;
  limit: string;
  instruction: string;
  source?: CompanionSource;
  /** 1-based position in the approved notes. Never persist the note itself. */
  memoryIndex?: number;
  /** Original entry for alternate ideas, set locally and never by the model. */
  basedOn?: string;
};
export type CompanionPoint =
  | CompanionIdea
  | {
      kind: 'decision' | 'evidence' | 'knowledge';
      title: string;
      role: TranscriptMessage['role'];
      quote: string;
      explanation: string;
      criterion: string;
      verify: string;
    };
export type CompanionState = 'open' | 'learned' | 'dismissed';
export type CompanionEntry = {
  id: string;
  pair?: string;
  createdAt: string;
  insight: CompanionPoint | null;
  state: CompanionState;
  discussion: { question: string; answer: string; source?: CompanionSource }[];
};
export type CompanionProject = {
  id: string;
  title: string;
  explanationLanguage?: Language;
  updatedAt: string;
  links: { threadId: string; lastMessage: string }[];
};
export type CompanionResult = {
  project: CompanionProject;
  entry: CompanionEntry | null;
  related?: CompanionEntry;
  reused: boolean;
  skipped?: 'duplicate' | 'invalid';
};
export type MemoryPreview = { items: string[]; truncated: boolean; redactions: number };
export type CompanionDepth = 'auto' | 'simple' | 'direct';
export const memoryLimit = 6;
// Only these local messages are safe to return from the companion API.
export class CompanionError extends Error {
  constructor(
    message: string,
    readonly english?: string,
    readonly code = 'companion',
  ) {
    super(message);
  }

  static connectionChanged() {
    return new CompanionError(
      '模型连接已改变，请刷新后重新确认。',
      'The model connection changed. Check the destination before sending again.',
      'connection_changed',
    );
  }
}
export const maxExcerpt = 24_000;

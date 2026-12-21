export type TranscriptMessage = { id: string; role: 'user' | 'assistant' | 'text'; text: string };
export type TranscriptPreview = { messages: TranscriptMessage[]; truncated: boolean; redactions: number };
export type CompanionTarget = { label: string; ticket: string };
export type CompanionPoint = {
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
  createdAt: string;
  insight: CompanionPoint | null;
  state: CompanionState;
  discussion: { question: string; answer: string }[];
};
export type CompanionProject = {
  id: string;
  title: string;
  updatedAt: string;
  links: { threadId: string; lastMessage: string }[];
};
export type CompanionResult = { project: CompanionProject; entry: CompanionEntry; reused: boolean };
// Only these local messages are safe to return from the companion API.
export class CompanionError extends Error {}
export const maxExcerpt = 24_000;

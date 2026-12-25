import { ApiError, requestJson } from './api';
import { t, uiLanguage, type Language } from './language';
import type {
  CompanionDepth,
  CompanionSource,
  MemoryPreview,
  RecentCodexThread,
  CompanionProject,
  CompanionTarget,
  CompanionResult,
  CompanionEntry,
  CompanionState,
  TranscriptMessage,
  TranscriptPreview,
} from '../../../server/src/shared/companion';

function call<T>(path: string, signal: AbortSignal, data?: object, method = data ? 'POST' : 'GET') {
  return requestJson<T>('/api/companion' + path, {
    method,
    signal,
    headers: { 'x-leafbook-companion': '1', 'x-leafbook-language': uiLanguage() },
    body: data ? JSON.stringify(data) : undefined,
  });
}
const projectPath = (id: string) => '/projects/' + encodeURIComponent(id);
const entryPath = (project: string, id: string) =>
  projectPath(project) + '/entries/' + encodeURIComponent(id);

export type CompanionContextOptions = {
  depth?: CompanionDepth;
  memory?: string[];
  avoid?: { method: string; application: string }[];
  referenceId?: string;
};
export type SourceChoice = CompanionSource & { id: string };

export const companionApi = {
  recent: (signal: AbortSignal) => call<{ threads: RecentCodexThread[] }>('/recent', signal, {}),
  explore: (
    project: string,
    entry: string,
    ticket: string,
    explanationLanguage: Language,
    signal: AbortSignal,
  ) => call<CompanionResult>(entryPath(project, entry) + '/explore', signal, { ticket, explanationLanguage }),
  memory: (data: { source: 'codex' } | { source: 'text'; text: string }, signal: AbortSignal) =>
    call<MemoryPreview>('/memory', signal, data),
  references: (query: string, signal: AbortSignal) =>
    call<{ sources: SourceChoice[] }>('/references', signal, { query }),
  projects: (signal: AbortSignal) => call<{ projects: CompanionProject[] }>('/projects', signal),
  target: (signal: AbortSignal) => call<CompanionTarget>('/destination', signal),
  details: (id: string, signal: AbortSignal) =>
    call<{ project: CompanionProject; entries: CompanionEntry[] }>(projectPath(id), signal),
  setLanguage: (id: string, explanationLanguage: Language, signal: AbortSignal) =>
    call<{ project: CompanionProject }>(projectPath(id), signal, { explanationLanguage }, 'PATCH'),
  remove: (id: string, signal: AbortSignal) => call(projectPath(id), signal, {}, 'DELETE'),
  unlink: (id: string, thread: string, signal: AbortSignal) =>
    call<{ project: CompanionProject }>(
      projectPath(id) + '/links/' + encodeURIComponent(thread),
      signal,
      {},
      'DELETE',
    ),
  preview: (
    data:
      | { source: 'text'; text: string }
      | { source: 'codex'; threadId: string; projectId?: string; after?: string },
    signal: AbortSignal,
  ) => call<TranscriptPreview>('/preview', signal, data),
  analyze: (
    data: CompanionContextOptions & {
      expandOnly?: boolean;
      ticket: string;
      projectId?: string;
      explanationLanguage?: Language;
      title?: string;
      messages: TranscriptMessage[];
      threadId?: string;
      focus?: string;
      after?: string;
      through?: string;
    },
    signal: AbortSignal,
  ) => call<CompanionResult>('/analyze', signal, data),
  state: (project: string, id: string, state: CompanionState, signal: AbortSignal) =>
    call<{ entry: CompanionEntry }>(entryPath(project, id), signal, { state }, 'PATCH'),
  ask: (
    project: string,
    id: string,
    ticket: string,
    question: string,
    signal: AbortSignal,
    explanationLanguage?: Language,
    referenceId?: string,
  ) =>
    call<{ entry: CompanionEntry }>(entryPath(project, id) + '/ask', signal, {
      ticket,
      question,
      explanationLanguage,
      referenceId,
    }),
};

export function connectionChanged(error: unknown) {
  return error instanceof ApiError && error.code === 'connection_changed';
}

export const speaker = {
  get user() {
    return t('我', 'You');
  },
  assistant: 'AI',
  get text() {
    return t('对话片段', 'Excerpt');
  },
};
export const pointType = {
  get discovery() {
    return t('发现', 'Discover');
  },
  get expansion() {
    return t('拓展', 'Explore');
  },
  get decision() {
    return t('方案取舍', 'Weighing trade-offs');
  },
  get knowledge() {
    return t('理解原理', 'How it works');
  },
  get evidence() {
    return t('核实依据', 'Checking the evidence');
  },
};

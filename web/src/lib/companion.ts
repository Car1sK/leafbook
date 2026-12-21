import { requestJson } from './api';
import type {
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
    headers: { 'x-leafbook-companion': '1' },
    body: data ? JSON.stringify(data) : undefined,
  });
}
const projectPath = (id: string) => '/projects/' + encodeURIComponent(id);
const entryPath = (project: string, id: string) => projectPath(project) + '/entries/' + encodeURIComponent(id);

export const companionApi = {
  projects: (signal: AbortSignal) => call<{ projects: CompanionProject[] }>('/projects', signal),
  target: (signal: AbortSignal) => call<CompanionTarget>('/destination', signal),
  details: (id: string, signal: AbortSignal) =>
    call<{ project: CompanionProject; entries: CompanionEntry[] }>(projectPath(id), signal),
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
    data: {
      ticket: string;
      projectId?: string;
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
  ask: (project: string, id: string, ticket: string, question: string, signal: AbortSignal) =>
    call<{ entry: CompanionEntry }>(entryPath(project, id) + '/ask', signal, { ticket, question }),
};

export const speaker = { user: '我', assistant: 'AI', text: '对话片段' };
export const pointType = { decision: '方案取舍', knowledge: '理解原理', evidence: '核实依据' };

import type { OriginalFormat } from '../../../server/src/shared/document-format';
import type { UploadFormat } from '../../../server/src/shared/upload-format';
import type { DeleteConfirmation } from '../../../server/src/outline-snapshot';
import type {
  AnchorQuote,
  Book,
  BookReferenceAnchor,
  BookSource,
  BookSourceKind,
  BookSourceMeta,
  SourceDocument,
  SourceDraft,
  BookSourceProvenance,
  BookSummary,
  BranchStyle,
  ChatGPTModel,
  DiagnosticQuestion,
  DiagnosticRecord,
  DiscoverSourcesResponse,
  FeynmanCheck,
  KeySearch,
  KnowledgeNode,
  LearningMode,
  LocalFilePreviewItem,
  MasteryStatus,
  NodeSearchHit,
  ProviderMode,
  ProxyMode,
  PublicSettingsResponse,
  SearchConfig,
  SearchProvider,
  QuizAttempt,
  LessonNote,
  ReviewCardItem,
  SessionState,
  StreamSseEvent,
  ThemeId,
} from '../types';

export type ConceptSelection = { ticket: string; sourceId: string; labels: string[] };

export interface ReviewCounts {
  dueToday: number;
  deferredCount: number;
  completedToday: number;
  totalCards: number;
}

import { t, type StudyLanguages } from './language';
import type { LanguagePreferences } from '../../../server/src/shared/language';

export class ApiError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly status: number;

  constructor(code: string, message: string, status: number, retryable = false) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.retryable = retryable;
  }
}

export async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body ? { 'content-type': 'application/json' } : {}),
      ...init?.headers,
    },
  });
  const text = await response.text();
  let parsed: unknown = undefined;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }
  }
  if (!response.ok) {
    const errObj =
      parsed && typeof parsed === 'object' && 'error' in parsed && (parsed as { error?: unknown }).error
        ? ((parsed as { error: { code?: string; message?: string; retryable?: boolean } }).error)
        : undefined;
    throw new ApiError(
      errObj?.code ?? 'request_failed',
      errObj?.message ?? t(`请求失败（状态码 ${response.status}）`, `Request failed (status ${response.status}).`),
      response.status,
      Boolean(errObj?.retryable),
    );
  }
  return parsed as T;
}

async function consumeSse(
  url: string,
  body: unknown,
  onEvent: (event: StreamSseEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'text/event-stream',
    },
    body: JSON.stringify(body),
    signal,
  });

  const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
  if (!response.ok) {
    let message = t(`请求失败（状态码 ${response.status}）`, `Request failed (status ${response.status}).`);
    let code = 'request_failed';
    let retryable = false;
    try {
      const json = (await response.json()) as { error?: { code?: string; message?: string; retryable?: boolean } };
      if (json.error?.message) message = json.error.message;
      if (json.error?.code) code = json.error.code;
      if (json.error?.retryable !== undefined) retryable = json.error.retryable;
    } catch {
      // ignore non-json error body
    }
    throw new ApiError(code, message, response.status, retryable);
  }

  // Handle already-ready non-streaming JSON fallback from /generate
  if (contentType.includes('application/json')) {
    const json = (await response.json()) as { chapter?: Book['chapters'][number]; node?: KnowledgeNode };
    if (!json.node?.content?.trim() || json.node.status !== 'ready' || !json.chapter) {
      throw new ApiError('invalid_stream', t('没有收到完整正文，请重试。', 'The answer is incomplete. Try again.'), response.status, true);
    }
    onEvent({
      type: 'done',
      nodeId: json.node.id,
      chapterId: json.chapter.id,
      node: json.node,
      chapterStatus: json.chapter.status,
      chapterErrorMessage: json.chapter.errorMessage,
      ...(json.node.parentId === null ? { outline: json.chapter.outline ?? null } : {}),
    });
    return;
  }

  if (!response.body) {
    throw new ApiError('invalid_stream', t('服务端未返回有效的数据流。', 'No response stream was received. Try again.'), response.status, true);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finished = false;
  let previewNodeId: string | undefined;

  const dispatchBlock = (block: string) => {
    const dataLines: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) return;
    const payload = dataLines.join('\n').trim();
    if (!payload) return;
    let event: StreamSseEvent;
    try {
      event = JSON.parse(payload) as StreamSseEvent;
    } catch {
      throw new ApiError('invalid_stream', t('生成数据不完整，请重试。', 'The model returned incomplete data. Try again.'), response.status, true);
    }
    if (event.type === 'done') {
      const answer = event.turnId ? event.node?.turns?.find(t => t.id === event.turnId) : event.node;
      if (!answer?.content?.trim() || answer.status !== 'ready') {
        throw new ApiError('invalid_stream', t('没有收到完整正文，请重试。', 'The answer is incomplete. Try again.'), response.status, true);
      }
    }
    finished = event.type === 'done' || event.type === 'error';
    if (event.type === 'delta') previewNodeId = event.nodeId;
    onEvent(event);
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx = buffer.search(/\r?\n\r?\n/);
      while (idx !== -1) {
        const block = buffer.slice(0, idx);
        const sep = buffer.slice(idx).match(/^\r?\n\r?\n/)?.[0].length ?? 2;
        buffer = buffer.slice(idx + sep);
        dispatchBlock(block);
        if (finished) return;
        idx = buffer.search(/\r?\n\r?\n/);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) dispatchBlock(buffer);
    if (!finished) throw new ApiError('stream_interrupted', t('生成连接意外断开，请重试。', 'The connection was interrupted. Try again.'), response.status, true);
  } finally {
    reader.releaseLock();
    if (!finished && previewNodeId) onEvent({ type: 'interrupted', nodeId: previewNodeId });
  }
}

function fileHeaders(file: File) {
  return { 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(file.name) };
}

export type UploadProgress = { completed: number; total: number };
export type UploadMonitor = { signal: AbortSignal; update: (progress?: UploadProgress) => void };

async function uploadSource<T>(url: string, file: File, monitor?: UploadMonitor, draftId?: string) {
  const id = crypto.randomUUID();
  const controller = new AbortController();
  const { signal } = controller;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Stopping a batch leaves the current POST intact. Only the progress requests are cancelled.
  function stopPolling() {
    clearTimeout(timer);
    controller.abort();
  }
  async function poll() {
    if (signal.aborted) return;
    // If progress becomes unavailable, return to the file count and await the upload result.
    const progress = await requestJson<UploadProgress>(`/api/source-progress/${id}`, { signal, cache: 'no-store' })
      .catch(() => undefined);
    if (signal.aborted) return;
    monitor?.update(progress);
    if (progress) timer = setTimeout(poll, 1000);
  }
  if (monitor && !monitor.signal.aborted) {
    timer = setTimeout(poll, 1500);
    monitor.signal.addEventListener('abort', stopPolling, { once: true });
  }
  try {
    return await requestJson<T>(url, {
      method: 'POST',
      headers: { ...fileHeaders(file), 'x-upload-id': id, ...(draftId ? { 'x-source-draft': draftId } : {}) },
      body: file,
    });
  } finally {
    monitor?.signal.removeEventListener('abort', stopPolling);
    stopPolling();
  }
}

function originalUrl(bookId: string, sourceId: string, format: OriginalFormat) {
  return `/api/books/${encodeURIComponent(bookId)}/sources/${encodeURIComponent(sourceId)}/original.${format}`;
}

function nodeUrl(bookId: string, chapterId: string, nodeId: string) {
  return `/api/books/${encodeURIComponent(bookId)}/chapters/${encodeURIComponent(chapterId)}/nodes/${encodeURIComponent(nodeId)}`;
}

export const api = {
  getLanguages: () => requestJson<LanguagePreferences>('/api/settings/language'),
  setLanguages: (prefs: Omit<LanguagePreferences, 'systemLanguage'>) =>
    requestJson<LanguagePreferences>('/api/settings/language', { method: 'PATCH', body: JSON.stringify(prefs) }),
  setBookLanguages: (id: string, study: StudyLanguages) =>
    requestJson<StudyLanguages & {updatedAt: string}>(`/api/books/${encodeURIComponent(id)}/languages`,
      { method: 'PUT', body: JSON.stringify(study) }),

  getSettings: () => requestJson<PublicSettingsResponse>('/api/settings'),
  getSearchConfig: () => requestJson<SearchConfig>('/api/settings/search'),
  updateSearch: (provider: SearchProvider, apiKey?: string) =>
    requestJson<SearchConfig>('/api/settings/search', { method: 'PUT', body: JSON.stringify({ provider, apiKey }) }),
  deleteSearchKey: (provider: KeySearch) =>
    requestJson<SearchConfig>('/api/settings/search/' + provider, { method: 'DELETE' }),
  supplementChapter: (bookId: string, chapterId: string, signal: AbortSignal) =>
    requestJson<{ sources: BookSource[]; sourceRefs: string[]; updatedAt: string; notice?: string }>(
      `/api/books/${encodeURIComponent(bookId)}/chapters/${encodeURIComponent(chapterId)}/supplement`,
      { method: 'POST', body: '{}', signal },
    ),

  updateProvider: (patch: { providerMode?: ProviderMode; chatgptModel?: string; apiKeyModel?: string; theme?: ThemeId }) =>
    requestJson<PublicSettingsResponse>('/api/settings/provider', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  updateProxy: (patch: { proxyMode: ProxyMode; proxyUrl?: string }) =>
    requestJson<PublicSettingsResponse>('/api/settings/proxy', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  saveApiKey: (input: { baseUrl: string; model: string; apiKey?: string; localOllama?: boolean }) =>
    requestJson<{ settings: PublicSettingsResponse }>('/api/settings/apikey', {
      method: 'PUT',
      body: JSON.stringify(input),
    }),

  deleteApiKey: () =>
    requestJson<{ settings: PublicSettingsResponse }>('/api/settings/apikey', {
      method: 'DELETE',
    }),

  testApiKey: (input?: { baseUrl?: string; model?: string; apiKey?: string; localOllama?: boolean }) =>
    requestJson<{ ok: true; model: string; baseUrl: string; sampleReply: string }>('/api/settings/apikey/test', {
      method: 'POST',
      body: JSON.stringify(input ?? {}),
    }),

  listApiKeyModels: (input?: { baseUrl?: string; apiKey?: string; localOllama?: boolean }) =>
    requestJson<{ models: ChatGPTModel[] }>('/api/settings/apikey/models', {
      method: 'POST',
      body: JSON.stringify(input ?? {}),
    }),

  reactivateChatGPT: () => requestJson<PublicSettingsResponse>('/api/components/chatgpt/enable', {
    method:'POST', headers:{'x-study-book-install':'chatgpt'},
  }),
  installChatGPT: (file: File) => requestJson<PublicSettingsResponse>('/api/components/chatgpt', {
    method:'POST', headers: {'content-type':'application/octet-stream', 'x-study-book-install':'chatgpt'}, body:file,
  }),

  signInChatGPT: (options?: { newProfile?: boolean; profileId?: string; reconsent?: boolean; label?: string }) =>
    requestJson<{ authUrl?: string; session: SessionState; settings: PublicSettingsResponse }>('/api/auth/chatgpt/signin', {
      method: 'POST',
      body: JSON.stringify(options ?? {}),
    }),

  cancelChatGPTSignIn: () =>
    requestJson<{ ok: true }>('/api/auth/chatgpt/cancel', { method: 'POST' }),

  disconnectChatGPT: () =>
    requestJson<{ session: SessionState; settings: PublicSettingsResponse }>('/api/auth/chatgpt/disconnect', {
      method: 'POST',
    }),

  selectChatGPTProfile: (profileId: string) =>
    requestJson<{ session: SessionState; settings: PublicSettingsResponse }>('/api/auth/chatgpt/profile', {
      method: 'POST',
      body: JSON.stringify({ profileId }),
    }),

  listChatGPTModels: () => requestJson<{ models: ChatGPTModel[] }>('/api/auth/chatgpt/models'),

  listBooks: () => requestJson<{ books: BookSummary[] }>('/api/books'),
  conceptPreview: (bookId: string, signal?: AbortSignal) =>
    requestJson<{ ticket: string; to: string; books: {id: string; title: string; concepts: string[]}[] }>(
      `/api/books/${encodeURIComponent(bookId)}/concepts`, {signal},
    ),
  openExample: () => requestJson<{ book: Book }>('/api/books/example', { method: 'POST', body: '{}' }),

  getBook: (bookId: string) => requestJson<{ book: Book }>(`/api/books/${encodeURIComponent(bookId)}`),

  createManualBook: (input: StudyLanguages & {
    title: string;
    background?: string;
    goal?: string;
    focusDirective?: string;
    overview?: string;
    learningMode?: LearningMode;
    referenceAnchors?: BookReferenceAnchor[];
    sourceDraft?: SourceDraft;
    sources?: Array<{
      title: string;
      kind: BookSourceKind;
      provenance?: BookSourceProvenance;
      origin?: string;
      content: string;
      meta?: BookSourceMeta;
    }>;
    chapters: Array<{ title: string; summary: string; keyConcepts?: string[] }>;
  }) =>
    requestJson<{ book: Book }>('/api/books', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  discoverSources: (
    input: StudyLanguages & { title: string; preferredReference?: string },
    signal?: AbortSignal,
  ) =>
    requestJson<DiscoverSourcesResponse>('/api/books/discover-sources', {
      method: 'POST',
      body: JSON.stringify(input),
      signal,
    }),

  generateDiagnosticQuestions: (
    input: StudyLanguages & { title: string; background?: string; goal?: string; bookId?: string },
    signal?: AbortSignal,
  ) =>
    requestJson<{ questions: DiagnosticQuestion[]; modelUsed: string; providerUsed: ProviderMode }>(
      '/api/books/diagnostic-questions',
      {
        method: 'POST',
        body: JSON.stringify(input),
        signal,
      },
    ),

  generateOutline: (
    input: StudyLanguages & {
      title: string;
      background?: string;
      goal?: string;
      focusDirective?: string;
      learningMode?: LearningMode;
      diagnosticSummary?: string;
      diagnostic?: DiagnosticRecord;
      referenceAnchors?: BookReferenceAnchor[];
      preferredReference?: string;
      sourceDraft?: SourceDraft;
      sources?: Array<{
        title: string;
        kind: BookSourceKind;
        provenance?: BookSourceProvenance;
        origin?: string;
        content: string;
        meta?: BookSourceMeta;
      }>;
    },
    signal?: AbortSignal,
  ) =>
    requestJson<{ book: Book; modelUsed: string; providerUsed: ProviderMode }>('/api/books/generate-outline', {
      method: 'POST',
      body: JSON.stringify(input),
      signal,
    }),

  setLearningMode: (bookId: string, learningMode: LearningMode) =>
    requestJson<{ book: Book }>(`/api/books/${encodeURIComponent(bookId)}/learning-mode`, {
      method: 'PATCH',
      body: JSON.stringify({ learningMode }),
    }),

  setFocusDirective: (bookId: string, focusDirective: string) =>
    requestJson<{ book: Book }>(`/api/books/${encodeURIComponent(bookId)}/focus-directive`, {
      method: 'PATCH',
      body: JSON.stringify({ focusDirective }),
    }),

  addChapter: (
    bookId: string,
    direction: string,
    signal?: AbortSignal,
  ) =>
    requestJson<{ book: Book; chapter: Book['chapters'][number] }>(
      `/api/books/${encodeURIComponent(bookId)}/chapters`,
      {
        method: 'POST',
        body: JSON.stringify({ direction }),
        signal,
      },
    ),

  adaptOutline: (
    bookId: string,
    payload: {
      diagnosticAnswers?: Array<{
        questionId: string;
        question: string;
        topicTag: string;
        selectedIndex: number;
        selectedText: string;
      }>;
      questions?: DiagnosticQuestion[];
      userNote?: string;
    },
    signal?: AbortSignal,
  ) =>
    requestJson<{ book: Book; summary: string }>(`/api/books/${encodeURIComponent(bookId)}/outline/adapt`, {
      method: 'POST',
      body: JSON.stringify(payload),
      signal,
    }),

  stageFile: (file: File, format: UploadFormat, draftId?: string, monitor?: UploadMonitor) =>
    uploadSource<{ draftId: string; source: BookSource }>('/api/source-drafts/' + format, file, monitor, draftId),

  getSourceDraft: (draftId: string) =>
    requestJson<{ sources: BookSource[] }>('/api/source-drafts/' + encodeURIComponent(draftId)),

  removeStagedSource: (draftId: string, sourceId: string) =>
    requestJson<{ ok: true }>('/api/source-drafts/' + encodeURIComponent(draftId) + '/' + encodeURIComponent(sourceId), {
      method: 'DELETE',
    }),

  uploadBookFile: (bookId: string, file: File, format: UploadFormat, monitor?: UploadMonitor) =>
    uploadSource<{ updatedAt: string; source: BookSource }>(
      `/api/books/${encodeURIComponent(bookId)}/sources/upload-${format}`, file, monitor,
    ),

  originalUrl,

  attachOriginal: (bookId: string, sourceId: string, format: OriginalFormat, file: File, confirmImages = false) =>
    requestJson<{ source: BookSource } | { confirmImageSlides: number }>(originalUrl(bookId, sourceId, format) + (confirmImages ? '?confirmImages=1' : ''), {
      method: 'POST', headers: fileHeaders(file), body: file,
    }),

  getBookSource: (bookId: string, sourceId: string, signal: AbortSignal) =>
    requestJson<{ source: SourceDocument }>(
      `/api/books/${encodeURIComponent(bookId)}/sources/${encodeURIComponent(sourceId)}`, { signal },
    ),

  getSourceIndex: (bookId: string, signal: AbortSignal) =>
    requestJson<{ sources: import('../../../server/src/types').SourceIndexStatus[] }>(
      `/api/books/${encodeURIComponent(bookId)}/source-index`, { signal },
    ),

  previewLocalPath: (path: string) =>
    requestJson<{
      resolvedPath: string;
      isDirectory: boolean;
      items: LocalFilePreviewItem[];
      truncated: boolean;
    }>('/api/local-files/preview', {
      method: 'POST',
      body: JSON.stringify({ path }),
    }),

  addBookSource: (
    bookId: string,
    payload:
      | { kind: 'text'; title: string; content: string }
      | { kind: 'file'; fileName: string; title?: string; content?: string; base64Pdf?: string }
      | { kind: 'url'; url: string; title?: string }
      | { kind: 'local-file'; filePath: string; title?: string },
  ) =>
    requestJson<{ updatedAt: string; source: BookSource }>(`/api/books/${encodeURIComponent(bookId)}/sources`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  syncBookSource: (bookId: string, sourceId: string) =>
    requestJson<{ book: Book; source: BookSource; changed: boolean }>(
      `/api/books/${encodeURIComponent(bookId)}/sources/${encodeURIComponent(sourceId)}/sync`,
      { method: 'POST' },
    ),

  deleteBookSource: (bookId: string, sourceId: string) =>
    requestJson<{ book: Book; ok: true }>(
      `/api/books/${encodeURIComponent(bookId)}/sources/${encodeURIComponent(sourceId)}`,
      { method: 'DELETE' },
    ),

  updateOutline: (
    bookId: string,
    patch: {
      baseOutline: string;
      deleteChapters: Array<DeleteConfirmation & { id: string }>;
      title?: string;
      background?: string;
      goal?: string;
      overview?: string;
      chapters?: Array<{ id?: string; title: string; summary: string; keyConcepts?: string[] }>;
    },
  ) =>
    requestJson<{ book: Book }>(`/api/books/${encodeURIComponent(bookId)}/outline`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteBook: (bookId: string) =>
    requestJson<{ ok: true }>(`/api/books/${encodeURIComponent(bookId)}`, { method: 'DELETE' }),

  exportBookUrl: (bookId: string) => `/api/books/${encodeURIComponent(bookId)}/export.md`,
  exportBookJsonUrl: (bookId: string) => `/api/books/${encodeURIComponent(bookId)}/export.json`,
  restoreBookBackup: (file: File) =>
    requestJson<{ book: Book }>('/api/books/restore', { method: 'POST', body: file }),

  searchNodes: (q: string, opts?: { bookId?: string; limit?: number; signal?: AbortSignal }) => {
    const params = new URLSearchParams({ q });
    if (opts?.bookId) params.set('bookId', opts.bookId);
    if (opts?.limit) params.set('limit', String(opts.limit));
    return requestJson<{ hits: NodeSearchHit[] }>(`/api/search?${params.toString()}`, { signal: opts?.signal });
  },

  readQuiz: (bookId: string, chapterId: string, nodeId: string, payload: {
    turnId?: string; from: number; questionHash: string;
  }, signal: AbortSignal) =>
    requestJson<{ guide: import('../../../server/src/shared/quiz-guide').QuizGuide }>(
      nodeUrl(bookId, chapterId, nodeId) + '/quiz', { method:'POST', body:JSON.stringify({...payload,action:'guide'}), signal }),

  readReviewQuiz: (bookId: string, chapterId: string, nodeId: string, cardId: string, questionHash: string, signal: AbortSignal) =>
    requestJson<{ guide: import('../../../server/src/shared/quiz-guide').QuizGuide }>(
      nodeUrl(bookId, chapterId, nodeId) + '/quiz', { method:'POST', body:JSON.stringify({action:'review-guide',cardId,questionHash}), signal }),

  changeQuiz: (bookId: string, chapterId: string, nodeId: string, payload: {
    turnId?: string; from: number; questionHash: string;
  } & ({ action: 'confirm'; index: number } | { action: 'replace' })) =>
    requestJson<{ node: KnowledgeNode }>(nodeUrl(bookId, chapterId, nodeId) + '/quiz', { method: 'POST', body: JSON.stringify(payload) }),

  checkAnswer: (bookId: string, chapterId: string, nodeId: string, payload: { turnId?: string; from: number }, signal: AbortSignal) =>
    requestJson<{ note: LessonNote }>(nodeUrl(bookId, chapterId, nodeId) + '/check', { method: 'POST', body: JSON.stringify(payload), signal }),

  saveQuizAttempt: (
    bookId: string,
    payload: {
      chapterId: string;
      nodeId: string;
      version?: number;
      turnId?: string;
      questionHash: string;
      questionText: string;
      options: string[];
      selectedIndex: number;
      correctIndex: number;
      explanation?: string;
      concept?: string;
    },
  ) =>
    requestJson<{ attempt: QuizAttempt }>(`/api/books/${encodeURIComponent(bookId)}/quiz-attempts`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  latestQuizAnswers: (bookId: string) =>
    requestJson<{ answers: Pick<QuizAttempt, 'chapterId' | 'nodeId' | 'questionHash' | 'selectedIndex' | 'correctIndex' | 'isCorrect'>[] }>(
      `/api/books/${encodeURIComponent(bookId)}/quiz-answers`,
    ),

  getReviewCounts: () => requestJson<ReviewCounts>('/api/review/due?countsOnly=1'),

  getDueReviews: (opts?: { bookId?: string; cap?: number }) => {
    const params = new URLSearchParams();
    if (opts?.bookId) params.set('bookId', opts.bookId);
    if (opts?.cap) params.set('cap', String(opts.cap));
    const qs = params.toString();
    return requestJson<{
      cards: ReviewCardItem[];
      totalDue: number;
      deferredCount: number;
      completedToday: number;
      dailyCap: number;
      totalCards: number;
    }>(`/api/review/due${qs ? `?${qs}` : ''}`);
  },

  rateReviewCard: (cardId: string, rating: 1 | 2 | 3 | 4) =>
    requestJson<{ card: ReviewCardItem; nextDueAt: string; scheduledDays: number }>(
      `/api/review/${encodeURIComponent(cardId)}/rate`,
      {
        method: 'POST',
        body: JSON.stringify({ rating }),
      },
    ),

  exportAnkiTsvUrl: (bookId?: string) =>
    `/api/review/export-anki.tsv${bookId ? `?bookId=${encodeURIComponent(bookId)}` : ''}`,

  getLearnerProfile: (bookId?: string) =>
    requestJson<{
      masteredConcepts: string[];
      activeMisconceptions: Array<{ concept: string; note: string; bookTitle: string }>;
    }>(`/api/profile/learner${bookId ? `?bookId=${encodeURIComponent(bookId)}` : ''}`),

  updateNode: (
    bookId: string,
    chapterId: string,
    nodeId: string,
    patch: {
      title?: string;
      mastery?: MasteryStatus;
      kind?: 'trunk' | 'leaf';
      branchStyle?: BranchStyle;
      parentId?: string;
    },
  ) =>
    requestJson<{ book: Book; node: KnowledgeNode }>(
      `/api/books/${encodeURIComponent(bookId)}/chapters/${encodeURIComponent(chapterId)}/nodes/${encodeURIComponent(nodeId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      },
    ),

  renameNode: (bookId: string, chapterId: string, nodeId: string, title: string) =>
    requestJson<{ node: KnowledgeNode }>(
      `/api/books/${encodeURIComponent(bookId)}/chapters/${encodeURIComponent(chapterId)}/nodes/${encodeURIComponent(nodeId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ title }),
      },
    ),

  updateNodeMastery: (bookId: string, chapterId: string, nodeId: string, mastery: MasteryStatus) =>
    requestJson<{ node: KnowledgeNode }>(
      `/api/books/${encodeURIComponent(bookId)}/chapters/${encodeURIComponent(chapterId)}/nodes/${encodeURIComponent(nodeId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ mastery }),
      },
    ),

  runFeynmanCheck: (bookId: string, chapterId: string, nodeId: string, explanation: string) =>
    requestJson<{ node: KnowledgeNode; feynman: FeynmanCheck }>(
      `/api/books/${encodeURIComponent(bookId)}/chapters/${encodeURIComponent(chapterId)}/nodes/${encodeURIComponent(nodeId)}/feynman`,
      {
        method: 'POST',
        body: JSON.stringify({ explanation }),
      },
    ),

  deleteNode: (bookId: string, chapterId: string, nodeId: string, confirmation: DeleteConfirmation) =>
    requestJson<{ book: Book; deletedIds: string[] }>(
      `/api/books/${encodeURIComponent(bookId)}/chapters/${encodeURIComponent(chapterId)}/nodes/${encodeURIComponent(nodeId)}`,
      { method: 'DELETE', body: JSON.stringify(confirmation) },
    ),

  streamGenerateChapter: (
    bookId: string,
    chapterId: string,
    opts: { regenerate?: boolean; onEvent: (e: StreamSseEvent) => void; signal?: AbortSignal },
  ) =>
    consumeSse(
      `/api/books/${encodeURIComponent(bookId)}/chapters/${encodeURIComponent(chapterId)}/generate`,
      { regenerate: Boolean(opts.regenerate) },
      opts.onEvent,
      opts.signal,
    ),

  streamGenerateChapterPart: (
    bookId: string,
    chapterId: string,
    partId: string,
    opts: { regenerate?: boolean; onEvent: (e: StreamSseEvent) => void; signal?: AbortSignal },
  ) =>
    consumeSse(
      `/api/books/${encodeURIComponent(bookId)}/chapters/${encodeURIComponent(chapterId)}/parts/${encodeURIComponent(partId)}/generate`,
      { regenerate: Boolean(opts.regenerate) },
      opts.onEvent,
      opts.signal,
    ),

  streamContinueLegacyMainline: (
    bookId: string,
    chapterId: string,
    parentNodeId: string,
    opts: { onEvent: (e: StreamSseEvent) => void; signal?: AbortSignal },
  ) =>
    consumeSse(
      `/api/books/${encodeURIComponent(bookId)}/chapters/${encodeURIComponent(chapterId)}/continue-mainline`,
      { parentNodeId },
      opts.onEvent,
      opts.signal,
    ),

  streamAskFollowup: (
    bookId: string,
    chapterId: string,
    parentNodeId: string,
    opts: {
      question: string;
      role?: 'trunk' | 'leaf';
      concepts?: ConceptSelection;
      branchStyle?: BranchStyle;
      anchor?: AnchorQuote;
      customTitle?: string;
      onEvent: (e: StreamSseEvent) => void;
      signal?: AbortSignal;
    },
  ) =>
    consumeSse(
      `/api/books/${encodeURIComponent(bookId)}/chapters/${encodeURIComponent(chapterId)}/nodes/${encodeURIComponent(parentNodeId)}/ask`,
      {
        question: opts.question,
        ...(opts.role ? { role: opts.role } : {}),
        ...(opts.concepts ? { concepts: opts.concepts } : {}),
        ...(opts.branchStyle ? { branchStyle: opts.branchStyle } : {}),
        ...(opts.anchor ? { anchor: opts.anchor } : {}),
        ...(opts.customTitle ? { customTitle: opts.customTitle } : {}),
      },
      opts.onEvent,
      opts.signal,
    ),

  discuss: (bookId:string, chapterId:string, nodeId:string, input:{question:string}|{turnId:string;resume?:boolean},
    channel:{ signal:AbortSignal; onEvent:(event:StreamSseEvent)=>void }) =>
    consumeSse(nodeUrl(bookId,chapterId,nodeId) + '/turns' +
      ('turnId' in input ? '/' + encodeURIComponent(input.turnId) + '/retry' : ''),
      'question' in input ? input : { resume: input.resume }, channel.onEvent, channel.signal),

  selectVersion: (bookId:string, chapterId:string, nodeId:string, change:{version:number;from:number;turnId?:string}) =>
    requestJson<{node:KnowledgeNode}>(nodeUrl(bookId,chapterId,nodeId)+'/version',
      {method:'PATCH',body:JSON.stringify(change)}),

  removeTurn: (bookId:string, chapterId:string, nodeId:string, turnId:string, updatedAt:string) =>
    requestJson<{node:KnowledgeNode}>(nodeUrl(bookId,chapterId,nodeId)+'/turns/'+encodeURIComponent(turnId),
      {method:'DELETE',body:JSON.stringify({updatedAt})}),

  streamRetryNode: (
    bookId: string,
    chapterId: string,
    nodeId: string,
    opts: { onEvent: (e: StreamSseEvent) => void; signal?: AbortSignal; resume?: boolean; regenerate?: boolean },
  ) =>
    consumeSse(
      `/api/books/${encodeURIComponent(bookId)}/chapters/${encodeURIComponent(chapterId)}/nodes/${encodeURIComponent(nodeId)}/retry`,
      { resume: opts.resume, regenerate: opts.regenerate },
      opts.onEvent,
      opts.signal,
    ),
};

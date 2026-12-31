import type { ChatGPTModel, LoginProfile, SessionError, SessionState } from './shared/account.js';

import type { StudyLanguages, LanguagePreferences } from './shared/language.js';
export type ProviderMode = 'chatgpt' | 'api-key';

export type ProxyMode = 'system' | 'custom' | 'direct';

export interface ProxyPublicStatus {
  mode: ProxyMode;
  customUrl: string;
  effectiveUrl?: string;
  detectedSystemUrl?: string;
  lastKnownSystemAddress?: string;
  warning?: string;
  source: 'system' | 'custom' | 'env' | 'direct';
}

export type ChapterStatus = 'pending' | 'generating' | 'ready' | 'error';

export type NodeKind = 'lecture' | 'trunk' | 'leaf' | 'followup';

export type NodeRole = 'trunk' | 'leaf';

export type BranchStyle = 'child' | 'divergent';

export type NodeStatus = 'streaming' | 'ready' | 'error';

export type MasteryStatus = 'digesting' | 'mastered';

export interface FeynmanCheck {
  userExplanation: string;
  passed: boolean;
  feedback: string;
  checkedAt: string;
}

export type BookSourceKind = 'text' | 'file' | 'url' | 'local-file';

export type BookSourceProvenance = 'user' | 'auto-primary' | 'auto-secondary';
export type ReferenceAnchorKind = 'textbook' | 'course' | 'docs' | 'paper' | 'standard';
export type ReferenceAnchorConfidence = 'high' | 'medium' | 'low';

export interface BookReferenceAnchor {
  name: string;
  kind: ReferenceAnchorKind;
  role: string;
  confidence: ReferenceAnchorConfidence;
  url?: string;
}

export interface DiscoveredSourceCandidate {
  id: string;
  title: string;
  url: string;
  domain: string;
  provenance: 'auto-primary' | 'auto-secondary';
  authorityLabel: string;
  excerpt: string;
  charCount: number;
  pageCount?: number;
  content: string;
  recommended: boolean;
}

export interface DiscoverSourcesResponse {
  searchUnavailable?: boolean;
  referenceAnchors: BookReferenceAnchor[];
  referenceNote?: string;
  candidates: DiscoveredSourceCandidate[];
  notice?: string;
}

export type LearningMode = 'deep' | 'review' | 'fast';

export type SourceDocFormat = 'pdf' | 'pptx' | 'markdown' | 'code' | 'text' | 'web';

export interface BookSourceMeta {
  scanPages?: number[];
  scanDigest?: string;
  docFormat?: SourceDocFormat;
  slideCount?: number;
  hasExercises?: boolean;
  referencesExcludedCount?: number;
  skeletonSummary?: string;
  authorityLabel?: string;
  pageCount?: number;
  mtimeMs?: number;
  contentHash?: string;
  lineCount?: number;
}

// Derived locally from the extracted text and stored index. Page lists use compact ranges.
export interface SourcePageCheck {
  figures?: string;
  totalPages?: number;
  markedPages: number;
  textPages: number;
  indexedPages: number;
  missing?: string;
  blank?: string;
  titleOnly?: string;
  sparse?: string;
  unindexed?: string;
  references?: string;
  duplicate?: string;
  outOfRange?: string;
}

export interface BookSource {
  pageCheck?: SourcePageCheck;
  originalPdfBytes?: number;
  originalPptxBytes?: number;
  provenance?: BookSourceProvenance;
  id: string;
  title: string;
  kind: BookSourceKind;
  origin?: string;
  content?: string;
  charCount: number;
  meta?: BookSourceMeta;
  addedAt: string;
}

// Live, derived state only. Do not write this into a book or its backups.
export interface SourceIndexStatus {
  id: string;
  semantic: 'empty' | 'keywords' | 'building' | 'ready';
  figures?: 'reading' | 'ready' | 'unavailable';
  pageCheck?: SourcePageCheck;
}

export interface PageFigure { page: number; text: string }
export type SourceDocument = BookSource & { content: string; figures?: PageFigure[] };
export interface SourceDraft { id: string; sourceIds: string[] }

export interface NodeCitation {
  sourceHash?: string;
  tag: string;
  sourceId: string;
  sourceIndex: number;
  sourceTitle: string;
  sourceKind: BookSourceKind;
  sourceOrigin?: string;
  pageNum?: number;
  lineStart?: number;
  lineEnd?: number;
  heading?: string;
  snippet: string;
}

export interface DiagnosticQuestion {
  id: string;
  question: string;
  options: string[];
  topicTag: string;
}

export interface DiagnosticRecord {
  questions: DiagnosticQuestion[];
  answers: Array<{ questionId: string; selectedIndex: number; selectedText: string }>;
  summary: string;
  completedAt: string;
}

export interface QuizAttempt {
  reviewSkipped?: true;
  id: string;
  bookId: string;
  chapterId: string;
  nodeId: string;
  questionHash: string;
  questionText: string;
  selectedIndex: number;
  correctIndex: number;
  isCorrect: boolean;
  createdAt: string;
}

export interface LocalFilePreviewItem {
  path: string;
  name: string;
  relativePath: string;
  sizeBytes: number;
  ext: string;
  readable: boolean;
  reason?: string;
  lineCount?: number;
  previewSnippet?: string;
}

export interface ReviewCardItem {
  id: string;
  bookId: string;
  bookTitle: string;
  chapterId: string;
  chapterTitle: string;
  nodeId: string;
  concept: string;
  cardType: 'quiz' | 'feynman' | 'concept';
  prompt: {
    question: string;
    options?: string[];
    correctIndex?: number;
    guide?: import('./shared/quiz-guide.js').QuizGuide;
    answer?: string;
    explanation?: string;
  };
  misconception?: string;
  dueAt: string;
  stability: number;
  difficulty: number;
  reps: number;
  lapses: number;
  state: number;
  lastReviewAt?: string;
  ratedToday?: boolean;
}

export interface AnchorQuote {
  sourceTurnId?: string;
  sourceVersion?: number;
  quote: string;
  prefix: string;
  suffix: string;
  termClick?: boolean;
  /** Original parent node ID where this quote was anchored (preserved if the leaf is reparented). */
  sourceNodeId?: string;
}

export interface ChapterOutlinePart {
  /** Stable sheet IDs, never a position in the current source list. */
  exercise?: { sourceIds: string[]; numbers: number[] };
  id: string;
  index: number;
  title: string;
  goal: string;
  nodeId?: string;
}

export interface ReviewQuestion {
  sourceId: string;
  label: string;
  pageNum?: number;
  lineStart?: number;
  contrast?: boolean;
}

export interface ReviewMethod {
  /** A retrieval hint, rechecked against the current page before every use. */
  pages?: Array<{ sourceId: string; pageNum: number; label: string }>;
  questions?: ReviewQuestion[];
  name: string;
  scope: string[];
  queries: string[];
  sourceIds: string[];
}

export interface ReviewGuide {
  restricted?: boolean;
  conflicts?: string[];
  methods: ReviewMethod[];
  scopeSourceIds: string[];
  excluded: string[];
}

export interface ChapterOutline {
  review?: ReviewGuide;
  parts: ChapterOutlinePart[];
  createdAt: string;
}

export interface TokenUsage {
  inputTokens?: number;
  outputTokens?: number;
  cachedTokens?: number;
}

export type LessonNote = {
  name: string;
  status: 'clear' | 'conflict' | 'uncertain' | 'unverified' | 'corrected' | 'deduction';
  reason?: string;
};
export type AnswerQuality = {
  quizzes?: import('./shared/quiz.js').QuizCheck[];
  review?: LessonNote[];
};
export type SavedQuizAnswer = Pick<QuizAttempt, 'selectedIndex' | 'correctIndex' | 'isCorrect'>;

export interface ReviewFocus {
  sourceId: string;
  sourceHash?: string;
  number: number;
  pages?: number[];
  part?: string;
  pageOnly?: boolean;
}

export interface AnswerVersion {
  reviewFocus?: ReviewFocus[];
  generationLanguages?: StudyLanguages;
  quality?: AnswerQuality;
  version?: number;
  versionCount?: number;
}

export interface DiscussionTurn extends AnswerVersion {
  id: string;
  question: string;
  content: string;
  status: NodeStatus;
  citations?: NodeCitation[];
  errorMessage?: string;
  modelUsed?: string;
  providerUsed?: ProviderMode;
  usage?: TokenUsage;
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeNode extends AnswerVersion {
  turns?: DiscussionTurn[];
  id: string;
  parentId: string | null;
  childrenIds: string[];
  kind: NodeKind;
  branchStyle?: BranchStyle;
  /** Links this trunk node to a planned part in Chapter.outline (gives original AI syllabus independent identity). */
  outlinePartId?: string;
  title: string;
  anchor?: AnchorQuote;
  question?: string;
  content: string;
  status: NodeStatus;
  mastery?: MasteryStatus;
  feynman?: FeynmanCheck;
  citations?: NodeCitation[];
  errorMessage?: string;
  generationToken?: string;
  modelUsed?: string;
  providerUsed?: ProviderMode;
  usage?: TokenUsage;
  createdAt: string;
  updatedAt: string;
}

export interface Chapter {
  sourceRefs?: string[];
  id: string;
  index: number;
  title: string;
  summary: string;
  keyConcepts: string[];
  status: ChapterStatus;
  archived?: boolean;
  errorMessage?: string;
  rootNodeId?: string;
  outline?: ChapterOutline;
  nodes: Record<string, KnowledgeNode>;
  updatedAt: string;
}

export interface Book extends StudyLanguages {
  focusDirective?: string;
  referenceAnchors?: BookReferenceAnchor[];
  id: string;
  title: string;
  background?: string;
  goal?: string;
  overview: string;
  learningMode?: LearningMode;
  diagnostic?: DiagnosticRecord;
  sources?: BookSource[];
  createdAt: string;
  updatedAt: string;
  chapters: Chapter[];
}

export interface BookSummary extends StudyLanguages {
  isExample?: boolean;
  exampleLanguage?: StudyLanguages['explanationLanguage'];
  learningMode?: LearningMode;
  focusDirective?: string;
  id: string;
  title: string;
  background?: string;
  goal?: string;
  overview: string;
  chapterCount: number;
  generatedChapterCount: number;
  totalNodes: number;
  sourceCount: number;
  masteredNodeCount?: number;
  masteredLeafCount: number;
  totalLeafCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface AppSettings extends LanguagePreferences {
  version: 1;
  providerMode: ProviderMode;
  chatgptModel: string;
  apiBaseUrl: string;
  apiKeyModel: string;
  localOllama?: boolean;
  theme?: string;
  proxyMode?: ProxyMode;
  proxyUrl?: string;
}

export interface ApiKeyPublicConfig {
  localOllama?: boolean;
  needsActivation?: boolean;
  configured: boolean;
  keyHint?: string;
  baseUrl: string;
  boundBaseUrl?: string;
  keyMatchesBaseUrl: boolean;
  model: string;
}

export interface PublicSettingsResponse extends LanguagePreferences {
  supportsCredentialStorage?: boolean;
  providerMode: ProviderMode;
  theme?: string;
  proxy?: ProxyPublicStatus;
  chatgpt: {
    available: boolean;
    installer?: {
      state: 'absent' | 'invalid' | 'disabled';
      filename: string;
      downloadUrl: string;
      licenseUrl: string;
    };
    session: SessionState;
    profiles: LoginProfile[];
    selectedModel: string;
    usageUrl: string;
    accountBusy: boolean;
    pendingAuthUrl?: string;
  };
  apiKey: ApiKeyPublicConfig;
}

export interface ChatMessage {
  role: 'user' | 'assistant' | 'developer';
  content: string;
}

export interface ModelListResult {
  models: ChatGPTModel[];
  error?: SessionError;
}

export type StreamSseEvent =
  | {
      type: 'outline';
      chapterId: string;
      outline: ChapterOutline;
      rootNodeId?: string;
      rootNodeTitle?: string;
      outlinePartId?: string;
      nodeOutlineLinks?: Array<{ nodeId: string; outlinePartId: string; title?: string }>;
    }
  | { type: 'checking'; kind: 'lesson' | 'quiz'; nodeId: string; turnId?: string }
  | { type: 'started'; turnId?: string; nodeId: string; chapterId: string; node: KnowledgeNode }
  | { type: 'delta'; turnId?: string; nodeId: string; delta: string }
  | {
      type: 'done'; turnId?: string; nodeId: string; chapterId: string; node: KnowledgeNode; usage?: TokenUsage;
      chapterStatus: ChapterStatus; chapterErrorMessage?: string; outline?: ChapterOutline | null;
    }
  | {
      type: 'error'; turnId?: string; nodeId?: string; code: string; message: string; retryable: boolean; partialContent?: string;
      node?: KnowledgeNode; chapterStatus?: ChapterStatus; chapterErrorMessage?: string; outline?: ChapterOutline | null;
    };

import type { StudyLanguages, LanguagePreferences } from '../../server/src/shared/language';
export type ThemeId = 'folio' | 'obsidian' | 'swiss';

export type LayoutMode = 'split' | 'read' | 'mindmap';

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

export type LearningMode = 'deep' | 'review' | 'fast';

export type SourceDocFormat = 'pdf' | 'pptx' | 'markdown' | 'code' | 'text' | 'web';

export interface BookSourceMeta {
  scanPages?: number[];
  scanDigest?: string;
  docFormat?: SourceDocFormat;
  pageCount?: number;
  slideCount?: number;
  mtimeMs?: number;
  contentHash?: string;
  lineCount?: number;
  authorityLabel?: string;
  hasExercises?: boolean;
  referencesExcludedCount?: number;
  skeletonSummary?: string;
}

export interface BookSource {
  pageCheck?: import('../../server/src/types').SourcePageCheck;
  originalPdfBytes?: number;
  originalPptxBytes?: number;
  id: string;
  title: string;
  kind: BookSourceKind;
  provenance?: BookSourceProvenance;
  origin?: string;
  content?: string;
  charCount: number;
  meta?: BookSourceMeta;
  addedAt: string;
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
  referenceAnchors: BookReferenceAnchor[];
  referenceNote?: string;
  candidates: DiscoveredSourceCandidate[];
  notice?: string;
}

export type SourceDocument = BookSource & { content: string; figures?: import('../../server/src/types').PageFigure[] };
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

export interface NodeSearchHit {
  bookId: string;
  bookTitle: string;
  chapterId: string;
  chapterIndex: number;
  chapterTitle: string;
  nodeId: string;
  role: NodeRole;
  title: string;
  mastery?: MasteryStatus;
  snippet: string;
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
    guide?: import('../../server/src/shared/quiz-guide').QuizGuide;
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
  quote: string;
  prefix: string;
  suffix: string;
  termClick?: boolean;
  sourceNodeId?: string;
  sourceTurnId?: string; // 空串表示节点首答，缺省表示未记录来源轮次。
  sourceVersion?: number;
}

export interface ChapterOutlinePart {
  exercise?: { sourceIds: string[]; numbers: number[] };
  id: string;
  index: number;
  title: string;
  goal: string;
  nodeId?: string;
}

export interface ChapterOutline {
  review?: import('../../server/src/types').ReviewGuide;
  parts: ChapterOutlinePart[];
  createdAt: string;
}

export interface TokenUsage {
  inputTokens?: number;
  outputTokens?: number;
  cachedTokens?: number;
}

import type { AnswerVersion, DiscussionTurn } from '../../server/src/types';
export type { AnswerVersion, DiscussionTurn };
export type { AnswerQuality, LessonNote, SavedQuizAnswer } from '../../server/src/types';

export interface KnowledgeNode extends AnswerVersion {
  generationToken?: string;
  turns?: DiscussionTurn[];
  id: string;
  parentId: string | null;
  childrenIds: string[];
  kind: NodeKind;
  branchStyle?: BranchStyle;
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
  modelUsed?: string;
  providerUsed?: ProviderMode;
  usage?: TokenUsage;
  createdAt: string;
  updatedAt: string;
}

export interface Chapter {
  id: string;
  index: number;
  title: string;
  summary: string;
  keyConcepts: string[];
  sourceRefs?: string[];
  status: ChapterStatus;
  archived?: boolean;
  errorMessage?: string;
  rootNodeId?: string;
  outline?: ChapterOutline;
  nodes: Record<string, KnowledgeNode>;
  updatedAt: string;
}

export interface Book extends StudyLanguages {
  id: string;
  title: string;
  background?: string;
  goal?: string;
  focusDirective?: string;
  overview: string;
  learningMode?: LearningMode;
  diagnostic?: DiagnosticRecord;
  referenceAnchors?: BookReferenceAnchor[];
  sources?: BookSource[];
  createdAt: string;
  updatedAt: string;
  chapters: Chapter[];
}

export interface BookSummary extends StudyLanguages {
  isExample?: boolean;
  exampleLanguage?: StudyLanguages['explanationLanguage'];
  id: string;
  title: string;
  background?: string;
  goal?: string;
  focusDirective?: string;
  learningMode?: LearningMode;
  overview: string;
  chapterCount: number;
  generatedChapterCount: number;
  totalNodes: number;
  sourceCount?: number;
  masteredNodeCount?: number;
  masteredLeafCount?: number;
  totalLeafCount?: number;
  createdAt: string;
  updatedAt: string;
}

import type { SessionState, LoginProfile } from '../../server/src/shared/account';
export type { SessionError, SessionIdentity, SessionState, LoginProfile, ChatGPTModel } from '../../server/src/shared/account';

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

export type KeySearch = 'deepseek' | 'tavily' | 'bocha';
export type SearchProvider = 'off' | 'chatgpt' | KeySearch;
export interface SearchConfig {
  provider: SearchProvider;
  configured: Record<KeySearch, boolean>;
}

export interface PublicSettingsResponse extends LanguagePreferences {
  supportsCredentialStorage?: boolean;
  providerMode: ProviderMode;
  theme?: ThemeId;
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
  | { type: 'interrupted'; nodeId: string }
  | {
      type: 'done'; turnId?: string; nodeId: string; chapterId: string; node: KnowledgeNode; usage?: TokenUsage;
      chapterStatus: ChapterStatus; chapterErrorMessage?: string; outline?: ChapterOutline | null;
    }
  | {
      type: 'error'; turnId?: string; nodeId?: string; code: string; message: string; retryable: boolean; partialContent?: string;
      node?: KnowledgeNode; chapterStatus?: ChapterStatus; chapterErrorMessage?: string; outline?: ChapterOutline | null;
    };

import { t } from './lib/language';
export const THEME_OPTIONS: Array<{ id: ThemeId; name: string; short: string; desc: string; swatchBg: string; swatchAccent: string }> = [
  {
    id: 'folio',
    get name() { return t('暖白', 'Warm light'); },
    get short() { return this.name; },
    get desc() { return t('柔和米白底色，适合长时间阅读', 'Soft ivory background for long reading sessions'); },
    swatchBg: '#FBF9F4',
    swatchAccent: '#1D5F63',
  },
  {
    id: 'obsidian',
    get name() { return t('深色', 'Dark'); },
    get short() { return this.name; },
    get desc() { return t('低亮度暗底，适合暗光阅读', 'Low brightness for dim surroundings'); },
    swatchBg: '#262A3D',
    swatchAccent: '#4ADE80',
  },
  {
    id: 'swiss',
    get name() { return t('纯白', 'Pure white'); },
    get short() { return this.name; },
    get desc() { return t('简洁高对比白底', 'High contrast on a white background'); },
    swatchBg: '#FFFFFF',
    swatchAccent: '#2248B8',
  },
];

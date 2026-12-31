import { isDeepStrictEqual } from 'node:util';
import { mountCompanion } from './http/companion.js';
import { mountUpdates } from './http/updates.js';
import { conceptPreview, conceptSelection, forGeneration, withConcepts } from './ai/generation-privacy.js';
import { LOCAL_PROTOCOL } from './launch.js';
import { generationLanguages, languageSchema, MissingItemError, studyLanguagesSchema, uiText, withUiLanguage } from './languages.js';
import { languageOf, newBookLanguage, resolvedInterface, studyText, type StudyLanguages } from './shared/language.js';
import { hasReviewHeading, reviewParts } from './shared/review-sections.js';
import { mountComponentInstall } from './http/component-install.js';
import { randomUUID } from 'node:crypto';
import { getAnswer } from './storage/answers.js';
import { MAX_SOURCE_REFS } from './source-limits.js';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import express, { type Express, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  buildAdaptOutlinePrompt,
  buildAncestorTrail,
  buildChapterLecturePrompt,
  buildChapterPartPrompt,
  buildDiagnosticQuestionsPrompt,
  buildFeynmanCheckPrompt,
  buildFollowupPrompt,
  buildLegacyContinueMainlinePrompt,
  buildNextChapterPrompt,
  buildOutlinePrompt,
  buildTrunkContinuationPrompt,
  createOutlinePartStreamParser,
  deriveNodeTitle,
  getNodeRole,
  isCompleteSection,
  parseAdaptOutlineResponse,
  parseDiagnosticQuestionsResponse,
  parseFeynmanResponse,
  parseNextChapterResponse,
  parseOutlineResponse,
} from './ai/prompts.js';
import { mountSourceFiles, mountSourceUploads, readLocalPdf } from './http/source-files.js';
import { discoverAuthoritativeSources } from './ai/source-discovery.js';
import { selectedSearch } from './ai/web-search.js';
import { mountQuality } from './http/quality.js';
import { mountSourceSearch } from './http/source-search.js';
import { referenceAnchorSchema } from './ai/reference-anchors.js';
import { previewLocalPath, protectCredentialDirectory, readLocalFileForSource } from './ai/local-files.js';
import { AIProviderManager, loginUnavailable, ProviderRequestError } from './ai/provider.js';
import { qualitySession, newQuizChecks } from './ai/quality.js';
import { createSearchRewrite, type SearchRewrite } from './ai/search-rewrite.js';
import { checkReviewLesson, localReviewGaps, markPendingSources, ReviewDraftError, type ReviewLesson } from './ai/review-lesson.js';
import { improvesCoverage, rememberQuestions, reviewNeeds, supplementReview, supplementRoom, type MissingEvidence } from './ai/review-coverage.js';
import { requestsQuestionsOnly } from './ai/review-paper.js';
import { coverProblems, explicitSelection, partQuery } from './ai/numbered-recall.js';
import { recoverReviewGuide } from './ai/review-recovery.js';
import { reviewInventory, type ReviewRequest } from './ai/review-materials.js';
import { compileRevision, reviewRefs } from './ai/review-revision.js';
import type { PlanningIndex } from './ai/review-links.js';
import { generateReviewOutline } from './ai/outline-coverage.js';
import { compactReviewOutline, needsReviewLookup, prepareReviewChapter, requestsCompactReview } from './ai/review-plan.js';
import { streamTextWithContinuation } from './ai/continuation.js';
import {
  cleanExtractedText,
  chapterSourceBudget,
  verifyAndSanitizeNodeCitations,
  assertSourceCapacity,
  MAX_AUTO_SOURCES_PER_BOOK,
  MAX_SOURCES_PER_BOOK,
  fetchWebSource,
  MAX_SOURCE_CHARS,
  type GroundedSourceContext,
} from './ai/source-context.js';
import type { ProxyManager } from './http/proxy.js';
import { apiRequestError, buildLoopbackAllowlist, createLocalApiGuard, localResponseHeaders } from './http/security.js';
import { mountBookBackup } from './http/book-backup.js';
import { adaptationSnapshot } from './outline-snapshot.js';
import { bookForReader, SourceDraftError } from './storage/source-library.js';
import { BookStore, exportBookMarkdown, MAX_CHAPTERS_PER_BOOK, resolveSourceRefsToIds } from './storage/book-store.js';
import { SettingsStore } from './storage/settings-store.js';
import type { AnswerQuality, Book, BookSourceMeta, Chapter, ChapterOutline, ChapterOutlinePart, KnowledgeNode, NodeCitation, StreamSseEvent } from './types.js';

export interface CreateAppOptions {
  instanceId?: string;
  bookStore: BookStore;
  settingsStore: SettingsStore;
  aiProvider: AIProviderManager;
  discoverSourcesImpl?: typeof discoverAuthoritativeSources;
  searchFetchImpl?: typeof fetch;
  proxyManager?: ProxyManager;
  port: number;
  extraAllowedPorts?: number[];
  staticWebDir?: string;
}

const sourceProvenanceSchema = z.enum(['user', 'auto-primary', 'auto-secondary']);

const discoverSourcesSchema = z.object({
  explanationLanguage: languageSchema.optional(),
  title: z.string().trim().min(1, { error: () => uiText('请输入想学习的知识模块标题', 'Enter a topic to study.') }).max(120),
  preferredReference: z.string().trim().max(200).optional(),
});

const modeSchema = z.enum(['deep', 'review', 'fast']);
const focusSchema = z.string().trim().max(600);
const refsSchema = z.array(z.string().trim().min(1).max(80)).max(MAX_SOURCE_REFS).optional();
const chapterInput = z.object({
  title: z.string().trim().min(1).max(120),
  summary: z.string().trim().max(400).default(''),
  keyConcepts: z.array(z.string().trim().max(60)).max(8).default([]),
});

const addChapterDirectionSchema = z.object({
  direction: z.string().trim().min(1, { error: () => uiText('请告诉 AI 想继续往哪个方向讲', 'What should the next chapter cover?') }).max(500),
});

const initialSourceSchema = z.object({
  id: z.string().regex(/^(?!S\d+$)[\w-]{1,80}$/).optional(),
  provenance: sourceProvenanceSchema.optional(),
  title: z.string().trim().min(1).max(100),
  kind: z.enum(['text', 'file', 'url']).default('text'),
  origin: z.string().trim().max(500).optional(),
  content: z.string().trim().min(1).max(MAX_SOURCE_CHARS + 2000),
  meta: z
    .object({
      docFormat: z.enum(['pdf', 'pptx', 'markdown', 'code', 'text', 'web']).optional(),
      slideCount: z.number().int().positive().optional(),
      referencesExcludedCount: z.number().int().nonnegative().optional(),
      skeletonSummary: z.string().max(20_000).optional(),
      hasExercises: z.boolean().optional(),
      authorityLabel: z.string().trim().max(80).optional(),
      pageCount: z.number().int().positive().optional(),
      mtimeMs: z.number().optional(),
      contentHash: z.string().max(64).optional(),
      lineCount: z.number().int().positive().optional(),
    })
    .optional(),
});

const bookCreationSchema = discoverSourcesSchema.extend({
  examAnswerLanguage: studyLanguagesSchema.shape.examAnswerLanguage,
  background: z.string().trim().max(400).optional(),
  goal: z.string().trim().max(400).optional(),
  focusDirective: focusSchema.optional(),
  learningMode: modeSchema.optional(),
  referenceAnchors: z.array(referenceAnchorSchema).max(6).optional(),
  sources: z.array(initialSourceSchema).max(MAX_SOURCES_PER_BOOK + MAX_AUTO_SOURCES_PER_BOOK)
    .optional(),
  sourceDraft: z.object({
    id: z.string().regex(/^book_[a-f0-9]{32}$/),
    sourceIds: z.array(z.string().regex(/^src_[a-f0-9]{32}$/)).min(1).max(MAX_SOURCES_PER_BOOK),
  }).strict().optional(),
});

const generateOutlineSchema = bookCreationSchema.extend({
  diagnosticSummary: z.string().trim().max(1200).optional(),
  diagnostic: z
    .object({
      questions: z.array(
        z.object({
          id: z.string().min(1).max(32),
          question: z.string().min(1).max(400),
          options: z.array(z.string().min(1).max(200)).min(2).max(6),
          topicTag: z.string().min(1).max(60),
        }),
      ),
      answers: z.array(
        z.object({
          questionId: z.string().min(1).max(32),
          selectedIndex: z.number().int().min(0).max(5),
          selectedText: z.string().min(1).max(200),
        }),
      ),
      summary: z.string().max(1200),
      completedAt: z.string().min(1).max(64),
    })
    .optional(),
});

const createManualBookSchema = bookCreationSchema.extend({
  overview: z.string().trim().max(800).default(''),
  chapters: z
    .array(
      chapterInput.extend({ sourceRefs: refsSchema }),
    )
    .min(1)
    .max(MAX_CHAPTERS_PER_BOOK),
});

const deleteConfirmationSchema = z.object({
  confirmed: z.literal(true, { error: () => uiText('请刷新页面并确认删除范围。', 'Refresh the page and confirm what to delete.') }),
  version: z.string({ error: () => uiText('请刷新页面并重新确认删除范围。', 'Refresh the page and confirm the deletion again.') }).regex(/^[a-f0-9]{64}$/, { error: () => uiText('请重新确认删除范围。', 'Confirm the deletion again.') }),
});

const updateOutlineSchema = z.object({
  title: z.string().trim().min(1, { error: () => uiText('书名不能为空。', 'Enter a book title.') }).max(120).optional(),
  background: z.string().trim().max(400).optional(),
  goal: z.string().trim().max(400).optional(),
  overview: z.string().trim().max(800).optional(),
  baseOutline: z.string().min(1).optional(),
  deleteChapters: z.array(deleteConfirmationSchema.extend({
    id: z.string().trim().min(1).max(80),
  })).max(MAX_CHAPTERS_PER_BOOK).optional(),
  chapters: z
    .array(
      z.object({
        sourceRefs: refsSchema,
        id: z.string().trim().min(1).max(80).optional(),
        title: z.string().trim().min(1, { error: () => uiText('章节标题不能为空。', 'Each chapter needs a title.') }).max(120),
        summary: z.string().trim().max(400).default(''),
        keyConcepts: z.array(z.string().trim().max(60)).max(8).optional(),
      }),
    )
    .min(1, { error: () => uiText('至少保留一章。', 'Keep at least one chapter.') })
    .max(MAX_CHAPTERS_PER_BOOK, { error: () => uiText(`每本书最多 ${MAX_CHAPTERS_PER_BOOK} 章。`, `A book can have up to ${MAX_CHAPTERS_PER_BOOK} chapters.`) })
    .optional(),
});

const askFollowupSchema = z.object({
  concepts: conceptSelection.optional(),
  question: z.string().trim().min(1, { error: () => uiText('请输入追问内容', 'Enter a follow-up question.') }).max(2000),
  role: z.enum(['trunk', 'leaf']).optional(),
  branchStyle: z.enum(['child', 'divergent']).optional(),
  customTitle: z.string().trim().max(80).optional(),
  anchor: z
    .object({
      sourceTurnId: z.string().max(80).optional(),
      sourceVersion: z.number().int().positive().optional(),
      quote: z.string().trim().min(1).max(800),
      prefix: z.string().max(200).default(''),
      suffix: z.string().max(200).default(''),
      termClick: z.boolean().optional(),
    })
    .optional(),
});

const patchNodeSchema = z
  .object({
    title: z.string().trim().min(1, { error: () => uiText('标题不能为空', 'Enter a title.') }).max(80).optional(),
    mastery: z.enum(['digesting', 'mastered']).optional(),
    kind: z.enum(['trunk', 'leaf']).optional(),
    branchStyle: z.enum(['child', 'divergent']).optional(),
    parentId: z.string().trim().min(1).max(80).optional(),
  })
  .refine(
    (v) =>
      v.title !== undefined ||
      v.mastery !== undefined ||
      v.kind !== undefined ||
      v.branchStyle !== undefined ||
      v.parentId !== undefined,
    {
      error: () => uiText('请提供要更新的字段。', 'Choose at least one field to update.'),
    },
  );

const feynmanCheckSchema = z.object({
  explanation: z.string().trim().min(2, { error: () => uiText('请先用自己的话写几句理解', 'First explain the concept in your own words.') }).max(2000),
});

const addSourceSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('text'),
    title: z.string().trim().min(1, { error: () => uiText('请输入资料标题', 'Enter a source title.') }).max(100),
    content: z.string().trim().min(10, { error: () => uiText('资料内容太短，请至少输入 10 个字', 'Enter at least 10 characters of source text.') }).max(MAX_SOURCE_CHARS + 2000),
  }),
  z.object({
    kind: z.literal('file'),
    fileName: z.string().trim().min(1).max(200),
    title: z.string().trim().max(100).optional(),
    content: z.string().max(MAX_SOURCE_CHARS + 2000).optional(),
    base64Pdf: z.string().max(42_000_000).optional(),
  }),
  z.object({
    kind: z.literal('url'),
    url: z.string().trim().min(8, { error: () => uiText('请输入完整的网页链接', 'Enter the full web address.') }).max(500),
    title: z.string().trim().max(100).optional(),
  }),
  z.object({
    kind: z.literal('local-file'),
    filePath: z.string().trim().min(2, { error: () => uiText('请输入完整的本地文件路径', 'Enter the full path to the file.') }).max(600),
    title: z.string().trim().max(100).optional(),
  }),
]);

const extractStandaloneFileSchema = z.object({
  fileName: z.string().trim().min(1).max(200),
  base64Pdf: z.string().min(16).max(42_000_000),
});

const localFilePreviewSchema = z.object({
  path: z.string().trim().min(1, { error: () => uiText('请输入本地文件或文件夹路径', 'Enter a path to a file or folder.') }).max(600),
});

const diagnosticQuestionsSchema = z.object({
  explanationLanguage: languageSchema.optional(),
  title: z.string().trim().min(1, { error: () => uiText('请先输入学习主题', 'Enter your topic first.') }).max(120),
  background: z.string().trim().max(400).optional(),
  goal: z.string().trim().max(400).optional(),
  bookId: z.string().trim().max(80).optional(),
});

const adaptOutlineSchema = z.object({
  diagnosticAnswers: z
    .array(
      z.object({
        questionId: z.string().min(1).max(32),
        question: z.string().min(1).max(400),
        topicTag: z.string().min(1).max(60),
        selectedIndex: z.number().int().min(0).max(5),
        selectedText: z.string().min(1).max(200),
      }),
    )
    .max(6)
    .optional(),
  questions: z
    .array(
      z.object({
        id: z.string().min(1).max(32),
        question: z.string().min(1).max(400),
        options: z.array(z.string().min(1).max(200)).min(2).max(6),
        topicTag: z.string().min(1).max(60),
      }),
    )
    .max(6)
    .optional(),
  userNote: z.string().trim().max(800).optional(),
});

const quizAttemptSchema = z.object({
  turnId: z.string().min(1).max(80).optional(),
  version: z.number().int().positive().optional(),
  chapterId: z.string().trim().min(1).max(80),
  nodeId: z.string().trim().min(1).max(80),
  questionHash: z.string().trim().min(4).max(80),
  questionText: z.string().trim().min(1),
  options: z.array(z.string().trim().min(1)).min(2).max(8),
  selectedIndex: z.number().int(),
  correctIndex: z.number().int(),
  explanation: z.string().trim().optional(),
  concept: z.string().trim().max(800).optional(),
});

const rateReviewCardSchema = z.object({
  rating: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
});

const learningModeSchema = z.object({
  learningMode: modeSchema,
});

const languagePreferencesSchema = z.object({
  uiLanguage: z.union([languageSchema,z.literal('system')]).optional(),
  defaultExplanationLanguage: z.union([languageSchema,z.literal('interface')]).optional(),
}).strict().refine(prefs => Object.keys(prefs).length > 0);

const updateProviderSchema = z.object({
  providerMode: z.enum(['chatgpt', 'api-key']).optional(),
  chatgptModel: z.string().trim().max(160).optional(),
  apiKeyModel: z.string().trim().max(160).optional(),
  theme: z.string().trim().max(40).optional(),
});

const updateProxySchema = z.object({
  proxyMode: z.enum(['system', 'custom', 'direct']),
  proxyUrl: z.string().trim().max(300).optional(),
});

const saveApiKeySchema = z.object({
  localOllama: z.boolean().optional(),
  baseUrl: z.string().trim().min(1, { error: () => uiText('请输入 API 地址', 'Enter the API base URL.') }).max(300),
  model: z.string().trim().min(1, { error: () => uiText('请输入模型名称', 'Enter a model name.') }).max(160),
  apiKey: z.string().trim().max(500).optional(),
});

const testApiKeySchema = z.object({
  localOllama: z.boolean().optional(),
  baseUrl: z.string().trim().max(300).optional(),
  model: z.string().trim().max(160).optional(),
  apiKey: z.string().trim().max(500).optional(),
});

const signInSchema = z.object({
  newProfile: z.boolean().optional(),
  profileId: z.string().trim().max(100).optional(),
  reconsent: z.boolean().optional(),
  label: z.string().trim().max(100).optional(),
});

function writeSse(res: Response, event: StreamSseEvent): void {
  if (res.writableEnded) return;
  res.write(`data: ${JSON.stringify(event)}\n\n`);
}

function sendHttpError(res: Response, error: unknown): void {
  if (error instanceof SourceDraftError) {
    res.status(error.code === 'draft_expired' ? 410 : 409).json({
      error: { code: error.code, message: error.message, retryable: false },
    });
    return;
  }
  if (error instanceof z.ZodError) {
    res.status(400).json({
      error: {
        code: 'validation_error',
        message: error.issues[0]?.message ?? uiText('请求参数无效。', 'Check your input and try again.'),
        retryable: false,
      },
    });
    return;
  }
  if (error instanceof ProviderRequestError) {
    res.status(error.status ?? 502).json({
      error: {
        code: error.code,
        message: error.message,
        retryable: error.retryable,
      },
    });
    return;
  }
  if (error instanceof Error) {
    const status = error instanceof MissingItemError ? 404 : 400;
    res.status(status).json({
      error: {
        code: status === 404 ? 'not_found' : 'bad_request',
        message: error.message,
        retryable: false,
      },
    });
    return;
  }
  res.status(500).json({
    error: {
      code: 'internal_error',
      message: uiText('服务器内部错误，请重试。', 'Something went wrong on the local server. Try again.'),
      retryable: true,
    },
  });
}

function formatStreamError(error: unknown): { code: string; message: string; retryable: boolean } {
  if (error instanceof ProviderRequestError) {
    return { code: error.code, message: error.message, retryable: error.retryable };
  }
  if (error instanceof Error && error.name === 'TimeoutError') {
    return { code: 'timeout', message: uiText('等待模型响应超时，请重试当前小节。', 'The model timed out. Retry this section.'), retryable: true };
  }
  if (error instanceof Error) {
    return { code: 'stream_error', message: error.message, retryable: true };
  }
  return { code: 'stream_error', message: uiText('生成过程出现未知错误，请重试。', 'Generation failed. Try again.'), retryable: true };
}

function hasUsableReviewDraft(text: string, questionsOnly: boolean, reviewFailed: boolean) {
  const parts = reviewParts(text);
  if (questionsOnly) return reviewFailed && parts.some(part => part.kind === 'question' && part.text.trim());
  return parts.some((part, i) => part.kind === 'reasoning' && part.text.trim() && parts[i - 1]?.kind === 'question');
}

export function createApp(options: CreateAppOptions): Express {
  const { bookStore, settingsStore, aiProvider, proxyManager } = options;
  if (settingsStore?.secretDir) protectCredentialDirectory(settingsStore.secretDir);
  const app = express();
  app.disable('x-powered-by');

  function previousAnswer(node?: KnowledgeNode, before?: { turnId: string } | { childCreatedAt: string }, anchor?: KnowledgeNode['anchor']) {
    if (!node) return {};
    const turns = node.turns ?? [];
    const stop = before && turns.findIndex(turn => 'turnId' in before
      ? turn.id === before.turnId : turn.createdAt > before.childCreatedAt);
    let end = stop === undefined || stop < 0 ? turns.length : stop;
    if (anchor?.sourceTurnId !== undefined) {
      const i = anchor.sourceTurnId ? turns.findIndex(t=>t.id===anchor.sourceTurnId) : -1;
      if ((i<0 && anchor.sourceTurnId) || i>=end) throw new MissingItemError('划词的原回答已变化，请重新选择。','Select the passage again in the original reply.');
      end=i+1;
    }
    const answer = end > 0 ? turns[end - 1]! : node;
    if (anchor?.sourceVersion && anchor.sourceVersion!==(answer.version ?? 1))
      throw new MissingItemError('划词的原回答版本已变化，请切回原版或重新选择。','Return to the original reply version or select the passage again.');
    return { previous: answer.citations, priorFocus: answer.reviewFocus, beforeTurnId: turns[end]?.id };
  }

  async function prepareGroundedSourcesForBook(
    book: Book,
    queryText: string,
    chapter?: Chapter,
    usage: { maxChars?: number; lesson?: boolean; question?: string; rewrite?: SearchRewrite; topic?: string; part?: ChapterOutlinePart; selectedText?: string; previous?: NodeCitation[]; priorFocus?: KnowledgeNode['reviewFocus'] } = {},
  ): Promise<{ book: Book; grounded: GroundedSourceContext }> {
    let activeBook = book;
    if (book.sources?.some(s => s.kind === 'local-file' && s.origin)) {
      const refreshed = await bookStore.refreshStaleLocalSources(book.id).catch(() => ({ book, refreshedIds: [] }));
      // Only the documents can change during refresh. Keep this generation's settings.
      activeBook = { ...book, sources: refreshed.book.sources };
    }
    const budget = usage.maxChars ?? chapterSourceBudget(activeBook);
    if (activeBook.learningMode === 'review' && chapter && usage.part?.exercise &&
        !requestsQuestionsOnly(activeBook,chapter)) {
      return { book:activeBook, grounded:bookStore.exerciseSources(activeBook,chapter,usage.part.exercise,budget) };
    }
    const grounded = await bookStore.groundSources(
      activeBook,
      queryText,
      budget,
      chapter?.sourceRefs,
      chapter?.summary,
      usage.lesson || usage.question !== undefined ? chapter?.outline?.review : undefined,
      usage.question,
      chapter,
      usage.lesson && chapter && needsReviewLookup(chapter) ? undefined : usage.rewrite,
      usage.topic, usage.selectedText, usage.previous, usage.priorFocus,
    );
    return { book: activeBook, grounded };
  }

  const activeStreams = new Map<string, { token: string; controller: AbortController }>();

  const streamKey = (bookId: string, chapterId: string, nodeId: string) => `${bookId}:${chapterId}:${nodeId}`;

  const abortStream = (key: string) => {
    const existing = activeStreams.get(key);
    if (existing) {
      existing.controller.abort();
      activeStreams.delete(key);
    }
  };

  const abortBookStreams = (bookId: string) => {
    const prefix = `${bookId}:`;
    for (const [key, entry] of activeStreams.entries()) {
      if (key.startsWith(prefix)) {
        entry.controller.abort();
        activeStreams.delete(key);
      }
    }
  };

  // Guard all /api endpoints against DNS rebinding and cross-origin access
  const allowlist = buildLoopbackAllowlist(options.port, options.extraAllowedPorts);
  app.use(localResponseHeaders);
  app.use('/api', (_req, _res, next) => withUiLanguage(resolvedInterface(settingsStore?.languages ?? {}), next));
  app.use('/api', createLocalApiGuard(allowlist));
  mountUpdates(app);
  mountComponentInstall(app, aiProvider, sendHttpError);
  mountBookBackup(app, bookStore, sendHttpError);
  mountSourceUploads(app, bookStore, sendHttpError);
  app.use('/api', express.json({ limit: '16mb' }));
  app.use('/api/auth/chatgpt', (_req, res, next) => {
    if (aiProvider.loginAvailable === false) return sendHttpError(res, loginUnavailable());
    next();
  });
  mountCompanion(app, options);
  mountSourceSearch(app, options, sendHttpError);
  mountQuality(app, options, sendHttpError);

  // --- Health ---
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, app: 'study-book', protocol: LOCAL_PROTOCOL, instanceId: options.instanceId });
  });

  // --- Settings & Auth ---
  const preferences = () => settingsStore?.languages ?? {};
  const forNewBook = (input: StudyLanguages) => generationLanguages({
    ...input, explanationLanguage: input.explanationLanguage ?? newBookLanguage(preferences()),
  });

  app.get('/api/settings/language', (_req, res) => { res.json(preferences()); });
  app.patch('/api/settings/language', async (req, res) => {
    try {
      await settingsStore.updateSettings(languagePreferencesSchema.parse(req.body));
      res.json(preferences());
    } catch (error) { sendHttpError(res, error); }
  });

  app.get('/api/settings', async (_req, res) => {
    try {
      res.json(await aiProvider.getPublicSettings());
    } catch (error) {
      sendHttpError(res, error);
    }
  });

  app.put('/api/settings/provider', async (req, res) => {
    try {
      const body = updateProviderSchema.parse(req.body ?? {});
      if (aiProvider.loginAvailable === false && (body.providerMode === 'chatgpt' || body.chatgptModel !== undefined)) {
        throw loginUnavailable();
      }
      await settingsStore.updateSettings(body);
      res.json(await aiProvider.getPublicSettings());
    } catch (error) {
      sendHttpError(res, error);
    }
  });

  app.put('/api/settings/proxy', async (req, res) => {
    try {
      const body = updateProxySchema.parse(req.body ?? {});
      await settingsStore.updateSettings({
        proxyMode: body.proxyMode,
        ...(body.proxyUrl !== undefined ? { proxyUrl: body.proxyUrl } : {}),
      });
      if (proxyManager) {
        const proxy = await settingsStore.resolveProxy();
        await proxyManager.configure(proxy.proxyMode, proxy.proxyUrl, { forceRefresh: true, warning: proxy.warning });
      }
      res.json(await aiProvider.getPublicSettings());
    } catch (error) {
      sendHttpError(res, error);
    }
  });

  app.put('/api/settings/apikey', async (req, res) => {
    try {
      const body = saveApiKeySchema.parse(req.body ?? {});
      const apiKey = await settingsStore.saveApiKeyConfig(body);
      res.json({ apiKey, settings: await aiProvider.getPublicSettings() });
    } catch (error) {
      sendHttpError(res, error);
    }
  });

  app.delete('/api/settings/apikey', async (_req, res) => {
    try {
      const apiKey = await settingsStore.deleteApiKey();
      res.json({ apiKey, settings: await aiProvider.getPublicSettings() });
    } catch (error) {
      sendHttpError(res, error);
    }
  });

  app.post('/api/settings/apikey/test', async (req, res) => {
    try {
      const body = testApiKeySchema.parse(req.body ?? {});
      const result = await aiProvider.testApiKeyConnection(body);
      res.json(result);
    } catch (error) {
      sendHttpError(res, error);
    }
  });

  app.post('/api/settings/apikey/models', async (req, res) => {
    try {
      const body = testApiKeySchema.parse(req.body ?? {});
      const models = await aiProvider.listApiKeyModels(body);
      res.json({ models });
    } catch (error) {
      sendHttpError(res, error);
    }
  });

  app.get('/api/settings/apikey/models', async (_req, res) => {
    try {
      const models = await aiProvider.listApiKeyModels();
      res.json({ models });
    } catch (error) {
      sendHttpError(res, error);
    }
  });

  app.post('/api/auth/chatgpt/signin', async (req, res) => {
    try {
      const body = signInSchema.parse(req.body ?? {});
      const result = await aiProvider.signInChatGPT(body);
      res.json({
        ...(result.authUrl ? { authUrl: result.authUrl } : {}),
        session: result.session,
        settings: await aiProvider.getPublicSettings(),
      });
    } catch (error) {
      sendHttpError(res, error);
    }
  });

  app.post('/api/auth/chatgpt/cancel', (_req, res) => {
    aiProvider.cancelChatGPTSignIn();
    res.json({ ok: true });
  });

  app.post('/api/auth/chatgpt/disconnect', async (_req, res) => {
    try {
      const session = await aiProvider.disconnectChatGPT();
      res.json({ session, settings: await aiProvider.getPublicSettings() });
    } catch (error) {
      sendHttpError(res, error);
    }
  });

  app.post('/api/auth/chatgpt/profile', async (req, res) => {
    try {
      const { profileId } = z.object({ profileId: z.string().trim().min(1) }).parse(req.body ?? {});
      const session = await aiProvider.selectChatGPTProfile(profileId);
      res.json({ session, settings: await aiProvider.getPublicSettings() });
    } catch (error) {
      sendHttpError(res, error);
    }
  });

  app.get('/api/auth/chatgpt/models', async (_req, res) => {
    const controller = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.on('close', onClose);
    try {
      const models = await aiProvider.listChatGPTModels(controller.signal);
      res.json({ models });
    } catch (error) {
      sendHttpError(res, error);
    } finally {
      res.off('close', onClose);
    }
  });

  // --- Books & Outlines ---
  app.get('/api/books', async (_req, res) => {
    try {
      res.json({ books: await bookStore.listBooks() });
    } catch (error) {
      sendHttpError(res, error);
    }
  });

  app.post('/api/books/example', async (_req, res) => {
    try {
      const book = await bookStore.openExample('requested', resolvedInterface(preferences()));
      if (!book) throw new Error();
      res.json({ book });
    } catch {
      res.status(503).json({error: {code: 'example_unavailable', message: uiText('示例书未能打开。请检查下载的 examples/bounds 文件和书库写入权限。', 'Could not open the sample. Check that examples/bounds is complete and the library is writable.')}});
    }
  });

  app.get('/api/books/:bookId', async (req, res) => {
    try {
      const book = await bookStore.getBook(req.params.bookId, 'summary');
      if (!book) {
        res.status(404).json({ error: { code: 'not_found', message: uiText('找不到对应的书本。', 'Book not found.'), retryable: false } });
        return;
      }
      res.set('Cache-Control', 'no-store').json({ book });
    } catch (error) {
      sendHttpError(res, error);
    }
  });

  app.post('/api/books', async (req, res) => {
    try {
      const body = createManualBookSchema.parse(req.body ?? {});
      const book = await bookStore.createBook({ ...body, ...forNewBook(body) });
      res.status(201).json({ book: bookForReader(book) });
    } catch (error) {
      sendHttpError(res, error);
    }
  });

  app.post('/api/books/diagnostic-questions', async (req, res) => {
    const controller = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.on('close', onClose);
    try {
      const body = diagnosticQuestionsSchema.parse(req.body ?? {});
      const existingBook = body.bookId ? await bookStore.getBook(body.bookId, 'summary') : undefined;
      const languages = existingBook ? generationLanguages(existingBook) : forNewBook(body);
      const prompt = buildDiagnosticQuestionsPrompt({
        ...languages,
        title: body.title,
        background: body.background ?? existingBook?.background,
        goal: body.goal ?? existingBook?.goal,
        chapters: existingBook?.chapters.map((c) => ({ title: c.title, summary: c.summary })),
      });
      const result = await aiProvider.streamText({
        instructions: prompt.instructions,
        messages: prompt.messages,
        signal: controller.signal,
      });
      const questions = parseDiagnosticQuestionsResponse(result.text, languages);
      res.json({ questions, modelUsed: result.modelUsed, providerUsed: result.providerUsed });
    } catch (error) {
      sendHttpError(res, error);
    } finally {
      res.off('close', onClose);
    }
  });

  app.post('/api/books/discover-sources', async (req, res) => {
    const controller = new AbortController();
    const onClose = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', onClose);
    try {
      const body = discoverSourcesSchema.parse(req.body ?? {});
      await options.proxyManager?.refresh().catch(() => undefined);
      const discover = options.discoverSourcesImpl ?? discoverAuthoritativeSources;
      const result = await discover({ ...body, ...forNewBook(body), aiProvider, signal: controller.signal,
        supplementalSearch: await selectedSearch(settingsStore, aiProvider, options.searchFetchImpl) });
      if (!controller.signal.aborted) res.json(result);
    } catch (error) {
      if (!controller.signal.aborted) sendHttpError(res, error);
    } finally {
      res.off('close', onClose);
    }
  });

  function planningIndex(input: ReviewRequest, bookId?: string): PlanningIndex {
    const inventory:PlanningIndex=reviewInventory(input);
    if (bookId) inventory.preview=(n,budget)=>{
      const id=input.sources?.[n-1]?.id;
      return id ? bookStore.reviewPreview(bookId,id,budget) : '';
    };
    if (bookId) inventory.checkPage=(n,page,phrase)=>{
      const source=input.sources?.[n-1];
      if (!source?.id || source.content!==undefined) return undefined;
      return bookStore.hasReviewPassage(bookId,{id:source.id},page,phrase);
    };
    return inventory;
  }

  function revisionIndex(book:Book,direction?:string) {
    return book.learningMode==='review' ? planningIndex({
      ...book, focusDirective:[book.focusDirective,direction].filter(Boolean).join('\n'),
    },book.id) : undefined;
  }

  function bindProposal<T extends {title?:string;sourceRefs?:string[];methods?:unknown[]}>(
    book:Book, index:PlanningIndex|undefined, item:T, old?:Chapter,
  ) {
    const {methods,sourceRefs,...fields}=item;
    const review=compileRevision(book,index,item,old);
    const references=resolveSourceRefsToIds(sourceRefs,book.sources,true)?.filter(id=>
      !index || index.entries.some(e=>e.permitted && book.sources?.[e.n-1]?.id===id));
    const ids=review ? [...new Set([...(references??[]),...reviewRefs(review)])] : references;
    return {...fields,...(ids ? {sourceRefs:ids}:{}),...(review ? {review}:{})};
  }

  app.post('/api/books/generate-outline', async (req, res) => {
    const controller = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.on('close', onClose);
    try {
      const body = generateOutlineSchema.parse(req.body ?? {});
      const staged = body.sourceDraft ? await bookStore.readDraft(body.sourceDraft, body.learningMode==='review') : [];
      const inputs = [...staged, ...(body.sources ?? [])];
      assertSourceCapacity(inputs);
      const languages = forNewBook(body);
      const request = { ...body, ...languages, sources: inputs };
      const inventory = body.learningMode === 'review' ? planningIndex(request, body.sourceDraft?.id) : undefined;
      const generateStandard = async () => {
        const prompt = buildOutlinePrompt({
          ...request,
          diagnosticSummary: body.diagnosticSummary ?? body.diagnostic?.summary,
        });
        const result = await aiProvider.streamText({ ...prompt, signal: controller.signal });
        return { result, parsed: parseOutlineResponse(result.text, undefined, languages) };
      };
      const { result, parsed } = inventory
        ? await generateReviewOutline(request, inventory,
            forGeneration(aiProvider, bookStore.reviewEngine, body.sourceDraft?.id ?? ''), controller.signal)
        : await generateStandard();
      if (controller.signal.aborted) return;
      const book = await bookStore.createBook({
        ...languages,
        title: body.title,
        background: body.background,
        goal: body.goal,
        overview: parsed.overview,
        referenceAnchors: body.referenceAnchors ?? parsed.referenceAnchors,
        learningMode: body.learningMode ?? 'deep',
        focusDirective: body.focusDirective,
        diagnostic: body.diagnostic,
        sourceDraft: body.sourceDraft,
        sources: body.sources?.map((s) => ({ ...s, content: cleanExtractedText(s.content) })),
        chapters: parsed.chapters,
      });
      res.status(201).json({ book: bookForReader(book), modelUsed: result.modelUsed, providerUsed: result.providerUsed });
    } catch (error) {
      sendHttpError(res, error);
    } finally {
      res.off('close', onClose);
    }
  });

  app.put('/api/books/:bookId/languages', async (req, res) => {
    try {
      const preferences = studyLanguagesSchema.parse(req.body);
      const book = await bookStore.setBookLanguages(req.params.bookId, preferences);
      res.json({ ...preferences, updatedAt: book.updatedAt });
    } catch (error) { sendHttpError(res, error); }
  });

  app.patch('/api/books/:bookId/focus-directive', async (req, res) => {
    try {
      const { focusDirective } = z.object({ focusDirective: focusSchema }).parse(req.body);
      res.json({ book: await bookStore.setBookFocusDirective(req.params.bookId, focusDirective) });
    } catch (error) { sendHttpError(res, error); }
  });

  app.post('/api/books/:bookId/chapters', async (req, res) => {
    const controller = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.on('close', onClose);
    try {
      const { direction } = addChapterDirectionSchema.parse(req.body ?? {});
      const existing = await bookStore.getBookForPlanning(req.params.bookId);
      if (!existing) {
        res.status(404).json({ error: { code: 'not_found', message: uiText('找不到对应的书本。', 'Book not found.'), retryable: false } });
        return;
      }
      if (existing.chapters.length >= MAX_CHAPTERS_PER_BOOK) {
        res.status(400).json({
          error: { code: 'chapter_limit_reached', message: uiText(`单本书最多支持 ${MAX_CHAPTERS_PER_BOOK} 个章节。`, `A book can have up to ${MAX_CHAPTERS_PER_BOOK} chapters.`), retryable: false },
        });
        return;
      }
      const index=revisionIndex(existing,direction);
      const prompt = buildNextChapterPrompt(existing, direction,index);
      const result = await aiProvider.streamText({
        instructions: prompt.instructions,
        messages: prompt.messages,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      const parsed = parseNextChapterResponse(result.text, existing);
      const appended = await bookStore.appendChapter(existing.id, bindProposal(existing,index,parsed),
        index ? adaptationSnapshot(existing) : undefined);
      res.status(201).json({ ...appended, modelUsed: result.modelUsed, providerUsed: result.providerUsed });
    } catch (error) {
      if (!controller.signal.aborted) sendHttpError(res, error);
    } finally {
      res.off('close', onClose);
    }
  });

  app.patch('/api/books/:bookId/learning-mode', async (req, res) => {
    try {
      const { learningMode } = learningModeSchema.parse(req.body ?? {});
      const book = await bookStore.setBookLearningMode(req.params.bookId, learningMode);
      res.json({ book });
    } catch (error) {
      sendHttpError(res, error);
    }
  });

  app.post('/api/books/:bookId/outline/adapt', async (req, res) => {
    const controller = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.on('close', onClose);
    try {
      const body = adaptOutlineSchema.parse(req.body ?? {});
      const existing = await bookStore.getBookForPlanning(req.params.bookId);
      if (!existing) {
        res.status(404).json({ error: { code: 'not_found', message: uiText('找不到对应的书本。', 'Book not found.'), retryable: false } });
        return;
      }
      const index=revisionIndex(existing,body.userNote);
      const prompt = buildAdaptOutlinePrompt({
        book: existing,
        diagnosticAnswers: body.diagnosticAnswers,
        userNote: body.userNote,
      },index);
      const result = await aiProvider.streamText({
        instructions: prompt.instructions,
        messages: prompt.messages,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      const rawOps = parseAdaptOutlineResponse(result.text, existing);
      // Resolve positional S# indices against the exact source list shown to the model before saving,
      // preventing concurrent source deletion from silently shifting bindings onto another source.
      const ops = {
        ...rawOps,
        updates: rawOps.updates.map(upd=>bindProposal(existing,index,upd,existing.chapters.find(c=>c.id===upd.id))),
        inserts: rawOps.inserts.map(ins=>bindProposal(existing,index,ins)),
      };
      const diagnostic = body.diagnosticAnswers?.length && body.questions?.length
        ? {
            questions: body.questions,
            answers: body.diagnosticAnswers.map(({questionId, selectedIndex, selectedText}) => ({
              questionId, selectedIndex, selectedText,
            })),
            summary: ops.summary,
            completedAt: new Date().toISOString(),
          }
        : undefined;
      const updatedBook = await bookStore.adaptOutlineNonDestructive(existing.id, ops, {
        basePlan: adaptationSnapshot(existing), diagnostic,
      });
      res.json({ book: updatedBook, summary: ops.summary, ops });
    } catch (error) {
      sendHttpError(res, error);
    } finally {
      res.off('close', onClose);
    }
  });

  app.patch('/api/books/:bookId/outline', async (req, res) => {
    try {
      const body = updateOutlineSchema.parse(req.body ?? {});
      const book = await bookStore.updateOutline(req.params.bookId, body);
      for (const chapter of body.deleteChapters ?? []) {
        const prefix = streamKey(book.id, chapter.id, '');
        for (const key of activeStreams.keys()) {
          if (key.startsWith(prefix)) abortStream(key);
        }
      }
      res.json({ book });
    } catch (error) {
      sendHttpError(res, error);
    }
  });

  app.delete('/api/books/:bookId', async (req, res) => {
    try {
      abortBookStreams(req.params.bookId);
      const deleted = await bookStore.deleteBook(req.params.bookId);
      if (!deleted) {
        res.status(404).json({ error: { code: 'not_found', message: uiText('找不到对应的书本。', 'Book not found.'), retryable: false } });
        return;
      }
      res.json({ ok: true });
    } catch (error) {
      sendHttpError(res, error);
    }
  });

  app.get('/api/books/:bookId/export.md', async (req, res) => {
    try {
      const book = await bookStore.getBook(req.params.bookId, 'summary');
      if (!book) {
        res.status(404).json({ error: { code: 'not_found', message: uiText('找不到对应的书本。', 'Book not found.'), retryable: false } });
        return;
      }
      const markdown = exportBookMarkdown(book);
      const safeName = encodeURIComponent(`${book.title}.md`);
      res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="book.md"; filename*=UTF-8''${safeName}`);
      res.send(markdown);
    } catch (error) {
      sendHttpError(res, error);
    }
  });

  app.get('/api/search', async (req, res) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      const bookId = typeof req.query.bookId === 'string' && req.query.bookId.trim() ? req.query.bookId.trim() : undefined;
      const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 20;
      const hits = q ? await bookStore.searchNodes(q, { ...(bookId ? { bookId } : {}), limit: Number.isFinite(limit) ? limit : 20 }) : [];
      res.json({ hits });
    } catch (error) {
      sendHttpError(res, error);
    }
  });

  // --- Quiz Attempts, FSRS Spaced Review & Cross-Book Learner Profile ---
  app.post('/api/books/:bookId/quiz-attempts', async (req, res) => {
    try {
      const body = quizAttemptSchema.parse(req.body ?? {});
      const attempt = await bookStore.saveQuizAttempt({
        bookId: req.params.bookId,
        ...body,
      });
      res.status(201).json({ attempt });
    } catch (error) {
      sendHttpError(res, error);
    }
  });

  app.get('/api/books/:bookId/quiz-answers', async (req, res) => {
    try {
      res.json({ answers: await bookStore.latestQuizAnswers(req.params.bookId) });
    } catch (error) {
      sendHttpError(res, error);
    }
  });

  app.get('/api/books/:bookId/quiz-attempts', async (req, res) => {
    try {
      const nodeId = typeof req.query.nodeId === 'string' && req.query.nodeId.trim() ? req.query.nodeId.trim() : undefined;
      const attempts = await bookStore.listQuizAttempts(req.params.bookId, nodeId);
      res.json({ attempts });
    } catch (error) {
      sendHttpError(res, error);
    }
  });

  app.get('/api/review/due', async (req, res) => {
    try {
      const reviews = await bookStore.readyForReview();
      const bookId = typeof req.query.bookId === 'string' && req.query.bookId.trim() ? req.query.bookId.trim() : undefined;
      const capRaw = typeof req.query.cap === 'string' ? Number(req.query.cap) : undefined;
      const options = {
        ...(bookId ? { bookId } : {}),
        ...(capRaw && Number.isFinite(capRaw) ? { dailyCap: capRaw } : {}),
      };
      res.json(req.query.countsOnly === '1' ? reviews.getDueCounts(options) : reviews.getDueSummary(options));
    } catch (error) {
      sendHttpError(res, error);
    }
  });

  app.post('/api/review/:cardId/rate', async (req, res) => {
    try {
      const { rating } = rateReviewCardSchema.parse(req.body ?? {});
      const result = (await bookStore.readyForReview()).rateCard(req.params.cardId, rating);
      res.json(result);
    } catch (error) {
      sendHttpError(res, error);
    }
  });

  app.get('/api/review/export-anki.tsv', async (req, res) => {
    try {
      const bookId = typeof req.query.bookId === 'string' && req.query.bookId.trim() ? req.query.bookId.trim() : undefined;
      const tsv = (await bookStore.readyForReview()).exportAnkiTsv(bookId);
      res.setHeader('Content-Type', 'text/tab-separated-values; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="study-book-anki.tsv"');
      res.send(tsv);
    } catch (error) {
      sendHttpError(res, error);
    }
  });

  app.get('/api/books/:bookId/concepts', async (req, res) => {
    try {
      res.setHeader('Cache-Control','no-store');
      res.json(await conceptPreview(aiProvider, await bookStore.readyForReview(), req.params.bookId));
    } catch (error) {
      sendHttpError(res, error);
    }
  });

  app.get('/api/profile/learner', async (req, res) => {
    try {
      const bookId = typeof req.query.bookId === 'string' ? req.query.bookId.trim() : undefined;
      const profile = (await bookStore.readyForReview()).getCrossBookProfile(bookId);
      res.json(profile);
    } catch (error) {
      sendHttpError(res, error);
    }
  });

  function collectUnmasteredQuestionSignals(book: Book, chapter: Chapter, trunks: KnowledgeNode[]): string[] {
    const signals: string[] = [];
    const seen = new Set<string>();
    const visitLeaves = (parentId: string) => {
      const parent = chapter.nodes[parentId];
      if (!parent) return;
      for (const cid of parent.childrenIds) {
        const child = chapter.nodes[cid];
        if (!child || child.branchStyle === 'divergent' || getNodeRole(child) !== 'leaf') continue;
        if (child.mastery !== 'mastered') {
          const label = (child.question?.trim() || child.title.trim()).slice(0, 80);
          if (label && !seen.has(label)) {
            seen.add(label);
            signals.push(label);
          }
        }
        visitLeaves(child.id);
      }
    };
    for (const trunk of trunks) {
      if ((book.learningMode ?? 'deep') === 'deep' && !isCompleteSection(trunk)) continue;
      if (!buildAncestorTrail(chapter, trunk.id).some(node => node.branchStyle === 'divergent')) visitLeaves(trunk.id);
    }
    return signals.slice(-5);
  }

  function priorPartContext(book: Book, chapter: Chapter, outline: ChapterOutline, partIndex: number) {
    const priorPartNodes = outline.parts.slice(0, partIndex)
      .map(p => p.nodeId ? chapter.nodes[p.nodeId] : undefined)
      .filter((node): node is KnowledgeNode => Boolean(node?.content));
    return { priorPartNodes, questionSignals: collectUnmasteredQuestionSignals(book, chapter, priorPartNodes) };
  }

  function plannedPartQuery(book: Book, chapter: Chapter, part: ChapterOutlinePart) {
    return book.learningMode === 'review' ? partQuery(chapter, part) : `${chapter.title} ${part.title} ${part.goal}`;
  }

  function getRemainingSyllabusParts(book: Book, chapter: Chapter): Array<{ index: number; title: string; goal: string }> {
    if (!chapter.outline?.parts) return [];
    const deep = (book.learningMode ?? 'deep') === 'deep';
    return chapter.outline.parts
      .filter(p => {
        const node = p.nodeId ? chapter.nodes[p.nodeId] : undefined;
        return deep ? !isCompleteSection(node) : node?.status !== 'ready';
      })
      .map((p) => ({ index: p.index, title: p.title, goal: p.goal }));
  }

  function hasLaterParts(chapter: Chapter): boolean {
    return Boolean(chapter.outline?.parts.slice(1).some(p => p.nodeId && Object.hasOwn(chapter.nodes, p.nodeId)));
  }

  type GenerationPrompt = {
    instructions: string;
    messages: { role: 'user' | 'assistant' | 'developer'; content: string }[];
    availableCitations: NodeCitation[];
    reviewFocus?: KnowledgeNode['reviewFocus'];
    evidence: string;
    review?: ReviewLesson;
    problemNumbers?: number[];
    planOutline?: boolean;
    replaceOutline?: boolean;
    retrofitPrefixNodes?: Array<{ id: string; title: string }>;
  };

  async function chapterPrompt(book: Book, chapter: Chapter, keep: boolean, supplement?: GroundedSourceContext, rewrite?: SearchRewrite): Promise<GenerationPrompt> {
    const first = keep && book.learningMode !== 'fast' ? chapter.outline?.parts[0] : undefined;
    const { book: active, grounded } = supplement ? {book,grounded:supplement} : await prepareGroundedSourcesForBook(
      book,
      first ? plannedPartQuery(book, chapter, first) : partQuery(chapter),
      chapter,
      { lesson: keep, rewrite, part:first, topic: keep ? chapter.outline?.parts[0]?.title : chapter.title },
    );
    const learnerProfile = bookStore.reviewEngine.getBookProfile(book.id);
    const prompt =
      keep && chapter.outline?.parts.length
        ? buildChapterPartPrompt({
            book: active,
            chapter,
            outline: chapter.outline,
            partIndex: 0,
            priorPartNodes: [],
            groundedSources: grounded,
            learnerProfile,
          })
        : buildChapterLecturePrompt(active, chapter, { groundedSources: grounded, learnerProfile });
    return { ...prompt, reviewFocus:grounded.reviewFocus, problemNumbers: grounded.problemNumbers, planOutline: active.learningMode !== 'fast' && !keep, replaceOutline: !keep };
  }

  async function runNodeStream<T extends { node: KnowledgeNode; chapter: Chapter; alreadyReady?: boolean; turnId?: string; resume?: boolean; regenerate?: boolean }>(
    res: Response,
    bookId: string,
    chapterId: string,
    prepare: (chapter: Chapter, book: Book) => T,
    buildPrompt: (book: Book, job: T, rewrite: SearchRewrite) => Promise<GenerationPrompt>,
    concepts?: z.infer<typeof conceptSelection>,
  ): Promise<void> {
    const token = randomUUID();
    const { book: stored, result } = await bookStore.prepareGeneration(bookId, chapterId, (chapter, book) => {
      const job = prepare(chapter,book);
      if (job.alreadyReady) return { job, languages: generationLanguages(book) };

      // 有原稿时只占用生成编号，预览只通过流发送。首次生成才向正文写检查点。
      const { node, turnId } = job;
      if (job.resume) {
        const source = getAnswer(node, turnId);
        if (source.status !== 'error' || !source.content.trim() || node.generationToken) {
          throw new ProviderRequestError('invalid_resume', uiText('只有已中断且保留了正文的回答才能接着写。', 'Only interrupted answers with a saved draft can be continued.'), false, 409);
        }
      }
      const exercise = chapter.outline?.parts.find(part => part.nodeId === node.id)?.exercise;
      if (node.generationToken && (turnId || node.turns?.length || exercise)) {
        throw new ProviderRequestError('generation_busy', uiText('本节点正在回答，请稍候。', 'This answer is still in progress.'), false, 409);
      }
      const answer = getAnswer(node, turnId);
      // Failed requests keep the language of the draft. Regenerating a completed
      // answer uses the book's current preferences and archives the previous ones.
      const retryDraft = !job.regenerate && answer.status === 'error' &&
        (answer.generationLanguages || answer.content.trim());
      const languages = generationLanguages(job.resume || retryDraft ? answer.generationLanguages ?? {} : book);
      if (!answer.content.trim()) answer.generationLanguages = languages;
      node.generationToken = token;
      if (turnId) {
        const turn = getAnswer(node, turnId);
        if (!turn.content.trim()) {
          turn.status = 'streaming';
          delete turn.errorMessage;
        }
        return {job, languages};
      }
      if (!node.content.trim()) {
        node.status = 'streaming';
        delete node.errorMessage;
        if (node.parentId === null) {
          chapter.status = 'generating';
          delete chapter.errorMessage;
        }
        chapter.updatedAt = node.updatedAt = new Date().toISOString();
      } else if (node.status === 'streaming') {
        // 新请求接手了尚未结束的首次生成，保住已写入的片段。
        node.status = 'error';
        node.errorMessage = uiText('上次生成未完成，已保留生成的片段。', 'Generation stopped. Your draft is saved.');
        if (node.parentId === null) {
          chapter.status = 'error';
          chapter.errorMessage = node.errorMessage;
        }
      }
      return {job, languages};
    });
    const {job, languages} = result;
    const { node: initialNode, chapter: savedChapter } = job;
    if (job.alreadyReady) {
      res.json({ chapter: savedChapter, node: initialNode });
      return;
    }

    const book = { ...stored, explanationLanguage: languages.explanationLanguage, examAnswerLanguage: languages.examAnswerLanguage };
    const nodeId = initialNode.id;
    const turnId = job.turnId;
    const isRootLecture = !turnId && initialNode.parentId === null;
    const defaultTitle = isRootLecture
      ? savedChapter.outline?.parts[0]?.title ?? savedChapter.title
      : initialNode.title;
    const canRetitle = (node: KnowledgeNode) => node.title === initialNode.title && node.title === defaultTitle;
    const original = getAnswer(initialNode, turnId);
    const rewriting = original.status !== 'streaming';
    const canChangeFormat = isRootLecture && !job.resume && !hasLaterParts(savedChapter);
    const replacement = canChangeFormat && rewriting && !savedChapter.outline?.review &&
      requestsCompactReview(book, savedChapter) && (job.regenerate || requestsQuestionsOnly(book, savedChapter))
        ? compactReviewOutline(book, savedChapter) : undefined;
    const initialChapter = replacement ? { ...savedChapter, outline: replacement } : savedChapter;
    const key = streamKey(bookId, chapterId, nodeId);
    abortStream(key);
    const controller = new AbortController();
    activeStreams.set(key, { token, controller });
    const { signal } = controller;
    const onClientDisconnect = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.on('close', onClientDisconnect);

    // 资料准备和模型等待都可能没有回包。即使上游忽略取消，也要及时释放本次请求。
    let locating = false;
    const timeout = setTimeout(() => controller.abort(
      new ProviderRequestError('timeout', locating
        ? uiText('定位原题时长时间没有收到响应，请重试本节。', 'Looking up the questions timed out. Retry this section.')
        : uiText('等待生成超时，请重试。', 'Generation timed out. Try again.'), true),
    ), 180_000);
    timeout.unref();
    const cancelled = new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason instanceof ProviderRequestError
        ? signal.reason : new ProviderRequestError('cancelled', uiText('已停止生成。', 'Generation stopped.'), false)), { once: true });
    });
    const seed = job.resume ? verifyAndSanitizeNodeCitations(original.content, original.citations ?? []).sanitizedMarkdown : '';
    let partialContent = seed;
    let available: NodeCitation[] = [];
    let lastCheckpointedLen = 0;
    let checkpointTimer: NodeJS.Timeout | undefined;
    let capturedOutline: ChapterOutline | undefined;
    let capturedLinks: Array<{ nodeId: string; outlinePartId: string; title?: string }> = [];

    const applyOutlineLinksInChapter = (chapter: Chapter) => {
      if (!capturedOutline) return;
      chapter.outline = capturedOutline;
      for (const link of capturedLinks) {
        const target = chapter.nodes[link.nodeId];
        if (!target) continue;
        target.outlinePartId = link.outlinePartId;
        if (link.title && canRetitle(target)) target.title = link.title;
      }
    };

    const sendOutline = () => {
      if (!capturedOutline) return;
      const link = capturedLinks.find(item => item.nodeId === nodeId);
      writeSse(res, {
        type: 'outline', chapterId, outline: capturedOutline, rootNodeId: nodeId,
        rootNodeTitle: link?.title, outlinePartId: link?.outlinePartId, nodeOutlineLinks: capturedLinks,
      });
    };

    const terminalState = (chapter: Chapter, node: KnowledgeNode) => ({
      node, chapterStatus: chapter.status, chapterErrorMessage: chapter.errorMessage,
      ...(isRootLecture ? { outline: chapter.outline ?? null } : {}),
    });

    try {
      if (res.destroyed) {
        controller.abort();
        await cancelled;
      }
      // Switching study mode or asking for a detailed derivation only changes the
      // lecture on successful regeneration. A cancelled rewrite must keep its old guide.
      const changeFormat = canChangeFormat && !replacement && (
        (initialChapter.outline?.review && !requestsCompactReview(book,initialChapter)) ||
        (job.regenerate && book.learningMode === 'fast' && initialChapter.outline?.parts.length)
      );
      const provider = forGeneration(aiProvider, bookStore.reviewEngine, bookId, concepts);
      const startPreview = () => {
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders?.();
        const preview = { ...initialNode };
        if (turnId) preview.turns = preview.turns?.map(t => t.id === turnId ? { ...t } : t);
        const pending = getAnswer(preview, turnId);
        delete pending.quality;
        pending.content = seed;
        pending.generationLanguages = languages;
        pending.status = 'streaming';
        delete pending.errorMessage;
        if (!seed) delete pending.citations;
        writeSse(res, { type:'started', nodeId, chapterId, turnId, node:preview });
        if (isRootLecture && initialChapter.outline?.parts[0]?.exercise) {
          writeSse(res, { type:'outline', chapterId, outline:initialChapter.outline, rootNodeId:nodeId,
            rootNodeTitle:preview.title, outlinePartId:preview.outlinePartId });
        }
      };
      // Accept a new question as soon as its node is committed. During a
      // rewrite keep the saved answer on screen until preparation succeeds.
      if (!rewriting) {
        startPreview();
        await Promise.race([new Promise<void>(resolve => setImmediate(resolve)), cancelled]);
        signal.throwIfAborted();
      }
      const translation = createSearchRewrite(provider, signal, () => timeout.refresh());
      const lookup = qualitySession(provider, signal, () => timeout.refresh(), 1, 'generation');
      let rechecked = false;
      const locateMaterials = async (needs?: MissingEvidence[]) => {
        rechecked = true;
        locating = true;
        timeout.refresh();
        const planning = await bookStore.getBookForPlanning(bookId);
        if (!planning) throw new Error(uiText('书本已移除。', 'The book has been removed.'));
        return recoverReviewGuide({ ...book, sources: planning.sources }, initialChapter, lookup.send, {
          needs,
          preview: (id, budget) => bookStore.reviewPreview(bookId, id, budget),
          related: (queries, ids) => bookStore.semanticHits(book, queries, ids),
          pageContains: (source, page, label) => bookStore.hasReviewPassage(bookId, source, page, label),
        }).finally(() => { locating = false; });
      };
      // An existing gap can be the starting point of a branch. Resolve the
      // missing anchors for this request only, leaving the parent intact.
      const root = initialChapter.rootNodeId && initialChapter.nodes[initialChapter.rootNodeId];
      const hasGap = (text: string) => hasReviewHeading(text, 'gap');
      let promptJob = job;
      const directQuestion = (turnId ? initialNode.turns?.find(t=>t.id===turnId)?.question : initialNode.question) ?? '';
      if (!isRootLecture && !explicitSelection(directQuestion) && !requestsQuestionsOnly(book,initialChapter,directQuestion) && !job.resume && book.learningMode === 'review' &&
          (turnId || initialNode.question) && root && hasGap(root.content) && needsReviewLookup(initialChapter)) {
        const review = await Promise.race([locateMaterials(), cancelled]);
        if (review) promptJob = { ...job, chapter: { ...initialChapter, outline: { ...initialChapter.outline!, review } } };
      }
      let prompt:GenerationPrompt = await Promise.race([
        replacement ? chapterPrompt(book,initialChapter,true,undefined,translation.rewrite)
          : changeFormat ? chapterPrompt(book,{...initialChapter,outline:undefined},false,undefined,translation.rewrite)
          : buildPrompt(book, promptJob, rechecked ? async () => [] : translation.rewrite),
        cancelled,
      ]);
      signal.throwIfAborted();
      const { retrofitPrefixNodes } = prompt;
      available = prompt.availableCitations;
      if (rewriting) startPreview();

      const emitBody = (delta: string) => {
        partialContent += delta;
        writeSse(res, { type: 'delta', nodeId, turnId, delta });
      };
      const splitter = createOutlinePartStreamParser(initialChapter, {
        ...languages,
        learningMode: book.learningMode,
        onOutline: (parsedOutline) => {
          if (!prompt.planOutline) return;
          if (retrofitPrefixNodes && retrofitPrefixNodes.length > 0) {
            const prefixParts = retrofitPrefixNodes.map((pn, idx) => ({
              id: `part_${idx + 1}`,
              index: idx + 1,
              title: pn.title,
              goal: idx === 0 ? initialChapter.summary || pn.title : pn.title,
              nodeId: pn.id,
            }));
            const offset = prefixParts.length;
            const remainingParts = parsedOutline.parts.slice(0, 3).map((rp, idx) => ({
              id: `part_${offset + idx + 1}`,
              index: offset + idx + 1,
              title: rp.title,
              goal: rp.goal,
              ...(idx === 0 ? { nodeId } : {}),
            }));
            capturedOutline = {
              createdAt: parsedOutline.createdAt,
              parts: [...prefixParts, ...remainingParts],
            };
            capturedLinks = [
              ...prefixParts.map((pp) => ({ nodeId: pp.nodeId!, outlinePartId: pp.id })),
              ...(remainingParts[0]
                ? [{ nodeId, outlinePartId: remainingParts[0].id, title: remainingParts[0].title }]
                : []),
            ];
          } else {
            if (book.learningMode==='review') coverProblems(parsedOutline,prompt.problemNumbers,book);
            if (parsedOutline.parts[0]) {
              parsedOutline.parts[0].nodeId = nodeId;
            }
            capturedOutline = parsedOutline;
            capturedLinks = parsedOutline.parts[0]
              ? [{ nodeId, outlinePartId: parsedOutline.parts[0].id, title: parsedOutline.parts[0].title }]
              : [];
          }
          if (!rewriting && isRootLecture) sendOutline();
        },
        onBodyDelta: emitBody,
      });

      if (!rewriting) {
        checkpointTimer = setInterval(() => {
          if (partialContent.length <= lastCheckpointedLen) return;
          lastCheckpointedLen = partialContent.length;
          void bookStore.checkpointStreamingNode(bookId, chapterId, nodeId, token, partialContent, turnId, available).catch(() => undefined);
        }, 2_000);
        checkpointTimer.unref();
      }

      timeout.refresh();
      let recovered: ChapterOutline['review'];
      const retryMissing = rewriting && hasGap(original.content) &&
        initialChapter.outline?.review?.restricted && !initialChapter.outline.review.methods.some(m => m.scope.length);
      const currentGuide = initialChapter.outline?.review;
      if (isRootLecture && !job.resume && prompt.review && currentGuide) {
        const general = needsReviewLookup(initialChapter) && (!!prompt.review.paper || retryMissing || !!localReviewGaps(prompt.review));
        const needs = reviewNeeds(book, initialChapter, currentGuide, prompt.review, prompt.evidence);
        let guide: ChapterOutline['review'];
        if (general || (needs.length && supplementRoom(chapterSourceBudget(book), prompt.evidence))) {
          try {
            guide = await Promise.race([locateMaterials(general ? undefined : needs), cancelled]);
          } catch (error) {
            // An optional lookup failure cannot discard material we already have.
            signal.throwIfAborted();
            if (localReviewGaps(prompt.review)) throw error;
          }
        }
        if (guide) {
          const revised = { ...initialChapter, outline: { ...initialChapter.outline!, review: guide } };
          const extra = general ? undefined : await supplementReview(
            { ...prompt, review: prompt.review }, needs, guide, chapterSourceBudget(book),
            (partial,room) => bookStore.groundSources(book,initialChapter.title,room,
              initialChapter.sourceRefs,initialChapter.summary,partial),
          );
          const candidate = general || extra ? await chapterPrompt(book,revised,true,extra) : undefined;
          if (candidate?.review && !localReviewGaps(candidate.review) &&
              (general || improvesCoverage(prompt.review, candidate.review))) {
            prompt = candidate;
            available = candidate.availableCitations;
            recovered = general ? guide : rememberQuestions(guide, candidate.review, available);
          }
        }
        signal.throwIfAborted();
        timeout.refresh();
      }
      if (prompt.review && currentGuide && prompt.review.tasks.some(t=>!t.examples.length && !t.support.length))
        markPendingSources(prompt.review, recovered ?? currentGuide, initialChapter.sourceRefs, bookStore.sourceIndex(bookId));
      const gap = prompt.review && localReviewGaps(prompt.review);
      if (gap) splitter.push(gap);
      const result = gap
        ? { text: gap, usage: undefined, modelUsed: undefined, providerUsed: undefined }
        : await Promise.race([
            streamTextWithContinuation(
              provider,
              {
                instructions: prompt.instructions,
                messages: concepts ? withConcepts(prompt.messages, concepts, languages) : prompt.messages,
                signal,
                onDelta: delta => {
                  if (signal.aborted) return;
                  timeout.refresh();
                  splitter.push(delta);
                },
              },
              seed,
              languages,
            ),
            cancelled,
          ]);

      const { bodyText, outline } = splitter.finish();
      const session = qualitySession(provider, signal, () => timeout.refresh());
      const incompletePlan = !seed && !outline && result.text.trimStart().startsWith('<<<OUTLINE_JSON>>>');
      let answerText = seed + bodyText.replace(/^\s*<<<PART_1>>>\s*/, '');
      const quality: AnswerQuality = {};
      if (prompt.review && !gap && answerText.trim() && !incompletePlan) {
        writeSse(res, { type: 'checking', kind: 'lesson', nodeId, turnId });
        const checked = await checkReviewLesson(answerText, prompt, prompt.review, session);
        answerText = checked.text;
        if (checked.notes.length) quality.review = checked.notes;
      }
      // A matching passage may still lack the actual question. Do not replace
      // a saved lecture or cache a failed mapping when every task lacks evidence.
      if (prompt.review && (gap || !hasReviewHeading(answerText, 'question'))) {
        recovered = undefined;
        if (rewriting && original.content.trim()) {
          throw new ProviderRequestError('review_incomplete', uiText('没有找到与当前提纲匹配的题目或依据。请核对本章关联资料与题号。', 'No matching problems or source passages were found. Check the linked material and question numbers.'), true);
        }
      }
      const { sanitizedMarkdown, verifiedCitations } = verifyAndSanitizeNodeCitations(answerText, [
        ...available,
        ...(seed ? (original.citations ?? []) : []),
      ]);
      if (incompletePlan || !bodyText.trim() || !sanitizedMarkdown.trim()) {
        partialContent = '';
        throw new ProviderRequestError('empty_response', uiText('没有生成有效正文，请重试。', 'The model did not return a usable answer. Try again.'), true);
      }

      const quizzes = book.learningMode === 'review' ? [] : await newQuizChecks(sanitizedMarkdown, prompt.evidence, session,
        () => writeSse(res, { type: 'checking', kind: 'quiz', nodeId, turnId }), book);
      if (quizzes.length) quality.quizzes = quizzes;
      signal.throwIfAborted();
      const usage = session.usage(lookup.usage(translation.usage(result.usage)));
      const saved = await bookStore.finishGeneration(bookId, chapterId, nodeId, token, (chapter, node) => {
        signal.throwIfAborted();
        const now = new Date().toISOString();
        if (recovered || replacement) {
          if (!isDeepStrictEqual(chapter.outline, savedChapter.outline) ||
              !isDeepStrictEqual(chapter.sourceRefs, savedChapter.sourceRefs)) {
            throw new Error(uiText('本章提纲或资料已变化，请刷新后重新生成。', 'The outline or sources changed. Refresh the page and regenerate.'));
          }
          if (replacement) {
            chapter.outline = replacement;
            node.outlinePartId = replacement.parts[0]!.id;
            if (canRetitle(node)) node.title = chapter.title;
          }
          // A book-wide lookup is temporary. Persisting its file IDs on an
          // unbound chapter would narrow later searches and invalidate backups.
          if (recovered && chapter.sourceRefs?.length) chapter.outline!.review = recovered;
        }
        if (prompt.replaceOutline || capturedOutline) {
          // 重写期间可能已按旧提纲生成了后续节，不能把它们从主线摘掉。
          if (hasLaterParts(chapter)) throw new Error(uiText('本章已有新的后续小节，请按当前提纲重试。', 'New sections were added. Try again using the current outline.'));
          if (!capturedOutline) {
            delete chapter.outline;
            delete node.outlinePartId;
            if (canRetitle(node)) node.title = chapter.title;
          }
          applyOutlineLinksInChapter(chapter);
        } else if (!turnId && node.outlinePartId && isDeepStrictEqual(initialChapter.sourceRefs,chapter.sourceRefs) &&
          isDeepStrictEqual(initialChapter.outline,chapter.outline) && bookStore.repairNumberedPlan(book,chapter)) {
          capturedOutline=chapter.outline;
        }
        const answer = getAnswer(node, turnId);
        answer.content = sanitizedMarkdown;
        answer.generationLanguages = languages;
        answer.status = 'ready';
        answer.modelUsed = result.modelUsed;
        answer.providerUsed = result.providerUsed;
        answer.citations = verifiedCitations;
        if (prompt.reviewFocus?.length) answer.reviewFocus=prompt.reviewFocus;
        else delete answer.reviewFocus;
        if (quality.quizzes || quality.review) answer.quality = quality;
        else delete answer.quality;
        if (usage) answer.usage = usage;
        else delete answer.usage;
        node.updatedAt = answer.updatedAt = now;
        delete answer.errorMessage;
        if (isRootLecture) {
          chapter.status = 'ready';
          delete chapter.errorMessage;
        }
        chapter.updatedAt = now;
        return terminalState(chapter, node);
      }, initialNode.status, rewriting ? { turnId } : undefined);

      if (saved) {
        if (rewriting || !isRootLecture) sendOutline();
        writeSse(res, {
          type: 'done', nodeId, chapterId, turnId, ...saved,
          ...(usage ? { usage } : {}),
        });
      }
    } catch (error) {
      const formatted = formatStreamError(error);
      if (error instanceof ReviewDraftError) partialContent=error.partial;
      const appended = !(error instanceof ReviewDraftError) && !!seed && !!partialContent.slice(seed.length).trim();
      // When a revision contains usable review work, archive the previous
      // version and keep the new draft visible. A gap alone is not a revision.
      const keepReview = rewriting && isRootLecture && !replacement && !!initialChapter.outline?.review &&
        (!job.resume || error instanceof ReviewDraftError) && !signal.aborted && partialContent.trim() !== original.content.trim() &&
        (error instanceof ReviewDraftError || ['stream_interrupted','output_truncated','invalid_stream'].includes(formatted.code)) &&
        hasUsableReviewDraft(partialContent, requestsQuestionsOnly(book, initialChapter), error instanceof ReviewDraftError);
      const saveRevision = appended || keepReview;
      const saved = await bookStore.finishGeneration(bookId, chapterId, nodeId, token, (chapter, node) => {
        if (!rewriting || saveRevision) {
          if (partialContent && !hasLaterParts(chapter)) applyOutlineLinksInChapter(chapter);
          const answer = getAnswer(node,turnId);
          const partial = verifyAndSanitizeNodeCitations(partialContent, [...available, ...(seed ? original.citations ?? [] : [])]);
          answer.content = partial.sanitizedMarkdown;
          answer.generationLanguages = languages;
          answer.citations = partial.verifiedCitations;
          delete answer.quality;
          answer.status = 'error';
          answer.errorMessage = formatted.message;
          chapter.updatedAt = node.updatedAt = answer.updatedAt = new Date().toISOString();
          if (isRootLecture) {
            chapter.status = 'error';
            chapter.errorMessage = formatted.message;
          }
        }
        return terminalState(chapter, node);
      }, initialNode.status, saveRevision ? { turnId } : undefined);
      if (!saved || res.destroyed) return;
      if (!res.headersSent) {
        sendHttpError(res, error);
        return;
      }
      if (!isRootLecture && saved.node.outlinePartId && capturedOutline) sendOutline();
      const reason = ['stream_interrupted', 'output_truncated', 'invalid_stream'].includes(formatted.code)
        ? uiText('生成中断，请重试。', 'The answer was interrupted. Try again.') : formatted.message;
      writeSse(res, {
        type: 'error', nodeId, turnId, ...formatted, ...saved,
        message: keepReview && error instanceof ReviewDraftError
          ? uiText('已保存本次讲解。「' + error.methodName + '」仍待核对，旧版可在标题下切换。', 'Lesson saved. Check “' + error.methodName + '”. Earlier versions are available under the title.')
          : rewriting && !saveRevision ? uiText(`已保留原稿。${reason}`, `Your previous answer is still available. ${reason}`) : formatted.message,
        ...(!rewriting && partialContent ? { partialContent } : {}),
      });
    } finally {
      clearTimeout(timeout);
      clearInterval(checkpointTimer);
      res.off('close', onClientDisconnect);
      if (activeStreams.get(key)?.token === token) activeStreams.delete(key);
      if (!res.writableEnded) res.end();
    }
  }

  function isReady(node: KnowledgeNode, regenerate: boolean): boolean {
    return !regenerate && node.status === 'ready' && Boolean(node.content.trim());
  }

  function createRoot(chapter: Chapter, keepOutline: boolean): KnowledgeNode {
    const id = chapter.rootNodeId ?? `node_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
    const first = keepOutline ? chapter.outline?.parts[0] : undefined;
    const now = new Date().toISOString();
    const node: KnowledgeNode = {
      id, parentId: null, childrenIds: [], kind: 'lecture', title: first?.title ?? chapter.title,
      content: '', status: 'streaming', createdAt: now, updatedAt: now,
    };
    if (first) {
      first.nodeId = id;
      node.outlinePartId = first.id;
    }
    chapter.rootNodeId = id;
    chapter.nodes[id] = node;
    return node;
  }

  function prepareFirstSection(book: Book, chapter: Chapter) {
    const root = chapter.rootNodeId ? chapter.nodes[chapter.rootNodeId] : undefined;
    if (root?.content.trim()) return;
    if (book.learningMode === 'review' && !requestsQuestionsOnly(book,chapter) &&
        (!chapter.outline || needsReviewLookup(chapter) || (chapter.outline.review &&
          !requestsCompactReview(book,chapter) && !chapter.outline.review.excluded.length)) && !hasLaterParts(chapter)) {
      const plan = bookStore.planExercises(book,chapter,chapterSourceBudget(book));
      if (plan) {
        chapter.outline = plan;
        if (root) {
          const first = plan.parts[0]!;
          root.outlinePartId = first.id;
          first.nodeId = root.id;
          if (root.title === chapter.title) root.title = first.title;
        }
        return;
      }
    }
    prepareReviewChapter(book, chapter);
  }

  // --- Chapter Lecture Generation (SSE) ---
  app.post('/api/books/:bookId/chapters/:chapterId/generate', async (req, res) => {
    try {
      const { bookId, chapterId } = req.params;
      const regenerate = Boolean((req.body as { regenerate?: boolean } | undefined)?.regenerate);
      await runNodeStream(res, bookId, chapterId, (chapter, book) => {
        const existingRoot = chapter.rootNodeId ? chapter.nodes[chapter.rootNodeId] : undefined;
        prepareFirstSection(book, chapter);
        const keepExistingOutline = Boolean(chapter.outline?.parts.length && (chapter.outline.review || chapter.outline.parts[0]?.exercise || !regenerate || hasLaterParts(chapter)));
        const node = existingRoot ?? createRoot(chapter, keepExistingOutline);
        return { alreadyReady: isReady(node, regenerate), regenerate, keepExistingOutline, node, chapter };
      }, (book,result,rewrite)=>chapterPrompt(book,result.chapter,result.keepExistingOutline,undefined,rewrite));
    } catch (error) {
      if (!res.headersSent) sendHttpError(res, error);
      else if (!res.writableEnded) res.end();
    }
  });

  // --- Generate Planned Syllabus Part (k / N) (SSE) ---
  app.post('/api/books/:bookId/chapters/:chapterId/parts/:partId/generate', async (req, res) => {
    try {
      const { bookId, chapterId, partId } = req.params;
      const regenerate = Boolean((req.body as { regenerate?: boolean } | undefined)?.regenerate);
      await runNodeStream(res, bookId, chapterId, (chapter, book) => {
        if (chapter.outline?.parts[0]?.id === partId && needsReviewLookup(chapter))
          prepareFirstSection(book, chapter);
        const outline = chapter.outline;
        if (!outline || outline.parts.length === 0) {
          throw new Error(uiText('本章没有分段提纲，请先生成本章内容。', 'Generate the chapter before adding sections.'));
        }
        const targetIdx = outline.parts.findIndex((p) => p.id === partId);
        if (targetIdx < 0) {
          throw new MissingItemError('找不到对应的提纲小节。', 'This section is no longer in the outline.');
        }
        const targetPart = outline.parts[targetIdx]!;
        const existingNode = targetPart.nodeId ? chapter.nodes[targetPart.nodeId] : undefined;
        if (targetIdx === 0 || existingNode) {
          const node = existingNode ?? (chapter.rootNodeId ? chapter.nodes[chapter.rootNodeId] : undefined) ?? createRoot(chapter, true);
          return { alreadyReady: isReady(node, regenerate), regenerate, targetIdx, node, chapter };
        }
        const now = new Date().toISOString();
        // Find nearest generated earlier syllabus part as parent (fallback to chapter root)
        let parentId: string | undefined;
        for (let i = targetIdx - 1; i >= 0; i -= 1) {
          const prevNodeId = outline.parts[i]?.nodeId;
          if (prevNodeId && chapter.nodes[prevNodeId]) {
            parentId = prevNodeId;
            break;
          }
        }
        if (!parentId) parentId = chapter.rootNodeId;
        if (!parentId || !chapter.nodes[parentId]) {
          throw new Error(uiText('请先生成本章第 1 节，再继续生成后续小节。', 'Generate the first section of this chapter before continuing.'));
        }
        const parentNode = chapter.nodes[parentId]!;

        const nodeId = `node_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
        const newNode: KnowledgeNode = {
          id: nodeId,
          parentId,
          childrenIds: [],
          kind: 'trunk',
          outlinePartId: targetPart.id,
          title: targetPart.title,
          content: '',
          status: 'streaming',
          createdAt: now,
          updatedAt: now,
        };

        // If a LATER planned part was already generated directly under parentNode (out-of-order jump),
        // splice newNode cleanly between parentNode and that later planned part so 1 -> 2 -> 3 -> 4 stays ordered.
        const partOrderById = new Map(outline.parts.map((p, idx) => [p.id, idx]));
        const laterChildId = parentNode.childrenIds.find((cid) => {
          const child = chapter.nodes[cid];
          if (!child?.outlinePartId) return false;
          const childIdx = partOrderById.get(child.outlinePartId);
          return childIdx !== undefined && childIdx > targetIdx;
        });

        if (laterChildId && chapter.nodes[laterChildId]) {
          parentNode.childrenIds = parentNode.childrenIds.filter((cid) => cid !== laterChildId);
          chapter.nodes[laterChildId]!.parentId = nodeId;
          chapter.nodes[laterChildId]!.updatedAt = now;
          newNode.childrenIds.push(laterChildId);
        }

        // Insert original AI syllabus node at index 0 so it always stays the primary mainline route before user forks
        parentNode.childrenIds.unshift(nodeId);
        parentNode.updatedAt = now;
        chapter.nodes[nodeId] = newNode;
        targetPart.nodeId = nodeId;
        chapter.updatedAt = now;

        return { targetIdx, node: newNode, chapter };
      }, async (book, result, rewrite) => {
        const outline = result.chapter.outline!;
        const targetPart = outline.parts[result.targetIdx]!;
        const { book: groundedBook, grounded } = await prepareGroundedSourcesForBook(
          book,
          plannedPartQuery(book, result.chapter, targetPart),
          result.chapter, {lesson:true,rewrite,part:targetPart,topic:targetPart.title},
        );
        const learnerProfile = bookStore.reviewEngine.getBookProfile(bookId);
        const prompt = buildChapterPartPrompt({
          book: groundedBook,
          chapter: result.chapter,
          outline,
          partIndex: result.targetIdx,
          ...priorPartContext(book, result.chapter, outline, result.targetIdx),
          groundedSources: grounded,
          learnerProfile,
        });
        return {...prompt,reviewFocus:grounded.reviewFocus,problemNumbers:grounded.problemNumbers};
      });
    } catch (error) {
      if (!res.headersSent) sendHttpError(res, error);
      else if (!res.writableEnded) res.end();
    }
  });

  // --- 1-Click Legacy Mainline Continuation (Retroactively Plans Remaining Chapter Syllabus + Streams Next Part) ---
  app.post('/api/books/:bookId/chapters/:chapterId/continue-mainline', async (req, res) => {
    try {
      const { bookId, chapterId } = req.params;
      const requestedParentId =
        typeof (req.body as { parentNodeId?: unknown } | undefined)?.parentNodeId === 'string'
          ? ((req.body as { parentNodeId: string }).parentNodeId).trim()
          : undefined;
      await runNodeStream(res, bookId, chapterId, (chapter, book) => {
        const parentId = requestedParentId || chapter.rootNodeId;
        if (!parentId || !Object.hasOwn(chapter.nodes, parentId)) {
          throw new MissingItemError('找不到当前主线节点，请先生成本章。', 'Generate this chapter first to start a main path.');
        }
        const parentNode = chapter.nodes[parentId]!;
        if (getNodeRole(parentNode) !== 'trunk') {
          throw new Error(uiText('只能在主线节点上继续生成下一节。', 'Return to the main path to generate the next section.'));
        }
        if (chapter.outline && chapter.outline.parts.length > 0) {
          throw new Error(uiText('本章已有分段提纲，请直接点击「继续生成下一节」。', 'There is already an outline. Continue from the next section.'));
        }

        const existingTrail = buildAncestorTrail(chapter, parentId).filter((n) => getNodeRole(n) === 'trunk');
        const now = new Date().toISOString();
        const nodeId = `node_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
        const newNode: KnowledgeNode = {
          id: nodeId,
          parentId,
          childrenIds: [],
          kind: 'trunk',
          title: studyText(book, `第 ${existingTrail.length + 1} 节 · 继续讲解`, `Section ${existingTrail.length + 1} · Continued`),
          content: '',
          status: 'streaming',
          createdAt: now,
          updatedAt: now,
        };
        // Insert at index 0 so this AI-planned continuation stays the primary mainline route
        parentNode.childrenIds.unshift(nodeId);
        parentNode.updatedAt = now;
        chapter.nodes[nodeId] = newNode;
        chapter.updatedAt = now;

        return {
          node: newNode,
          chapter,
          existingTrail,
        };
      }, async (book, result, rewrite) => {
        const questionSignals = collectUnmasteredQuestionSignals(book, result.chapter, result.existingTrail);
        const { book: groundedBook, grounded } = await prepareGroundedSourcesForBook(
          book,
          `${result.chapter.title} ${result.chapter.summary} ${result.chapter.keyConcepts.join(' ')}`,
          result.chapter,
          { rewrite, topic: result.chapter.title },
        );
        const learnerProfile = bookStore.reviewEngine.getBookProfile(bookId);
        const prompt = buildLegacyContinueMainlinePrompt({
          book: groundedBook,
          chapter: result.chapter,
          existingTrail: result.existingTrail,
          questionSignals,
          groundedSources: grounded,
          learnerProfile,
        });
        return {
          ...prompt,
          planOutline: true,
          retrofitPrefixNodes: result.existingTrail.map((n) => ({ id: n.id, title: n.title })),
        };
      });
    } catch (error) {
      if (!res.headersSent) sendHttpError(res, error);
      else if (!res.writableEnded) res.end();
    }
  });

  // --- Trunk Continuation & Concept Leaf Ask (SSE) ---
  app.post('/api/books/:bookId/chapters/:chapterId/nodes/:parentNodeId/ask', async (req, res) => {
    try {
      const { bookId, chapterId, parentNodeId } = req.params;
      const body = askFollowupSchema.parse(req.body ?? {});
      const effectiveRole = body.role ?? (body.anchor?.quote ? 'leaf' : 'trunk');
      await runNodeStream(res, bookId, chapterId, (chapter, book) => {
        const parent = chapter.nodes[parentNodeId];
        if (!parent) throw new MissingItemError('找不到父知识节点，请刷新后重试。', 'The parent section is missing. Refresh the page and try again.');

        const now = new Date().toISOString();
        const nodeId = `node_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
        const node: KnowledgeNode = {
          id: nodeId,
          parentId: parentNodeId,
          childrenIds: [],
          kind: effectiveRole,
          ...(effectiveRole === 'leaf' && body.branchStyle ? { branchStyle: body.branchStyle } : {}),
          title: deriveNodeTitle(body.question, body.anchor, body.customTitle, book),
          ...(body.anchor ? { anchor: body.anchor } : {}),
          question: body.question,
          content: '',
          status: 'streaming',
          createdAt: now,
          updatedAt: now,
        };
        chapter.nodes[nodeId] = node;
        parent.childrenIds.push(nodeId);
        parent.updatedAt = now;
        chapter.updatedAt = now;
        return { node, chapter };
      }, async (book, result, rewrite) => {
        const learnerProfile = bookStore.reviewEngine.getBookProfile(bookId);
        const prior = previousAnswer(result.chapter.nodes[parentNodeId], undefined, body.anchor);
        const queryForSources =
          effectiveRole === 'trunk'
            ? `${result.chapter.title} ${body.question}`
            : `${body.anchor?.quote ?? ''} ${body.question} ${result.chapter.title}`;
        const { book: groundedBook, grounded } =
          body.branchStyle === 'divergent' && book.learningMode !== 'review'
            ? { book, grounded: { promptText: '', citations: [], usedFts: false } }
            : await prepareGroundedSourcesForBook(book, queryForSources, result.chapter, {
                question: body.question, rewrite, selectedText: body.anchor?.quote,
                ...prior,
              });

        const prompt =
          effectiveRole === 'trunk'
            ? buildTrunkContinuationPrompt({
                book: groundedBook,
                chapter: result.chapter,
                parentNodeId,
                question: body.question,
                remainingSyllabusParts: getRemainingSyllabusParts(book, result.chapter),
                groundedSources: grounded,
                learnerProfile,
              })
            : buildFollowupPrompt({
                book: groundedBook,
                chapter: result.chapter,
                parentNodeId,
                question: body.question,
                anchor: body.anchor,
                branchStyle: body.branchStyle,
                beforeTurnId: prior.beforeTurnId,
                groundedSources: grounded,
                learnerProfile,
              });
        return { ...prompt, reviewFocus: (grounded as GroundedSourceContext).reviewFocus };
      }, body.concepts);
    } catch (error) {
      if (!res.headersSent) sendHttpError(res, error);
      else if (!res.writableEnded) res.end();
    }
  });

  const retryOptions = z.object({ resume: z.boolean().optional(), regenerate: z.boolean().optional() })
    .refine(value => !(value.resume && value.regenerate), { error: () => uiText('请选择续写或重生成。', 'Choose resume or regenerate.') })
    .optional();
  const discussionPath = '/api/books/:bookId/chapters/:chapterId/nodes/:nodeId';
  const turnInput = z.object({ question: z.string().trim().min(1, { error: () => uiText('请输入追问。', 'Enter a follow-up question.') }).max(2000) });
  const versionInput = z.object({
    version: z.number().int().positive(),
    from: z.number().int().positive(),
    turnId: z.string().min(1).max(80).optional(),
  });

  async function discuss(
    res: Response,
    bookId: string,
    chapterId: string,
    nodeId: string,
    input: { question: string } | { turnId: string; resume?: boolean; regenerate?: boolean },
  ) {
    await runNodeStream(
      res,
      bookId,
      chapterId,
      chapter => {
        const node = chapter.nodes[nodeId];
        if (!node || !Object.hasOwn(chapter.nodes, nodeId)) throw new MissingItemError('找不到对应的分支。', 'This branch is no longer available.');
        const retry = 'turnId' in input;
        if (!retry && getNodeRole(node) !== 'leaf') throw new Error(uiText('请在旁支中继续对话。', 'Open a side question to continue the conversation.'));
        if (node.generationToken || node.status === 'streaming')
          throw new ProviderRequestError('generation_busy', uiText('请等待当前回答结束。', 'Wait for the current response to finish.'), false, 409);
        if (!node.content.trim()) throw new Error(uiText('请先完成本节点的首次讲解。', 'Finish the first explanation before asking a follow-up.'));
        const now = new Date().toISOString();
        const turn = retry
          ? node.turns?.find(t => t.id === input.turnId)
          : {
              id: 'turn_' + randomUUID().replace(/-/g, ''),
              question: input.question,
              status: 'streaming' as const,
              content: '',
              createdAt: now,
              updatedAt: now,
            };
        if (!turn) throw new MissingItemError('找不到这轮追问。', 'This follow-up is no longer available.');
        if (!retry) (node.turns ??= []).push(turn);
        return { node, chapter, turnId: turn.id, question: turn.question, resume: retry && input.resume, regenerate: retry && input.regenerate };
      },
      async (book, job, rewrite) => {
        const prior = previousAnswer(job.node, {turnId:job.turnId});
        const { book: active, grounded } = await prepareGroundedSourcesForBook(
          book,
          [job.question, job.node.anchor?.quote, job.node.title, job.chapter.title].filter(Boolean).join(' '),
          // The branch's original highlight is background, not a fresh
          // selection. "Next page" follows the immediately preceding reply.
          job.chapter, { question:job.question, rewrite, ...prior,
            selectedText: prior.priorFocus?.length || prior.previous?.some(c => c.pageNum) ? undefined : job.node.anchor?.quote },
        );
        return {reviewFocus:grounded.reviewFocus, ...buildFollowupPrompt({
          book: active,
          chapter: job.chapter,
          parentNodeId: nodeId,
          question: job.question,
          beforeTurnId: job.turnId,
          groundedSources: grounded,
          learnerProfile: bookStore.reviewEngine.getBookProfile(bookId),
        })};
      },
    );
  }

  app.post(`${discussionPath}/turns` as const, async (req, res) => {
    try {
      const { bookId, chapterId, nodeId } = req.params;
      await discuss(res, bookId, chapterId, nodeId, turnInput.parse(req.body));
    } catch (error) {
      if (!res.headersSent) sendHttpError(res, error);
      else if (!res.writableEnded) res.end();
    }
  });
  app.post(`${discussionPath}/turns/:turnId/retry` as const, async (req, res) => {
    try {
      const { bookId, chapterId, nodeId, turnId } = req.params;
      await discuss(res, bookId, chapterId, nodeId, { turnId, ...retryOptions.parse(req.body) });
    } catch (error) {
      if (!res.headersSent) sendHttpError(res, error);
      else if (!res.writableEnded) res.end();
    }
  });
  app.delete(`${discussionPath}/turns/:turnId` as const, async (req, res) => {
    try {
      const { bookId, chapterId, nodeId, turnId } = req.params;
      const { updatedAt } = z.object({ updatedAt: z.string().datetime() }).parse(req.body);
      res.json({ node: await bookStore.deleteDiscussionTurn(bookId, chapterId, nodeId, turnId, updatedAt) });
    } catch (error) {
      sendHttpError(res, error);
    }
  });
  app.patch(`${discussionPath}/version` as const, async (req, res) => {
    try {
      const { bookId, chapterId, nodeId } = req.params;
      res.json({ node: await bookStore.selectAnswerVersion(bookId, chapterId, nodeId, versionInput.parse(req.body)) });
    } catch (error) {
      sendHttpError(res, error);
    }
  });

  // --- In-Place Node Retry / Regenerate (SSE) ---
  app.post('/api/books/:bookId/chapters/:chapterId/nodes/:nodeId/retry', async (req, res) => {
    try {
      const { bookId, chapterId, nodeId } = req.params;
      await runNodeStream(res, bookId, chapterId, (chapter, book) => {
        const node = chapter.nodes[nodeId];
        if (!node) throw new MissingItemError('找不到对应的知识节点。', 'This part of the lesson is no longer available.');
        if (chapter.rootNodeId===nodeId) prepareFirstSection(book, chapter);
        return { isRoot: chapter.rootNodeId === nodeId || node.parentId === null, node, chapter, ...retryOptions.parse(req.body) };
      }, async (book, result, rewrite) => {
        const nodeRole = getNodeRole(result.node);
        const learnerProfile = bookStore.reviewEngine.getBookProfile(bookId);
        const retryOutline = result.chapter.outline;
        const retryPartIdx =
          result.node.outlinePartId && retryOutline
            ? retryOutline.parts.findIndex((p) => p.id === result.node.outlinePartId)
            : -1;
        const retryPart = retryOutline?.parts[retryPartIdx];
        const prior = previousAnswer(result.chapter.nodes[result.node.parentId!], {childCreatedAt: result.node.createdAt}, result.node.anchor);
        const retryQuery = retryPart && book.learningMode !== 'fast' ? plannedPartQuery(book, result.chapter, retryPart)
          : result.isRoot ? partQuery(result.chapter)
          : `${result.node.anchor?.quote ?? ''} ${result.node.question ?? result.node.title} ${result.chapter.title}`;
        const { book: groundedBook, grounded } =
          result.node.branchStyle === 'divergent' && book.learningMode !== 'review'
            ? { book, grounded: { promptText: '', citations: [], usedFts: false } as GroundedSourceContext }
            : await prepareGroundedSourcesForBook(book, retryQuery, result.chapter,
              result.isRoot || retryPart ? {lesson:true,rewrite,part:retryPart,topic:retryPart?.title} : {
                question:result.node.question,rewrite,selectedText:result.node.anchor?.quote,
                ...prior,
              });

        const prompt =
          retryPartIdx >= 0 && retryOutline
            ? buildChapterPartPrompt({
                book: groundedBook,
                chapter: result.chapter,
                outline: retryOutline,
                partIndex: retryPartIdx,
                ...priorPartContext(book, result.chapter, retryOutline, retryPartIdx),
                groundedSources: grounded,
                learnerProfile,
              })
            : result.isRoot
              ? buildChapterLecturePrompt(groundedBook, result.chapter, {
                  groundedSources: grounded,
                  learnerProfile,
                })
              : nodeRole === 'trunk'
                ? buildTrunkContinuationPrompt({
                    book: groundedBook,
                    chapter: result.chapter,
                    parentNodeId: result.node.parentId!,
                    question: result.node.question ?? result.node.title,
                    remainingSyllabusParts: getRemainingSyllabusParts(book, result.chapter),
                    groundedSources: grounded,
                    learnerProfile,
                  })
                : buildFollowupPrompt({
                    book: groundedBook,
                    chapter: result.chapter,
                    parentNodeId: result.node.parentId!,
                    question: result.node.question ?? result.node.title,
                    anchor: result.node.anchor,
                    branchStyle: result.node.branchStyle,
                    beforeTurnId: prior.beforeTurnId,
                    groundedSources: grounded,
                    learnerProfile,
                  });

        const shouldParseInlineOutline =
          result.isRoot &&
          retryPartIdx < 0 &&
          (!retryOutline || retryOutline.parts.length === 0) &&
          groundedBook.learningMode !== 'fast';
        return { ...prompt, reviewFocus:grounded.reviewFocus, problemNumbers: grounded.problemNumbers, planOutline: shouldParseInlineOutline };
      });
    } catch (error) {
      if (!res.headersSent) sendHttpError(res, error);
      else if (!res.writableEnded) res.end();
    }
  });

  // --- Book Reference Sources (Text / Local File & PDF / Public URL / Linked Local Code) ---
  app.post('/api/local-files/preview', async (req, res) => {
    try {
      const body = localFilePreviewSchema.parse(req.body ?? {});
      const preview = await previewLocalPath(body.path);
      res.json(preview);
    } catch (error) {
      sendHttpError(res, error);
    }
  });

  app.post('/api/sources/extract-pdf', async (req, res) => {
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    try {
      const body = extractStandaloneFileSchema.parse(req.body ?? {});
      const buffer = Buffer.from(body.base64Pdf, 'base64');
      const title = body.fileName.replace(/\.pdf$/i, '').slice(0, 100) || uiText('PDF 文档', 'PDF document');
      const { content, meta } = await readLocalPdf(bookStore, buffer, title, controller.signal);
      res.json({ title, content, charCount: content.length, meta });
    } catch (error) {
      sendHttpError(res, error);
    }
  });

  mountSourceFiles(app, bookStore, sendHttpError);

  app.post('/api/books/:bookId/sources', async (req, res) => {
    const controller = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.on('close', onClose);
    try {
      const body = addSourceSchema.parse(req.body ?? {});
      let title: string;
      let content: string;
      let origin: string | undefined;
      let meta: BookSourceMeta | undefined;
      let originalPdf: Buffer | undefined;

      if (body.kind === 'text') {
        title = body.title;
        content = cleanExtractedText(body.content);
      } else if (body.kind === 'file') {
        origin = body.fileName;
        const baseName = body.fileName.replace(/\.[^.]+$/, '').slice(0, 100) || body.fileName;
        title = body.title?.trim() || baseName;
        if (body.base64Pdf) {
          originalPdf = Buffer.from(body.base64Pdf, 'base64');
          const pdf = await readLocalPdf(bookStore, originalPdf, title, controller.signal);
          content = pdf.content;
          meta = pdf.meta;
        } else if (body.content?.trim()) {
          content = cleanExtractedText(body.content);
          meta = { lineCount: content.split('\n').length };
        } else {
          throw new Error(uiText('文件内容为空，无法导入。', 'This file is empty and cannot be imported.'));
        }
      } else if (body.kind === 'local-file') {
        const local = await readLocalFileForSource(body.filePath, body.title);
        title = local.title;
        content = local.content;
        origin = local.origin;
        meta = local.meta;
      } else {
        await proxyManager?.refresh().catch(() => undefined);
        const fetched = await fetchWebSource(body.url, body.title, controller.signal);
        title = fetched.title;
        content = fetched.content;
        origin = fetched.origin;
        meta = fetched.meta;
      }

      const added = await bookStore.addBookSource(req.params.bookId, {
        title,
        kind: body.kind,
        origin,
        content,
        meta,
      }, originalPdf);
      bookStore.scans.committed(meta);
      res.status(201).json(added);
    } catch (error) {
      sendHttpError(res, error);
    } finally {
      res.off('close', onClose);
    }
  });

  app.post('/api/books/:bookId/sources/:sourceId/sync', async (req, res) => {
    try {
      const book = await bookStore.getBook(req.params.bookId, 'summary');
      if (!book) {
        res.status(404).json({ error: { code: 'not_found', message: uiText('找不到对应的书本。', 'Book not found.'), retryable: false } });
        return;
      }
      const target = (book.sources ?? []).find((s) => s.id === req.params.sourceId);
      if (!target || target.kind !== 'local-file' || !target.origin) {
        res.status(400).json({ error: { code: 'bad_request', message: uiText('该资料不是本地关联文件，无法从磁盘同步。', 'This source is not linked to a local file.'), retryable: false } });
        return;
      }
      const fresh = await readLocalFileForSource(target.origin, target.title);
      const changed = fresh.meta.contentHash !== target.meta?.contentHash;
      if (!changed) {
        res.json({ book, source: target, changed: false });
        return;
      }
      const updated = await bookStore.updateBookSourceContent(book.id, target.id, fresh.content, fresh.meta);
      res.json({ book: updated.book, source: updated.source, changed: true });
    } catch (error) {
      sendHttpError(res, error);
    }
  });

  app.delete('/api/books/:bookId/sources/:sourceId', async (req, res) => {
    try {
      const { book, deleted } = await bookStore.deleteBookSource(req.params.bookId, req.params.sourceId);
      if (!deleted) {
        res.status(404).json({ error: { code: 'not_found', message: uiText('找不到对应的参考资料。', 'Source not found.'), retryable: false } });
        return;
      }
      res.json({ book, ok: true });
    } catch (error) {
      sendHttpError(res, error);
    }
  });

  // --- Node Update (Rename / Mastery), Feynman Self-Check & Subtree Delete ---
  app.patch('/api/books/:bookId/chapters/:chapterId/nodes/:nodeId', async (req, res) => {
    try {
      const body = patchNodeSchema.parse(req.body ?? {});
      const { book, node } = await bookStore.updateNode(
        req.params.bookId,
        req.params.chapterId,
        req.params.nodeId,
        body,
      );
      res.json({ book, node });
    } catch (error) {
      sendHttpError(res, error);
    }
  });

  app.post('/api/books/:bookId/chapters/:chapterId/nodes/:nodeId/feynman', async (req, res) => {
    const controller = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.on('close', onClose);
    try {
      const { bookId, chapterId, nodeId } = req.params;
      const body = feynmanCheckSchema.parse(req.body ?? {});
      const book = await bookStore.getBook(bookId, 'summary');
      if (book?.learningMode === 'review') throw new Error(uiText('复习档不做复述检验。', 'Exam review does not use teach-back tests.'));
      if (!book) {
        res.status(404).json({ error: { code: 'not_found', message: uiText('找不到对应的书本。', 'Book not found.'), retryable: false } });
        return;
      }
      const chapter = book.chapters.find((ch) => ch.id === chapterId);
      if (!chapter) {
        res.status(404).json({ error: { code: 'not_found', message: uiText('找不到对应的章节。', 'Chapter not found.'), retryable: false } });
        return;
      }
      const node = chapter.nodes[nodeId];
      if (!node) {
        res.status(404).json({ error: { code: 'not_found', message: uiText('找不到对应的知识节点。', 'This part of the lesson is no longer available.'), retryable: false } });
        return;
      }

      const { grounded } = await prepareGroundedSourcesForBook(book,
        [node.anchor?.quote, node.title, body.explanation].filter(Boolean).join(' '), chapter, {maxChars:4000});
      const prompt = buildFeynmanCheckPrompt({
        groundedSources: grounded,
        book,
        chapter,
        node,
        userExplanation: body.explanation,
      });
      const result = await aiProvider.streamText({
        instructions: prompt.instructions,
        messages: prompt.messages,
        signal: controller.signal,
      });
      const evaluation = parseFeynmanResponse(result.text, book);
      const feynman = {
        userExplanation: body.explanation,
        passed: evaluation.passed,
        feedback: evaluation.feedback,
        checkedAt: new Date().toISOString(),
      };
      const saved = await bookStore.saveFeynmanCheck(bookId, chapterId, nodeId, feynman, node.content);
      res.json({ node: saved.node, feynman });
    } catch (error) {
      sendHttpError(res, error);
    } finally {
      res.off('close', onClose);
    }
  });

  app.delete('/api/books/:bookId/chapters/:chapterId/nodes/:nodeId', async (req, res) => {
    try {
      const { bookId, chapterId, nodeId } = req.params;
      const confirmation = deleteConfirmationSchema.parse(req.body ?? {});
      const { book, deletedIds } = await bookStore.deleteNodeSubtree(bookId, chapterId, nodeId, confirmation);
      for (const id of deletedIds) {
        abortStream(streamKey(bookId, chapterId, id));
      }
      res.json({ book, deletedIds });
    } catch (error) {
      sendHttpError(res, error);
    }
  });

  app.use('/api', apiRequestError);
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: { code: 'not_found', message: uiText('找不到对应的接口。', 'Unknown endpoint.'), retryable: false } });
  });

  // --- Static Frontend Hosting (when built) ---
  if (options.staticWebDir && existsSync(options.staticWebDir)) {
    const resolvedDir = resolve(options.staticWebDir);
    app.use(
      express.static(resolvedDir, {
        setHeaders: (res, filePath) => {
          const normalized = filePath.replace(/\\/g, '/');
          if (normalized.includes('/assets/')) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else if (normalized.endsWith('/index.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      }),
    );
    app.get(/^\/(?!api\/).*/, (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(resolve(resolvedDir, 'index.html'));
    });
  }

  return app;
}

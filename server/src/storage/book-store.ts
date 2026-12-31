import { existsSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { syncNodeFts, writeChapterChanges } from './chapter-rows.js';
import { checkBackupSize, insertHistory, prepareBackup, readBackup } from './book-backup.js';
import type { BookBackup, LearningHistory } from './backup-schema.js';
import { protectSharedCopy, sharedLabel, sharedOrigin } from './sharing-privacy.js';
import { mkdir, readFile, readdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { ScanImports } from './scan-import.js';
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { checkLocalFileChanged } from '../ai/local-files.js';
import { classifyAuthorityUrl, urlKey } from '../ai/source-discovery.js';
import { assertSourceCapacity, combineExcerpts, renderExcerpts, groundChapterSources, reviewSourceHints, MAX_AUTO_SOURCES_PER_BOOK, SOURCE_PRIORITY, sourceLabel, verifyAndSanitizeNodeCitations } from '../ai/source-context.js';
import { filterReferences } from '../ai/source-text.js';
import { buildChunksForSource } from '../ai/source-chunks.js';
import { withFigureContext } from '../ai/figure-context.js';
import { languageOf, studyText, type Language, type StudyLanguages } from '../shared/language.js';
import { MissingItemError, studyLanguagesSchema, uiText } from '../languages.js';
import { SourceLanguages } from './source-languages.js';
import { examQuestionHits, lectureAnchors, lexicalLimit, localTopicTerms, recentPassages, requestedUpload, relevantMethods, retrievePassages, supplementMethods } from './passage-retrieval.js';
import type { SearchRewrite } from '../ai/search-rewrite.js';
import { topicPaper } from './topic-paper.js';
import { subquestion } from '../ai/review-location.js';
import { containsQuestion, materialRole, readerSelection } from '../ai/review-materials.js';
import { questionContext, requestsQuestionsOnly } from '../ai/review-paper.js';
export { buildChunksForSource, type SourceChunkInput } from '../ai/source-chunks.js';
import { sourceMetaWithSkeleton } from '../ai/source-skeleton.js';
import { getNodeRole } from '../ai/prompts.js';
import { exportLessonPlots } from '../ai/lesson-diagrams.js';
import { workedTitle } from '../shared/quiz.js';
import { currentQuiz, changedQuiz, exportQuizzes, quizPreview, type QuizEdit } from '../ai/quiz-blocks.js';
import { adaptationSnapshot, outlineSnapshot, verifiedDeletion, type DeleteConfirmation } from '../outline-snapshot.js';
import type {
  AnchorQuote,
  AnswerQuality,
  Book,
  BookReferenceAnchor,
  BookSource,
  SourceDocument,
  SourceDraft,
  BookSourceProvenance,
  BookSourceKind,
  BookSourceMeta,
  BookSummary,
  BranchStyle,
  Chapter,
  ChapterOutline,
  DiagnosticRecord,
  DiscoveredSourceCandidate,
  DiscussionTurn,
  FeynmanCheck,
  KnowledgeNode,
  LearningMode,
  MasteryStatus,
  NodeCitation,
  NodeRole,
  QuizAttempt,
  TokenUsage,
} from '../types.js';
import { readJsonFile } from './atomic-fs.js';
import { canLinkPages, exerciseSections, explicitDocumentRequest, explicitSelection, numberedRecall, repairTruncatedPlan } from '../ai/numbered-recall.js';
import { withExerciseContext } from '../ai/exercise-context.js';
import { SemanticIndex } from './semantic-index.js';
import type { Encoder } from '../ai/semantic-encoder.js';
import { ReviewEngine } from './review-engine.js';
import { archiveAnswer, getAnswer, interruptedMessages, recoverTurns, switchAnswer, type VersionChange } from './answers.js';
import { groundReview, hasReviewBody, selectReviewEvidence } from '../ai/review-evidence.js';
import { editedTarget, linkAddedMaterial, reviseGuide } from '../ai/review-revision.js';
import { prepareReviewChapter, studyOutline } from '../ai/review-plan.js';
import type { ReviewGuide } from '../types.js';
import { SourceFigures, searchText, searchSources, type FigureReader } from './source-figures.js';
import { SourceOriginals } from './source-originals.js';
import { uploadedDocumentFormat, type OriginalFormat } from '../shared/document-format.js';
import { figureNotice, figureRowPrefix, passageText, withoutPagePlaceholders } from '../shared/page-text.js';
import { isPaged } from './source-page-check.js';
import { extractPdfTextWithMeta } from '../ai/pdf-parser.js';
import { parseDocument } from '../ai/document-parser.js';
import { extractPptxTextWithMeta } from '../ai/pptx-parser.js';
import { buildFtsIndexText, buildFtsMatchQuery, openStudyBookDatabase } from './sqlite-db.js';

import { MAX_CHAPTERS_PER_BOOK, MAX_SOURCE_REFS } from '../source-limits.js';
import { newDocument, sourceSummary, SourceLibrary, type NewSource, type SourceProjection } from './source-library.js';

const BOOK_ID_RE = /^[a-zA-Z0-9_-]{4,80}$/;
export { MAX_CHAPTERS_PER_BOOK };

export function resolveSourceRefsToIds(
  refs: string[] | undefined,
  sources: BookSource[] = [],
  allowPositional = true,
): string[] | undefined {
  if (!refs) return undefined;
  const ids = refs
    .map((ref) => {
      if (allowPositional) {
        const index = /^S([1-9]\d*)$/.exec(ref);
        if (index) return sources[Number(index[1]) - 1]?.id;
      }
      return sources.find((source) => source.id === ref)?.id;
    })
    .filter((id): id is string => Boolean(id));
  return [...new Set(ids)].slice(0, MAX_SOURCE_REFS);
}

function sourceBindings(
  refs: string[] | undefined,
  sources: BookSource[] = [],
  allowPositional = true,
): Pick<Chapter, 'sourceRefs'> {
  const resolved = resolveSourceRefsToIds(refs, sources, allowPositional);
  return resolved === undefined ? {} : { sourceRefs: resolved };
}

function retainExerciseSources(chapter: Chapter, ids: string[]) {
  for (const part of chapter.outline?.parts ?? []) {
    if (part.exercise) part.exercise.sourceIds = part.exercise.sourceIds.filter(id=>ids.includes(id));
  }
}

function retainReviewSources(guide: ReviewGuide, refs: string[]) {
  const allowed = new Set(refs);
  guide.scopeSourceIds = guide.scopeSourceIds.filter(id => allowed.has(id));
  for (const m of guide.methods) {
    m.sourceIds = m.sourceIds.filter(id => allowed.has(id));
    if (m.questions) m.questions = m.questions.filter(q => allowed.has(q.sourceId));
    if (m.pages) m.pages = m.pages.filter(p => allowed.has(p.sourceId));
  }
}

function deletionError(zh: string, en: string, kind?: 'missing') {
  return kind === 'missing' ? new MissingItemError(zh, en) : new Error(uiText(zh, en));
}

function assertBookId(bookId: string): void {
  if (!BOOK_ID_RE.test(bookId)) {
    throw new Error(uiText('无效的书本 ID。', 'Invalid book ID.'));
  }
}

function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function recoverInterruptedBookInPlace(book: Book): boolean {
  let changed = false;
  for (const chapter of book.chapters) {
    if (chapter.status === 'generating') {
      chapter.status = 'error';
      chapter.errorMessage = studyText(book, ...interruptedMessages.chapter);
      changed = true;
    }
    for (const node of Object.values(chapter.nodes)) {
      if (recoverTurns(node.turns, book)) changed = true;
      if (node.status === 'streaming') {
        node.status = 'error';
        node.errorMessage = studyText(book, ...interruptedMessages.node);
        changed = true;
      }
      if (node.generationToken !== undefined) {
        delete node.generationToken;
        changed = true;
      }
    }
  }
  return changed;
}

function formatStudyBlocksForExport(markdown: string, quality?: AnswerQuality, study?: StudyLanguages & {learningMode?: LearningMode}): string {
  const exam = study?.learningMode === 'review';
  const quizzes = exportQuizzes(markdown, quality?.quizzes, study, exam);
  return exportLessonPlots(quizzes, study).replace(/(```|~~~)(?:reveal|think)\s*\n([\s\S]*?)\1/gi, (full, _fence: string, rawBody: string) => {
    try {
      const parsed = JSON.parse(rawBody.trim()) as Record<string, unknown>;
      const title = typeof parsed.title === 'string' ? parsed.title.trim() : '';
      const prompt = typeof parsed.prompt === 'string' ? parsed.prompt.trim() : '';
      const answer = typeof parsed.answer === 'string' ? parsed.answer.trim() : '';
      if (title && answer) {
        const out = [(exam ? studyText(study, '> **例题** ', '> **Example** ') : studyText(study, '> **思考与揭晓**：', '> **Think it through**: ')) + (exam ? workedTitle(title) : title)];
        if (prompt) out.push(`> ${prompt.replace(/\n/g, '\n> ')}`);
        out.push('>');
        out.push(studyText(study, '> **解析**：', '> **Explanation**: ') + answer.replace(/\n/g, '\n> '));
        return out.join('\n');
      }
    } catch {
      // Keep original fenced block if non-JSON
    }
    return full;
  });
}

export function stripTermMarkers(markdown: string, quality?: AnswerQuality, study?: StudyLanguages & {learningMode?: LearningMode}): string {
  // Match quiz checks before stripping term markers from the displayed text.
  const segments = formatStudyBlocksForExport(markdown, quality, study).split(/(```[\s\S]*?```|`[^`\n]+`)/g);
  const cleaned = segments
    .map((segment, idx) => (idx % 2 === 1 ? segment : segment.replace(/\[\[([^[\]\n]{1,60})\]\]/g, '$1')))
    .join('');
  const notes = quality?.review?.filter(n => n.status !== 'clear' && n.status !== 'corrected' && n.status !== 'deduction') ?? [];
  return [cleaned, ...notes.map(n =>
    studyText(study, '> **待核对** ', '> **Needs review** ') + n.name + ' · ' +
    (n.reason ?? studyText(study, '未完成核验', 'Verification incomplete')),
  )].join('\n\n');
}

/** 旧版单纯书本序列化。含学习记录的下载使用 BookStore.exportBackup。 */
export function exportBookJson(book: Book): string {
  const copy = structuredClone(book);
  protectSharedCopy(copy);
  return JSON.stringify(copy, null, 2) + '\n';
}

// Automatic source categories are also used for ranking. Localize only their display labels.
const englishCategories = new Map([
  ['开源教材', 'Open textbook'], ['开放论文', 'Open-access paper'], ['名校公开课', 'Open courseware'],
  ['官方文档', 'Official documentation'], ['公开文档', 'Public documentation'],
  ['公开一手资料', 'Public primary source'], ['百科参考', 'Encyclopedia'],
]);

export function exportBookMarkdown(book: Book): string {
  const text = (zh: string, en: string) => studyText(book, zh, en);
  const lines: string[] = [];
  lines.push(`# ${book.title}`);
  lines.push('');
  if (book.overview) {
    lines.push(`> ${book.overview}`);
    lines.push('');
  }
  if (book.background || book.goal) {
    if (book.background) lines.push(text('- **当前基础**：', '- **Background**: ') + book.background);
    if (book.goal) lines.push(text('- **学习侧重**：', '- **Study focus**: ') + book.goal);
    lines.push('');
  }
  if (book.referenceAnchors?.length) {
    lines.push(text('## 参照体系', '## Reference frameworks'), '');
    for (const anchor of book.referenceAnchors) {
      lines.push(`- **${sharedLabel(anchor.name, book)}** · ${sharedLabel(anchor.role, book)}`);
    }
    lines.push('', text(
      '> 以上为本书目录与脉络编排参照的经典体系（未挂载对应原件时不虚构页码与逐字引文）。',
      '> These works guided the structure of this book. Page numbers and direct quotations are included only when the originals are attached.',
    ), '');
  }
  if (book.sources && book.sources.length > 0) {
    lines.push(text('## 参考资料', '## Sources'));
    lines.push('');
    for (const src of book.sources) {
      const origin = sharedOrigin(src);
      const originSuffix = origin ? text(`（${origin}）`, ` (${origin})`) : '';
      let label = '';
      if (src.provenance && src.provenance !== 'user') {
        const category = src.meta?.authorityLabel || (src.provenance === 'auto-primary' ? '公开一手资料' : '百科参考');
        const description = text(sourceLabel(src.provenance, category), 'Automatically checked · ' + (englishCategories.get(category) ?? category));
        label = `[${sharedLabel(description, book)}] `;
      }
      const unit = text('字', src.charCount === 1 ? 'character' : 'characters');
      lines.push(`- ${label}**${sharedLabel(src.title, book)}**${originSuffix} · ${src.charCount} ${unit}`);
    }
    lines.push('');
  }

  lines.push(text('## 目录', '## Contents'));
  lines.push('');
  for (const chapter of book.chapters) {
    const followupCount = Object.values(chapter.nodes).reduce((count, node) =>
      count + (getNodeRole(node) === 'leaf' || node.question ? 1 : 0) + (node.turns?.length ?? 0), 0);
    const badge = chapter.status === 'ready'
      ? text(`已生成，${followupCount} 条追问`, `Ready, ${followupCount} follow-up${followupCount === 1 ? '' : 's'}`)
      : chapter.status === 'error' ? text('生成中断', 'Generation interrupted') : text('未生成', 'Not generated yet');
    lines.push(`${chapter.index}. **${chapter.title}**${text(`（${badge}）`, ` (${badge}) `)}— ${chapter.summary}`);
  }
  lines.push('');

  const renderDiscussion = (node: KnowledgeNode) => {
    for (const turn of node.turns ?? []) {
      lines.push(text('**追问**　', '**Follow-up**: ') + turn.question, '',
        stripTermMarkers(turn.content || text('_（暂未收到回答）_', '_No answer yet._'), turn.quality, book), '');
      if (turn.status !== 'ready') lines.push(text('_本轮尚未完成。_', '_This follow-up is incomplete._'), '');
    }
    if (node.feynman) {
      const result = node.feynman.passed ? text('已通过', 'Passed') : text('待完善', 'Needs work');
      lines.push(text(`> **我的复述**（${result}）：`, `> **In my own words** (${result}): `) + node.feynman.userExplanation);
      lines.push(text('> **AI 点评**：', '> **AI feedback**: ') + node.feynman.feedback, '');
    }
  };

  const renderLeafCluster = (chapter: Chapter, nodeId: string, depth: number): void => {
    const node = chapter.nodes[nodeId];
    if (!node) return;
    const headingLevel = Math.min(6, depth + 3);
    const prefix = '#'.repeat(headingLevel);
    const masteryTag = node.mastery === 'mastered' ? text(' [已掌握]', ' [Mastered]') : '';
    const leafKindLabel = node.branchStyle === 'divergent' ? text('发散探索：', 'Explore further: ') : text('子对话深挖：', 'A closer look: ');
    lines.push(`${prefix} ${leafKindLabel}${node.title}${masteryTag}`);
    lines.push('');
    if (node.anchor?.quote) {
      lines.push(text(`> 摘录：「${node.anchor.quote}」`, `> Excerpt: “${node.anchor.quote}”`));
      lines.push('');
    }
    if (node.question) {
      lines.push(text('**问题**：', '**Question**: ') + node.question);
      lines.push('');
    }
    lines.push(stripTermMarkers(node.content || text('_（暂无内容）_', '_No content yet._'), node.quality, book));
    lines.push('');
    renderDiscussion(node);
    for (const childId of node.childrenIds) {
      renderLeafCluster(chapter, childId, depth + 1);
    }
  };

  for (const chapter of book.chapters) {
    lines.push('---');
    lines.push('');
    lines.push(text(`## 第 ${chapter.index} 章：`, `## Chapter ${chapter.index}: `) + chapter.title);
    lines.push('');
    const rootNode = chapter.rootNodeId ? chapter.nodes[chapter.rootNodeId] : undefined;
    if (!rootNode) {
      lines.push(`_${chapter.summary}_`);
      lines.push('');
      lines.push(text('_（本章尚未生成讲解）_', '_The explanation for this chapter has not been generated yet._'));
      lines.push('');
      continue;
    }

    const visitedTrunks = new Set<string>();
    const exportTrunkBranch = (trunk: KnowledgeNode, stepNum: number, branchTag: string): void => {
      if (visitedTrunks.has(trunk.id)) return;
      visitedTrunks.add(trunk.id);

      if (stepNum > 1 || branchTag) {
        const labelPrefix = `${String(stepNum).padStart(2, '0')}${branchTag ? `-${branchTag}` : ''}`;
        lines.push(`### ${labelPrefix} · ${trunk.question || trunk.title}`);
        lines.push('');
      }
      lines.push(stripTermMarkers(trunk.content, trunk.quality, book));
      lines.push('');
      renderDiscussion(trunk);

      const leafIds = trunk.childrenIds.filter((cid) => {
        const child = chapter.nodes[cid];
        return child && getNodeRole(child) === 'leaf';
      });
      for (const leafId of leafIds) {
        renderLeafCluster(chapter, leafId, 1);
      }

      const childTrunks = trunk.childrenIds
        .map((cid) => chapter.nodes[cid])
        .filter((child): child is KnowledgeNode => Boolean(child && getNodeRole(child) === 'trunk'));

      if (childTrunks.length === 1) {
        exportTrunkBranch(childTrunks[0]!, stepNum + 1, branchTag);
      } else if (childTrunks.length > 1) {
        childTrunks.forEach((childTrunk, idx) => {
          const letter = String.fromCharCode(65 + idx);
          const nextTag = branchTag ? `${branchTag}.${letter}` : letter;
          exportTrunkBranch(childTrunk, stepNum + 1, nextTag);
        });
      }
    };

    exportTrunkBranch(rootNode, 1, '');
  }

  return lines.join('\n').trim() + '\n';
}

export interface NodeSearchHit {
  bookId: string;
  bookTitle: string;
  chapterId: string;
  chapterIndex: number;
  chapterTitle: string;
  nodeId: string;
  role: 'trunk' | 'leaf';
  title: string;
  mastery?: MasteryStatus;
  snippet: string;
}

export interface SourceChunkHit {
  chunkId: string;
  bookId: string;
  sourceId: string;
  sourceTitle: string;
  sourceKind: BookSourceKind;
  sourceOrigin?: string;
  provenance?: BookSourceProvenance;
  authorityLabel?: string;
  chunkIndex: number;
  pageNum?: number;
  lineStart?: number;
  lineEnd?: number;
  heading?: string;
  text: string;
  score: number;
}

function exampleKey(language: Language) {
  return language === 'en' ? 'example_book_en' : 'example_book';
}

export class BookStore {
  readonly #dataDir: string;
  readonly #dbPath: string;
  readonly #legacyBooksDir: string;
  readonly #legacyBackupDir: string;
  readonly #db: DatabaseSync;
  readonly #review: ReviewEngine;
  readonly #library: SourceLibrary;
  readonly #originals: SourceOriginals;
  readonly #draftCleanup: ReturnType<typeof setInterval>;
  readonly #bookQueues = new Map<string, Promise<unknown>>();
  #initPromise: Promise<void> | undefined;
  #closed = false;

  readonly #semantic?: SemanticIndex;

  readonly #figures: SourceFigures;
  readonly scans: ScanImports;
  readonly #languages: SourceLanguages;
  // A slow query rewrite can outlive an edit or removal of its source.
  readonly #sourceRevisions = new Map<string, number>();

  #sourceChanged(bookId: string) {
    this.#sourceRevisions.set(bookId, (this.#sourceRevisions.get(bookId) ?? 0) + 1);
  }
  constructor(dataDir: string, encoder?: Encoder, figureReader?: FigureReader) {
    this.#dataDir = dataDir;
    this.#dbPath = join(dataDir, 'study-book.db');
    this.#legacyBooksDir = join(dataDir, 'books');
    this.#legacyBackupDir = join(dataDir, 'books_backup_v1');
    this.#db = openStudyBookDatabase(this.#dbPath);
    this.scans = new ScanImports(this.#db);
    this.#review = new ReviewEngine(this.#db);
    this.#library = new SourceLibrary(this.#db);
    this.#languages = new SourceLanguages(this.#db);
    this.#originals = new SourceOriginals(this.#db, dataDir, id => this.#figures.schedule(id));
    this.#figures = new SourceFigures(this.#db,(format,digest)=>this.#originals.pathForIndex(format,digest),
      (bookId,sourceId,save)=>this.#runInTx(()=>{
        if (!save()) return;
        const src=this.#library.read(bookId,'full',sourceId)[0];
        if(src?.content) this.#indexSource(bookId,src,src.content,true);
      }),figureReader);
    this.#restoreChapterIndexes();
    this.#refreshEmptySlides();
    this.#refreshFigureIndexes();
    this.expireDrafts();
    this.#draftCleanup = setInterval(() => {
      try { this.expireDrafts(); } catch {
        console.warn(uiText('临时资料清理未完成，将在下一轮重试。', 'Temporary source cleanup was incomplete. LeafBook will try again at the next scheduled cleanup.'));
      }
    }, 60 * 60_000);
    this.#draftCleanup.unref();
    this.#runInTx(() => this.#recoverInterruptedRows());
    if (encoder) this.#semantic = new SemanticIndex(this.#db, encoder);
    this.#figures.schedule();
  }

  async waitForFigures(){ await this.#figures.idle(); }

  sourceIndex(bookId: string) {
    assertBookId(bookId);
    return this.#library.indexStatus(bookId,!!this.#semantic?.available,digest=>this.#figures.canRead(digest));
  }

  get dbPath(): string {
    return this.#dbPath;
  }

  get database(): DatabaseSync {
    return this.#db;
  }

  get reviewEngine(): ReviewEngine {
    return this.#review;
  }

  // Review endpoints can be the first request after a legacy library upgrade.
  async readyForReview(): Promise<ReviewEngine> {
    await this.#ensureMigrated();
    return this.#review;
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.scans.close();
    this.#figures.close();
    this.#semantic?.close();
    clearInterval(this.#draftCleanup);
    try {
      this.#db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      // ignore
    }
    this.#db.close();
  }

  #recoverInterruptedRows(): void {
    const now = new Date().toISOString();
    this.#db
      .prepare(
        `UPDATE chapters
         SET status = 'error',
             error_message = COALESCE(error_message,
               CASE WHEN (SELECT explanation_language FROM books WHERE id = chapters.book_id) IS NOT 'en' THEN ? ELSE ? END),
             updated_at = ?
         WHERE status = 'generating'`,
      )
      .run(...interruptedMessages.chapter, now);
    // A checkpoint saves prose but doesn't update search until generation finishes.
    // Older releases marked interruptions as errors without indexing that last text.
    const repair = !this.#db.prepare("SELECT 1 FROM schema_meta WHERE key='checkpoint_search_v1'").get();
    const interrupted = this.#db.prepare(`SELECT n.rowid, n.id, n.book_id, n.chapter_id, n.title, n.question,
        n.content, n.status, n.turns_json, b.explanation_language
      FROM nodes n JOIN books b ON b.id = n.book_id
      WHERE n.status = 'streaming' OR (n.turns_json IS NOT NULL AND n.generation_token IS NOT NULL)
      ${repair ? "OR n.status = 'error' OR EXISTS (SELECT 1 FROM json_each(n.turns_json) t WHERE json_extract(t.value,'$.status') = 'error')" : ''}`).all();
    for (const row of interrupted) {
      const turns: DiscussionTurn[] = row.turns_json ? JSON.parse(String(row.turns_json)) : [];
      const changed = recoverTurns(turns, { explanationLanguage: row.explanation_language === 'en' ? 'en' : 'zh-CN' });
      if (changed) {
        this.#db.prepare('UPDATE nodes SET turns_json=? WHERE rowid=?').run(JSON.stringify(turns), row.rowid!);
      }
      if (changed || row.status === 'streaming' || (repair && (row.status === 'error' || turns.some(t => t.status === 'error')))) {
        syncNodeFts(this.#db, String(row.book_id), String(row.chapter_id), {
          id: String(row.id), title: String(row.title), question: String(row.question ?? ''), content: String(row.content), turns,
        });
      }
    }
    if (repair) this.#db.exec("INSERT INTO schema_meta(key,value) VALUES ('checkpoint_search_v1','1')");
    this.#db
      .prepare(
        `UPDATE nodes
         SET status = 'error',
             error_message = COALESCE(error_message,
               CASE WHEN (SELECT explanation_language FROM books WHERE id = nodes.book_id) IS NOT 'en' THEN ? ELSE ? END),
             generation_token = NULL,
             updated_at = ?
         WHERE status = 'streaming'`,
      )
      .run(...interruptedMessages.node, now);
    // 重写只登记生成编号，原稿和原有状态一直有效。服务重启后注销旧请求。
    this.#db.prepare('UPDATE nodes SET generation_token = NULL WHERE generation_token IS NOT NULL').run();
  }

  async #ensureMigrated(): Promise<void> {
    this.#initPromise ??= this.#migrateLegacyJsonBooksOnce().catch((err) => {
      this.#initPromise = undefined;
      throw err;
    });
    return this.#initPromise;
  }

  /**
   * One-time, idempotent, lossless import of legacy `data/books/*.json` files into SQLite,
   * archiving originals safely into `data/books_backup_v1/` without ever deleting user data.
   */
  async #migrateLegacyJsonBooksOnce(): Promise<void> {
    if (!existsSync(this.#legacyBooksDir)) return;
    const entries = await readdir(this.#legacyBooksDir);
    const jsonFiles = entries.filter((f) => f.endsWith('.json') && !f.startsWith('.'));
    if (jsonFiles.length === 0) return;

    const checkExists = this.#db.prepare('SELECT 1 FROM books WHERE id = ?');
    for (const file of jsonFiles) {
      const legacyId = file.slice(0, -5);
      if (!BOOK_ID_RE.test(legacyId)) continue;
      const srcPath = join(this.#legacyBooksDir, file);
      let book: Book | undefined;
      try {
        book = await readJsonFile<Book>(srcPath);
      } catch {
        continue;
      }
      if (!book || !book.id || !BOOK_ID_RE.test(book.id)) continue;

      const alreadyInDb = checkExists.get(book.id);
      if (!alreadyInDb) {
        for (const ch of book.chapters) Object.assign(ch, sourceBindings(ch.sourceRefs, book.sources));
        recoverInterruptedBookInPlace(book);
        this.#writeBookTransaction(book);
      }

      // Safely move original JSON into backup directory so repeated boots are O(1) and original stays recoverable
      try {
        await mkdir(this.#legacyBackupDir, { recursive: true });
        const backupPath = join(this.#legacyBackupDir, file);
        if (!existsSync(backupPath)) {
          await rename(srcPath, backupPath);
        }
      } catch {
        // Leave original in place if move fails; idempotency check prevents duplicate import
      }
    }
  }

  #enqueue<T>(bookId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.#bookQueues.get(bookId) ?? Promise.resolve();
    const run = previous.then(task, task);
    const settled = run.then(() => undefined, () => undefined);
    this.#bookQueues.set(bookId, settled);
    void settled.finally(() => {
      if (this.#bookQueues.get(bookId) === settled) {
        this.#bookQueues.delete(bookId);
      }
    });
    return run;
  }

  #runInTx<T>(fn: () => T): T {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      this.#db.exec('COMMIT');
      return out;
    } catch (error) {
      try {
        this.#db.exec('ROLLBACK');
      } catch {
        // ignore rollback failure
      }
      throw error;
    }
  }

  // Rebuild derived data once for old PDF imports. Keep the original text,
  // hash, page/line anchors, attached files and saved answers unchanged.
  #restoreChapterIndexes(): void {
    const key = 'chapter_reference_boundary_v2';
    if (this.#db.prepare('SELECT 1 FROM schema_meta WHERE key=?').get(key)) return;
    this.#runInTx(() => {
      const rows = this.#db.prepare("SELECT book_id, id FROM sources WHERE instr(content,'<!-- ref-section:start -->')>0").all();
      for (const row of rows) {
        const bookId = String(row.book_id);
        const src = this.#library.read(bookId, 'full', String(row.id))[0];
        if (src?.content === undefined) continue;
        const { resumed, referencesExcludedCount } = filterReferences(src.content);
        if (!resumed) continue;
        const meta = sourceMetaWithSkeleton({ ...src, content: src.content, meta: { ...src.meta, referencesExcludedCount } });
        this.#db.prepare('UPDATE sources SET meta_json=? WHERE book_id=? AND id=?').run(JSON.stringify(meta), bookId, src.id);
        this.#indexSource(bookId, src, src.content, true);
      }
      this.#db.prepare("INSERT OR REPLACE INTO schema_meta(key,value) VALUES (?, '1')").run(key);
    });
  }

  // Earlier releases indexed the image-only placeholder as slide content.
  // Update those derived rows once so DB and in-memory chunk numbers agree.
  #refreshEmptySlides() {
    const key = 'ignore_empty_slides_v1';
    if (this.#db.prepare('SELECT 1 FROM schema_meta WHERE key=?').get(key)) return;
    this.#runInTx(() => {
      const rows = this.#db.prepare("SELECT DISTINCT book_id,source_id FROM source_chunks WHERE page_num IS NOT NULL AND (text LIKE '%未提取到%' OR text LIKE '%纯图片%' OR text LIKE '%没有文字%' OR text LIKE '%无可识别文字%')").all();
      for (const row of rows) {
        const bookId=String(row.book_id);
        const source=this.#library.read(bookId,'full',String(row.source_id))[0];
        if (source?.content && source.content!==withoutPagePlaceholders(source.content))
          this.#indexSource(bookId,source,source.content,true);
      }
      this.#db.prepare("INSERT OR REPLACE INTO schema_meta(key,value) VALUES (?, '1')").run(key);
    });
  }

  // All copies of a presentation share OCR results by digest. Retire the
  // old projections together before the reader can reuse any of them.
  #refreshFigureIndexes() {
    const key = 'figure_search_text_v2';
    const split = 'separate_figures_v1';
    const done = this.#db.prepare('SELECT 1 FROM schema_meta WHERE key=?');
    const hasVisibleText = !!done.get(key);
    if (hasVisibleText && done.get(split)) return;
    this.#runInTx(() => {
      const affected = this.#db.prepare(
        "SELECT book_id, source_id FROM source_figures WHERE extra_chars>0 UNION " +
        "SELECT book_id,source_id FROM source_chunks WHERE page_num IS NOT NULL AND heading IS NOT NULL AND instr(text,heading)=0"
      ).all();
      if (!hasVisibleText) this.#db.exec(`
        DELETE FROM source_figures WHERE (book_id, source_id) IN (
          SELECT book_id, source_id FROM source_pdf_links WHERE format='pptx'
        )
      `);
      // PDF pixels are unchanged. Reuse their OCR and only replace vectors
      // that previously included our annotation or row prefixes.
      const reset = this.#db.prepare(`
        UPDATE source_chunks SET e5_v1=NULL WHERE book_id=? AND source_id=?
        AND (instr(text, ?) OR instr(text, ?))
      `);
      for (const row of affected) {
        const bookId = String(row.book_id);
        const sourceId = String(row.source_id);
        if (!hasVisibleText) reset.run(bookId, sourceId, figureNotice, figureRowPrefix);
        const src = this.#library.read(bookId, 'full', sourceId)[0];
        if (src?.content !== undefined) this.#indexSource(bookId, src, src.content, true);
      }
      this.#db.prepare("INSERT OR REPLACE INTO schema_meta(key,value) VALUES (?, '1'), (?, '1')").run(key, split);
    });
  }

  #insertSourceWithChunks(bookId: string, src: BookSource, replacing = false): void {
    if (replacing) this.#sourceChanged(bookId);
    if (src.content === undefined) throw new Error(uiText('缺少资料原文，不能写入书库。', 'Cannot save this source to the library because its text is missing.'));
    this.#db
      .prepare(
        `INSERT INTO sources (id, book_id, title, kind, origin, content, char_count, meta_json, added_at, provenance)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(book_id, id) DO UPDATE SET
           content = excluded.content, char_count = excluded.char_count, meta_json = excluded.meta_json,
           provenance = excluded.provenance`,
      )
      .run(
        src.id,
        bookId,
        src.title,
        src.kind,
        src.origin ?? null,
        src.content,
        src.charCount,
        src.meta ? JSON.stringify(src.meta) : null,
        src.addedAt,
        src.provenance ?? 'user',
      );

    this.#indexSource(bookId, src, src.content, replacing);
  }

  #indexSource(bookId: string, src: BookSource, content: string, replacing: boolean): void {
    this.#languages.invalidate(bookId, src.id);
    // OCR can change chunk numbers without changing their text. Only reuse
    // embeddings of byte-identical passages from this exact document.
    const vectors = new Map<string, Uint8Array>();
    if (replacing) {
      const saved = this.#db.prepare('SELECT text,e5_v1 FROM source_chunks WHERE book_id=? AND source_id=? AND e5_v1 IS NOT NULL');
      for (const row of saved.iterate(bookId,src.id)) vectors.set(String(row.text), row.e5_v1 as Uint8Array);
      this.#db.prepare('DELETE FROM source_chunks WHERE book_id = ? AND source_id = ?').run(bookId, src.id);
      this.#db.prepare('DELETE FROM source_chunks_fts WHERE book_id = ? AND source_id = ?').run(bookId, src.id);
    }

    const paged = isPaged(src);
    const chunks = buildChunksForSource(searchText(this.#db,bookId,src.id,content));
    const insChunk = this.#db.prepare(
      `INSERT INTO source_chunks (id, book_id, source_id, chunk_index, page_num, line_start, line_end, heading, text, e5_v1)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insFts = this.#db.prepare(
      `INSERT INTO source_chunks_fts (chunk_id, book_id, source_id, title, heading, text)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    const indexedTitle = buildFtsIndexText(src.title);
    let firstRow = 0, lastRow = 0;
    for (const ch of chunks) {
      const chunkId = `${src.id}#${ch.chunkIndex}`;
      insChunk.run(
        chunkId,
        bookId,
        src.id,
        ch.chunkIndex,
        ch.pageNum ?? null,
        ch.lineStart ?? null,
        ch.lineEnd ?? null,
        ch.heading ?? null,
        ch.text,
        vectors.get(ch.text) ?? null,
      );
      const inserted = insFts.run(
        chunkId,
        bookId,
        src.id,
        indexedTitle,
        buildFtsIndexText(ch.heading ?? ''),
        buildFtsIndexText(passageText(ch.text)),
      );
      lastRow = Number(inserted.lastInsertRowid);
      firstRow ||= lastRow;
    }
    if (paged) this.#library.pageChecks.record(bookId, [src], firstRow, lastRow);
    else delete src.pageCheck;
    this.#semantic?.schedule();
  }

  #writeBookTransaction(book: Book, before?: Book, draft?: SourceDraft, history?: LearningHistory, afterInsert?: () => void): void {
    this.#runInTx(() => {
      if (draft) {
        this.#library.checkDraft(draft, 'summary');
        this.#db.prepare('UPDATE books SET draft_expires_at=NULL WHERE id=?').run(draft.id);
      }
      if (history && this.#db.prepare('SELECT 1 FROM books WHERE id = ?').get(book.id)) {
        throw new Error(uiText('新书编号冲突，已取消恢复，请重新导入。', 'The new book ID is already in use. Restore canceled. Import the backup again.'));
      }
      this.#db
        .prepare(
          `INSERT INTO books (id, title, background, goal, overview, learning_mode, focus_directive, explanation_language, exam_answer_language, diagnostic_json, reference_anchors_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             title = excluded.title,
             background = excluded.background,
             goal = excluded.goal,
             overview = excluded.overview,
             learning_mode = excluded.learning_mode,
             focus_directive = excluded.focus_directive,
             explanation_language = excluded.explanation_language,
             exam_answer_language = excluded.exam_answer_language,
             diagnostic_json = excluded.diagnostic_json,
             reference_anchors_json = excluded.reference_anchors_json,
             updated_at = excluded.updated_at`,
        )
        .run(
          book.id,
          book.title,
          book.background ?? null,
          book.goal ?? null,
          book.overview,
          book.learningMode ?? 'deep',
          book.focusDirective ?? null,
          languageOf(book),
          book.examAnswerLanguage ?? null,
          book.diagnostic ? JSON.stringify(book.diagnostic) : null,
          book.referenceAnchors ? JSON.stringify(book.referenceAnchors) : null,
          book.createdAt,
          book.updatedAt,
        );

      // Reconcile chapters & nodes cleanly in one atomic transaction
      writeChapterChanges(this.#db, book.id, before?.chapters ?? [], book.chapters);
      if (before) {
        if (!isDeepStrictEqual(before.sources, book.sources)) throw new Error(uiText('请通过资料管理修改原文。', 'Use the source manager to edit the source text.'));
      } else {
        for (const src of book.sources?.slice(draft?.sourceIds.length ?? 0) ?? []) {
          this.#insertSourceWithChunks(book.id, src);
        }
      }
      if (history) insertHistory(this.#db, book.id, history);
      afterInsert?.();
    });
  }

  #readChapters(bookId: string, onlyId?: string, nodeId?: string, generationChapter?: string): Chapter[] {
    const params = onlyId ? [bookId, onlyId] : [bookId];
    // Prompts use sibling titles/summaries and mastered labels, never their
    // answer bodies. Only the target chapter is passed to the write path.
    const outline = generationChapter ? 'CASE WHEN id=? THEN outline_json END AS outline_json' : 'outline_json';
    const chRows = this.#db
      .prepare(
        `SELECT id, idx, title, summary, key_concepts_json, status, archived, error_message, root_node_id, ${outline}, source_refs_json, updated_at
         FROM chapters WHERE book_id = ?${onlyId ? ' AND id = ?' : ''} ORDER BY idx ASC`,
      )
      .all(...(generationChapter ? [generationChapter, bookId] : params)) as Array<{
      id: string;
      idx: number;
      title: string;
      summary: string;
      key_concepts_json: string;
      status: Chapter['status'];
      archived: number;
      error_message: string | null;
      root_node_id: string | null;
      outline_json: string | null;
      source_refs_json: string | null;
      updated_at: string;
    }>;

    const bodies = ['question', 'content', 'feynman_json', 'citations_json', 'turns_json', 'quality_json', 'review_focus_json']
      .map(field => generationChapter
        ? `CASE WHEN selected THEN ${field} ELSE ${field === 'content' ? "''" : 'NULL'} END AS ${field}`
        : field).join(', ');
    const source = generationChapter
      ? '(SELECT *, chapter_id=? AS selected FROM nodes WHERE book_id=?) WHERE selected OR mastery=\'mastered\''
      : `nodes WHERE book_id = ?${onlyId ? ' AND chapter_id = ?' : ''}${nodeId ? ' AND id = ?' : ''}`;
    const nodeRows = this.#db
      .prepare(
        `SELECT id, chapter_id, parent_id, children_ids_json, kind, branch_style, outline_part_id, title,
                anchor_json, ${bodies}, status, mastery, error_message,
                generation_token, model_used, provider_used, usage_json, created_at, updated_at, answer_number, answer_count, generation_languages_json
         FROM ${source}`,
      )
      .all(...(generationChapter ? [generationChapter,bookId] : params), ...(nodeId ? [nodeId] : [])) as Array<{
      id: string;
      chapter_id: string;
      parent_id: string | null;
      children_ids_json: string;
      kind: KnowledgeNode['kind'];
      branch_style: KnowledgeNode['branchStyle'] | null;
      outline_part_id: string | null;
      title: string;
      anchor_json: string | null;
      question: string | null;
      content: string;
      status: KnowledgeNode['status'];
      mastery: MasteryStatus | null;
      feynman_json: string | null;
      citations_json: string | null;
      error_message: string | null;
      generation_token: string | null;
      model_used: string | null;
      provider_used: KnowledgeNode['providerUsed'] | null;
      usage_json: string | null;
      turns_json: string | null;
      quality_json: string | null;
      generation_languages_json: string | null;
      review_focus_json: string | null;
      answer_number: number;
      answer_count: number;
      created_at: string;
      updated_at: string;
    }>;

    const nodesByChapter = new Map<string, Record<string, KnowledgeNode>>();
    for (const row of nodeRows) {
      let bucket = nodesByChapter.get(row.chapter_id);
      if (!bucket) {
        bucket = {};
        nodesByChapter.set(row.chapter_id, bucket);
      }
      const anchor = parseJsonSafe<AnchorQuote | undefined>(row.anchor_json, undefined);
      const feynman = parseJsonSafe<FeynmanCheck | undefined>(row.feynman_json, undefined);
      const citations = parseJsonSafe<NodeCitation[] | undefined>(row.citations_json, undefined);
      const usage = parseJsonSafe<TokenUsage | undefined>(row.usage_json, undefined);
      const node: KnowledgeNode = {
        id: row.id,
        parentId: row.parent_id,
        childrenIds: parseJsonSafe<string[]>(row.children_ids_json, []),
        kind: row.kind,
        ...(row.branch_style ? { branchStyle: row.branch_style } : {}),
        ...(row.outline_part_id ? { outlinePartId: row.outline_part_id } : {}),
        title: row.title,
        ...(anchor ? { anchor } : {}),
        ...(row.question !== null ? { question: row.question } : {}),
        content: row.content,
        status: row.status,
        ...(row.mastery ? { mastery: row.mastery } : {}),
        ...(feynman ? { feynman } : {}),
        ...(citations ? { citations } : {}),
        ...(row.error_message !== null ? { errorMessage: row.error_message } : {}),
        ...(row.generation_token !== null ? { generationToken: row.generation_token } : {}),
        ...(row.model_used !== null ? { modelUsed: row.model_used } : {}),
        ...(row.provider_used ? { providerUsed: row.provider_used } : {}),
        ...(usage ? { usage } : {}),
        ...(row.quality_json ? { quality: JSON.parse(row.quality_json) } : {}),
        ...(row.review_focus_json ? {reviewFocus:JSON.parse(row.review_focus_json)} : {}),
        ...(row.generation_languages_json ? { generationLanguages: JSON.parse(row.generation_languages_json) } : {}),
        ...(row.turns_json ? { turns: JSON.parse(row.turns_json) } : {}),
        ...(row.answer_count > 1 ? { version:row.answer_number, versionCount:row.answer_count } : {}),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
      bucket[node.id] = node;
    }

    return chRows.map((ch) => {
      const outline = parseJsonSafe<ChapterOutline | undefined>(ch.outline_json, undefined);
      return {
        id: ch.id,
        index: ch.idx,
        title: ch.title,
        summary: ch.summary,
        keyConcepts: parseJsonSafe<string[]>(ch.key_concepts_json, []),
        ...(ch.source_refs_json ? { sourceRefs: parseJsonSafe<string[]>(ch.source_refs_json, []) } : {}),
        status: ch.status,
        ...(ch.archived ? { archived: true } : {}),
        ...(ch.error_message !== null ? { errorMessage: ch.error_message } : {}),
        ...(ch.root_node_id !== null ? { rootNodeId: ch.root_node_id } : {}),
        ...(outline && Array.isArray(outline.parts) ? { outline } : {}),
        nodes: nodesByChapter.get(ch.id) ?? {},
        updatedAt: ch.updated_at,
      };
    });
  }

  #readSources(bookId: string, projection: SourceProjection = 'full'): BookSource[] {
    return this.#library.read(bookId, projection);
  }

  #readBookFromDb(bookId: string, projection: SourceProjection = 'summary', generationChapter?: string): Book | undefined {
    const bRow = this.#db
      .prepare('SELECT id, title, background, goal, overview, learning_mode, focus_directive, explanation_language, exam_answer_language, diagnostic_json, reference_anchors_json, created_at, updated_at FROM books WHERE id = ? AND draft_expires_at IS NULL')
      .get(bookId) as
      | {
          id: string;
          title: string;
          background: string | null;
          goal: string | null;
          overview: string;
          learning_mode: LearningMode | null;
          focus_directive: string | null;
          explanation_language: Language | null;
          exam_answer_language: string | null;
          diagnostic_json: string | null;
          reference_anchors_json: string | null;
          created_at: string;
          updated_at: string;
        }
      | undefined;

    if (!bRow) return undefined;

    const chapters = this.#readChapters(bookId, undefined, undefined, generationChapter);
    const sources = this.#readSources(bookId, projection);
    const referenceAnchors = parseJsonSafe<BookReferenceAnchor[] | undefined>(bRow.reference_anchors_json, undefined);
    const diagnostic = parseJsonSafe<DiagnosticRecord | undefined>(bRow.diagnostic_json, undefined);

    return {
      id: bRow.id,
      title: bRow.title,
      ...(bRow.background !== null ? { background: bRow.background } : {}),
      ...(bRow.goal !== null ? { goal: bRow.goal } : {}),
      overview: bRow.overview,
      learningMode: bRow.learning_mode ?? 'deep',
      explanationLanguage: bRow.explanation_language ?? 'zh-CN',
      ...(bRow.exam_answer_language ? { examAnswerLanguage: bRow.exam_answer_language } : {}),
      ...(bRow.focus_directive ? { focusDirective: bRow.focus_directive } : {}),
      ...(diagnostic ? { diagnostic } : {}),
      ...(referenceAnchors ? { referenceAnchors } : {}),
      sources,
      createdAt: bRow.created_at,
      updatedAt: bRow.updated_at,
      chapters,
    };
  }

  /**
   * Pure SQLite aggregate shelf query — never loads chapter prose or 80K source blobs into RAM.
   */
  async listBooks(): Promise<BookSummary[]> {
    await this.#ensureMigrated();
    const example = this.#exampleId();
    const enExample = this.#exampleId('en');
    const rows = this.#db
      .prepare(
        `SELECT
           b.id,
           b.title,
           b.background,
           b.goal,
           b.overview,
           b.learning_mode,
           b.explanation_language,
           b.exam_answer_language,
           b.focus_directive,
           b.created_at,
           b.updated_at,
           (SELECT COUNT(*) FROM chapters c WHERE c.book_id = b.id) AS chapter_count,
           (SELECT COUNT(*) FROM chapters c WHERE c.book_id = b.id AND c.status = 'ready'
              AND NOT EXISTS (
                SELECT 1 FROM json_each(CASE WHEN json_valid(c.outline_json) THEN c.outline_json END, '$.parts') part
                LEFT JOIN nodes n ON n.book_id = c.book_id AND n.chapter_id = c.id
                  AND n.id = json_extract(part.value,'$.nodeId')
                WHERE n.status IS NOT 'ready'
                  AND (COALESCE(b.learning_mode,'deep') = 'deep'
                    OR (b.learning_mode = 'review' AND json_type(part.value,'$.exercise') = 'object'))
              )) AS generated_chapter_count,
           (SELECT COUNT(*) FROM nodes n WHERE n.book_id = b.id) AS total_nodes,
           (SELECT COUNT(*) FROM sources s WHERE s.book_id = b.id) AS source_count,
           (SELECT COUNT(*) FROM nodes n WHERE n.book_id = b.id AND n.role = 'leaf') AS total_leaf_count,
           (SELECT COUNT(*) FROM nodes n WHERE n.book_id = b.id AND n.role = 'leaf' AND n.mastery = 'mastered') AS mastered_leaf_count,
           (SELECT COUNT(*) FROM nodes n WHERE n.book_id = b.id AND n.mastery = 'mastered') AS mastered_node_count
         FROM books b WHERE b.draft_expires_at IS NULL
         ORDER BY b.updated_at DESC`,
      )
      .all() as Array<{
      id: string;
      title: string;
      background: string | null;
      goal: string | null;
      overview: string;
      created_at: string;
      updated_at: string;
      learning_mode: LearningMode | null;
      focus_directive: string | null;
      explanation_language: Language | null;
      exam_answer_language: string | null;
      chapter_count: number;
      generated_chapter_count: number;
      total_nodes: number;
      source_count: number;
      total_leaf_count: number;
      mastered_leaf_count: number;
      mastered_node_count: number;
    }>;

    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      ...(r.background !== null ? { background: r.background } : {}),
      ...(r.goal !== null ? { goal: r.goal } : {}),
      overview: r.overview,
      learningMode: r.learning_mode ?? 'deep',
      explanationLanguage: r.explanation_language ?? 'zh-CN',
      ...(r.exam_answer_language ? { examAnswerLanguage: r.exam_answer_language } : {}),
      ...(r.focus_directive ? { focusDirective: r.focus_directive } : {}),
      ...(r.id === example || r.id === enExample ? { isExample: true, exampleLanguage: r.id === enExample ? 'en' as const : 'zh-CN' as const } : {}),
      chapterCount: Number(r.chapter_count),
      generatedChapterCount: Number(r.generated_chapter_count),
      totalNodes: Number(r.total_nodes),
      sourceCount: Number(r.source_count),
      masteredNodeCount: Number(r.mastered_node_count),
      masteredLeafCount: Number(r.mastered_leaf_count),
      totalLeafCount: Number(r.total_leaf_count),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  async getBook(bookId: string, projection: SourceProjection = 'full'): Promise<Book | undefined> {
    assertBookId(bookId);
    await this.#ensureMigrated();
    return this.#enqueue(bookId, async () => this.#readBookFromDb(bookId, projection));
  }

  async getBookForPlanning(bookId: string) {
    const book = await this.getBook(bookId, 'outline');
    if (book?.learningMode !== 'review' || !book.sources?.length) return book;
    return { ...book, sources: this.#library.forReview(book.id, book.sources) };
  }

  reviewPreview(bookId: string, sourceId: string, budget: number) {
    return this.#library.reviewPreview(bookId, sourceId, budget);
  }

  async getBookSource(bookId: string, sourceId: string): Promise<SourceDocument | undefined> {
    assertBookId(bookId);
    await this.#ensureMigrated();
    return this.#enqueue(bookId, async () => this.#library.readOne(bookId, sourceId));
  }

  hasReviewPassage(bookId: string, source: Pick<BookSource,'id'>, pageNum: number, label: string) {
    for (const row of this.#library.chunks(bookId).scan(source.id,new Set([pageNum])))
      if (containsQuestion(row.text,label)) return true;
    return false;
  }

  async semanticHits(book: Book, queries: string[], refs?: string[]) {
    const allowed = refs && new Set(refs);
    const sources = (book.sources ?? []).filter(s => !allowed || allowed.has(s.id));
    if (!this.#semantic) return [];
    const results = [];
    for (let i=0; i<queries.length; i+=12) {
      const batch=queries.slice(i,i+12);
      const groups=await this.#semantic.search(book.id, sources, batch);
      results.push(...batch.map((_,j)=>groups[j]??[]));
    }
    return results;
  }

  planExercises(book: Book, chapter: Chapter, budget: number) {
    return exerciseSections(book.sources ?? [], chapter, this.#library.chunks(book.id), budget, book);
  }

  exerciseSources(book: Book, chapter: Chapter, batch: NonNullable<ChapterOutline['parts'][number]['exercise']>, budget: number) {
    const ids = batch.sourceIds.filter(id => chapter.sourceRefs?.includes(id));
    const context = ids.length && numberedRecall(searchSources(this.#db, book.id, book.sources ?? []),
      ids, { kind:'problem', numbers:batch.numbers }, budget, this.#library.chunks(book.id), false, book);
    if (!context || context.problemNumbers?.length !== batch.numbers.length)
      throw new Error(uiText('本节对应的作业或题号已变化，请核对本章资料后重试。',
        'This section’s assignment or question numbers changed. Check the linked sources and retry.'));
    return context;
  }

  repairNumberedPlan(book:Book,chapter:Chapter){
    return book.learningMode==='review' && repairTruncatedPlan(book.sources??[],chapter,this.#library.chunks(book.id),book);
  }

  async groundSources(
    book: Book,
    query: string,
    budget: number,
    refs?: string[],
    summary?: string,
    guide?: ReviewGuide,
    question?: string,
    chapter?: Chapter,
    rewrite?: SearchRewrite,
    topic?: string,
    selectedText?: string,
    previous?: NodeCitation[],
    priorFocus?: KnowledgeNode['reviewFocus'],
  ) {
    this.#figures.prioritize(book.id,refs);
    const revision = this.#sourceRevisions.get(book.id);
    const paperOnly = requestsQuestionsOnly(book, chapter, question);
    const checked = (answer: import('../ai/source-context.js').GroundedSourceContext) => {
      if (revision !== this.#sourceRevisions.get(book.id)) throw new Error(uiText('资料已变化，请刷新后重试。', 'The sources have changed. Refresh and try again.'));
      if (paperOnly) return questionContext(answer, book.sources ?? [], this.#library.chunks(book.id));
      return answer;
    };
    const sources = searchSources(this.#db,book.id,book.sources ?? []);
    const review = book.learningMode === 'review' && guide?.methods.length ? guide : undefined;
    const index = this.#library.reviewIndex(book.id, (terms, ids) => this.searchSourceChunks(book.id, terms, 18, ids));
    if (review && question === undefined) {
      if (this.#semantic) index.related = (queries,ids) => this.semanticHits(book,queries,ids);
      // A new guide anchor can decide whether a lesson has enough evidence.
      // Without a local consistency check use the existing page-by-page lookup.
      if (rewrite && this.#semantic?.available && !paperOnly) {
        index.supplement = tasks => supplementMethods({
          bookId: book.id, docs: sources, semantic: this.#semantic, languages: this.#languages, rewrite,
          lexical: (terms, ids) => this.searchSourceChunks(book.id,terms,lexicalLimit,ids),
        }, tasks);
      }
      return checked(await groundReview(sources, review, query, budget, refs, index, paperOnly));
    }
    const locked = guide?.restricted || !!book.focusDirective && /只(?:看|用|查|按|根据|限)|仅(?:限|用|看)|排除|忽略|不(?:查|用|要)|\b(?:only|without|skip|exclude|ignore)\b/i.test(book.focusDirective);
    const upload = !locked && book.learningMode === 'review' && question
      ? requestedUpload(sources,question,selectedText,chapter) : undefined;
    if (question && book.learningMode==='review' && !explicitSelection(question) && !paperOnly && !locked) {
      const reader=this.#library.chunks(book.id);
      const topic=await topicPaper({sources,question,selectedText,chapter,priorFocus,previous,guide:review,reader,
        search: (doc,text)=>retrievePassages({
          bookId:book.id,docs:[doc],question:text,semantic:this.#semantic,languages:this.#languages,rewrite,
          lexical:(q,ids)=>this.searchSourceChunks(book.id,q,lexicalLimit,ids),
        }),
      });
      if (topic) {
        const evidence=numberedRecall(sources,[topic.doc.id],{kind:'problem',numbers:[topic.number],part:subquestion(question)},
          budget,reader,false,book);
        if (evidence) return checked(evidence);
      }
    }
    if (question && (!upload || explicitSelection(question) || /同一(?:道)?题|同题|same (?:problem|question)/i.test(question))) {
      const explicit = explicitDocumentRequest(sources,question,budget,this.#library.chunks(book.id),chapter,paperOnly,book,{
        selectedText, refs, previous, priorFocus, restricted:locked, neighbor:index.neighbor, excluded:guide?.excluded,
        pagesOnly:book.learningMode !== 'review',
      });
      if (explicit) return checked(explicit);
    }
    const selection = book.learningMode === 'review' ? explicitSelection(upload?.text ?? question ?? query) : undefined;
    // "How did the lecturer explain this condition?" needs terms from the
    // original exercise, never an invented explanation from a previous reply.
    const focus = priorFocus?.length === 1 ? priorFocus[0] : undefined;
    const requestedPart=question && subquestion(question);
    if (book.learningMode === 'review' && focus && question && !paperOnly && !selection &&
        /课堂|课上|课件|讲义|老师|\b(?:lecturer?|slides?|in class|teacher)\b/i.test(question) &&
        (requestedPart || /这|那|上述|刚才|本题|该题|\b(?:it|this|that|these|here)\b/i.test(question))) {
      const controls = readerSelection(sources,question);
      const permitted = (s:BookSource,i:number) => s.kind!=='local-file' &&
        (!locked || !!refs?.includes(s.id)) && !controls.omitted.has(i+1);
      const doc = sources.find((s,i)=>s.id===focus.sourceId && permitted(s,i) &&
        (!focus.sourceHash || focus.sourceHash===s.meta?.contentHash));
      if (doc && !controls.requested.size) {
        const docs=sources.filter((s,i)=>permitted(s,i) && s.id!==doc.id &&
          (materialRole(s.title)==='讲义' || s.meta?.docFormat==='pptx'));
        const original = numberedRecall(sources,[doc.id],{kind:'problem',numbers:[focus.number],
          pages:focus.pages,part:requestedPart || focus.part,pageOnly:focus.pageOnly},Math.min(4000,Math.floor(budget/2)),
          this.#library.chunks(book.id),true,book);
        if (requestedPart && original && !original.reviewFocus?.length) return checked(original);
        const stem = original && questionContext(original,sources,this.#library.chunks(book.id));
        const terms = stem?.citations.map(c=>c.snippet).join(' ').slice(0,600);
        const includeStem=requestedPart && stem?.citations.length && canLinkPages(question);
        // A named concept takes priority over the exercise's introductory text.
        // Only the reader's own question may go to the search translator.
        const concept=question.replace(/老师|课上|课堂|课件|讲义|教材|上面|怎么|如何|解释|说明|讲解|这[个道种]?|那[个道种]?|本题|该题|条件|刚才|[在中的讲说呢]|[，？。!！?,.]|\b(?:how|does?|did|our|the|teacher|lecturer?|slides?|in|class|explain|this|that|condition|it)\b/gi,' ').trim();
        const specific=/\p{L}{2}/u.test(concept);
        const anchors = specific && review ? await lectureAnchors(docs,review,concept,index) : [];
        const lecture = anchors.length ? anchors : docs.length && (specific || terms) ? await retrievePassages({
          bookId:book.id, docs, question:specific ? concept : terms!, rewrite:specific ? rewrite : undefined,
          semantic:this.#semantic, languages:this.#languages,
          lexical:(text,scope)=>this.searchSourceChunks(book.id,text,lexicalLimit,scope),
        }) : [];
        const body = lecture.filter(hit=>hasReviewBody(hit.text) &&
          !/^(?:#+\s*)?(?:any questions|questions|thank you|thanks|谢谢|有问题吗)[!。?？！\s]*$/i.test(hit.text.trim()) &&
          !(hit.pageNum===1 && /^(?:#+\s*)?(?:lecture|chapter|课件|第.{1,4}讲)[\s\d.]*$/im.test(hit.text) &&
            !/[。:：=]|[a-z]{3,}\s+[a-z]+[.?!]/i.test(hit.text)) &&
          !review?.excluded.some(term=>containsQuestion(hit.text,term)));
        const linked=body.filter(h=>refs?.includes(h.sourceId));
        const evidence = renderExcerpts(sources,(linked.length ? linked : body).slice(0,4).map(h=>({...h,
          sourceIndex:sources.findIndex(s=>s.id===h.sourceId)+1})),budget-(includeStem ? stem!.promptText.length+2 : 0),true);
        if (!evidence.citations.length) evidence.promptText = studyText(book,
          '未在可用讲义中找到本题条件的依据，请说明缺口，不要推测老师的说法。',
          'No matching lecture passage was found. Do not attribute a claim to the teacher.');
        if (includeStem) {
          evidence.promptText=stem!.promptText+'\n\n'+evidence.promptText;
          evidence.citations.unshift(...stem!.citations);
        }
        return checked({...evidence,reviewFocus:requestedPart ? original?.reviewFocus : [focus]});
      }
    }
    const newer = !locked && !upload && !selection && !paperOnly && review && question && chapter && refs?.length
      ? await recentPassages(sources,chapter,question,selectedText,(terms,ids)=>this.searchSourceChunks(book.id,terms,18,ids))
      : [];
    const extra = newer.length ? renderExcerpts(sources,withExerciseContext(newer,index.neighbor,guide?.excluded).map(hit=>({
      ...hit, sourceIndex:sources.findIndex(s=>s.id===hit.sourceId)+1,
    })),Math.floor(budget / 4),true) : undefined;
    const main = await groundChapterSources(
      sources,
      query,
      budget - (extra ? extra.promptText.length + 2 : 0),
      upload ? [upload.source.id] : refs,
      async (_terms, ids) => {
        const scope = ids ?? sources.map(s => s.id);
        const docs = ids ? sources.filter(s=>ids.includes(s.id)) : sources;
        const exam = review && question && !paperOnly
          ? examQuestionHits(docs, review, upload?.text ?? question, index.locate) : [];
        const focused = review && !upload ? relevantMethods(review,question || query) : [];
        const aliases = upload && review ? localTopicTerms(review,upload.text) : [];
        const primary = aliases.length ? await this.searchSourceChunks(book.id,aliases.join(' '),12,scope) : [];
        const methods = focused.length ? focused : review?.methods.length === 1 ? review.methods : [];
        const anchors = !upload && review && methods.length
          ? await selectReviewEvidence(sources, { ...review, methods, restricted: true }, question || query, budget, scope, index, paperOnly)
          : undefined;
        const verified = anchors?.selected.filter(hit => focused.some(m =>
          (!m.sourceIds.length || m.sourceIds.includes(hit.sourceId)) &&
          m.queries.some(term => term.trim().length >= 3 && hit.text.toLowerCase().includes(term.toLowerCase()))));
        const ranked = await retrievePassages({
          bookId: book.id, docs,
          question: question || topic || chapter?.title || query,
          context: query, chapterTitle: question && chapter?.title, verified, selectedText,
          lexical: (text, scope) => this.searchSourceChunks(book.id, text, lexicalLimit, scope),
          semantic: this.#semantic, languages: this.#languages, rewrite: selection || paperOnly ? undefined : rewrite,
        });
        const matches = [...primary,...exam,...ranked];
        const hits = withFigureContext(book.learningMode === 'review' && !paperOnly
          ? withExerciseContext(matches, index.neighbor, guide?.excluded) : matches, index.neighbor);
        if (anchors) {
          const { selected, titles } = anchors;
          if (selected.length) {
            const combined = [];
            for (let i = 0; i < Math.max(hits.length, selected.length); i++) {
              if (hits[i]) combined.push(hits[i]!);
              if (selected[i]) combined.push(selected[i]!);
            }
            // Title-only pages are pointers for checking a diagram, never
            // primary evidence for the generated lesson.
            return [...combined, ...titles];
          }
        }
        return hits.length ? hits : this.#library.sampleChunks(book.id, sources, ids);
      },
      async ids => ids.flatMap(id => this.#library.forSearch(book.id, id)),
      reviewSourceHints(book, query, summary),
      question,
      guide?.restricted,
      selection ? (ids,room) => numberedRecall(sources,ids,selection,room,this.#library.chunks(book.id),paperOnly,book,
        question && canLinkPages(question) ? {neighbor:index.neighbor,excluded:guide?.excluded} : undefined)
        ?? (question ? {citations:[],usedFts:false,promptText:'本轮未定位到指定的题号或页码，请核对标注。不要用其他题目或页面代替。'} : undefined)
        : undefined,
      paperOnly,
    );
    return checked(extra?.citations.length ? combineExcerpts(main,extra) : main);
  }

  // Manual checks may only consult the stored locations the displayed answer
  // cited. Do not rescan local folders or silently read updated files.
  citedText(book: Book, citations: NodeCitation[]): string {
    const excerpts: string[] = [];
    let room = 18_000;
    for (const c of citations) {
      const source = book.sources?.find(s => s.id === c.sourceId);
      if (!source || (c.sourceHash && c.sourceHash !== source.meta?.contentHash)) continue;
      const byPage = c.pageNum !== undefined;
      if (!byPage && c.lineStart === undefined) continue;
      const rows = this.#db.prepare(`SELECT text,line_start, line_end FROM source_chunks
        WHERE book_id=? AND source_id=? AND ${byPage ? 'page_num=?' : 'line_end>=? AND line_start<=?'}
        ORDER BY chunk_index`).iterate(book.id, c.sourceId, ...(byPage ? [c.pageNum!] : [c.lineStart!, c.lineEnd ?? c.lineStart!]));
      let body = '';
      for (const row of rows) {
        let part = String(row.text);
        if (!byPage) part = part.split('\n').slice(Math.max(0, c.lineStart! - Number(row.line_start)), (c.lineEnd ?? c.lineStart!) - Number(row.line_start) + 1).join('\n');
        if (body.length + part.length > room) break;
        body += (body ? '\n' : '') + part;
      }
      if (!body || !c.snippet.trim() || !body.replace(/\s/g, '').includes(c.snippet.replace(/\s/g, ''))) continue;
      const excerpt = '【[' + c.tag + '] ' + source.title + '】\n' + body;
      if (excerpt.length + 2 > room) continue;
      room -= excerpt.length + 2; excerpts.push(excerpt);
    }
    return excerpts.join('\n\n');
  }

  getOriginalFile(bookId: string, sourceId: string, format: OriginalFormat) {
    assertBookId(bookId);
    return this.#originals.original(bookId, sourceId, format);
  }

  async attachOriginalFile(bookId: string, sourceId: string, format: OriginalFormat, bytes: Buffer, confirmImages = false) {
    const previous = await this.getBookSource(bookId, sourceId);
    if (!previous) throw new MissingItemError('找不到该资料，可能已被移除。', 'Source not found. It may have been removed.');
    if (uploadedDocumentFormat(previous) !== format) {
      throw new Error(uiText(
        '只能为已上传的 ' + format.toUpperCase() + ' 资料补选原件。',
        `You can only reattach the original file for an uploaded ${format.toUpperCase()} source.`,
      ));
    }
    const scan = format === 'pdf' && previous.meta?.scanDigest;
    if (scan) {
      // For a photo the digest covers the generated PDF, just like the archived file.
      const image = bytes.toString('latin1', 0, 8) === '\x89PNG\r\n\x1a\n' ? 'png'
        : bytes[0] === 0xff && bytes[1] === 0xd8 ? 'jpeg' : undefined;
      if (image) {
        const { pdf } = await parseDocument({ format: image, bytes, title: previous.title });
        bytes = Buffer.from(pdf.buffer, pdf.byteOffset, pdf.byteLength);
      }
      if (createHash('sha256').update(bytes).digest('hex') !== scan)
        throw new Error(uiText('扫描件与导入时不同，请选择当时的原件。', 'Choose the same scanned file that you originally imported.'));
    }
    const parsed = scan ? {content:previous.content,meta:previous.meta!,pageCount:previous.meta!.pageCount}
      : format === 'pdf' ? await extractPdfTextWithMeta(bytes, previous.title, previous)
      : await extractPptxTextWithMeta(bytes, previous.title);
    if ('slideCount' in parsed) {
      // The extracted text includes ordered page markers, notes and placeholders for image-only slides.
      const counts = [previous.meta?.slideCount, previous.meta?.pageCount];
      if (counts.some(count => count !== undefined && count !== parsed.slideCount) ||
          previous.content.replace(/\r\n?/g, '\n').normalize('NFC') !== parsed.content.normalize('NFC')) {
        throw new Error(uiText(
          '幻灯片张数、正文或讲师备注与现有资料不一致。请选择当时上传的 PPTX，已有资料和引用已保留。',
          'The slide count, text, or speaker notes differ from the saved source. Choose the original PPTX file. Your sources and citations are unchanged.',
        ));
      }
      if (!parsed.hasText && !confirmImages) return { confirmImageSlides: parsed.slideCount };
    }
    return this.#enqueue(bookId, async () => {
      const source = this.#library.readOne(bookId, sourceId);
      if (!source || source.content !== previous.content || source.meta?.scanDigest !== previous.meta?.scanDigest ||
          uploadedDocumentFormat(source) !== format) {
        throw new Error(uiText('资料已变化，请刷新后再补选原件。', 'The source has changed. Refresh before selecting the original file again.'));
      }
      return this.#originals.save(source, bytes, original => this.#runInTx(() => {
        if (!original) throw new Error(uiText('请选择原件。', 'Choose the original file.'));
        this.#originals.link(bookId, source, original);
        // Only legacy PDF extraction needs a refresh. Linking slides never rewrites citations or chunks.
        if (format === 'pdf' && (source.content !== parsed.content || source.meta?.docFormat !== 'pdf' || !source.meta.pageCount)) {
          source.content = parsed.content;
          source.charCount = parsed.content.length;
          source.meta = { ...source.meta, ...parsed.meta };
          this.#insertSourceWithChunks(bookId, source, true);
        } else if ('slideCount' in parsed && (!source.meta?.slideCount || !source.meta.pageCount || !source.meta.docFormat)) {
          source.meta = { ...parsed.meta, ...source.meta, docFormat: 'pptx', pageCount: parsed.slideCount, slideCount: parsed.slideCount };
          this.#db.prepare('UPDATE sources SET meta_json=? WHERE book_id=? AND id=?')
            .run(JSON.stringify(source.meta), bookId, sourceId);
          this.#library.pageChecks.record(bookId, [source]);
        }
        return { source: sourceSummary(source) };
      }));
    });
  }

  async stageSource(draftId: string | undefined, file: NewSource, bytes?: Buffer) {
    if (file.kind !== 'file' && file.kind !== 'text') throw new Error(uiText('请上传文本或文档。', 'Upload text or a document.'));
    await this.#ensureMigrated();
    const source = newDocument({ ...file, id: undefined, provenance: 'user' }, new Date().toISOString());
    return this.#originals.save(source, bytes, original => this.#runInTx(() => {
      const id = this.#library.startOrExtend(draftId, Date.now());
      this.#library.checkRoom(id);
      this.#insertSourceWithChunks(id, source);
      if (original) this.#originals.link(id, source, original);
      return { draftId: id, source: sourceSummary(source) };
    }));
  }

  listDraft(id: string) {
    return this.#library.listDraft(id);
  }

  async readDraft(draft: SourceDraft, review = false) {
    const sources = this.#library.checkDraft(draft, 'outline');
    return review ? this.#library.forReview(draft.id, sources) : sources;
  }

  async removeDraftSource(id: string, sourceId: string): Promise<void> {
    this.#runInTx(() => this.#library.removeFromDraft(id, sourceId));
    this.#originals.collect();
  }

  expireDrafts(now = Date.now()): void {
    this.scans.expire();
    this.#runInTx(() => this.#library.expire(now));
    this.#originals.collect();
  }

  async exportBackup(bookId: string): Promise<BookBackup | undefined> {
    assertBookId(bookId);
    await this.#ensureMigrated();
    return this.#enqueue(bookId, async () => {
      checkBackupSize(this.#db, bookId);
      // 备份始终需要所有章节、节点和资料的全文，不能用按需加载的阅读视图。
      const book = this.#readBookFromDb(bookId, 'full');
      return book && readBackup(this.#db, book, MAX_CHAPTERS_PER_BOOK);
    });
  }

  #exampleId(language: Language = 'zh-CN') {
    return this.#db.prepare('SELECT value FROM schema_meta WHERE key=?').get(exampleKey(language))?.value as string | undefined;
  }

  // Run after legacy migration, before serving the shelf. The marker survives
  // deletion so opening the app again never reverses a user's choice.
  async openExample(reason: 'startup' | 'requested', language: Language = 'zh-CN'): Promise<Book | undefined> {
    await this.#ensureMigrated();
    return this.#enqueue('example:install', async () => {
      const previous = this.#exampleId(language);
      if (reason === 'startup' && (previous !== undefined || this.#exampleId(language === 'en' ? 'zh-CN' : 'en') !== undefined)) return;
      if (previous) {
        const saved = this.#readBookFromDb(previous, 'summary');
        if (saved) return saved;
      }
      const mark = this.#db.prepare('INSERT OR REPLACE INTO schema_meta (key,value) VALUES (?,?)');
      if (reason === 'startup' && this.#db.prepare('SELECT 1 FROM books WHERE draft_expires_at IS NULL LIMIT 1').get()) {
        mark.run(exampleKey(language), '');
        return;
      }

      // Only read the three fixed, bundled assets, never a path supplied by a backup.
      const folder = new URL('../../../examples/bounds/', import.meta.url);
      const [json, scope, practice] = await Promise.all([
        readFile(new URL(language === 'en' ? 'study-book.en.json' : 'study-book.json', folder), 'utf8'),
        readFile(new URL('scope.pdf', folder)),
        readFile(new URL('practice.pdf', folder)),
      ]);
      const id = 'book_' + randomUUID().replace(/-/g, '').slice(0, 12);
      const { backupVersion, quizAttempts, reviewCards, answerVersions, ...book } =
        prepareBackup(JSON.parse(json), MAX_CHAPTERS_PER_BOOK, id);
      const [first, second] = book.sources ?? [];
      if (first?.origin !== 'scope.pdf' || second?.origin !== 'practice.pdf' || book.learningMode !== 'review') {
        throw new Error(uiText('随附示例书与原件不匹配。', 'The sample book does not match the bundled source files.'));
      }
      return this.#originals.save(first, scope, left => this.#originals.save(second, practice, right => {
        if (!left || !right) throw new Error(uiText('示例书缺少原件。', 'The original files for the sample book are missing.'));
        this.#writeBookTransaction(book, undefined, undefined, { quizAttempts, reviewCards, answerVersions }, () => {
          this.#originals.link(id, first, left);
          this.#originals.link(id, second, right);
          mark.run(exampleKey(language), id);
        });
        return this.#readBookFromDb(id, 'summary');
      }));
    });
  }

  async restoreBackup(input: unknown): Promise<Book> {
    await this.#ensureMigrated();
    const id = 'book_' + randomUUID().replace(/-/g, '').slice(0, 12);
    const { backupVersion, quizAttempts, reviewCards, answerVersions, ...book } = prepareBackup(input, MAX_CHAPTERS_PER_BOOK, id);
    recoverInterruptedBookInPlace(book);
    this.#writeBookTransaction(book, undefined, undefined, { quizAttempts, reviewCards, answerVersions });
    return book;
  }

  async createBook(input: StudyLanguages & {
    title: string;
    background?: string;
    goal?: string;
    overview: string;
    learningMode?: LearningMode;
    focusDirective?: string;
    diagnostic?: DiagnosticRecord;
    referenceAnchors?: BookReferenceAnchor[];
    sources?: NewSource[];
    sourceDraft?: SourceDraft;
    chapters: Array<{ title: string; summary: string; keyConcepts: string[]; sourceRefs?: string[]; review?: ReviewGuide }>;
  }): Promise<Book> {
    await this.#ensureMigrated();
    if (!input.chapters.length || input.chapters.length > MAX_CHAPTERS_PER_BOOK) {
      throw new Error(uiText(
        `请保留至少一章，最多 ${MAX_CHAPTERS_PER_BOOK} 章。请调整目录后再试。`,
        `A book needs 1 to ${MAX_CHAPTERS_PER_BOOK} chapters. Adjust the outline and try again.`,
      ));
    }
    const id = input.sourceDraft?.id ?? `book_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const now = new Date().toISOString();
    const staged = input.sourceDraft ? this.#library.checkDraft(input.sourceDraft, 'summary') : [];
    const initialSources = [...staged, ...(input.sources ?? []).map(s => newDocument(s, now))];
    assertSourceCapacity(initialSources);
    if (new Set(initialSources.map(source => source.id)).size !== initialSources.length) throw new Error(uiText('同一本书的资料编号不能重复。', 'Source IDs must be unique within a book.'));
    const book: Book = {
      id,
      title: input.title.trim(),
      ...(input.background?.trim() ? { background: input.background.trim() } : {}),
      ...(input.goal?.trim() ? { goal: input.goal.trim() } : {}),
      overview: input.overview.trim(),
      ...(input.focusDirective?.trim() ? { focusDirective: input.focusDirective.trim() } : {}),
      learningMode: input.learningMode ?? 'deep',
      ...studyLanguagesSchema.parse({ explanationLanguage: input.explanationLanguage ?? 'zh-CN',
        ...(input.examAnswerLanguage ? { examAnswerLanguage: input.examAnswerLanguage } : {}) }),
      ...(input.diagnostic ? { diagnostic: input.diagnostic } : {}),
      ...(input.referenceAnchors ? { referenceAnchors: input.referenceAnchors } : {}),
      sources: initialSources,
      createdAt: now,
      updatedAt: now,
      chapters: input.chapters.map((ch, idx) => ({
        id: `ch_${randomUUID().replace(/-/g, '').slice(0, 10)}`,
        index: idx + 1,
        ...sourceBindings(ch.sourceRefs, initialSources),
        ...(ch.review && input.learningMode === 'review'
          ? { outline: studyOutline(ch.review, ch.title, ch.summary, initialSources, now) } : {}),
        title: ch.title.trim(),
        summary: ch.summary.trim(),
        keyConcepts: ch.keyConcepts.map((k) => k.trim()).filter(Boolean),
        status: 'pending',
        nodes: {},
        updatedAt: now,
      })),
    };
    return this.#enqueue(id, async () => {
      this.#writeBookTransaction(book, undefined, input.sourceDraft);
      return structuredClone(book);
    });
  }

  /**
   * Serialized Read-Modify-Write transaction for a single book.
   * Skips DB write completely when updater leaves the book unchanged (zero no-op disk writes).
   */
  async mutateBook<T>(bookId: string, updater: (book: Book) => T | Promise<T>): Promise<{ book: Book; result: T }> {
    assertBookId(bookId);
    await this.#ensureMigrated();
    return this.#enqueue(bookId, async () => {
      const book = this.#readBookFromDb(bookId);
      if (!book) throw new MissingItemError('找不到对应的书本。', 'Book not found.');
      const before = structuredClone(book);
      const result = await updater(book);
      if (!isDeepStrictEqual(before, book)) {
        book.updatedAt = new Date().toISOString();
        this.#writeBookTransaction(book, before);
      }
      return { book: structuredClone(book), result };
    });
  }

  /** 生成时保留全书目录和已掌握概念，只读写本章的完整正文。 */
  async prepareGeneration<T>(bookId: string, chapterId: string, update: (chapter: Chapter, book: Book) => T): Promise<{book: Book; result: T}> {
    assertBookId(bookId);
    await this.#ensureMigrated();
    return this.#enqueue(bookId, async () => this.#runInTx(() => {
      const book = this.#readBookFromDb(bookId,'summary',chapterId);
      const chapter = book?.chapters.find(ch => ch.id === chapterId);
      if (!book || !chapter) throw new MissingItemError('找不到对应的章节。', 'Chapter not found.');
      const previous = structuredClone(chapter);
      const result = update(chapter, book);
      if (!isDeepStrictEqual(previous, chapter)) {
        book.updatedAt = this.#persistChapter(bookId, previous, chapter);
      }
      return { book, result };
    }));
  }

  /** 成功、失败都在写事务中核对本次生成编号。旧请求不能覆盖重试，更不能复活已移除的节点。 */
  async finishGeneration<T>(
    bookId: string, chapterId: string, nodeId: string, token: string,
    update: (chapter: Chapter, node: KnowledgeNode) => T,
    expectedStatus: KnowledgeNode['status'] = 'streaming',
    archive?: {turnId?: string},
  ): Promise<T | undefined> {
    assertBookId(bookId);
    await this.#ensureMigrated();
    return this.#enqueue(bookId, async () => this.#runInTx(() => {
      const chapter = this.#readChapters(bookId, chapterId)[0];
      const node = chapter?.nodes[nodeId];
      if (!chapter || !node || node.status !== expectedStatus || node.generationToken !== token) return;
      const previous = structuredClone(chapter);
      delete node.generationToken;
      if (archive) archiveAnswer(this.#db,bookId,chapterId,node,archive.turnId);
      const result = update(chapter, node);
      this.#persistChapter(bookId, previous, chapter);
      return result;
    }));
  }

  async #editAnswer(bookId: string, chapterId: string, nodeId: string, edit: (node: KnowledgeNode) => void) {
    assertBookId(bookId);
    await this.#ensureMigrated();
    return this.#enqueue(bookId, async () =>
      this.#runInTx(() => {
        const chapter = this.#readChapters(bookId, chapterId)[0];
        const node = chapter?.nodes[nodeId];
        if (!chapter || !node) throw new MissingItemError('找不到该节点。', 'Node not found.');
        if (node.generationToken || node.status === 'streaming')
          throw new Error(uiText('请先等待本节点生成结束，或停止生成。', 'Wait for this node to finish generating or stop generation first.'));
        const previous = structuredClone(chapter);
        edit(node);
        node.updatedAt = chapter.updatedAt = new Date().toISOString();
        if (chapter.rootNodeId === node.id) {
          chapter.status = node.status === 'error' ? 'error' : 'ready';
          if (node.errorMessage) chapter.errorMessage = node.errorMessage;
          else delete chapter.errorMessage;
        }
        this.#persistChapter(bookId, previous, chapter);
        return node;
      }),
    );
  }

  // Recheck inside the book's write queue, including edits started before a mode change.
  #requirePractice(bookId: string) {
    const book = this.#db.prepare('SELECT learning_mode FROM books WHERE id = ?').get(bookId);
    if (book?.learning_mode === 'review') throw new Error(uiText(
      '本书已切到复习档，未记录作答。请刷新后查看讲解。', 'This book is now in Exam review. No answer was recorded. Refresh to see the explanation.'));
  }

  async changeQuiz(bookId: string, chapterId: string, nodeId: string, edit: QuizEdit, signal: AbortSignal) {
    return this.#editAnswer(bookId, chapterId, nodeId, node => {
      signal.throwIfAborted();
      this.#requirePractice(bookId);
      const answer = getAnswer(node, edit.turnId);
      const change = changedQuiz(answer, edit);
      archiveAnswer(this.#db, bookId, chapterId, node, edit.turnId);
      answer.content = change.content;
      answer.quality = change.quality;
      answer.updatedAt = new Date().toISOString();
      if (edit.usage) answer.usage = edit.usage;
    });
  }

  selectAnswerVersion(bookId: string, chapterId: string, nodeId: string, change: VersionChange) {
    return this.#editAnswer(bookId, chapterId, nodeId, node =>
      switchAnswer(this.#db, bookId, chapterId, node, change),
    );
  }

  deleteDiscussionTurn(bookId: string, chapterId: string, nodeId: string, turnId: string, updatedAt: string) {
    return this.#editAnswer(bookId, chapterId, nodeId, node => {
      const turn = node.turns?.find(t => t.id === turnId);
      if (!turn) throw new MissingItemError('找不到这轮追问。', 'Follow-up not found.');
      if (turn.updatedAt !== updatedAt) throw new Error(uiText('这轮追问已变化，请刷新后重新确认。', 'This follow-up has changed. Refresh and confirm again.'));
      node.turns = node.turns!.filter(t => t.id !== turnId);
      if (!node.turns.length) delete node.turns;
      this.#db
        .prepare('DELETE FROM answer_versions WHERE book_id=? AND chapter_id=? AND node_id=? AND turn_id=?')
        .run(bookId, chapterId, nodeId, turnId);
    });
  }

  #persistChapter(bookId: string, previous: Chapter, chapter: Chapter): string {
    const now = new Date().toISOString();
    writeChapterChanges(this.#db, bookId, [previous], [chapter]);
    this.#db.prepare('UPDATE books SET updated_at = ? WHERE id = ?').run(now, bookId);
    return now;
  }

  /**
   * A single-row streaming checkpoint guarded strictly by `generationToken` so a stale checkpoint
   * can NEVER overwrite a newer retry or completed node.
   */
  async checkpointStreamingNode(
    bookId: string,
    chapterId: string,
    nodeId: string,
    generationToken: string,
    partialContent: string,
    turnId?: string,
    available: NodeCitation[] = [],
  ): Promise<boolean> {
    assertBookId(bookId);
    await this.#ensureMigrated();
    return this.#enqueue(bookId, async () => {
      const now = new Date().toISOString();
      const { sanitizedMarkdown, verifiedCitations } = verifyAndSanitizeNodeCitations(partialContent, available);
      const citations = JSON.stringify(verifiedCitations);
      if (turnId) {
        // Retrying an empty earlier reply must not checkpoint into a later turn.
        const updated = this.#db.prepare(`UPDATE nodes SET turns_json=json_set(turns_json,
            '$[' || t.key || '].content', ?, '$[' || t.key || '].citations', json(?)), updated_at=?
          FROM (SELECT e.key FROM nodes n, json_each(n.turns_json) AS e
            WHERE n.book_id=? AND n.chapter_id=? AND n.id=? AND n.generation_token=?
              AND json_extract(e.value,'$.id')=? AND json_extract(e.value,'$.status')='streaming') AS t
          WHERE book_id=? AND chapter_id=? AND id=? AND generation_token=?`)
          .run(sanitizedMarkdown, citations, now, bookId, chapterId, nodeId, generationToken, turnId, bookId, chapterId, nodeId, generationToken);
        return updated.changes > 0;
      }
      const info = this.#db
        .prepare(
          `UPDATE nodes
           SET content = ?, citations_json = ?, updated_at = ?
           WHERE book_id = ? AND chapter_id = ? AND id = ? AND generation_token = ? AND status = 'streaming'`,
        )
        .run(sanitizedMarkdown, citations, now, bookId, chapterId, nodeId, generationToken);
      return Number(info.changes) > 0;
    });
  }

  async deleteBook(bookId: string): Promise<boolean> {
    assertBookId(bookId);
    await this.#ensureMigrated();
    return this.#enqueue(bookId, async () => {
      const info = this.#runInTx(() => {
        this.#db.prepare('DELETE FROM nodes_fts WHERE book_id = ?').run(bookId);
        this.#db.prepare('DELETE FROM source_chunks_fts WHERE book_id = ?').run(bookId);
        return this.#db.prepare('DELETE FROM books WHERE id = ?').run(bookId);
      });
      this.#sourceChanged(bookId);
      this.#originals.collect();
      return Number(info.changes) > 0;
    });
  }

  async updateOutline(
    bookId: string,
    patch: {
      title?: string;
      background?: string;
      goal?: string;
      overview?: string;
      chapters?: Array<{ id?: string; title: string; summary: string; keyConcepts?: string[]; sourceRefs?: string[] }>;
      baseOutline?: string;
      deleteChapters?: Array<DeleteConfirmation & { id: string }>;
    },
    options?: { allowDeletePopulated?: boolean },
  ): Promise<Book> {
    const { book } = await this.mutateBook(bookId, async (current) => {
      if (patch.title !== undefined && !patch.title.trim()) throw new Error(uiText('书名不能为空。', 'Enter a book title.'));
      if (patch.chapters?.some(ch => !ch.title.trim())) throw new Error(uiText('章节标题不能为空。', 'Enter a title for each chapter.'));
      if (patch.chapters && (patch.chapters.length < 1 || patch.chapters.length > MAX_CHAPTERS_PER_BOOK)) {
        throw new Error(uiText(`请保留至少一章，最多 ${MAX_CHAPTERS_PER_BOOK} 章。`, `Keep 1 to ${MAX_CHAPTERS_PER_BOOK} chapters.`));
      }
      if (patch.deleteChapters?.length && !patch.chapters) throw new Error(uiText('删除章节时请提交完整目录。', 'Include the full outline when deleting chapters.'));
      if (patch.baseOutline !== undefined && patch.baseOutline !== outlineSnapshot(current)) {
        throw new Error(uiText('目录已变化，请刷新后重新编辑。', 'The outline has changed. Refresh and edit it again.'));
      }
      if (patch.chapters) {
        const existingById = new Map(current.chapters.map((ch) => [ch.id, ch]));
        const retained = new Set<string>();
        for (const { id } of patch.chapters) {
          if (id === undefined) continue;
          if (!existingById.has(id)) throw new Error(uiText('目录中有不存在的章节，请刷新后重新编辑。', 'A chapter in the outline no longer exists. Refresh and edit the outline again.'));
          if (retained.has(id)) throw new Error(uiText('目录中不能重复使用同一章节。', 'A chapter can appear only once in the outline.'));
          retained.add(id);
        }
        const removed = current.chapters.filter(ch => !retained.has(ch.id));
        if (options?.allowDeletePopulated === false) {
          const populated = removed.find(ch => Object.keys(ch.nodes).length);
          if (populated) throw new Error(uiText(
            `自动调整目录不得删除已生成的章节「${populated.title}」。`,
            `Automatic outline changes cannot remove “${populated.title}” because it already has generated content.`,
          ));
        }
        if (patch.baseOutline === undefined) throw new Error(uiText('缺少原目录，请刷新后重新编辑。', 'The original outline is missing. Refresh and edit it again.'));
        if (removed.length !== (patch.deleteChapters?.length ?? 0)) {
          throw new Error(uiText('删除范围与确认的章节不一致，请重新编辑目录。', 'The chapters selected for deletion differ from those you confirmed. Edit the outline again.'));
        }
        const confirmations = new Map(patch.deleteChapters?.map(item => [item.id, item]));
        for (const chapter of removed) {
          await verifiedDeletion(chapter, confirmations.get(chapter.id), undefined, deletionError);
        }

        const now = new Date().toISOString();
        current.chapters = patch.chapters.map((item, idx) => {
          const prev = item.id ? existingById.get(item.id) : undefined;
          if (prev) {
            const next:Chapter={
              ...prev,
              ...sourceBindings(item.sourceRefs, current.sources),
              index: idx + 1,
              title: item.title.trim(),
              summary: item.summary.trim(),
              keyConcepts: item.keyConcepts ? item.keyConcepts.map((k) => k.trim()).filter(Boolean) : prev.keyConcepts,
              updatedAt: now,
            };
            retainExerciseSources(next,next.sourceRefs??[]);
            if (current.learningMode==='review' && (!prev.outline || prev.outline.review)) {
              const target=editedTarget(current,next,prev);
              if (target) next.sourceRefs=target.refs;
              const changedBinding = !isDeepStrictEqual(prev.sourceRefs,next.sourceRefs);
              const changedContent = prev.title!==next.title || prev.summary!==next.summary ||
                !isDeepStrictEqual(prev.keyConcepts,next.keyConcepts);
              if (changedContent || changedBinding) reviseGuide(current,next,target ? undefined : prev);
              if (target || changedBinding) linkAddedMaterial(current,next,
                target?.refs ?? (next.sourceRefs??[]).filter(id=>!prev.sourceRefs?.includes(id)),
                this.#library.chunks(current.id),target?.numbers);
              if (changedBinding && next.outline?.review) {
                next.outline.review.restricted=true;
                retainReviewSources(next.outline.review,next.sourceRefs??[]);
              }
            }
            return next;
          }
          const created:Chapter={
            id: `ch_${randomUUID().replace(/-/g, '').slice(0, 10)}`,
            index: idx + 1,
            title: item.title.trim(),
            ...sourceBindings(item.sourceRefs, current.sources),
            summary: item.summary.trim(),
            keyConcepts: (item.keyConcepts ?? []).map((k) => k.trim()).filter(Boolean),
            status: 'pending',
            nodes: {},
            updatedAt: now,
          };
          const target=editedTarget(current,created);
          if (target) {
            created.sourceRefs=target.refs;
            reviseGuide(current,created);
            linkAddedMaterial(current,created,target.refs,this.#library.chunks(current.id),target.numbers);
          }
          return created;
        });
      }
      if (patch.title !== undefined) current.title = patch.title.trim();
      if (patch.background !== undefined) {
        if (patch.background.trim()) current.background = patch.background.trim();
        else delete current.background;
      }
      if (patch.goal !== undefined) {
        if (patch.goal.trim()) current.goal = patch.goal.trim();
        else delete current.goal;
      }
      if (patch.overview !== undefined) current.overview = patch.overview.trim();
    });
    return book;
  }

  async deleteNodeSubtree(
    bookId: string, chapterId: string, nodeId: string, confirmation: DeleteConfirmation,
  ): Promise<{ book: Book; deletedIds: string[] }> {
    const { book, result } = await this.mutateBook(bookId, async (current) => {
      const chapter = current.chapters.find((ch) => ch.id === chapterId);
      if (!chapter) throw new MissingItemError('找不到对应的章节。', 'Chapter not found.');
      const nodes = await verifiedDeletion(chapter, confirmation, nodeId, deletionError);
      const toDelete = nodes.map(n => n.id);
      const target = nodes[0]!;
      const parent = target.parentId ? chapter.nodes[target.parentId] : undefined;
      if (parent) {
        parent.childrenIds = parent.childrenIds.filter((cid) => cid !== nodeId);
      }
      const deletedSet = new Set(toDelete);
      for (const id of toDelete) {
        delete chapter.nodes[id];
      }
      for (const survivor of Object.values(chapter.nodes)) {
        if (survivor.anchor?.sourceNodeId && deletedSet.has(survivor.anchor.sourceNodeId)) {
          delete survivor.anchor.sourceNodeId;
        }
      }
      if (chapter.outline?.parts) {
        for (const part of chapter.outline.parts) {
          if (part.nodeId && deletedSet.has(part.nodeId)) {
            delete part.nodeId;
          }
        }
      }
      chapter.updatedAt = new Date().toISOString();
      return toDelete;
    });
    return { book, deletedIds: result };
  }

  async updateNode(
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
  ): Promise<{ book?: Book; node: KnowledgeNode }> {
    assertBookId(bookId);
    await this.#ensureMigrated();
    return this.#enqueue(bookId, async () => {
      const structuralChange = patch.kind !== undefined || patch.branchStyle !== undefined || patch.parentId !== undefined;
      const chapter = this.#readChapters(bookId, chapterId, structuralChange ? undefined : nodeId)[0];
      if (!chapter) throw new MissingItemError('找不到对应的章节。', 'Chapter not found.');
      const node = Object.hasOwn(chapter.nodes, nodeId) ? chapter.nodes[nodeId] : undefined;
      if (!node) throw new MissingItemError('找不到对应的知识节点。', 'Node not found.');

      const nextTitle = patch.title !== undefined ? patch.title.trim() : node.title;
      if (patch.title !== undefined && !nextTitle) throw new Error(uiText('节点标题不能为空。', 'Enter a node title.'));
      const nextMastery = patch.mastery !== undefined ? patch.mastery : node.mastery;

      if (!structuralChange) {
        const changed = nextTitle !== node.title || nextMastery !== node.mastery;
        if (changed) {
          const now = new Date().toISOString();
          node.title = nextTitle;
          if (nextMastery !== undefined) node.mastery = nextMastery;
          node.updatedAt = now;
          chapter.updatedAt = now;

          this.#runInTx(() => {
            this.#db
              .prepare(
                `UPDATE nodes SET title = ?, mastery = ?, updated_at = ?
                 WHERE book_id = ? AND chapter_id = ? AND id = ?`,
              )
              .run(node.title, node.mastery ?? null, now, bookId, chapterId, nodeId);
            this.#db
              .prepare('UPDATE chapters SET updated_at = ? WHERE book_id = ? AND id = ?')
              .run(now, bookId, chapterId);
            this.#db.prepare('UPDATE books SET updated_at = ? WHERE id = ?').run(now, bookId);
            if (patch.title !== undefined) {
              syncNodeFts(this.#db, bookId, chapterId, node);
            }
            if (patch.mastery === 'mastered') {
              this.#review.enqueueConceptRetention({
                bookId,
                chapterId,
                nodeId,
                concept: node.anchor?.quote || node.title,
                summary: node.content.replace(/\[\[([^[\]\n]{1,60})\]\]/g, '$1').trim(),
              });
            }
          });
        }
        return { node };
      }

      // Structural edits touch only this chapter and its affected parents.
      const previous = structuredClone(chapter);
      if (node.status === 'streaming' || node.generationToken) {
        throw new Error(uiText('该节点正在生成中，请等待完成后再转换或移动。', 'This node is still being generated. Wait until it finishes before changing its type or moving it.'));
      }
      const isRoot = chapter.rootNodeId === nodeId || node.parentId === null;
      if (isRoot) {
        throw new Error(uiText('章节根节点不能更改类型或移动位置。', 'You cannot move the root node of a chapter or change its type.'));
      }

      const currentRole = getNodeRole(node);
      const nextRole: NodeRole = patch.kind !== undefined ? patch.kind : currentRole;

      const findOwningTrunk = (startId: string | null): string | undefined => {
        const seen = new Set<string>();
        let cur = startId;
        while (cur && !seen.has(cur)) {
          seen.add(cur);
          const candidate = Object.hasOwn(chapter.nodes, cur) ? chapter.nodes[cur] : undefined;
          if (!candidate) break;
          if (getNodeRole(candidate) === 'trunk') return candidate.id;
          cur = candidate.parentId;
        }
        return chapter.rootNodeId;
      };

      const isDescendant = (candidateId: string, ancestorId: string): boolean => {
        const seen = new Set<string>();
        let cur: string | null = candidateId;
        while (cur && !seen.has(cur)) {
          if (cur === ancestorId) return true;
          seen.add(cur);
          cur = Object.hasOwn(chapter.nodes, cur) ? (chapter.nodes[cur]?.parentId ?? null) : null;
        }
        return false;
      };

      let targetParentId: string | null = node.parentId;
      if (patch.parentId !== undefined) {
        if (!Object.hasOwn(chapter.nodes, patch.parentId)) {
          throw new MissingItemError('找不到目标父节点。', 'The selected parent node was not found.');
        }
        if (patch.parentId === nodeId || isDescendant(patch.parentId, nodeId)) {
          throw new Error(uiText('不能把节点移动到自身或其子节点下面。', 'You cannot move a node under itself or one of its descendants.'));
        }
        targetParentId = patch.parentId;
      } else if (currentRole === 'leaf' && nextRole === 'trunk') {
        targetParentId = findOwningTrunk(node.parentId) ?? chapter.rootNodeId ?? node.parentId;
      }

      if (!targetParentId || !Object.hasOwn(chapter.nodes, targetParentId)) {
        throw new Error(uiText('目标父节点无效。', 'The selected parent node is invalid.'));
      }
      const targetParent = chapter.nodes[targetParentId]!;
      if (nextRole === 'trunk' && getNodeRole(targetParent) !== 'trunk') {
        throw new Error(uiText('主线节点只能挂在主线节点之下。', 'A main path node can only be placed under another main path node.'));
      }

      // Demoting a trunk to leaf: guard against breaking downstream child trunks
      if (currentRole === 'trunk' && nextRole === 'leaf') {
        const hasChildTrunks = node.childrenIds.some((cid) => {
          const child = chapter.nodes[cid];
          return Boolean(child && getNodeRole(child) === 'trunk');
        });
        if (hasChildTrunks) {
          throw new Error(uiText('该主线节点下面已有后续路线，请先处理下游主线后再转为旁支。', 'Move the remaining main path sections before turning this node into a branch.'));
        }
        if (node.outlinePartId && chapter.outline?.parts) {
          for (const part of chapter.outline.parts) {
            if (part.id === node.outlinePartId && part.nodeId === nodeId) {
              delete part.nodeId;
            }
          }
        }
        delete node.outlinePartId;
      }

      const now = new Date().toISOString();
      const oldParentId = node.parentId;

      if (oldParentId !== targetParentId) {
        if (node.anchor && !node.anchor.sourceNodeId && oldParentId) {
          node.anchor = { ...node.anchor, sourceNodeId: oldParentId };
        }
        if (oldParentId && Object.hasOwn(chapter.nodes, oldParentId) && chapter.nodes[oldParentId]) {
          chapter.nodes[oldParentId]!.childrenIds = chapter.nodes[oldParentId]!.childrenIds.filter((cid) => cid !== nodeId);
          chapter.nodes[oldParentId]!.updatedAt = now;
        }
        if (!targetParent.childrenIds.includes(nodeId)) {
          targetParent.childrenIds.push(nodeId);
        }
        targetParent.updatedAt = now;
        node.parentId = targetParentId;
      }

      node.title = nextTitle;
      if (nextMastery !== undefined) node.mastery = nextMastery;

      if (nextRole === 'trunk') {
        node.kind = 'trunk';
        delete node.branchStyle;
        if (currentRole === 'leaf') {
          delete node.outlinePartId;
        }
      } else {
        node.kind = 'leaf';
        if (patch.branchStyle !== undefined) {
          node.branchStyle = patch.branchStyle;
        } else if (!node.branchStyle) {
          node.branchStyle = 'child';
        }
      }

      node.updatedAt = now;
      chapter.updatedAt = now;

      this.#runInTx(() => this.#persistChapter(bookId, previous, chapter));
      if (patch.mastery === 'mastered') {
        this.#review.enqueueConceptRetention({
          bookId,
          chapterId,
          nodeId,
          concept: node.anchor?.quote || node.title,
          summary: node.content.replace(/\[\[([^[\]\n]{1,60})\]\]/g, '$1').trim(),
        });
      }

      return { book: this.#readBookFromDb(bookId)!, node };
    });
  }

  async renameNode(bookId: string, chapterId: string, nodeId: string, title: string): Promise<{ node: KnowledgeNode }> {
    return this.updateNode(bookId, chapterId, nodeId, { title });
  }

  async saveFeynmanCheck(
    bookId: string,
    chapterId: string,
    nodeId: string,
    check: FeynmanCheck,
    expectedContent?: string,
  ): Promise<{ node: KnowledgeNode }> {
    assertBookId(bookId);
    await this.#ensureMigrated();
    return this.#enqueue(bookId, async () => {
      const chapter = this.#readChapters(bookId, chapterId, nodeId)[0];
      if (!chapter) throw new MissingItemError('找不到对应的章节。', 'Chapter not found.');
      const node = Object.hasOwn(chapter.nodes, nodeId) ? chapter.nodes[nodeId] : undefined;
      if (!node) throw new MissingItemError('找不到对应的知识节点。', 'Node not found.');

      this.#requirePractice(bookId);
      if (expectedContent !== undefined && node.content !== expectedContent) {
        throw new Error(uiText('讲解已更新，请对照新内容重新复述。', 'The explanation has changed. Read the new version and explain it again in your own words.'));
      }
      const now = new Date().toISOString();
      const nextMastery: MasteryStatus = check.passed ? 'mastered' : 'digesting';
      node.feynman = check;
      // Failing a re-check on a previously mastered node demotes it back to digesting
      node.mastery = nextMastery;
      node.updatedAt = now;
      chapter.updatedAt = now;

      this.#runInTx(() => {
        this.#db
          .prepare(
            `UPDATE nodes SET feynman_json = ?, mastery = ?, updated_at = ?
             WHERE book_id = ? AND chapter_id = ? AND id = ?`,
          )
          .run(JSON.stringify(check), nextMastery, now, bookId, chapterId, nodeId);
        this.#db
          .prepare('UPDATE chapters SET updated_at = ? WHERE book_id = ? AND id = ?')
          .run(now, bookId, chapterId);
        this.#db.prepare('UPDATE books SET updated_at = ? WHERE id = ?').run(now, bookId);
        this.#review.upsertFromFeynman({
          bookId,
          chapterId,
          nodeId,
          concept: node.anchor?.quote || node.title,
          passed: check.passed,
          feedback: check.feedback,
          referenceExcerpt: node.content.replace(/\[\[([^[\]\n]{1,60})\]\]/g, '$1').trim(),
        });
      });

      return { node };
    });
  }

  async supplementChapter(
    bookId: string, chapterId: string, expectedTitle: string, candidates: DiscoveredSourceCandidate[],
  ): Promise<{ book: Book; attached: string[] }> {
    assertBookId(bookId);
    await this.#ensureMigrated();
    return this.#enqueue(bookId, async () => this.#runInTx(() => {
      const book = this.#readBookFromDb(bookId);
      const chapter = book?.chapters.find(ch => ch.id === chapterId);
      if (!book || !chapter || chapter.title !== expectedTitle) {
        throw new Error(uiText('章节已变化，请回到当前章节重新查找。', 'The chapter has changed. Return to the chapter and search again.'));
      }
      const sources = book.sources ??= [];
      const byUrl = new Map(sources.filter(s => s.kind === 'url' && s.origin && classifyAuthorityUrl(s.origin))
        .map(s => [urlKey(s.origin!), s]));
      const refs = new Set(chapter.sourceRefs);
      const attached: string[] = [];
      const now = new Date().toISOString();
      let slots = MAX_AUTO_SOURCES_PER_BOOK - sources.filter(s => s.provenance?.startsWith('auto-')).length;
      for (const candidate of candidates) {
        if (attached.length === 2 || refs.size >= MAX_SOURCE_REFS) break;
        if (candidate.provenance !== 'auto-primary' || !candidate.content.trim() ||
            classifyAuthorityUrl(candidate.url)?.provenance !== 'auto-primary') continue;
        const key = urlKey(candidate.url);
        let source = byUrl.get(key);
        if (!source) {
          if (slots <= 0) continue;
          const input = {
            title: candidate.title, kind: 'url' as const, origin: candidate.url, content: candidate.content,
            provenance: candidate.provenance,
            meta: { authorityLabel: candidate.authorityLabel, domain: candidate.domain,
              ...(candidate.pageCount ? { docFormat: 'pdf' as const, pageCount: candidate.pageCount } : { docFormat: 'web' as const }) },
          };
          source = newDocument({ ...input, id: 'src_' + randomUUID().replace(/-/g, '').slice(0, 10) }, now);
          this.#insertSourceWithChunks(bookId, source);
          sources.push(source);
          byUrl.set(key, source);
          slots--;
        }
        if (refs.has(source.id)) continue;
        refs.add(source.id);
        attached.push(source.id);
      }
      if (attached.length) {
        chapter.sourceRefs = [...refs];
        chapter.updatedAt = book.updatedAt = now;
        this.#db.prepare('UPDATE chapters SET source_refs_json=?, updated_at=? WHERE book_id=? AND id=?')
          .run(JSON.stringify(chapter.sourceRefs), now, bookId, chapterId);
        this.#db.prepare('UPDATE books SET updated_at=? WHERE id=?').run(now, bookId);
      }
      return { book, attached };
    }));
  }

  async addBookSource(bookId: string, input: Omit<NewSource, 'id'>, bytes?: Buffer): Promise<{ source: BookSource; updatedAt: string }> {
    assertBookId(bookId);
    await this.#ensureMigrated();
    const now = new Date().toISOString();
    const source = newDocument(input, now);
    return this.#enqueue(bookId, () => this.#originals.save(source, bytes, original => this.#runInTx(() => {
      const updated = this.#db.prepare('UPDATE books SET updated_at = ? WHERE id = ? AND draft_expires_at IS NULL').run(now, bookId);
      if (!updated.changes) throw new MissingItemError('找不到对应的书本。', 'Book not found.');
      this.#library.checkRoom(bookId, source.provenance);
      this.#insertSourceWithChunks(bookId, source);
      if (original) this.#originals.link(bookId, source, original);
      return { source: sourceSummary(source), updatedAt: now };
    })));
  }

  /**
   * Updates an existing source's text/metadata (used when syncing a linked local file from disk)
   * and atomically re-indexes its SQLite chunks + FTS5 entries.
   */
  async updateBookSourceContent(
    bookId: string,
    sourceId: string,
    content: string,
    meta?: BookSourceMeta,
  ): Promise<{ book: Book; source: BookSource }> {
    const cleanContent = content.trimEnd();
    if (!cleanContent.trim()) throw new Error(uiText('参考资料正文不能为空。', 'The source text cannot be empty.'));
    assertBookId(bookId);
    await this.#ensureMigrated();
    return this.#enqueue(bookId, async () => {
      const book = this.#readBookFromDb(bookId);
      if (!book) throw new MissingItemError('找不到对应的书本。', 'Book not found.');
      const existing = (book.sources ?? []).find((s) => s.id === sourceId);
      if (!existing) throw new MissingItemError('找不到对应的参考资料。', 'Source not found.');
      const now = new Date().toISOString();
      const updatedSource: BookSource = {
        ...existing,
        content: cleanContent,
        charCount: cleanContent.length,
        meta: sourceMetaWithSkeleton({ ...existing, content: cleanContent, meta: meta ?? existing.meta }),
      };
      this.#runInTx(() => {
        this.#insertSourceWithChunks(bookId, updatedSource, true);
        this.#db.prepare('UPDATE books SET updated_at = ? WHERE id = ?').run(now, bookId);
      });
      const updatedBook = this.#readBookFromDb(bookId)!;
      return { book: structuredClone(updatedBook), source: structuredClone(updatedSource) };
    });
  }

  /**
   * Checks linked `local-file` sources for disk changes (`mtime` + content hash) and re-indexes any
   * modified files before generating new AI explanations.
   */
  async refreshStaleLocalSources(bookId: string): Promise<{ book: Book; refreshedIds: string[] }> {
    assertBookId(bookId);
    await this.#ensureMigrated();
    const initial = await this.getBook(bookId, 'summary');
    if (!initial) throw new MissingItemError('找不到对应的书本。', 'Book not found.');
    const localSources = (initial.sources ?? []).filter((s) => s.kind === 'local-file' && s.origin);
    if (localSources.length === 0) {
      return { book: initial, refreshedIds: [] };
    }
    const refreshedIds: string[] = [];
    let latestBook = initial;
    for (const src of localSources) {
      const check = await checkLocalFileChanged(src.origin!, src.meta);
      if (check.changed) {
        const res = await this.updateBookSourceContent(bookId, src.id, check.content, check.meta);
        latestBook = res.book;
        refreshedIds.push(src.id);
      }
    }
    return { book: latestBook, refreshedIds };
  }

  async setBookLanguages(bookId: string, preferences: StudyLanguages): Promise<Book> {
    assertBookId(bookId);
    const language = studyLanguagesSchema.parse(preferences);
    await this.#ensureMigrated();
    return this.#enqueue(bookId, async () => {
      const change = this.#db.prepare(
        'UPDATE books SET explanation_language = ?, exam_answer_language = ?, updated_at = ? WHERE id = ? AND draft_expires_at IS NULL',
      ).run(language.explanationLanguage, language.examAnswerLanguage ?? null, new Date().toISOString(), bookId);
      if (!change.changes) throw new MissingItemError('找不到对应的书本。', 'Book not found.');
      return this.#readBookFromDb(bookId)!;
    });
  }

  async setBookLearningMode(bookId: string, mode: LearningMode): Promise<Book> {
    assertBookId(bookId);
    await this.#ensureMigrated();
    return this.#enqueue(bookId, async () => {
      const book = this.#readBookFromDb(bookId);
      if (!book) throw new MissingItemError('找不到对应的书本。', 'Book not found.');
      const now = new Date().toISOString();
      this.#db
        .prepare('UPDATE books SET learning_mode = ?, updated_at = ? WHERE id = ?')
        .run(mode, now, bookId);
      if (book.learningMode !== mode) this.#review.invalidateConcepts();
      book.learningMode = mode;
      book.updatedAt = now;
      return structuredClone(book);
    });
  }

  async appendChapter(
    bookId: string,
    input: Pick<Chapter, 'title' | 'summary' | 'keyConcepts' | 'sourceRefs'> & {review?:ReviewGuide},
    basePlan?:string,
  ): Promise<{ book: Book; chapter: Chapter }> {
    assertBookId(bookId);
    await this.#ensureMigrated();
    return this.#enqueue(bookId, async () => {
      const now = new Date().toISOString();
      const id = 'ch_' + randomUUID().replace(/-/g, '').slice(0, 10);
      this.#runInTx(() => {
        const current = this.#readBookFromDb(bookId);
        if (!current) {
          throw new MissingItemError('找不到对应的书本。', 'Book not found.');
        }
        if (current.chapters.length >= MAX_CHAPTERS_PER_BOOK) {
          throw new Error(uiText(`单本书最多支持 ${MAX_CHAPTERS_PER_BOOK} 个章节。`, `A book can have up to ${MAX_CHAPTERS_PER_BOOK} chapters.`));
        }
        const chapter: Chapter = {
          id, index:current.chapters.length+1, title:input.title, summary:input.summary, keyConcepts:input.keyConcepts,
          ...sourceBindings(input.sourceRefs,current.sources,false), status:'pending',nodes:{},updatedAt:now,
        };
        if (basePlan!==undefined && basePlan!==adaptationSnapshot(current))
          throw new Error(uiText('目录或资料已更新，请刷新后再补充章节。','The outline or sources changed. Refresh and try again.'));
        reviseGuide(current,chapter,undefined,input.review);
        this.#db.prepare('UPDATE books SET updated_at = ? WHERE id = ?').run(now, bookId);
        writeChapterChanges(this.#db,bookId,[],[chapter]);
      });
      const book = this.#readBookFromDb(bookId)!;
      return { book, chapter: book.chapters.find(ch => ch.id === id)! };
    });
  }

  async setBookFocusDirective(bookId: string, focusDirective: string): Promise<Book> {
    assertBookId(bookId);
    await this.#ensureMigrated();
    return this.#enqueue(bookId, async () => {
      const change = this.#db.prepare('UPDATE books SET focus_directive = ?, updated_at = ? WHERE id = ?')
        .run(focusDirective.trim() || null, new Date().toISOString(), bookId);
      if (!change.changes) throw new MissingItemError('找不到对应的书本。', 'Book not found.');
      return this.#readBookFromDb(bookId)!;
    });
  }

  /**
   * Strictly non-destructive, ID-preserving outline adaptation for diagnostic/AI adjustments:
   * supports updating chapter metadata, inserting new pending chapters, archiving/unarchiving chapters,
   * and reordering — NEVER drops any existing chapter or generated node.
   */
  async adaptOutlineNonDestructive(
    bookId: string,
    ops: {
      overview?: string;
      updates?: Array<{ id: string; title?: string; summary?: string; keyConcepts?: string[]; sourceRefs?: string[]; review?:ReviewGuide }>;
      inserts?: Array<{ afterChapterId?: string | null; title: string; summary: string; keyConcepts?: string[]; sourceRefs?: string[]; review?:ReviewGuide }>;
      archiveIds?: string[];
      unarchiveIds?: string[];
      orderIds?: string[];
    },
    options: { basePlan?: string; diagnostic?: DiagnosticRecord } = {},
  ): Promise<Book> {
    const { book } = await this.mutateBook(bookId, (current) => {
      if (current.chapters.length + (ops.inserts?.length ?? 0) > MAX_CHAPTERS_PER_BOOK) {
        throw new Error(uiText(
          `每本书最多 ${MAX_CHAPTERS_PER_BOOK} 章，剩余位置不足。目录未修改，请减少新增章节后重试。`,
          `This would exceed the limit of ${MAX_CHAPTERS_PER_BOOK} chapters per book. The outline is unchanged. Try adding fewer chapters.`,
        ));
      }
      if (options.basePlan !== undefined && options.basePlan !== adaptationSnapshot(current)) {
        throw new Error(uiText('目录已变化，或资料和学习方向已更新。请刷新后重新规划。', 'The outline, sources, or study settings have changed. Refresh and plan the outline again.'));
      }
      const now = new Date().toISOString();
      if (options.diagnostic) current.diagnostic = options.diagnostic;
      if (ops.overview?.trim()) current.overview = ops.overview.trim();

      const byId = new Map(current.chapters.map((ch) => [ch.id, ch]));

      for (const upd of ops.updates ?? []) {
        const ch = byId.get(upd.id);
        if (!ch) throw new Error(uiText('待调整的章节已变化，请重新规划目录。', 'A chapter you planned to edit has changed. Plan the outline again.'));
        const previous={...ch};
        // An adaptation adds coverage. Replacing an existing set here can drop every
        // previous assignment when the model responds with just the newly supplied IDs.
        if (upd.sourceRefs?.length) {
          const existing = ch.sourceRefs ?? [];
          const extra = resolveSourceRefsToIds(upd.sourceRefs, current.sources, false) ?? [];
          if (extra.length) ch.sourceRefs = upd.review?.restricted ? extra : [...new Set([...existing, ...extra])];
        }
        const replan = current.learningMode === 'review' && (!ch.rootNodeId || ch.outline?.review) &&
          (upd.title?.trim() && upd.title.trim()!==ch.title ||
           upd.summary?.trim() && upd.summary.trim()!==ch.summary ||
           upd.keyConcepts && !isDeepStrictEqual(upd.keyConcepts,ch.keyConcepts));
        if (!current.focusDirective || !Object.keys(ch.nodes).length) {
          if (upd.title?.trim()) ch.title = upd.title.trim();
          if (upd.summary?.trim()) ch.summary = upd.summary.trim();
          if (upd.keyConcepts) ch.keyConcepts = upd.keyConcepts.map((k) => k.trim()).filter(Boolean).slice(0, 6);
        }
        if (replan || upd.review) reviseGuide(current,ch,previous,upd.review);
        if (!upd.review && upd.sourceRefs?.length) linkAddedMaterial(current,ch,
          (ch.sourceRefs??[]).filter(id=>!previous.sourceRefs?.includes(id)),this.#library.chunks(current.id));
        ch.updatedAt = now;
      }

      for (const id of ops.archiveIds ?? []) {
        const ch = byId.get(id);
        if (ch && Object.keys(ch.nodes).length === 0) {
          ch.archived = true;
          ch.updatedAt = now;
        }
      }

      for (const id of ops.unarchiveIds ?? []) {
        const ch = byId.get(id);
        if (ch) {
          delete ch.archived;
          ch.updatedAt = now;
        }
      }

      // 新章没有旧编号，先排旧章，再把同一位置的新章整组插入。
      const ids = new Set([...(ops.orderIds ?? []), ...byId.keys()]);
      const placed = new Map<string | null | undefined, Chapter[]>();
      for (const ins of ops.inserts ?? []) {
        const anchor = ins.afterChapterId;
        if (anchor != null && !byId.has(anchor)) {
          throw new Error(uiText('插入位置对应的章节已变化，请重新规划目录。', 'The chapter at the insertion point has changed. Plan the outline again.'));
        }
        const title = ins.title.trim();
        if (!title) throw new Error(uiText('新增章节标题不能为空。', 'Enter a title for the new chapter.'));
        const newCh: Chapter = {
          id: `ch_${randomUUID().replace(/-/g, '').slice(0, 10)}`,
          index: 0,
          title,
          ...sourceBindings(ins.sourceRefs, current.sources, false),
          summary: ins.summary.trim() || studyText(current, '深入理解本章核心原理与应用。', 'Explore the key ideas in this chapter and how to apply them.'),
          keyConcepts: (ins.keyConcepts ?? []).map((k) => k.trim()).filter(Boolean).slice(0, 6),
          status: 'pending',
          nodes: {},
          updatedAt: now,
        };
        reviseGuide(current,newCh,undefined,ins.review);
        const group = placed.get(anchor) ?? [];
        group.push(newCh);
        placed.set(anchor, group);
      }
      const ordered = placed.get(null) ?? [];
      for (const id of ids) {
        const ch = byId.get(id);
        if (ch) ordered.push(ch, ...(placed.get(id) ?? []));
      }
      ordered.push(...(placed.get(undefined) ?? []));
      current.chapters = ordered;
      current.chapters.forEach((ch, idx) => {
        ch.index = idx + 1;
      });
    });
    return book;
  }

  // 作答始终保留。逐次记录错题是否跳过长期计划，换档后也能还原当时的关联。
  async saveQuizAttempt(input: {
    bookId: string;
    chapterId: string;
    nodeId: string;
    questionHash: string;
    questionText: string;
    options: string[];
    selectedIndex: number;
    correctIndex: number;
    explanation?: string;
    concept?: string;
    turnId?: string;
    version?: number;
  }): Promise<QuizAttempt> {
    assertBookId(input.bookId);
    await this.#ensureMigrated();
    if ([input.selectedIndex, input.correctIndex].some(i => !Number.isInteger(i) || i < 0 || i >= input.options.length)) {
      throw new Error(uiText('所选答案或正确答案超出选项范围。', 'The selected or correct answer is outside the available choices.'));
    }
    return this.#enqueue(input.bookId, async () => this.#runInTx(() => {
      this.#requirePractice(input.bookId);
      const node = this.#readChapters(input.bookId, input.chapterId, input.nodeId)[0]?.nodes[input.nodeId];
      if (!node || node.id !== input.nodeId) throw new MissingItemError('找不到对应的知识节点，请刷新后再试。', 'Node not found. Refresh and try again.');
      const answer = getAnswer(node, input.turnId);
      if (node.generationToken || answer.status !== 'ready') throw new Error(uiText('题目尚未核对完成，请稍后再试。', 'This question is still being checked. Try again shortly.'));
      const { item, conflict } = currentQuiz(answer, input.questionHash, input.version);
      if (conflict) throw new Error(uiText('本题答案存疑，暂不判分。请先核对或重新出题。', 'The answer is in doubt. Check it or generate a new question before grading.'));
      if (item.question !== input.questionText || !isDeepStrictEqual(item.options, input.options) || item.answerIndex !== input.correctIndex) {
        throw new Error(uiText('提交的题目或答案与书中内容不一致，请刷新后再答。', 'The submitted question or answer does not match the book. Refresh and answer again.'));
      }
      const isCorrect = input.selectedIndex === item.answerIndex;
      const now = new Date().toISOString();
      const id = 'qa_' + randomUUID().replace(/-/g, '').slice(0, 12);
      const cardId = isCorrect ? undefined : this.#review.enqueueQuizMiss({
        bookId: input.bookId,
        chapterId: input.chapterId,
        nodeId: input.nodeId,
        concept: input.concept || input.questionText.slice(0, 40),
        questionHash: input.questionHash,
        question: input.questionText,
        options: input.options,
        correctIndex: input.correctIndex,
        selectedIndex: input.selectedIndex,
        ...(item.explanation ? { explanation: item.explanation } : {}),
        ...(item.guide ? { guide: item.guide } : {}),
      });
      const skipped = !isCorrect && cardId === undefined;
      this.#db
        .prepare(
          `INSERT INTO quiz_attempts (
             id, book_id, chapter_id, node_id, question_hash, question_text,
             selected_index, correct_index, is_correct, created_at, review_skipped
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.bookId,
          input.chapterId,
          input.nodeId,
          input.questionHash,
          input.questionText,
          input.selectedIndex,
          input.correctIndex,
          isCorrect ? 1 : 0,
          now,
          Number(skipped),
        );
      return {
        id, bookId: input.bookId, chapterId: input.chapterId, nodeId: input.nodeId, questionHash: input.questionHash,
        questionText: item.question, selectedIndex: input.selectedIndex, correctIndex: item.answerIndex,
        isCorrect, ...(skipped ? { reviewSkipped: true as const } : {}), createdAt: now,
      };
    }));
  }

  async latestQuizAnswers(bookId: string) {
    assertBookId(bookId);
    await this.#ensureMigrated();
    // Do not page through the full history to hydrate a book. Only one choice per question is needed.
    return this.#db.prepare(
      `SELECT chapter_id AS chapterId, node_id AS nodeId, question_hash AS questionHash, selected_index AS selectedIndex, correct_index AS correctIndex, is_correct AS isCorrect
       FROM (
         SELECT qa.chapter_id, qa.node_id, qa.question_hash, qa.selected_index, qa.correct_index, qa.is_correct,
           row_number() OVER (PARTITION BY qa.chapter_id, qa.node_id, qa.question_hash
                              ORDER BY qa.created_at DESC, qa.rowid DESC) AS ordinal
         FROM quiz_attempts qa
         JOIN nodes n ON n.book_id=qa.book_id AND n.chapter_id=qa.chapter_id AND n.id=qa.node_id
         WHERE qa.book_id=?
       ) WHERE ordinal=1`,
    ).all(bookId).map(r => ({
      chapterId: String(r.chapterId), nodeId: String(r.nodeId), questionHash: String(r.questionHash),
      selectedIndex: Number(r.selectedIndex), correctIndex: Number(r.correctIndex), isCorrect: Boolean(r.isCorrect),
    }));
  }

  async listQuizAttempts(bookId: string, nodeId?: string): Promise<QuizAttempt[]> {
    assertBookId(bookId);
    await this.#ensureMigrated();
    const rows = this.#db.prepare(
      `SELECT qa.* FROM quiz_attempts qa
       JOIN nodes n ON n.book_id = qa.book_id AND n.chapter_id = qa.chapter_id AND n.id = qa.node_id
       WHERE qa.book_id = ?${nodeId ? ' AND qa.node_id = ?' : ''}
       ORDER BY qa.created_at DESC, qa.rowid DESC LIMIT ?`,
    ).all(bookId, ...(nodeId ? [nodeId, 100] : [200])) as Array<{
      id: string;
      book_id: string;
      chapter_id: string;
      node_id: string;
      question_hash: string;
      question_text: string;
      selected_index: number;
      correct_index: number;
      is_correct: number;
      review_skipped: number;
      created_at: string;
    }>;

    return rows.map((r) => ({
      id: r.id,
      bookId: r.book_id,
      chapterId: r.chapter_id,
      nodeId: r.node_id,
      questionHash: r.question_hash,
      questionText: r.question_text,
      selectedIndex: Number(r.selected_index),
      correctIndex: Number(r.correct_index),
      isCorrect: Boolean(r.is_correct),
      ...(r.review_skipped ? { reviewSkipped: true as const } : {}),
      createdAt: r.created_at,
    }));
  }

  async deleteBookSource(bookId: string, sourceId: string): Promise<{ book: Book; deleted: boolean }> {
    assertBookId(bookId);
    await this.#ensureMigrated();
    return this.#enqueue(bookId, async () => {
      const book = this.#readBookFromDb(bookId);
      if (!book) throw new MissingItemError('找不到对应的书本。', 'Book not found.');
      const existing = book.sources ?? [];
      if (!existing.some((s) => s.id === sourceId)) {
        return { book: structuredClone(book), deleted: false };
      }
      const now = new Date().toISOString();
      this.#runInTx(() => {
        this.#db.prepare('DELETE FROM source_chunks_fts WHERE book_id = ? AND source_id = ?').run(bookId, sourceId);
        this.#db.prepare('DELETE FROM source_chunks WHERE book_id = ? AND source_id = ?').run(bookId, sourceId);
        this.#db.prepare('DELETE FROM sources WHERE book_id = ? AND id = ?').run(bookId, sourceId);
        for (const chapter of book.chapters) {
          if (chapter.sourceRefs?.includes(sourceId)) {
            retainExerciseSources(chapter,chapter.sourceRefs.filter(id=>id!==sourceId));
            const guide = chapter.outline?.review;
            if (guide) retainReviewSources(guide,chapter.sourceRefs.filter(id=>id!==sourceId));
            this.#db.prepare('UPDATE chapters SET source_refs_json = ?, outline_json = ? WHERE book_id = ? AND id = ?')
              .run(JSON.stringify(chapter.sourceRefs.filter(id=>id!==sourceId)), chapter.outline ? JSON.stringify(chapter.outline) : null, bookId, chapter.id);
          }
        }
        this.#db.prepare('UPDATE books SET updated_at = ? WHERE id = ?').run(now, bookId);
      });
      this.#sourceChanged(bookId);
      this.#languages.invalidate(bookId, sourceId);
      this.#originals.collect();
      const updated = this.#readBookFromDb(bookId)!;
      return { book: structuredClone(updated), deleted: true };
    });
  }

  /**
   * Sub-millisecond cross-book FTS5 search over all nodes (powers P1-5 Ctrl+K global search).
   */
  async searchNodes(query: string, opts?: { bookId?: string; limit?: number }): Promise<NodeSearchHit[]> {
    await this.#ensureMigrated();
    const matchExpr = buildFtsMatchQuery(query, 'OR');
    if (!matchExpr) return [];
    const limit = Math.max(1, Math.min(opts?.limit ?? 20, 50));

    const sql = opts?.bookId
      ? `SELECT n.book_id, b.title AS book_title, n.chapter_id, c.idx AS chapter_index, c.title AS chapter_title,
                n.id AS node_id, n.role, n.title, n.mastery, n.content, n.turns_json
         FROM nodes_fts f
         JOIN nodes n ON n.book_id = f.book_id AND n.chapter_id = f.chapter_id AND n.id = f.node_id
         JOIN chapters c ON c.book_id = n.book_id AND c.id = n.chapter_id
         JOIN books b ON b.id = n.book_id
         WHERE nodes_fts MATCH ? AND f.book_id = ?
         ORDER BY bm25(nodes_fts, 0, 0, 0, 4.0, 2.0, 1.0)
         LIMIT ?`
      : `SELECT n.book_id, b.title AS book_title, n.chapter_id, c.idx AS chapter_index, c.title AS chapter_title,
                n.id AS node_id, n.role, n.title, n.mastery, n.content, n.turns_json
         FROM nodes_fts f
         JOIN nodes n ON n.book_id = f.book_id AND n.chapter_id = f.chapter_id AND n.id = f.node_id
         JOIN chapters c ON c.book_id = n.book_id AND c.id = n.chapter_id
         JOIN books b ON b.id = n.book_id
         WHERE nodes_fts MATCH ?
         ORDER BY bm25(nodes_fts, 0, 0, 0, 4.0, 2.0, 1.0)
         LIMIT ?`;

    const rows = (opts?.bookId
      ? this.#db.prepare(sql).all(matchExpr, opts.bookId, limit)
      : this.#db.prepare(sql).all(matchExpr, limit)) as Array<{
      book_id: string;
      book_title: string;
      chapter_id: string;
      chapter_index: number;
      chapter_title: string;
      node_id: string;
      role: 'trunk' | 'leaf';
      title: string;
      mastery: MasteryStatus | null;
      content: string;
      turns_json: string | null;
    }>;

    const phrase = query.trim().toLowerCase();
    function snippet({ content, turns_json }: typeof rows[number]) {
      const turns: DiscussionTurn[] = turns_json ? JSON.parse(turns_json) : [];
      const text = [quizPreview(content), ...turns.flatMap(turn => [turn.question, quizPreview(turn.content)])]
        .join(' ').replace(/\[\[([^\[\]\n]{1,60})\]\]/g, '$1').replace(/\s+/g, ' ').trim();
      const start = Math.max(0, text.toLowerCase().indexOf(phrase) - 36);
      return (start ? '…' : '') + text.slice(start, start + 140);
    }
    return rows.map((r) => ({
      bookId: r.book_id,
      bookTitle: r.book_title,
      chapterId: r.chapter_id,
      chapterIndex: Number(r.chapter_index),
      chapterTitle: r.chapter_title,
      nodeId: r.node_id,
      role: r.role,
      title: r.title,
      ...(r.mastery ? { mastery: r.mastery } : {}),
      snippet: snippet(r),
    }));
  }

  /**
   * FTS5 BM25 retrieval over indexed source chunks (preserving page numbers & headings).
   */
  async searchSourceChunks(bookId: string, query: string, limit = 8, sourceIds?: string[]): Promise<SourceChunkHit[]> {
    assertBookId(bookId);
    await this.#ensureMigrated();
    const matchExpr = buildFtsMatchQuery(query, 'OR');
    if (!matchExpr) return [];
    if (sourceIds?.length === 0) return [];
    const filter = sourceIds ? 'AND f.source_id IN (' + sourceIds.map(() => '?').join(',') + ')' : '';
    const safeLimit = Math.max(1, Math.min(limit, 30));

    // Rank compact hit IDs before fetching the text. A shared title matches every block in
    // a long document. Discount successive hits from the same file to avoid a monoculture
    // without suppressing a much better match for a specific term (SQLite scores are negative).
    const rows = this.#db
      .prepare(
        `WITH matches AS MATERIALIZED (
           SELECT f.rowid AS hit, f.chunk_id, f.source_id, f.book_id,
                  bm25(source_chunks_fts, 0, 0, 0, 3.0, 2.0, 1.0) *
                    CASE s.provenance WHEN 'auto-secondary' THEN ${SOURCE_PRIORITY['auto-secondary']}
                      WHEN 'auto-primary' THEN ${SOURCE_PRIORITY['auto-primary']} ELSE ${SOURCE_PRIORITY.user} END AS relevance
           FROM source_chunks_fts f
           JOIN sources s ON s.book_id = f.book_id AND s.id = f.source_id
           WHERE source_chunks_fts MATCH ? AND f.book_id = ? ${filter}
         ), chosen AS MATERIALIZED (
           SELECT *, relevance / row_number() OVER (PARTITION BY source_id ORDER BY relevance, hit) AS rank_score
           FROM matches ORDER BY rank_score, hit LIMIT ?
         )
         SELECT sc.id AS chunk_id, sc.book_id, sc.source_id, s.title AS source_title, s.kind AS source_kind,
                s.origin AS source_origin, s.provenance, s.meta_json, sc.chunk_index, sc.page_num, sc.line_start, sc.line_end,
                sc.heading, sc.text, c.rank_score
         FROM chosen c
         JOIN source_chunks sc ON sc.id = c.chunk_id AND sc.book_id = c.book_id
         JOIN sources s ON s.book_id = sc.book_id AND s.id = sc.source_id
         ORDER BY c.rank_score, c.hit`,
      )
      .all(matchExpr, bookId, ...(sourceIds ?? []), safeLimit) as Array<{
      chunk_id: string;
      book_id: string;
      source_id: string;
      source_title: string;
      source_kind: BookSourceKind;
      source_origin: string | null;
      provenance: BookSourceProvenance;
      meta_json: string | null;
      chunk_index: number;
      page_num: number | null;
      line_start: number | null;
      line_end: number | null;
      heading: string | null;
      text: string;
      rank_score: number;
    }>;

    return rows.map((r) => ({
      chunkId: r.chunk_id,
      bookId: r.book_id,
      sourceId: r.source_id,
      sourceTitle: r.source_title,
      sourceKind: r.source_kind,
      provenance: r.provenance,
      authorityLabel: parseJsonSafe<BookSourceMeta | null>(r.meta_json, null)?.authorityLabel,
      ...(r.source_origin !== null ? { sourceOrigin: r.source_origin } : {}),
      chunkIndex: Number(r.chunk_index),
      ...(r.page_num !== null ? { pageNum: Number(r.page_num) } : {}),
      ...(r.line_start !== null ? { lineStart: Number(r.line_start) } : {}),
      ...(r.line_end !== null ? { lineEnd: Number(r.line_end) } : {}),
      ...(r.heading !== null ? { heading: r.heading } : {}),
      text: r.text,
      score: Number(r.rank_score),
    }));
  }
}

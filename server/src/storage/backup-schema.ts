import { quizzesIn } from '../ai/quiz-blocks.js';
import { readQuizGuide } from '../shared/quiz-guide.js';
import { z } from 'zod';
import { studyLanguagesSchema, uiText } from '../languages.js';
import { protectSharedCopy, publicLink } from './sharing-privacy.js';
import { referenceAnchorSchema } from '../ai/reference-anchors.js';
import { MAX_REVIEW_PAGES, MAX_AUTO_SOURCES_PER_BOOK, MAX_SOURCES_PER_BOOK, MAX_SOURCE_REFS } from '../source-limits.js';
import type { Book, Chapter } from '../types.js';

export const MAX_BACKUP_BYTES = 256 * 1024 * 1024;
export class BackupTooLarge extends Error {
  constructor(reason = uiText('单书 JSON 备份不能超过 256 MiB。', 'A single-book JSON backup cannot exceed 256 MiB.')) {
    super(reason + uiText(
      '请先退出应用，复制整个 data 文件夹备份书库，恢复时使用这份完整目录。',
      ' Close LeafBook and copy the entire data folder to back up your library. Use the full folder to restore it.',
    ));
  }
}

// SQLite 文本含 NUL 时读回会截断。对象键还要排除继承来的属性名。
const text = (max: number) => z.string().max(max).refine(s => !s.includes('\0'));
const id = z.string().regex(/^[\w-]{1,80}$/).refine(s => !Object.hasOwn(Object.prototype, s) && s !== 'prototype');
const questionId = text(32).refine(s => !!s.trim() && !Object.hasOwn(Object.prototype, s));
const date = z.string().datetime();
const count = z.number().int().min(0).max(2_147_483_647);
const positive = count.min(1);
const kind = z.enum(['text', 'file', 'url', 'local-file']);

// Zod 的数组 max 仍会继续遍历每个元素。大集合先检查长度，避免为超量的坏记录逐条构造错误。
function boundedList<T extends z.ZodTypeAny>(item: T, max: number) {
  return z.preprocess(value => {
    if (Array.isArray(value) && value.length > max) throw new BackupTooLarge(uiText('备份中的记录数超过单书上限。', 'The backup contains too many records for a single book.'));
    return value;
  }, z.array(item));
}

const source = z.object({
  // The destination builds its own index. Never export or trust a cached check.
  pageCheck: z.unknown().optional(),
  id, title: text(512), kind, content: text(5 * 1024 * 1024), charCount: positive,
  provenance: z.enum(['user', 'auto-primary', 'auto-secondary']).optional(),
  origin: text(4096).optional(), addedAt: date,
  meta: z.object({
    docFormat: z.enum(['pdf', 'pptx', 'markdown', 'code', 'text', 'web']).optional(),
    scanPages: boundedList(positive.max(3000),3000).optional(), scanDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    slideCount: positive.optional(), pageCount: positive.optional(), lineCount: positive.optional(),
    hasExercises: z.boolean().optional(), referencesExcludedCount: count.optional(),
    skeletonSummary: text(20_000).optional(), authorityLabel: text(200).optional(),
    domain: z.string().max(256).regex(/^[a-z0-9.-]+$/i).optional(),
    mtimeMs: z.number().finite().optional(), contentHash: text(128).optional(),
  }).strict().optional(),
}).strict().transform(({ pageCheck: _local, ...source }) => source);

const quality = z.object({
  quizzes: boundedList(z.object({
    key: id, id, status: z.enum(['verified', 'unverified', 'conflict', 'confirmed']), reason: text(2000).optional(),
  }).strict(), 10000).optional(),
  review: boundedList(z.object({
    name: text(512), status: z.enum(['clear', 'conflict', 'uncertain', 'unverified', 'corrected', 'deduction']), reason: text(2000).optional(),
  }).strict(), 2048).optional(),
}).strict();

const response = z.object({
  reviewFocus: z.array(z.object({ sourceId:id, sourceHash:text(128).optional(), number:positive.max(99_999),
    pageOnly:z.boolean().optional(), part:z.string().regex(/^(?:[a-z]|\d{1,2})$/).optional(), pages:z.array(positive.max(99_999)).max(3000).optional() }).strict()).max(300).optional(),
  generationLanguages: studyLanguagesSchema.optional(),
  quality: quality.optional(),
  content: text(4_000_000), status: z.enum(['ready', 'error']),
  errorMessage: text(64_000).optional(), modelUsed: text(512).optional(),
  providerUsed: z.enum(['chatgpt', 'api-key']).optional(),
  citations: z.array(z.object({
    tag: text(200), sourceId: id, sourceIndex: positive, sourceTitle: text(512), sourceKind: kind,
    sourceHash: text(128).optional(), sourceOrigin: text(4096).optional(), pageNum: count.optional(), lineStart: count.optional(),
    lineEnd: count.optional(), heading: text(2000).optional(), snippet: text(32_000),
  }).strict()).max(2000).optional(),
  usage: z.object({
    inputTokens: count.optional(), outputTokens: count.optional(), cachedTokens: count.optional(),
  }).strict().optional(),

}).strict();
const liveAnswer = response.extend({
  status:z.enum(['streaming','ready','error']),
  version:positive.optional(), versionCount:positive.optional(),
});
const turn = liveAnswer.extend({id, question:text(2000).refine(t=>!!t.trim()),createdAt:date,updatedAt:date});
const revision = z.object({chapterId:id,nodeId:id,turnId:id.optional(),number:positive,answer:response}).strict();

const node = liveAnswer.extend({
  turns:boundedList(turn,10000).optional(),
  id, parentId: id.nullable(), childrenIds: z.array(id).max(10_000),
  kind: z.enum(['lecture', 'trunk', 'leaf', 'followup']), branchStyle: z.enum(['child', 'divergent']).optional(),
  outlinePartId: id.optional(), title: text(1024), question: text(4000).optional(),
  mastery: z.enum(['digesting', 'mastered']).optional(),
  generationToken: text(256).optional(), createdAt: date, updatedAt: date,
  anchor: z.object({
    sourceTurnId: z.union([id,z.literal('')]).optional(), sourceVersion:positive.optional(),
    quote: text(2000), prefix: text(1000), suffix: text(1000),
    termClick: z.boolean().optional(), sourceNodeId: id.optional(),
  }).strict().optional(),
  feynman: z.object({
    userExplanation: text(4000), passed: z.boolean(), feedback: text(32_000), checkedAt: date,
  }).strict().optional(),
}).strict();

const chapter = z.object({
  id, index: positive, title: text(512), summary: text(4000), keyConcepts: z.array(text(512)).max(100),
  status: z.enum(['pending', 'generating', 'ready', 'error']), archived: z.boolean().optional(),
  errorMessage: text(64_000).optional(), rootNodeId: id.optional(), updatedAt: date,
  sourceRefs: z.array(id).max(MAX_SOURCE_REFS).optional(), nodes: z.record(id, node),
  outline: z.object({
    review: z.object({
      scopeSourceIds: z.array(id).max(MAX_SOURCE_REFS),
      excluded: boundedList(text(200), 2048),
      conflicts: boundedList(text(200), 2048).optional(),
      restricted:z.boolean().optional(),
      methods: boundedList(z.object({
        pages: boundedList(z.object({ sourceId:id, label:text(120), pageNum:positive }).strict(),MAX_REVIEW_PAGES).optional(),
        questions: boundedList(z.object({
          sourceId:id, label:text(100), pageNum:positive.optional(), lineStart:positive.optional(), contrast:z.boolean().optional(),
        }).strict(),10000).optional(),
        name: text(120).refine(name => !!name.trim()), scope: boundedList(text(180),2048),
        queries: boundedList(text(120),2048), sourceIds:z.array(id).max(MAX_SOURCE_REFS),
      }).strict(), 2048).refine(list=>list.length>0),
    }).strict().optional(),
    parts: z.array(z.object({
      id, index: positive, title: text(512), goal: text(4000), nodeId: id.optional(),
      exercise: z.object({ sourceIds: z.array(id).max(MAX_SOURCE_REFS), numbers: z.array(positive).min(1).max(3) }).strict().optional(),
    }).strict()).max(100), createdAt: date,
  }).strict().optional(),
}).strict();

const book = z.object({
  ...studyLanguagesSchema.partial().shape,
  id: id.refine(value => value.length >= 4), title: text(512).refine(s => s.trim().length > 0), overview: text(32_000),
  background: text(4000).optional(), goal: text(4000).optional(), focusDirective: text(4000).optional(),
  learningMode: z.enum(['deep', 'review', 'fast']).optional(),
  referenceAnchors: z.array(referenceAnchorSchema.strict()).max(6).optional(),
  diagnostic: z.object({
    questions: z.array(z.object({
      id: questionId, question: text(400), options: z.array(text(200)).min(2).max(6), topicTag: text(60),
    }).strict()).max(32),
    answers: z.array(z.object({
      questionId, selectedIndex: count.max(5), selectedText: text(200),
    }).strict()).max(32),
    summary: text(4000), completedAt: date,
  }).strict().optional(),
  sources: boundedList(source, MAX_SOURCES_PER_BOOK + MAX_AUTO_SOURCES_PER_BOOK).optional(),
  createdAt: date, updatedAt: date,
}).strict();

const relation = { id, bookId: id, chapterId: id, nodeId: id, createdAt: date };
const quiz = z.object({
  ...relation, questionHash: text(80), questionText: text(1_000_000), selectedIndex: count.max(7),
  correctIndex: count.max(7), isCorrect: z.boolean(), reviewSkipped: z.literal(true).optional(),
}).strict();
const card = z.object({
  ...relation, concept: text(200), cardType: z.enum(['quiz', 'feynman', 'concept']),
  prompt: z.object({
    question: text(1_000_000), options: z.array(text(1_000_000)).min(2).max(8).optional(),
    correctIndex: count.max(7).optional(), answer: text(1_000_000).optional(), explanation: text(1_000_000).optional(),
    guide: z.unknown().optional(),
  }).strict().transform(({guide, ...prompt}) => {
    const reading = prompt.options && readQuizGuide(guide, prompt.question, prompt.options);
    return reading ? { ...prompt, guide: reading } : prompt;
  }),
  misconception: text(2000).nullable(), dueAt: date, stability: z.number().finite().min(0).max(36500),
  difficulty: z.number().min(0).max(10), elapsedDays: z.number().min(0).max(36500), scheduledDays: z.number().min(0).max(36500),
  reps: count, lapses: count, state: count.max(3), learningSteps: count,
  lastReviewAt: date.nullable(), lastRatedAt: date.nullable(), updatedAt: date,
}).strict();
const backupSchema = (maxChapters: number) => book.extend({
  chapters: boundedList(chapter, maxChapters).refine(entries => entries.length > 0),
  answerVersions: boundedList(revision,100000).optional(),
  backupVersion: z.literal(1), quizAttempts: boundedList(quiz, 200_000), reviewCards: boundedList(card, 100_000),
});
export type BookBackup = z.infer<ReturnType<typeof backupSchema>>;
export type LearningHistory = Pick<BookBackup, 'quizAttempts' | 'reviewCards' | 'answerVersions'>;

function checkTree(ch: Chapter, allNodes: Set<string>): void {
  const nodes = Object.entries(ch.nodes);
  const root = ch.rootNodeId ? ch.nodes[ch.rootNodeId] : undefined;
  const empty = !nodes.length && !ch.rootNodeId && (ch.status === 'pending' || ch.status === 'error');
  if (!empty && (!root || root.parentId !== null)) {
    throw new Error(uiText('备份中缺少有效的章节根节点。', 'A chapter in the backup is missing a valid root node.'));
  }
  const seen = new Set<string>();
  const queue = root ? [{ current: root, depth: 1 }] : [];
  while (queue.length) {
    const { current, depth } = queue.pop()!;
    // 阅读树和 Markdown 导出均递归遍历旁支。
    if (depth > 512) throw new BackupTooLarge(uiText('备份中有知识分支超过 512 层。', 'A branch in the backup is more than 512 levels deep.'));
    if (seen.has(current.id) || allNodes.has(current.id)) throw new Error(uiText('备份中有环或重复的节点。', 'The backup contains a cycle or a duplicate node.'));
    seen.add(current.id);
    for (const childId of current.childrenIds) {
      const child = ch.nodes[childId];
      if (!child || child.parentId !== current.id) throw new Error(uiText('备份的父子节点关联不一致。', 'The links between parent and child nodes in the backup are inconsistent.'));
      queue.push({ current: child, depth: depth + 1 });
    }
  }
  if (seen.size !== nodes.length) throw new Error(uiText('备份中有环或孤立节点。', 'The backup contains a cycle or a disconnected node.'));
  const parts = new Map(ch.outline?.parts.map(p => [p.id, p]));
  for (const [index, part] of (ch.outline?.parts ?? []).entries()) {
    if (parts.get(part.id) !== part || part.index !== index + 1 ||
        (part.nodeId && ch.nodes[part.nodeId]?.outlinePartId !== part.id)) {
      throw new Error(uiText('备份的章节提纲与节点不一致。', 'A chapter outline in the backup does not match its nodes.'));
    }
  }
  for (const [key, n] of nodes) {
    if (n.anchor?.sourceNodeId && !seen.has(n.anchor.sourceNodeId)) delete n.anchor.sourceNodeId;
    if (key !== n.id || (n.outlinePartId && parts.get(n.outlinePartId)?.nodeId !== n.id)) {
      throw new Error(uiText('备份的节点编号、原文位置或提纲关联无效。', 'The backup contains an invalid node ID, source location, or outline link.'));
    }
    allNodes.add(key);
  }
}

function checkBook(value: BookBackup, legacy: boolean): void {
  const history = new Map<string,NonNullable<BookBackup['answerVersions']>>();
  const slot = (chapter:string, node:string, turn?:string) => JSON.stringify([chapter,node,turn]);
  for (const item of value.answerVersions ?? []) {
    const key = slot(item.chapterId,item.nodeId,item.turnId);
    const group = history.get(key) ?? [];
    group.push(item);
    history.set(key,group);
  }
  const sources = value.sources ?? [];
  const byId = new Map(sources.map(s => [s.id, s]));
  if (byId.size !== sources.length) throw new Error(uiText('备份的资料编号重复。', 'The backup contains duplicate source IDs.'));
  const automatic = sources.filter(s => s.provenance?.startsWith('auto-')).length;
  if (sources.length - automatic > MAX_SOURCES_PER_BOOK || automatic > MAX_AUTO_SOURCES_PER_BOOK) {
    throw new BackupTooLarge(uiText('备份中的资料份数超过单书上限。', 'The backup contains too many sources for a single book.'));
  }
  for (const s of sources) {
    if (!s.content || s.charCount !== s.content.length) {
      throw new Error(uiText(
        '备份的资料字数与正文不符，请使用完整备份。',
        'A source in the backup does not match its character count. Use a complete backup.',
      ));
    }
    if (s.kind === 'url' && s.origin && !publicLink(s.origin)) throw new Error(uiText('备份的网页来源地址无效。', 'The backup contains an invalid source URL.'));
  }
  for (const a of value.referenceAnchors ?? []) {
    if (a.url && !publicLink(a.url)) throw new Error(uiText('备份的参考链接无效。', 'The backup contains an invalid reference link.'));
  }
  if (value.diagnostic) {
    const { questions, answers } = value.diagnostic;
    const qs = new Map(questions.map(q => [q.id, q]));
    if (qs.size !== questions.length || answers.some(a => qs.get(a.questionId)?.options[a.selectedIndex] !== a.selectedText)) {
      throw new Error(uiText('备份的摸底题与答案不一致。', 'The diagnostic answers in the backup do not match the questions.'));
    }
  }
  const chapters = new Set<string>();
  const nodes = new Set<string>();
  for (const [index, ch] of value.chapters.entries()) {
    if (chapters.has(ch.id) || ch.index !== index + 1) throw new Error(uiText('备份的章节编号或顺序无效。', 'The chapter IDs or chapter order in the backup are invalid.'));
    chapters.add(ch.id);
    checkTree(ch, nodes);
    if (ch.sourceRefs) {
      ch.sourceRefs = ch.sourceRefs.map(ref => {
        if (legacy && /^S\d+$/.test(ref)) ref = sources[Number(ref.slice(1)) - 1]?.id ?? '';
        if (!byId.has(ref)) throw new Error(uiText('章节引用了备份中不存在的资料。', 'A chapter refers to a source missing from the backup.'));
        return ref;
      });
    }
    if (ch.outline?.parts.some(p => p.exercise && (ch.outline?.review ||
      p.exercise.sourceIds.some(ref => !ch.sourceRefs?.includes(ref)))))
      throw new Error(uiText('逐题小节所用资料不属于本章。', 'The exercise sources are not linked to this chapter.'));
    const guide=ch.outline?.review;
    if (guide && (ch.outline!.parts.length!==1 ||
        guide.methods.some(m=>[...(m.questions ?? []), ...(m.pages ?? [])].some(q=>!m.sourceIds.includes(q.sourceId))) ||
        [...guide.scopeSourceIds,...guide.methods.flatMap(m=>m.sourceIds)].some(ref=> !byId.has(ref) || !ch.sourceRefs?.includes(ref)))) {
      throw new Error(uiText('复习考法与章节所用的资料不一致。', 'The review methods do not match the sources for this chapter.'));
    }
    for (const n of Object.values(ch.nodes)) {
      const turns = new Set<string>();
      const quizKeys = new Map<string, string>();
      for (const answer of [n,...n.turns ?? []]) {
        const turnId = answer === n ? undefined : answer.id;
        if (turnId && turns.has(turnId)) throw new Error(uiText('备份中存在重复的追问编号。', 'The backup contains duplicate follow-up IDs.'));
        if (turnId) turns.add(turnId);
        const key = slot(ch.id,n.id,turnId);
        const group = history.get(key) ?? [];
        const selected = answer.version ?? 1;
        const count = answer.versionCount ?? 1;
        if ((count > 1 && (!answer.content.trim() || answer.status === 'streaming')) ||
            count !== group.length+1 || selected>count || group.some(v=>v.number>count || !v.answer.content.trim()) ||
            new Set([selected, ...group.map(v=>v.number)]).size !== count) {
          throw new Error(uiText('回答版本编号重复或历史记录不完整。', 'Answer versions have duplicate numbers or the version history is incomplete.'));
        }
        history.delete(key);
        for (const revision of [answer, ...group.map(g => g.answer)]) {
          const checks = revision.quality?.quizzes;
          if (!checks) continue;
          const questions = new Set(quizzesIn(revision.content).map(row => row.key));
          const seen = new Set<string>();
          for (const check of checks) {
            const identity = JSON.stringify([turnId, check.key]);
            if (!questions.delete(check.key) || seen.has(check.id) ||
               (check.id.startsWith('qv_') && quizKeys.has(check.id) && quizKeys.get(check.id) !== identity)) {
              throw new Error(uiText('备份中的小测核验记录与题目或题号不匹配。', 'A quiz check in the backup does not match its question or question ID.'));
            }
            seen.add(check.id);
            quizKeys.set(check.id, identity);
          }
          if (questions.size) throw new Error(uiText('备份中的题目缺少对应核验结果。', 'The backup is missing a verification result for a quiz question.'));
        }
      }
    }
  }
  if (history.size) throw new Error(uiText('回答版本与所属节点或追问不匹配。', 'An answer version does not match its node or follow-up.'));
}

export function parseBookBackup(input: unknown, maxChapters: number): BookBackup {
  // 无版本号的旧导出只有 Book。任何带学习记录的文件都必须同时带版本和两份记录。
  const legacy = !!input && typeof input === 'object' && !Array.isArray(input) &&
    !['backupVersion', 'quizAttempts', 'reviewCards', 'answerVersions'].some(key => Object.hasOwn(input, key));
  const result = backupSchema(maxChapters).safeParse(legacy ? { ...input, backupVersion: 1, quizAttempts: [], reviewCards: [] } : input);
  if (!result.success) {
    const issue = result.error.issues[0];
    if (issue?.path[0] === 'backupVersion') {
      throw new Error(uiText(
        '备份版本缺失或不受支持，请使用导出时的应用版本恢复。',
        'The backup version is missing or unsupported. Restore it with the version of LeafBook that exported it.',
      ));
    }
    if (issue?.code === 'too_big' && (issue.origin === 'array' || issue.origin === 'string')) {
      throw new BackupTooLarge(uiText('备份中的内容超过单书上限。', 'The backup exceeds the content limit for a single book.'));
    }
    throw new Error(uiText('备份字段不完整或格式错误，请选择由书本导出的完整 JSON 文件。', 'The backup has missing or invalid fields. Choose the complete JSON file exported from the book.'));
  }
  const data = result.data;
  checkBook(data, legacy);
  protectSharedCopy(data);
  return data;
}

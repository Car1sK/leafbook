import { randomUUID } from 'node:crypto';
import { fromMarkdown } from 'mdast-util-from-markdown';
import type { RootContent } from 'mdast';
import { quizConflict } from '../shared/quality-rules.js';
import type { QuizCheck } from '../shared/quiz.js';
import type { Answer } from '../storage/answers.js';
import { hashQuizQuestion, parseQuizPayload, quizKey, quizIdentity, type ParsedQuizItem } from '../shared/quiz.js';

import { uiText } from '../languages.js';
import { studyText, type StudyLanguages } from '../shared/language.js';

export interface QuizRef {
  key: string;
  item: ParsedQuizItem;
  raw: unknown;
  block: string;
  index: number;
  from: number;
  to: number;
  prefix: string;
  fence: string;
}

// Walk code nodes, never examples of a quiz inside another code block. Only
// replace the selected fence so edits preserve the surrounding Markdown.
export function quizzesIn(content: string): QuizRef[] {
  if (!/(?:`{3,}|~{3,})[ \t]*quiz\b/i.test(content)) return [];
  const rows: QuizRef[] = [];
  const visit = (n: RootContent) => {
    if ('children' in n) {
      for (const child of n.children) visit(child);
      return;
    }
    if (n.type !== 'code' || n.lang?.toLowerCase() !== 'quiz') return;
    const from = n.position?.start.offset,
      to = n.position?.end.offset;
    if (from === undefined || to === undefined) return;
    const fence = /^(`{3,}|~{3,})/.exec(content.slice(from, to))?.[1];
    if (!fence) return;
    const prefix = content
      .slice(content.lastIndexOf('\n', from - 1) + 1, from)
      .replace(/[-+*]|\d+[.)]/g, m => ' '.repeat(m.length));
    for (const [index, entry] of parseQuizPayload(n.value).entries()) {
      if (entry.item)
        rows.push({
          key: quizKey(entry.item),
          item: entry.item,
          raw: entry.raw,
          block: n.value,
          index,
          from,
          to,
          fence,
          prefix,
        });
    }
  };
  for (const child of fromMarkdown(content).children) visit(child);
  return rows;
}

export function replaceOneQuiz(text: string, row: QuizRef, replacement: object) {
  let block = JSON.parse(row.block);
  if (Array.isArray(block)) block[row.index] = replacement;
  else if (Array.isArray(block?.items)) block.items[row.index] = replacement;
  else block = replacement;
  const lines = [row.fence + 'quiz', JSON.stringify(block), row.fence].join('\n' + row.prefix);
  return text.slice(0, row.from) + lines + text.slice(row.to);
}

// Previews and lesson history need the exercise, not its answer key or the
// machine-readable guide. Keep code examples containing a nested fence intact.
export function quizPreview(text: string) {
  const blocks = new Map<number, { to: number; questions: string[] }>();
  for (const {from, to, item} of quizzesIn(text)) {
    const block = blocks.get(from) ?? { to, questions: [] };
    block.questions.push(item.question + '\n' + item.options.map((option, i) =>
      String.fromCharCode(65 + i) + '. ' + option).join('  '));
    blocks.set(from, block);
  }
  let start = 0;
  const out: string[] = [];
  for (const [from, block] of blocks) {
    out.push(text.slice(start, from), block.questions.join('\n'));
    start = block.to;
  }
  return out.length ? out.join('') + text.slice(start) : text;
}

export function currentQuiz(answer: Answer, id: string, version?: number) {
  if (version !== undefined && version !== (answer.version ?? 1))
    throw new Error(uiText('当前版本已经改变，请重新打开题目。', 'This version changed. Open the quiz again.'));
  const found = quizzesIn(answer.content)
    .map(row => ({ ...row, ...quizIdentity(row.item, answer.quality?.quizzes) }))
    .filter(row => row.hash === id);
  const first = found[0];
  if (!first || (answer.quality?.quizzes?.length && !first.check) || found.some(row => row.key !== first.key))
    throw new Error(uiText('题目已变更或不存在，请刷新后再答。', 'This question changed or is no longer available. Refresh and try again.'));
  const conflict =
    first.item.conflict ??
    quizConflict(first.item) ??
    (first.check?.status === 'conflict' ? first.check.reason || uiText('核对结果有分歧。', 'The checks disagree.') : undefined);
  return { ...first, conflict };
}

export interface QuizEdit {
  questionHash: string;
  from: number;
  turnId?: string;
  replacement: object;
  check: QuizCheck;
  original: string;
  usage?: import('../types.js').TokenUsage;
}

export const newQuizId = () => 'qv_' + randomUUID().replace(/-/g, '');

export function contradictoryQuestions(rows: QuizRef[]) {
  const first = new Map<string, number>();
  const conflicts = new Set<string>();
  for (const { item } of rows) {
    const hash = hashQuizQuestion(item.question, item.options);
    if (first.has(hash) && first.get(hash) !== item.answerIndex) conflicts.add(hash);
    first.set(hash, item.answerIndex);
  }
  return conflicts;
}

export function changedQuiz(answer: Answer, edit: QuizEdit) {
  if (answer.status !== 'ready' || answer.content !== edit.original)
    throw new Error(uiText('讲解已经改变，请重新打开题目。', 'This lesson changed. Reopen the quiz.'));
  const old = currentQuiz(answer, edit.questionHash, edit.from);
  if (!old.conflict) throw new Error(uiText('这道题已经处理过了。', 'This question was already resolved.'));
  const content = replaceOneQuiz(answer.content, old, edit.replacement);
  const quizzes: QuizCheck[] = [];
  let inserted = false;
  const rows = quizzesIn(content);
  const conflicts = contradictoryQuestions(rows);
  const legacyIds = new Set<string>();
  for (const row of rows) {
    if (row.from === old.from && row.index === old.index) {
      if (row.key !== edit.check.key || row.item.conflict || quizConflict(row.item))
        throw new Error(uiText('新答案仍有冲突，已保留原题。', 'The new answer still conflicts with the explanation. The original question was kept.'));
      quizzes.push(edit.check);
      inserted = true;
    } else {
      if (row.key === edit.check.key) throw new Error(uiText('新题与现有题目重复。请重新出题。', 'The new question duplicates an existing one. Try another.'));
      const { hash, check } = quizIdentity(row.item, answer.quality?.quizzes);
      if (quizzes.some(q => q.key === row.key)) continue;
      if (check) {
        quizzes.push(check);
        continue;
      }
      // Old attempts only identify the question and choices. Keep that ID
      // once, never copy a single historical result to different answers.
      const id = legacyIds.has(hash) ? newQuizId() : hash;
      legacyIds.add(hash);
      quizzes.push(
        conflicts.has(hash)
          ? { key: row.key, id, status: 'conflict', reason: studyText(answer.generationLanguages, '相同题目给出了不同的正确选项。', 'The same question has conflicting answer keys.') }
          : { key: row.key, id, status: 'unverified', reason: studyText(answer.generationLanguages, '旧题未经独立核对。', 'This older question has not been independently checked.') },
      );
    }
  }
  if (!inserted) throw new Error(uiText('新题格式不完整，已保留原题。', 'The new question is incomplete. The original was kept.'));
  return { content, quality: { ...answer.quality, quizzes } };
}

export function exportQuizzes(text: string, checks?: QuizCheck[], study?: StudyLanguages, exam = false) {
  const t = (zh: string, en: string) => studyText(study, zh, en);
  const blocks = new Map(quizzesIn(text).map(row => [row.from, row]));
  for (const ref of [...blocks.values()].reverse()) {
    const lines = parseQuizPayload(ref.block)
      .map(({ raw, item }) => {
        if (!item) return ['```json', JSON.stringify(raw, null, 2), '```'].join('\n');
        const { check } = quizIdentity(item, checks);
        const parts = [(exam ? t('**题目** ', '**Question** ') : t('**随堂小测**：', '**Quiz** — ')) + item.question, ''];
        item.options.forEach((opt, i) => parts.push(`- ${String.fromCharCode(65 + i)}. ${opt}`));
        if (!exam && item.hint) parts.push('', t('**提示**：', '**Hint** — ') + item.hint);
        if (check?.status === 'conflict' || item.conflict || quizConflict(item)) {
          parts.push('', exam ? t('**答案存疑，请核对原题。**', '**The answer is disputed. Check the source.**') : t('**答案存疑，暂不判分。**', '**Grading paused. Check the disputed answer.**'));
        } else {
          if (item.guide?.points?.length) {
            const labels = { goal: t('问什么', 'Goal'), given: t('已知', 'Given'), constraint: t('限制', 'Constraint') };
            parts.push('', t('**读题要点**', '**Key information**'));
            for (const point of item.guide.points) parts.push('- **' + labels[point.role] + '** ' + point.text + ' — “' + point.quote + '”');
          }
          if (!exam && item.guide?.steps.length) {
            parts.push('',t('**分步读题**','**Read the question**'));
            for (const step of item.guide.steps) {
              parts.push('',step.prompt, ...step.options.map((s,i) => '- ' + String.fromCharCode(65+i) + '. ' + s),
                '', '“' + step.quote + '” — ' + step.why);
            }
          }
          const label =
            check?.status === 'confirmed'
              ? t('手动确认的答案', 'Answer confirmed by the reader')
              : check?.status === 'unverified'
                ? t('参考答案（未完成核验）', 'Suggested answer (unverified)')
                : t('参考答案', 'Suggested answer');
          parts.push(
            '',
            `**${label}**${t('：', ' — ')}${String.fromCharCode(65 + item.answerIndex)}${item.explanation ? ' — ' + item.explanation : ''}`,
          );
        }
        return parts
          .join('\n')
          .split(/\r?\n/)
          .map(line => (line ? '> ' + line : '>'))
          .join('\n');
      })
      .join('\n\n');
    text = text.slice(0, ref.from) + lines.replaceAll('\n', '\n' + ref.prefix) + text.slice(ref.to);
  }
  return text;
}

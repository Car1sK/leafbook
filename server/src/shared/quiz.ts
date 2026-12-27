import { readQuizGuide, type QuizGuide } from './quiz-guide.js';

export type QuizCheck = {
  key: string;
  id: string;
  status: 'verified' | 'unverified' | 'conflict' | 'confirmed';
  reason?: string;
};

// Older reveal cards sometimes put the actual question after a generic lead-in.
export function workedTitle(title: string) {
  return title.replace(/^(?:先(?:自己)?想(?:一想|想|\s*\d+\s*秒)?|think(?: it through| for \d+ seconds)?)(?:\s*[：:]\s*|$)/i,'').trim();
}

export interface ParsedQuizItem {
  conflict?: string;
  question: string;
  options: string[];
  answerIndex: number;
  explanation: string;
  hint?: string;
  guide?: QuizGuide;
}

// Old attempts are keyed by the question and options. New questions get a
// server-issued ID so that a replacement answer never regrades a past attempt.
export function hashQuizQuestion(question: string, options: string[]): string {
  const input = [question, ...options].map(value => value.trim()).join('\u001f');
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) h = Math.imul(h ^ input.charCodeAt(i), 0x01000193);
  return 'qh_' + (h >>> 0).toString(16).padStart(8, '0');
}

export function quizKey(item: ParsedQuizItem) {
  // Changing an optional reading aid must never detach an earlier answer or check.
  return hashQuizQuestion(
    JSON.stringify([item.question, item.options, item.answerIndex, item.explanation, item.hint, item.conflict]),
    [],
  );
}

function legacyIndex(value: unknown, options: string[]) {
  const answer = typeof value === 'string' ? value.trim() : value;
  if (typeof answer === 'number' || (typeof answer === 'string' && /^\d+$/.test(answer))) {
    const n = Number(answer);
    return n === options.length ? n - 1 : n;
  }
  if (typeof answer !== 'string') return -1;
  const letter = answer.match(/^([A-Ha-h])(?:[.、)\s]|$)/)?.[1];
  return letter ? letter.toUpperCase().charCodeAt(0) - 65 : options.indexOf(answer);
}

function normalizeQuizItem(raw: unknown): ParsedQuizItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const question = typeof obj.question === 'string' ? obj.question.trim() : '';
  const options = Array.isArray(obj.options)
    ? obj.options.filter((v): v is string => typeof v === 'string' && !!v.trim()).map(v => v.trim())
    : [];
  if (!question || options.length < 2 || options.length > 8) return null;

  const indexes: number[] = [];
  if (obj.answerLetter !== undefined) {
    const letter = String(obj.answerLetter).trim().toUpperCase();
    indexes.push(/^[A-H]$/.test(letter) ? letter.charCodeAt(0) - 65 : -1);
  }
  if (obj.answerText !== undefined)
    indexes.push(typeof obj.answerText === 'string' ? options.indexOf(obj.answerText.trim()) : -1);
  for (const key of ['answer', 'correct', 'answerIndex']) {
    if (obj[key] !== undefined && obj[key] !== null) indexes.push(legacyIndex(obj[key], options));
  }
  const answerIndex = indexes.find(n => Number.isInteger(n) && n >= 0 && n < options.length);
  if (answerIndex === undefined) return null;
  const conflict = indexes.some(n => n !== answerIndex)
    ? '标出的答案与选项内容不一致。'
    : new Set(options).size !== options.length || options.length !== (obj.options as unknown[]).length
      ? '题目含空白或重复选项。'
      : undefined;
  const explanation = typeof obj.explanation === 'string' ? obj.explanation.trim() : '';
  const hint = typeof obj.hint === 'string' && obj.hint.trim() ? obj.hint.trim() : undefined;
  const guide = !conflict && readQuizGuide(obj.guide, question, options);
  return { question, options, answerIndex, explanation, hint, ...(conflict ? { conflict } : {}), ...(guide ? { guide } : {}) };
}

export function quizIdentity(item: ParsedQuizItem, checks: QuizCheck[] | undefined) {
  const key = quizKey(item);
  const check = checks?.find(c => c.key === key);
  return { check, hash: check?.id ?? hashQuizQuestion(item.question, item.options) };
}

// 逐项保留原始内容，无法判分的题目也能随整组导出。
export function parseQuizPayload(raw: string) {
  try {
    const parsed: unknown = JSON.parse(raw.trim());
    const items = parsed && typeof parsed === 'object' && 'items' in parsed ? parsed.items : parsed;
    const entries: unknown[] = Array.isArray(items) ? items : [parsed];
    return entries.map(entry => ({ raw: entry, item: normalizeQuizItem(entry) }));
  } catch {
    return [];
  }
}

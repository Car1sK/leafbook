import { languageOf, type StudyLanguages } from './language.js';

// The labels are part of saved Markdown. Read either language independently
// of the current book settings, but only generate the book's own labels.
const labels = {
  question: { 'zh-CN': '题目', en: 'Question' },
  reasoning: { 'zh-CN': '怎么想', en: 'Reasoning' },
  answer: { 'zh-CN': '卷面答案', en: 'Exam answer' },
  gap: { 'zh-CN': '材料缺口', en: 'Missing source material' },
  pending: { 'zh-CN': '讲解待核', en: 'Needs verification' },
  practice: { 'zh-CN': '自拟', en: 'Practice example' },
};
type Heading = Exclude<keyof typeof labels, 'practice'>;
const parts = ['question', 'reasoning', 'answer'] as const;

export function reviewLabel(study: StudyLanguages | undefined, kind: keyof typeof labels) {
  return labels[kind][languageOf(study)];
}

export function reviewHeading(study: StudyLanguages | undefined, kind: Heading) {
  return '**' + reviewLabel(study, kind) + '**';
}

function marker(kind: Heading) {
  return '\\*\\*(?:' + Object.values(labels[kind]).join('|') + ')[：:]?\\*\\*';
}

export function hasReviewHeading(text: string, kind: Heading): boolean {
  return new RegExp('^[ \\t]*' + marker(kind), 'im').test(text);
}

const ordered = new RegExp('^[ \\t]*(?:' + parts.map(k => '(' + marker(k) + ')').join('|') + ')', 'gim');
const anyPart = new RegExp(parts.map(marker).join('|'), 'i');
const initialGap = new RegExp('^' + marker('gap'), 'i');
const gapLine = new RegExp('^[ \\t]*' + marker('gap') + '.*', 'gim');
const question = new RegExp('^\\s*' + marker('question'), 'i');
const practice = new RegExp('^\\s*[（(【*]*(?:' + labels.practice['zh-CN'] + '|' + labels.practice.en + '\\b)', 'i');

export function isPracticeExample(text: string) {
  return practice.test(text);
}

export function stripQuestionHeading(text: string) {
  return text.replace(question, '').replace(/^\s*\*\*(?:题干|题面)[：:]?\*\*/, '');
}

export function withoutGapLines(text: string) {
  return text.replace(gapLine, '');
}

export function reviewGapDetail(text: string) {
  if (initialGap.test(text) && !anyPart.test(text)) return text.replace(initialGap, '');
}

// Keep duplicates and their order so a repeated label cannot mask a missing
// section. Never translate the text or rewrite inline bold words.
export function reviewParts(text: string) {
  const matches = Array.from(text.matchAll(ordered));
  return matches.map((match, i) => ({
    kind: parts[match.slice(1).findIndex(Boolean)]!,
    text: text.slice(match.index + match[0].length, matches[i + 1]?.index),
  }));
}

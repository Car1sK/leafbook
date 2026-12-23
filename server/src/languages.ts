import { AsyncLocalStorage } from 'node:async_hooks';
import { z } from 'zod';
import { type Language, type StudyLanguages, languageOf, validExamLanguage } from './shared/language.js';

export class MissingItemError extends Error {
  constructor(zh: string, en: string) { super(uiText(zh, en)); }
}

export const languageSchema = z.enum(['zh-CN', 'en']);
export const studyLanguagesSchema = z.object({
  explanationLanguage: languageSchema,
  examAnswerLanguage: z.string().trim().refine(validExamLanguage, { error: () => uiText('请输入语言名称。', 'Please enter a language name.') }).optional(),
}).strict();

export function generationLanguages(input: StudyLanguages): StudyLanguages {
  return {
    explanationLanguage: languageOf(input),
    ...(input.examAnswerLanguage ? { examAnswerLanguage: input.examAnswerLanguage } : {}),
  };
}

// Each request keeps its UI language, including async work. Never use it for teaching.
const ui = new AsyncLocalStorage<Language>();
export function withUiLanguage<T>(value: Language, run: () => T) {
  return ui.run(value, run);
}
export function uiText(zh: string, en: string) {
  return ui.getStore() === 'en' ? en : zh;
}

import type { Book } from '../types.js';
import { studyText, type StudyLanguages } from '../shared/language.js';

export const reviewAudience = '默认读者是零基础，想尽快学会独立应对这类考题。不能假定读者已经看过原题、记得术语或懂公式。只在解题需要时补基础，先用题中具体的人、事、数量解释，再给术语。省去重复和背景铺陈，不能省掉把条件连到结论的关键一步。';

export const reviewAudienceEn =
  'Help a beginner solve similar exam problems independently. Assume no prior knowledge of the question, terminology or formulas. Introduce only the prerequisites needed now. Explain them through the people, events or quantities in the problem before naming them. Cut repetition while keeping every essential link from the conditions to the conclusion.';

export function focusDirectiveInstructions(book: Pick<Book, 'focusDirective'> & StudyLanguages): string[] {
  if (!book.focusDirective?.trim()) return [];
  return [
    studyText(book,
      '【最高优先级人为定向约束】严格遵守读者指定的聚焦方向、排除范围和讲解口径，同时遵守输出格式与真实引用要求。\n',
      'Reader priorities for this book. Respect the specified focus, exclusions and teaching approach. The current request takes precedence for the part it addresses. Keep the required output format and cite only real evidence.\n') +
      book.focusDirective.trim(),
  ];
}

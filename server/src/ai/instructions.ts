import type { Book } from '../types.js';

export function focusDirectiveInstructions(book: Pick<Book, 'focusDirective'>): string[] {
  if (!book.focusDirective?.trim()) return [];
  return [
    '【最高优先级人为定向约束】严格遵守读者指定的聚焦方向、排除范围和讲解口径，同时遵守输出格式与真实引用要求。\n' +
      book.focusDirective.trim(),
  ];
}

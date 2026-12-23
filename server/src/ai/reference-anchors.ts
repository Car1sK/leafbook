import { z } from 'zod';
import { studyText, type StudyLanguages } from '../shared/language.js';
import type { BookReferenceAnchor } from '../types.js';

const authorityNames = new Map([
  ['百科参考', 'Encyclopedia'],
  ['开源教材', 'Open textbook'],
  ['开放论文', 'Open-access paper'],
  ['名校公开课', 'Open university course'],
  ['官方文档', 'Official documentation'],
  ['公开文档', 'Public documentation'],
]);

export function authorityText(label: string, study?: StudyLanguages) {
  return studyText(study, label, authorityNames.get(label) ?? label);
}

export const referenceAnchorSchema = z.object({
  name: z.string().trim().min(1).max(200),
  kind: z.enum(['textbook', 'course', 'docs', 'paper', 'standard']),
  role: z.string().trim().min(1).max(400),
  confidence: z.enum(['high', 'medium', 'low']),
  url: z.string().url().max(2000).regex(/^https?:\/\//i).optional(),
});

/** Model suggestions are optional. Keep usable entries even if their neighbours are malformed. */
export function parseReferenceAnchors(value: unknown): BookReferenceAnchor[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const anchors: BookReferenceAnchor[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const parsed = referenceAnchorSchema.safeParse({
      ...item,
      name: typeof item.name === 'string' ? item.name.trim().slice(0, 200) : undefined,
      role: typeof item.role === 'string' ? item.role.trim().slice(0, 400) : undefined,
      url: referenceAnchorSchema.shape.url.safeParse(item.url).success ? item.url : undefined,
    });
    if (parsed.success && !anchors.some((a) => a.name === parsed.data.name)) anchors.push(parsed.data);
    if (anchors.length === 3) break;
  }
  return anchors;
}

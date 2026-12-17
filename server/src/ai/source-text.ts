import type { BookSourceProvenance } from '../types.js';

import { MAX_SOURCE_CHARS } from '../source-limits.js';
export { MAX_SOURCE_CHARS };

export function sourceLabel(provenance?: BookSourceProvenance, authorityLabel?: string): string {
  if (!provenance || provenance === 'user') return '用户提供';
  return `自动核实·${authorityLabel || (provenance === 'auto-primary' ? '公开一手资料' : '百科参考')}`;
}

export function cleanExtractedText(raw: string, maxChars = MAX_SOURCE_CHARS): string {
  const normalized = raw
    .replace(/\r\n?/g, '\n')
    .replace(/\u0000/g, '')
    .replace(/(?<![ \t])[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, maxChars).trimEnd()}\n\n…（资料较长，已截断保留前 ${maxChars} 字）`;
}

export function cleanPagedText(raw: string): string {
  const text = cleanExtractedText(raw, Infinity);
  if (text.length > MAX_SOURCE_CHARS) throw new Error('资料文字超过单份 200 万字上限，请按章节拆分后上传，以保留每一页原文和页码。');
  return text;
}

export function withoutReferences(content: string): string {
  // Keep line offsets and page boundaries intact for citations after an appendix.
  return content.replace(/^<!-- ref-section:start -->\r?$[\s\S]*?(?:^<!-- ref-section:end -->\r?$|(?![\s\S]))/gm,
    section => section.replace(/^(?!<!--\s*page:\d+\s*-->)[^\r\n]+/gm, ''));
}

import type { BookSourceProvenance } from '../types.js';
import { uiText } from '../languages.js';

import { MAX_SOURCE_CHARS } from '../source-limits.js';
export { MAX_SOURCE_CHARS };

// Only these messages are safe to pass on from parsers and network reads.
export class SourceError extends Error {
  constructor(readonly zh: string, readonly en: string) {
    super(uiText(zh, en));
  }
}

export function sourceLimitError(limit: number, isUser: boolean) {
  return new SourceError(
    `每本书最多放 ${limit} 份${isUser ? '用户' : '自动'}资料，请减少后再试。`,
    `Each book can have up to ${limit} ${isUser ? 'user-provided' : 'automatically added'} sources. Remove some sources and try again.`,
  );
}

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
  if (text.length > MAX_SOURCE_CHARS) throw new SourceError(
    '资料文字超过单份 200 万字上限，请按章节拆分后上传，以保留每一页原文和页码。',
    'This source exceeds the 2 million character limit. Split it by chapter before uploading to preserve the text and page numbers.',
  );
  return text;
}

export const referenceHeading = /^(?:#{1,3}\s*)?(?:References|Bibliography|参考文献)$/i;
export const appendixPattern = /^(?:#{1,3}\s*)?(?:\d+(?:\.\d+)*\.?\s+)?(?:(?:Appendix(?:es)?|Appendices|Supplementary Materials?|Supporting Information)\b|附录|补充材料)/i;

const chapterLabel = /^(?:(?:chapter|unit|part|lecture|lesson)\s+(?:\d{1,3}|[IVXLCDM]+)|第\s*[零〇一二三四五六七八九十百\d]+\s*(?:章|篇|单元|讲|节))/i;
const sectionName = /^(?:exercises|problems|answers to (?:problems|exercises)|习题|练习题?|思考题|习题答案|习题解答|索引|index)$/i;
const numberedHeading = /^#{1,6}\s+(\d{1,2}(?:\.\d{1,2})*)/;
const numberedTitle = /^(?:\.?\s+(?=[\p{Lu}\p{Lo}])|\s*[:：–—-]\s*)(\p{L}[\p{L}\p{M} '&’:/：-]*)$/u;
const namedTitle = /^(?:\.?\s+(?=[\p{Lu}\p{Lo}\d])|\s*[:：–—-]\s*|(?=\p{Script=Han}))(.+)$/u;
const citationLine = /^(?:\[\d+\]|doi:|https?:\/\/)|[,(，]\s*(?:19|20)\d{2}\b/i;

// A bare number can be a bibliography entry. Require a marked heading and
// a title, even though a named chapter or lecture can stand on its own.
export function resumesAfterReferences(line: string, following?: string): boolean {
  if (appendixPattern.test(line)) return true;
  const text = line.replace(/^#{1,6}\s*/, '');
  if (sectionName.test(text)) return true;
  if (text.length > 90) return false;
  const label = chapterLabel.exec(text)?.[0];
  const prefix = label ?? numberedHeading.exec(line)?.[1];
  if (!prefix) return false;
  if (label !== text) {
    const title = (label ? namedTitle : numberedTitle).exec(text.slice(prefix.length))?.[1];
    if (!title || referenceHeading.test(title) || !/\p{L}/u.test(title) ||
        /[。.!?！？]$|[|·]\s*\d+$/u.test(title) || citationLine.test(title)) return false;
  }

  // PDF formatting can promote a reference number or page header to ##.
  // Look for body text rather than another entry or a publication line.
  if (following === undefined) return true;
  const next = /^\s*(?:<!-- page:\d+ -->\s*)*([^\r\n]*)/.exec(following)?.[1] ?? '';
  if (citationLine.test(next) || referenceHeading.test(next)) return false;
  if (label) return true;
  return !!next && next !== '<!-- ref-section:end -->' &&
    !/^(?:#{1,6}\s+)?(?:\d+[.)]?\s+|\(\d+\))/.test(next);
}

export function filterReferences(content: string) {
  let resumed = false;
  let referencesExcludedCount = 0;
  // Preserve offsets for excerpts and citations, including on old imports
  // whose closing marker is many chapters too late.
  const visible = content.replace(/^<!-- ref-section:start -->\r?$[\s\S]*?(?:^<!-- ref-section:end -->\r?$|(?![\s\S]))/gm,
    section => {
      let hidden = true;
      return section.replace(/^[^\r\n]+/gm, (line, offset) => {
        if (line === '<!-- ref-section:start -->' || line === '<!-- ref-section:end -->') return '';
        if (/^<!--\s*page:\d+\s*-->/.test(line)) return line;
        if (hidden && resumesAfterReferences(line.trim(), section.slice(offset + line.length))) {
          hidden = false;
          resumed = true;
        }
        // A single old marker can span multiple chapter bibliographies.
        if (referenceHeading.test(line.trim())) hidden = true;
        else if (hidden && line.trim()) referencesExcludedCount++;
        return hidden ? '' : line;
      });
    });
  return { visible, resumed, referencesExcludedCount };
}

export function withoutReferences(content: string): string {
  return filterReferences(content).visible;
}

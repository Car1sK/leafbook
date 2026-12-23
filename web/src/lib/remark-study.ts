import { t } from './language';
import type { KnowledgeNode, NodeCitation } from '../types';
import { codeFence, containerPrefix, INLINE_CODE, type CodeFence } from './markdown-math';

export { sanitizeStreamingMarkdown } from './markdown-math';

export interface QuoteMatchGroup {
  quote: string;
  nodeIds: string[];
}

interface MdastNode {
  type: string;
  value?: string;
  children?: MdastNode[];
  data?: {
    hName?: string;
    hProperties?: Record<string, unknown>;
  };
}

const SKIP_ANCESTOR_TYPES = new Set(['code', 'inlineCode', 'math', 'inlineMath', 'link', 'linkReference', 'html']);
const TERM_PAIR_RE = /\[\[([^[\]\n]{1,60})\]\]/g;
const CITATION_TAG_RE = /\[(S\d+(?::(?:p\d+|L\d+(?:-\d+)?))?)\]/g;

export function formatCitationPillLabel(tag: string): string {
  const m = tag.match(/^S(\d+)(?::(p(\d+)|L(\d+(?:-\d+)?)))?$/);
  if (!m) return tag;
  if (m[3]) return `S${m[1]} · p.${m[3]}`;
  if (m[4]) return `S${m[1]} · L${m[4]}`;
  return `S${m[1]}`;
}

function isPageCitation(citation: NodeCitation): boolean {
  const page = /^S(\d+):p(\d+)$/.exec(citation.tag);
  return !!page && Number(page[1]) === citation.sourceIndex && Number(page[2]) === citation.pageNum
    && Number.isSafeInteger(citation.pageNum) && citation.pageNum > 0;
}

function citationGroup(items: NodeCitation[]) {
  const first = items[0]!;
  if (items.length === 1) return { citations: items, label: formatCitationPillLabel(first.tag) };

  // 不展开页码区间。显示和选页都只使用原始引用，重复页保留首次引用。
  const byPage = new Map<number, NodeCitation>();
  for (const item of items) {
    if (!byPage.has(item.pageNum!)) byPage.set(item.pageNum!, item);
  }
  const pages = [...byPage.keys()].sort((a, b) => a - b);
  const citations = pages.map(page => byPage.get(page)!);
  const ranges: string[] = [];
  for (let i = 0; i < pages.length; i++) {
    const start = pages[i]!;
    while (pages[i + 1] === pages[i]! + 1) i++;
    const end = pages[i]!;
    ranges.push(start === end ? String(start) : `${start}–${end}`);
  }
  return { citations, label: `S${first.sourceIndex} · p.${ranges.join(t('、', ', '))}` };
}

function citationRuns(text: string, verified: ReadonlyMap<string, NodeCitation>) {
  const runs: { start: number; end: number; items: NodeCitation[] }[] = [];
  for (const match of text.matchAll(CITATION_TAG_RE)) {
    const citation = verified.get(match[1]!);
    if (!citation) continue;
    const last = runs.at(-1);
    const first = last?.items[0];
    const end = match.index + match[0].length;
    if (last && first?.sourceId && first.sourceId === citation.sourceId && first.sourceIndex === citation.sourceIndex
      && first.sourceHash === citation.sourceHash && isPageCitation(first) && isPageCitation(citation)
      && /^[\t\p{Zs}]*$/u.test(text.slice(last.end, match.index))) {
      last.items.push(citation);
      last.end = end;
    } else {
      runs.push({ start: match.index, end, items: [citation] });
    }
  }
  return runs;
}

// 底部列表本身已去重，不能仅凭列表顺序把正文中分隔开的引用合并。
export function footerCitationGroups(markdown: string, verified: ReadonlyMap<string, NodeCitation>) {
  const remaining = new Map(verified);
  const groups = [];
  let fence: CodeFence | undefined;
  for (const line of markdown.split('\n')) {
    const previous = fence;
    fence = codeFence(line, containerPrefix(line), fence);
    if (previous || fence || !line.includes('[S')) continue;
    for (const run of citationRuns(line.replace(CODE_OR_TERM, '\n'), verified)) {
      const items = run.items.filter(c => remaining.delete(c.tag));
      if (items.length) groups.push(citationGroup(items));
    }
    if (!remaining.size) break;
  }
  for (const citation of remaining.values()) groups.push(citationGroup([citation]));
  return groups;
}

export function buildQuoteGroups(childNodes: KnowledgeNode[]): QuoteMatchGroup[] {
  const map = new Map<string, string[]>();
  for (const child of childNodes) {
    const q = child.anchor?.quote?.trim();
    if (!q || q.length < 2) continue;
    const list = map.get(q) ?? [];
    list.push(child.id);
    map.set(q, list);
  }
  return Array.from(map.entries())
    .map(([quote, nodeIds]) => ({ quote, nodeIds }))
    .sort((a, b) => b.quote.length - a.quote.length);
}

/**
 * Single-pass Remark AST plugin that transforms:
 * - Already-asked anchor quotes into `<mark class="asked-highlight" data-highlight-ids="...">`
 * - First occurrence of `[[term]]` into `<span data-study-term="...">`
 * Runs strictly on plain `text` AST nodes, so it works cleanly inside `**bold**`, lists, tables,
 * blockquotes, and NEVER touches code/math or produces double-nested `<mark>` tags.
 */
export function createRemarkStudyPlugin(quoteGroups: QuoteMatchGroup[], verified?: ReadonlyMap<string, NodeCitation>) {
  const quoteByText = new Map<string, string[]>(quoteGroups.map((g) => [g.quote, g.nodeIds]));

  return function remarkStudyPlugin() {
    return (tree: MdastNode) => {
      const seenTerms = new Set<string>();

      const makeCitationNode = ({ citations, label }: ReturnType<typeof citationGroup>): MdastNode => ({
        type: 'studyCitation',
        data: {
          hName: 'button',
          hProperties: {
            type: 'button',
            className: ['citation-pill'],
            'data-citation-tags': citations.map(c => c.tag).join(' '),
          },
        },
        children: [{ type: 'text', value: label }],
      });

      const makeHighlightNode = (text: string, nodeIds: string[]): MdastNode => ({
        type: 'studyHighlight',
        data: {
          hName: 'mark',
          hProperties: {
            className: ['asked-highlight'],
            'data-highlight-ids': nodeIds.join(','),
            'data-highlight-quote': text,
          },
        },
        children: [{ type: 'text', value: text }],
      });

      const makeTermNode = (term: string): MdastNode => ({
        type: 'studyTerm',
        data: {
          hName: 'span',
          hProperties: {
            className: ['term-anchor'],
            role: 'button',
            tabIndex: 0,
            'data-study-term': term,
          },
        },
        children: [{ type: 'text', value: term }],
      });

      const splitPlainTextByCitations = (segment: string): MdastNode[] => {
        if (!segment || !verified?.size) {
          return segment ? [{ type: 'text', value: segment }] : [];
        }
        const out: MdastNode[] = [];
        let last = 0;
        for (const group of citationRuns(segment, verified)) {
          if (group.start > last) {
            out.push({ type: 'text', value: segment.slice(last, group.start) });
          }
          out.push(makeCitationNode(citationGroup(group.items)));
          last = group.end;
        }
        if (last < segment.length) {
          out.push({ type: 'text', value: segment.slice(last) });
        }
        return out;
      };

      const splitPlainTextByQuotes = (segment: string): MdastNode[] => {
        if (!segment || quoteGroups.length === 0) {
          return splitPlainTextByCitations(segment);
        }
        // Find earliest matching quote (longest wins on tie because quoteGroups is length-desc)
        let bestIdx = -1;
        let bestGroup: QuoteMatchGroup | undefined;
        for (const group of quoteGroups) {
          const idx = segment.indexOf(group.quote);
          if (idx === -1) continue;
          if (bestIdx === -1 || idx < bestIdx) {
            bestIdx = idx;
            bestGroup = group;
          }
        }
        if (bestIdx === -1 || !bestGroup) {
          return splitPlainTextByCitations(segment);
        }
        const out: MdastNode[] = [];
        if (bestIdx > 0) {
          out.push(...splitPlainTextByCitations(segment.slice(0, bestIdx)));
        }
        out.push(makeHighlightNode(bestGroup.quote, bestGroup.nodeIds));
        const tail = segment.slice(bestIdx + bestGroup.quote.length);
        if (tail) {
          out.push(...splitPlainTextByQuotes(tail));
        }
        return out;
      };

      const transformTextValue = (value: string): MdastNode[] => {
        const result: MdastNode[] = [];
        let lastIndex = 0;
        TERM_PAIR_RE.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = TERM_PAIR_RE.exec(value)) !== null) {
          if (match.index > lastIndex) {
            result.push(...splitPlainTextByQuotes(value.slice(lastIndex, match.index)));
          }
          const term = (match[1] ?? '').trim();
          if (term) {
            const askedIds = quoteByText.get(term);
            if (askedIds && askedIds.length > 0) {
              // Term already has follow-up branches: render ONCE as highlight, never double-nested
              result.push(makeHighlightNode(term, askedIds));
            } else if (!seenTerms.has(term)) {
              seenTerms.add(term);
              result.push(makeTermNode(term));
            } else {
              result.push({ type: 'text', value: term });
            }
          }
          lastIndex = match.index + match[0].length;
        }
        if (lastIndex < value.length) {
          result.push(...splitPlainTextByQuotes(value.slice(lastIndex)));
        }
        return result;
      };

      const walk = (node: MdastNode) => {
        if (SKIP_ANCESTOR_TYPES.has(node.type) || !Array.isArray(node.children)) return;
        const nextChildren: MdastNode[] = [];
        for (const child of node.children) {
          if (child.type === 'text' && typeof child.value === 'string') {
            nextChildren.push(...transformTextValue(child.value));
          } else {
            walk(child);
            nextChildren.push(child);
          }
        }
        node.children = nextChildren;
      };

      walk(tree);
    };
  };
}

const LIST_ITEM_RE = /^(?:[-*+]|\d+[.)])\s+/;

/**
 * Strips repeated `[[term]]` occurrences outside code spans/fences across sequential blocks
 * so each block can be parsed & memoized independently while preserving "first occurrence only" semantics.
 */
const CODE_OR_TERM = new RegExp(INLINE_CODE.source + '|' + TERM_PAIR_RE.source, 'g');
function dedupeTerms(line: string, seenTerms: Set<string>): string {
  return line.replace(CODE_OR_TERM, (full, code: string, rawTerm: string) => {
    if (code) return full;
    const term = rawTerm.trim();
    if (!term) return full;
    if (seenTerms.has(term)) return term;
    seenTerms.add(term);
    return full;
  });
}

/**
 * Splits sanitized Markdown into self-contained top-level blocks so each completed block
 * (paragraph, heading, fenced code/card, display math, table, blockquote, list) stays
 * memoized across streaming frames instead of re-parsing the entire document on every delta.
 */
export function splitMarkdownIntoBlocks(markdown: string): string[] {
  if (!markdown) return [];
  const lines = markdown.split('\n');
  const rawBlocks: string[] = [];
  let buf: string[] = [];
  const seenTerms = new Set<string>();
  let fence: CodeFence | undefined;
  let inMath = false;

  const flush = () => {
    const joined = buf.join('\n').trim();
    if (joined) rawBlocks.push(joined);
    buf = [];
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const trimmed = line.trim();

    const prefix = containerPrefix(line);
    const wasLiteral = fence || inMath;
    if (!inMath) fence = codeFence(line, prefix, fence);
    if (!fence && line.slice(prefix.length).trim() === '$$') inMath = !inMath;
    if (wasLiteral || fence || inMath) {
      buf.push(line);
      continue;
    }

    if (trimmed === '') {
      // Peek ahead: keep loose list items, indented continuations, tables, and blockquotes contiguous
      let nextIdx = i + 1;
      while (nextIdx < lines.length && lines[nextIdx]!.trim() === '') nextIdx += 1;
      const nextLine = nextIdx < lines.length ? lines[nextIdx]! : '';
      const nextTrimmed = nextLine.trim();
      const prevNonEmpty = buf.length > 0 ? buf[buf.length - 1]!.trim() : '';

      const staysInList =
        (LIST_ITEM_RE.test(prevNonEmpty) || /^(\s{2,}|\t)/.test(buf[buf.length - 1] ?? '')) &&
        (LIST_ITEM_RE.test(nextTrimmed) || /^(\s{2,}|\t)/.test(nextLine));
      const staysInQuote = prevNonEmpty.startsWith('>') && nextTrimmed.startsWith('>');
      const staysInTable = prevNonEmpty.startsWith('|') && nextTrimmed.startsWith('|');

      if (staysInList || staysInQuote || staysInTable) {
        buf.push(line);
      } else {
        flush();
      }
      continue;
    }

    buf.push(dedupeTerms(line, seenTerms));
  }
  flush();

  return rawBlocks;
}

export function splitMarkdownForStreaming(markdown: string, isStreaming: boolean): { stable: string; tail: string } {
  const blocks = splitMarkdownIntoBlocks(markdown);
  if (!isStreaming || blocks.length <= 1) {
    return { stable: '', tail: markdown };
  }
  return {
    stable: blocks.slice(0, -1).join('\n\n'),
    tail: blocks[blocks.length - 1]!,
  };
}

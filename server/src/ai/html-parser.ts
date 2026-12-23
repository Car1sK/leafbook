import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes as Html } from 'parse5';
import { MAX_SOURCE_CHARS } from '../source-limits.js';
import { SourceError } from './source-text.js';

export const MAX_HTML_BYTES = 8 * 1024 * 1024;
const MAX_DEPTH = 256;
const MAX_PARTS = 250_000;
const skipped = new Set([
  'script',
  'style',
  'noscript',
  'template',
  'svg',
  'nav',
  'footer',
  'header',
  'aside',
  'form',
  'iframe',
]);
const blocks = new Set([
  'p',
  'div',
  'section',
  'main',
  'article',
  'blockquote',
  'ul',
  'ol',
  'table',
  'dl',
  'dt',
  'dd',
  'figure',
  'figcaption',
  'caption',
  'hr',
]);

function parsePage(html: string) {
  if (Buffer.byteLength(html) > MAX_HTML_BYTES) {
    const limit = MAX_HTML_BYTES / 1024 / 1024;
    throw new SourceError(`网页超过 ${limit}MB 限制，请复制正文后粘贴。`,
      `This page exceeds the ${limit} MB limit. Copy and paste the text instead.`);
  }
  let depth = 0,
    parts = 0;
  const tooComplex = () => new SourceError('网页结构过于复杂，请复制正文后粘贴。',
    'This page is too complex to process. Copy and paste the text instead.');
  // Bound the tree during construction, including discarded subtrees and implied tags.
  return parse(html, {
    treeAdapter: {
      ...defaultTreeAdapter,
      createElement(tag, namespace, attrs) {
        parts += 1 + attrs.length;
        if (parts > MAX_PARTS) throw tooComplex();
        return defaultTreeAdapter.createElement(tag, namespace, attrs);
      },
      createCommentNode(data) {
        if (++parts > MAX_PARTS) throw tooComplex();
        return defaultTreeAdapter.createCommentNode(data);
      },
      onItemPush() {
        if (++depth > MAX_DEPTH) throw tooComplex();
      },
      onItemPop() {
        depth--;
      },
    },
  });
}

// Enter and leave each element once. Store only the current ancestry, even for wide pages.
function* walk(root: Html.Document) {
  const stack: { node: Html.Document | Html.Element; index: number }[] = [{ node: root, index: 0 }];
  while (stack.length) {
    const frame = stack[stack.length - 1]!;
    const node = frame.node.childNodes[frame.index++];
    if (!node) {
      stack.pop();
      if ('tagName' in frame.node) yield { node: frame.node, closing: true };
    } else if ('value' in node) {
      yield { node, closing: false };
    } else if ('tagName' in node && !skipped.has(node.tagName) && !isHidden(node)) {
      yield { node, closing: false };
      if (node.tagName !== 'title' && node.tagName !== 'math') stack.push({ node, index: 0 });
    }
  }
}

function isHidden(node: Html.Element) {
  return node.attrs.some(a => a.name === 'hidden' || (a.name === 'aria-hidden' && a.value === 'true'));
}

function tokenText(node: Html.Element) {
  return node.childNodes
    .map(c => ('value' in c ? c.value : ''))
    .join('')
    .trim();
}

// Use the author's TeX when available. Flattening a visually stacked 1/2 into
// "12" would give the model a different exercise. Keep unsupported layouts explicit.
function mathText(node: Html.Element): string | undefined {
  const tag = node.tagName;
  if (tag === 'math') {
    const alt = node.attrs.find(a => a.name === 'alttext')?.value.trim();
    if (alt) return alt;
  }
  if (['mi', 'mn', 'mo', 'mtext', 'ms'].includes(tag)) return tokenText(node) || undefined;
  if (tag === 'mspace') return ' ';
  const children = node.childNodes.filter((n): n is Html.Element => 'tagName' in n);
  if (tag === 'semantics') {
    const tex = children.find(
      c =>
        c.tagName === 'annotation' &&
        c.attrs.some(a => a.name === 'encoding' && /^(?:application|text)\/(?:x-)?(?:la)?tex$/i.test(a.value)),
    );
    return (tex && tokenText(tex)) || (children[0] && mathText(children[0]));
  }
  if (!children.length) return undefined;
  // A barless stack may denote a binomial coefficient, not division.
  if (
    tag === 'mfrac' &&
    node.attrs.some(a => a.name === 'linethickness' && /^0(?:\.0+)?(?:[a-z]+|%)?$/i.test(a.value.trim()))
  ) {
    return undefined;
  }
  const parts: string[] = [];
  for (const child of children) {
    const value = mathText(child);
    if (!value) return undefined;
    parts.push(value);
  }
  if (['math', 'mrow', 'mstyle', 'mpadded'].includes(tag)) return parts.join('');
  if (tag === 'msqrt') return '\\sqrt{' + parts.join('') + '}';
  const [base, index, exponent] = parts;
  if (parts.length === 2) {
    if (tag === 'mfrac') return '\\frac{' + base + '}{' + index + '}';
    if (tag === 'mroot') return '\\sqrt[' + index + ']{' + base + '}';
  }
  if (tag === 'msup' || tag === 'msub' || tag === 'msubsup') {
    if (parts.length !== (tag === 'msubsup' ? 3 : 2)) return undefined;
    const head = ['mi', 'mn', 'mo'].includes(children[0]!.tagName) ? base : '(' + base + ')';
    return head + (tag === 'msup' ? '^{' : '_{') + index + '}' + (exponent ? '^{' + exponent + '}' : '');
  }
}

function codeLanguage(node: Html.Element): string {
  for (const { name, value } of node.attrs) {
    if (name === 'class') {
      const lang = /(?:^|\s)(?:language|lang)-([\w.+#-]{1,40})(?=\s|$)/i.exec(value);
      if (lang) return lang[1]!;
    }
    if ((name === 'data-lang' || name === 'data-language') && /^[\w.+#-]{1,40}$/.test(value)) return value;
  }
  return '';
}

function formatCode(text: string, inline: boolean, language: string) {
  let size = inline ? 1 : 3;
  for (const run of text.matchAll(/`+/g)) size = Math.max(size, run[0].length + 1);
  const fence = '`'.repeat(size);
  if (inline) {
    const padding = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
    return fence + padding + text + padding + fence;
  }
  return fence + language + '\n' + text + (text.endsWith('\n') ? '' : '\n') + fence;
}

export function extractTextFromHtml(html: string): { title?: string; content: string } {
  const output: string[] = [];
  let title = '',
    gap = '',
    marker = '',
    length = 0;
  let code: { root: Html.Element; language: string; text: string } | undefined;
  const tables: { first: boolean; columns: number }[] = [];
  const sections: { start: number; offset: number }[] = [];
  type Range = { start: number; end: number; length: number };
  let main: Range | undefined, article: Range | undefined;

  function separate(separator: ' ' | '\n' | '\n\n') {
    if (separator.length > gap.length || (separator === '\n' && gap === ' ')) gap = separator;
  }
  function write(text: string) {
    if (!text) return;
    if (length && gap) {
      output.push(gap);
      length += gap.length;
    }
    output.push(marker + text);
    length += marker.length + text.length;
    gap = marker = '';
  }

  for (const { node, closing } of walk(parsePage(html))) {
    if ('value' in node) {
      if (code) {
        code.text += node.value;
        continue;
      }
      const value = tables.at(-1)?.columns ? node.value.replaceAll('|', '\\|') : node.value;
      const text = value.replace(/\s+/g, ' ');
      if (text.startsWith(' ')) separate(' ');
      write(text.trim());
      if (text.endsWith(' ')) separate(' ');
      continue;
    }
    const tag = node.tagName;
    if (tag === 'title') {
      const child = node.childNodes[0];
      if (!title && child && 'value' in child) title = child.value.replace(/\s+/g, ' ').trim().slice(0, 120);
      continue;
    }
    if (tag === 'math') {
      const expression = mathText(node) || '[公式请核对原页]';
      if (code) code.text += expression;
      else write(expression);
      continue;
    }
    if (code) {
      if (node === code.root && closing) {
        const inline = tag === 'code';
        if (code.text.trim()) write(formatCode(code.text, inline, code.language));
        if (!inline) separate('\n\n');
        code = undefined;
      } else if (!closing && tag === 'br') code.text += '\n';
      else if (!closing && tag === 'code') code.language ||= codeLanguage(node);
      continue;
    }
    if (tag === 'pre' || tag === 'code') {
      if (tag === 'pre') separate('\n\n');
      code = { root: node, language: codeLanguage(node), text: '' };
      continue;
    }

    if (tag === 'sup' || tag === 'sub') {
      write(closing ? '}' : tag === 'sup' ? '^{' : '_{');
      continue;
    }

    // Select by visible content, without rescanning nested main/article subtrees.
    if (tag === 'main' || tag === 'article') {
      if (!closing) sections.push({ start: output.length, offset: length });
      else {
        const { start, offset } = sections.pop()!;
        const range = { start, end: output.length, length: length - offset };
        if (tag === 'main' && range.length > (main?.length ?? 400)) main = range;
        if (tag === 'article' && range.length > (article?.length ?? 400)) article = range;
      }
    }

    if (tag === 'table') {
      if (closing) tables.pop();
      else tables.push({ first: true, columns: 0 });
    }
    const table = tables.at(-1);
    if (table && tag === 'tr') {
      if (!closing) {
        separate('\n');
        table.columns = 0;
      } else if (table.columns) {
        if (table.first) {
          separate('\n');
          write('|' + ' --- |'.repeat(table.columns));
          table.first = false;
        }
        separate('\n');
        table.columns = 0;
      }
    } else if (table && (tag === 'td' || tag === 'th')) {
      if (!closing) {
        if (!table.columns) write('|');
        table.columns++;
        separate(' ');
      } else {
        separate(' ');
        write('|');
      }
    } else if (tag === 'li' || /^h[1-6]$/.test(tag)) {
      separate(tag === 'li' ? '\n' : '\n\n');
      marker = closing ? '' : tag === 'li' ? '- ' : '#'.repeat(Number(tag[1])) + ' ';
    } else if (tag === 'br' || blocks.has(tag)) {
      separate(table?.columns ? ' ' : tag === 'br' ? '\n' : '\n\n');
    }
  }

  const range = main ?? article;
  const text = (range ? output.slice(range.start, range.end) : output).join('').trim();
  const content =
    text.length <= MAX_SOURCE_CHARS
      ? text
      : text.slice(0, MAX_SOURCE_CHARS).trimEnd() + '\n\n…（资料较长，已截断保留前 ' + MAX_SOURCE_CHARS + ' 字）';
  return { ...(title ? { title } : {}), content };
}

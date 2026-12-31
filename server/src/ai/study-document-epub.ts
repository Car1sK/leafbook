import { posix } from 'node:path';
import { defaultTreeAdapter, parse, serializeOuter, type DefaultTreeAdapterTypes as Html } from 'parse5';
import { extractTextFromHtml } from './html-parser.js';
import { attr, chapterStyles, parseStyles, type StyleSheet } from './study-document-epub-styles.js';
import { type Archive, child, invalid, plain, type WriteLine } from './study-document-parts.js';

function localPath(base: string, href?: string) {
  const path = decodeURIComponent(href?.split(/[?#]/, 1)[0] ?? '').trim();
  if (!path || /[:\\\0]|^\//.test(path)) throw invalid();
  const resolved = posix.join(base, path);
  if (resolved === '..' || resolved.startsWith('../')) throw invalid();
  return resolved;
}

const skip = new Set(['head', 'title', 'script', 'noscript', 'style', 'template', 'iframe', 'object',
  'embed', 'svg', 'form', 'canvas', 'audio', 'video', 'del']);
const blocks = new Set(['p', 'div', 'section', 'article', 'header', 'footer', 'main', 'aside', 'ol', 'ul', 'li', 'dt', 'dd',
  'blockquote', 'pre', 'figure', 'figcaption', 'br', 'hr', 'tr', 'caption']);
function ordinal(value: string | undefined, fallback: number) {
  const number = Number(value);
  return value && /^[+-]?\d+$/.test(value.trim()) && Number.isSafeInteger(number) ? number : fallback;
}

function chapter(html: string, index: number, write: WriteLine, load: (href: string) => StyleSheet | undefined) {
  // A book chapter may consist of multiple articles, headers and sidebars.
  // Keep their reading order rather than selecting a single main article.
  let depth = 0, count = 0;
  const document = parse(html, {
    treeAdapter: {
      ...defaultTreeAdapter,
      createElement(tag, ns, attrs) {
        count += 1 + attrs.length;
        if (count > 250_000) throw invalid();
        return defaultTreeAdapter.createElement(tag, ns, attrs);
      },
      createCommentNode(data) {
        if (++count > 250_000) throw invalid();
        return defaultTreeAdapter.createCommentNode(data);
      },
      onItemPush() { if (++depth > 256) throw invalid(); },
      onItemPop() { depth--; },
    },
  });
  const visibility = chapterStyles(document, load);
  // MathML is serialized as a whole, outside the normal text walk.
  function pruneMath(node: Html.Element) {
    node.childNodes = node.childNodes.filter(child => {
      if (!('tagName' in child)) return true;
      if (visibility(child) !== 'visible') return false;
      pruneMath(child);
      return true;
    });
  }
  let paragraph = 0, text = '', marker = '';
  function flush() {
    const value = plain(text);
    text = '';
    if (!value) return;
    write(marker + value + '〔第 ' + index + ' 章 · 第 ' + (++paragraph) + ' 段〕');
    marker = '';
  }
  function walk(node: Html.Document | Html.Element) {
    let next = 'tagName' in node && node.tagName === 'ol' ? ordinal(attr(node, 'start'), 1) : undefined;
    for (const part of node.childNodes) {
      if ('value' in part) {
        text += part.value;
        continue;
      }
      if (!('tagName' in part)) continue;
      const tag = part.tagName.slice(part.tagName.lastIndexOf(':') + 1);
      if (skip.has(tag)) continue;
      const state = visibility(part);
      if (state === 'none') continue;
      let itemMarker = '- ';
      if (tag === 'li' && next !== undefined) {
        const number = ordinal(attr(part, 'value'), next);
        itemMarker = number + '. ';
        next = number + 1;
      }
      if (state === 'hidden') continue;
      if (part.tagName === 'math') {
        pruneMath(part);
        text += extractTextFromHtml(serializeOuter(part)).content;
        continue;
      }
      const heading = /^h[1-6]$/.test(tag);
      const block = heading || blocks.has(tag);
      if (block) flush();
      if (heading) marker = '#'.repeat(Number(tag[1])) + ' ';
      if (tag === 'li') marker = itemMarker;
      if (tag === 'sup' || tag === 'sub') text += tag === 'sup' ? '^{' : '_{';
      if ((tag === 'td' || tag === 'th') && text) text += ' | ';
      walk(part);
      if (tag === 'sup' || tag === 'sub') text += '}';
      if (block) flush();
      if (heading || tag === 'li') marker = '';
    }
  }
  walk(document);
  flush();
}

export function readEpub(archive: Archive, write: WriteLine) {
  const container = archive.xml('META-INF/container.xml', 'container');
  const root = child(child(container, 'rootfiles'), 'rootfile');
  const path = localPath('', root?.attrs['full-path']);
  const book = archive.xml(path, 'package');
  const items = new Map<string, Record<string, string>>();
  for (const item of child(book, 'manifest')?.children ?? []) {
    if (item.name !== 'item' || !item.attrs.id) continue;
    if (items.has(item.attrs.id)) throw invalid();
    items.set(item.attrs.id, item.attrs);
  }
  let index = 0;
  const styles = new Map<string, StyleSheet>();
  for (const ref of child(book, 'spine')?.children ?? []) {
    if (ref.name !== 'itemref') continue;
    index++;
    const item = items.get(ref.attrs.idref ?? '');
    if (!item) throw invalid();
    const type = item['media-type'];
    if (type && type !== 'application/xhtml+xml' && type !== 'text/html') continue;
    const file = localPath(posix.dirname(path), item.href);
    chapter(archive.text(file), index, write, href => {
      // Optional stylesheets may be external or missing. Only read local ZIP entries.
      let sheet: string;
      try {
        sheet = localPath(posix.dirname(file), href);
      } catch {
        return;
      }
      if (!archive.has(sheet)) return;
      if (!styles.has(sheet)) styles.set(sheet, parseStyles(archive.text(sheet)));
      return styles.get(sheet);
    });
  }
}

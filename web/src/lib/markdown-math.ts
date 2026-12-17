// A list marker belongs only on the first line. Subsequent lines need its width,
// as well as every enclosing quote marker, including in "- >" and "> 1.".
export function containerPrefix(line: string): string {
  return line.match(/^[ \t]*(?:(?:>|(?:[-+*]|\d+[.)])(?=[ \t]))[ \t]*)*/)![0];
}

function continuation(prefix: string): string {
  return prefix.replace(/[-+*]|\d+[.)]/g, marker => ' '.repeat(marker.length));
}

// Leave any extra ">" intact. In "> > 0" within a single quote the second
// one is part of the inequality, even at the beginning of a formula line.
function stripContinuation(line: string, prefix: string): string {
  if (line.startsWith(prefix)) return line.slice(prefix.length);
  for (const char of prefix) {
    if (char === '>') line = line.replace(/^[ \t]*>[ \t]?/, '');
  }
  return line;
}

export interface CodeFence {
  marker: string;
  prefix: string;
}

export function codeFence(line: string, prefix: string, current?: CodeFence): CodeFence | undefined {
  if (current) {
    const content = stripContinuation(line, current.prefix).trim();
    return content.startsWith(current.marker) && /^(`+|~+)$/.test(content) ? undefined : current;
  }
  const marker = line.slice(prefix.length).match(/^(`{3,}|~{3,})/)?.[0];
  return marker ? { marker, prefix: continuation(prefix) } : undefined;
}

export const INLINE_CODE = /(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/;
const TOKENS = new RegExp(INLINE_CODE.source + String.raw`|\\[\\$]|\\\((.+?)\\\)|\\[\[\]]|\$\$`, 'g');
const TABLE_DIVIDER = /^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*$/;

interface Display {
  close: string;
  prefix: string;
  lines: string[];
  opening: string[];
  original: string;
  start: number;
}

function emitDisplay(output: string[], block: Display) {
  output.push(...block.opening);
  for (const part of block.lines.join('\n').trim().split('\n')) output.push(block.prefix + part);
  output.push(block.prefix + '$$');
}

export function sanitizeStreamingMarkdown(raw: string, streaming: boolean): string {
  const lines = raw.split('\n');
  const output: string[] = [];
  let fence: CodeFence | undefined;
  let display: Display | undefined;
  let inTable = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const prefix = display?.prefix ?? containerPrefix(line);
    const text = display ? stripContinuation(line, prefix) : line.slice(prefix.length);
    if (!display) {
      const previous = fence;
      fence = codeFence(line, prefix, previous);
      if (previous || fence) {
        inTable = false;
        output.push(line);
        continue;
      }
    }

    let first = prefix;
    let pending = '';
    // A table cell cannot contain a block break. GFM allows omitting the outer pipes.
    const next = lines[i + 1] ?? '';
    inTable = !display && text.includes('|') &&
      (inTable || text.startsWith('|') || TABLE_DIVIDER.test(next.slice(containerPrefix(next).length)));
    let cursor = 0;
    for (const match of text.matchAll(TOKENS)) {
      const [token, , inline] = match;
      pending += text.slice(cursor, match.index);
      cursor = match.index + token.length;
      if (display) {
        if (token !== display.close) {
          pending += token;
          continue;
        }
        display.lines.push(pending);
        emitDisplay(output, display);
        first = display.prefix;
        display = undefined;
        pending = '';
      } else if (inline) {
        pending += '$' + inline.trim() + '$';
      } else if (inTable && (token === '\\[' || token === '\\]')) {
        pending += '$$';
      } else if (!inTable && (token === '\\[' || token === '$$')) {
        const indent = continuation(first);
        display = {
          close: token === '$$' ? '$$' : '\\]', prefix: indent, lines: [],
          opening: pending.trim() ? [first + pending.trimEnd(), indent + '$$'] : [first + '$$'],
          original: first + pending + text.slice(match.index), start: i,
        };
        pending = '';
      } else {
        pending += token;
      }
    }
    let tail = text.slice(cursor);
    // Streaming can stop halfway through the closing "\]" or "$$". A lone
    // separator would otherwise make a previously complete expression invalid.
    if (display && streaming && i === lines.length - 1 && tail.endsWith(display.close[0]!)) {
      tail = tail.slice(0, -1);
    }
    pending += tail;
    if (display) {
      display.lines.push(pending);
    } else if (cursor === 0 || pending.trim()) {
      if (streaming && i === lines.length - 1) pending = pending.replace(/\[\[[^[\]\n]{0,60}$/, '').replace(/\[$/, '');
      output.push(first + pending);
    }
  }

  if (display && streaming) emitDisplay(output, display);
  else if (display) output.push(display.original, ...lines.slice(display.start + 1));
  if (streaming && fence) output.push(fence.prefix + fence.marker);
  return output.join('\n');
}

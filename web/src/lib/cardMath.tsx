import React from 'react';
import katex from 'katex';

// 只限制公式指定的单个尺寸（em）和每条公式的宏展开次数，长等式仍可横向滚动。
export const mathOptions = { trust: false, maxSize: 10, maxExpand: 500 } as const;

const closing: Record<string, string> = { '\\(': '\\)', '\\[': '\\]', '$$': '$$', '$': '$' };

function mathEnd(text: string, start: number, close: string): number {
  for (let i = start; i < text.length; i++) {
    if (text.startsWith(close, i)) {
      // 区分 “$5 到 $10”“$10，求$x$” 中的价格与行内公式。
      if (close === '$') {
        const body = text.slice(start, i);
        if (/\d/.test(text[i + 1] ?? '') || /^\s*\d[\d.,]*\s*[\p{Script=Han}，。；、：]/u.test(body)) return -1;
        if (/\s$/.test(body) && !/^\s/.test(body)) return -1;
      }
      return i;
    }
    // 残缺公式不能吞掉后面的代码或新公式。跳过转义字符，包括 TeX 换行和 \$。
    if (close === '$' && (text[i] === '」' || text[i] === '「')) return -1;
    if (text[i] === '`' || text.startsWith('\\(', i) || text.startsWith('\\[', i)) return -1;
    if (text[i] === '\\') i++;
  }
  return -1;
}

function formula(raw: string, open: string, key: number) {
  const expr = raw.slice(open.length, -open.length).trim();
  if (!expr) return raw;
  const displayMode = open === '$$' || open === '\\[';
  try {
    const html = katex.renderToString(expr, { ...mathOptions, displayMode, throwOnError: true });
    return <span key={key} className="study-card__math" dangerouslySetInnerHTML={{ __html: html }} />;
  } catch {
    return raw;
  }
}

// 只将 KaTeX 生成的排版作为 HTML。代码、普通文字和解析失败的原文始终交给 React 转义。
function renderText(text: string, card: boolean): React.ReactNode[] {
  const markers = /```[\s\S]*?```|`[^`\n]+`|\*\*.+?\*\*|\\[\\$(\[]|\$\$?/g;
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  let match;
  while ((match = markers.exec(text))) {
    const [token] = match;
    const key = match.index;
    const close = closing[token];
    if (key > cursor) parts.push(text.slice(cursor, key));
    if (close) {
      const end = mathEnd(text, markers.lastIndex, close);
      if (end < 0) {
        parts.push(token);
      } else {
        markers.lastIndex = end + close.length;
        parts.push(formula(text.slice(key, markers.lastIndex), token, key));
      }
    } else if (card && token.startsWith('`')) {
      const fence = token.startsWith('```') ? 3 : 1;
      parts.push(<code key={key} className="study-card__inline-code">{token.slice(fence, -fence)}</code>);
    } else if (token.startsWith('**')) {
      const body = renderText(token.slice(2, -2), card);
      parts.push(card ? <strong key={key}>{body}</strong> : <React.Fragment key={key}>**{body}**</React.Fragment>);
    } else {
      parts.push(token);
    }
    cursor = markers.lastIndex;
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts;
}

/** 纯文本只排版显式标出的数学内容，保留代码和其他文字标记。 */
export function renderExplicitMath(text: string) {
  return renderText(text, false);
}

export function renderInlineCardText(text: string) {
  return renderText(text, true);
}

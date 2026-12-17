import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { MarkdownArticle } from '../../web/src/components/MarkdownArticle.js';
import { sanitizeStreamingMarkdown, splitMarkdownIntoBlocks } from '../../web/src/lib/remark-study.js';

function render(markdown: string, isStreaming = false) {
  return renderToStaticMarkup(createElement(MarkdownArticle, {
    markdown, isStreaming, childNodes: [],
    citations: [{ tag: 'S1:p2', sourceTitle: '教材', sourceId: 's', sourceIndex: 1, sourceKind: 'file', snippet: '定义' }],
    onTermClick() {}, onTextSelect() {}, onHighlightClick() {},
  }));
}

function formulas(html: string) {
  expect(html).not.toContain('katex-error');
  return Array.from(html.matchAll(/<annotation encoding="application\/x-tex">([\s\S]*?)<\/annotation>/g),
    m => m[1]!.replaceAll('&gt;', '>').trim());
}

it('引用中的公式、前后段落和连续推导共用一个引用块，只去掉引用层级的大于号', () => {
  const raw = String.raw`引入

> **推导**
>
> \[
> x > y
> > 0
> \]
> 于是
> $$
> x > 0
> $$
> 得证

结尾`;
  const blocks = splitMarkdownIntoBlocks(sanitizeStreamingMarkdown(raw, false));
  expect(blocks).toHaveLength(3);
  expect(blocks[1]!.split('\n').every(line => line.startsWith('>'))).toBe(true);
  const html = render(raw);
  expect(html.match(/<blockquote>/g)).toHaveLength(1);
  expect(html).toMatch(/<blockquote>[\s\S]*推导[\s\S]*得证[\s\S]*<\/blockquote>\s*<p>结尾/);
  expect(html.match(/class="katex-display"/g)).toHaveLength(2);
  expect(formulas(html)).toEqual(['x > y\n> 0', 'x > 0']);
});

it.each([['\\[', '\\]'], ['$$', '$$']])('嵌套引用和列表中 %s 支持同行文字、跨行及列表首行', (open, close) => {
  const raw = [
    '> > 1. 先看' + open + 'a > b' + close + '再看',
    '> >    ' + open,
    '> >    b > c',
    '> >    ' + close,
    '> > 2. ' + open + 'a > c' + close + '成立',
  ].join('\n');
  const html = render(raw);
  expect(html.match(/<blockquote>/g)).toHaveLength(2);
  expect(html.match(/<li>/g)).toHaveLength(2);
  expect(html).toMatch(/<li>先看[\s\S]*再看[\s\S]*<\/li>\s*<li>[\s\S]*成立<\/li>/);
  expect(html.match(/class="katex-display"/g)).toHaveLength(3);
  expect(formulas(html)).toEqual(['a > b', 'b > c', 'a > c']);
});

it.each([['\\[', '\\]'], ['$$', '$$']])('流式 %s 在原引用和列表内临时收口，收到结尾后不重复', (open, close) => {
  const partial = '- 推导\n  > > 已知' + open + '\n  > > x > 1';
  const cleaned = sanitizeStreamingMarkdown(partial, true);
  expect(cleaned.endsWith('\n  > > $$')).toBe(true);
  const complete = partial + '\n  > > ' + close + '所以';
  const closing = partial + '\n  > > ' + close[0];
  for (const html of [render(partial, true), render(closing, true), render(complete, true), render(complete)]) {
    expect(html).toMatch(/<li>[\s\S]*<blockquote>\s*<blockquote>[\s\S]*已知[\s\S]*katex-display[\s\S]*<\/blockquote>\s*<\/blockquote>\s*<\/li>/);
    expect(formulas(html)).toEqual(['x > 1']);
  }
});

it('带空行的列表中，公式行首的大于号和对齐环境换行保留在原列表项内', () => {
  const raw = String.raw`- 推导

  \[
  \begin{aligned}
  x &> y\\[2pt]
  > z
  \end{aligned}
  \]

  得证

- 下一项`;
  expect(splitMarkdownIntoBlocks(sanitizeStreamingMarkdown(raw, false))).toHaveLength(1);
  const html = render(raw);
  expect(html.match(/<li>/g)).toHaveLength(2);
  expect(html).not.toContain('<blockquote>');
  expect(formulas(html)).toEqual([String.raw`\begin{aligned}
x &amp;> y\\[2pt]
> z
\end{aligned}`]);
});

it('行内代码和带引用前缀的围栏代码不改写，也不干扰后续公式、术语和引用标签', () => {
  const code = [
    '> `\\[x\\] $$ [[定义]]` 和 ``` \\(z\\) ` ```',
    '> ~~~txt',
    '> \\[y\\] $$ [[定义]]',
    '> ~~~',
    '> ```txt',
    '> \\[z\\] $$ [[定义]]',
    '> ```',
  ].join('\n');
  expect(sanitizeStreamingMarkdown(code, true)).toBe(code);
  const raw = code + '\n> \\[a > 0\\]\n> [[定义]] [S1:p2]\n\n[[定义]]';
  const html = render(raw, true);
  expect(formulas(html)).toEqual(['a > 0']);
  expect(html.match(/data-study-term="定义"/g)).toHaveLength(1);
  expect(html).toContain('data-citation-tag="S1:p2"');
  expect(html.match(/\[\[定义\]\]/g)).toHaveLength(3);
});

it('表格中的公式保留在单元格中，术语和信源标签正常显示', () => {
  const html = render(String.raw`> | 概念 | 关系 |
> | --- | --- |
> | [[正数]] [S1:p2] | \(x > 0\) |
> | 结论 | $$y > 0$$ |
> | 推导 | \[z > 0\] |`);
  expect(html.match(/<tr>/g)).toHaveLength(4);
  expect(html).toContain('data-study-term="正数"');
  expect(html).toContain('data-citation-tag="S1:p2"');
  expect(formulas(html)).toEqual(['x > 0', 'y > 0', 'z > 0']);
});

it('省略外侧竖线的表格仍能显示公式，表格后的公式恢复块级排版', () => {
  const html = render(String.raw`> 概念 | 关系
> --- | ---
> 正数 | \[x > 0\]
>
> \[|x|=x\]`);
  expect(html).toMatch(/<td>正数<\/td><td>[\s\S]*katex[\s\S]*<\/td>[\s\S]*<\/table>[\s\S]*katex-display/);
  expect(formulas(html)).toEqual(['x > 0', '|x|=x']);
});

it('流式围栏只在原层级收口，围栏中的带引用代码示例保持原样', () => {
  const sample = ['```md', '> ```', '> \\[示例\\]', '> ```', '```'].join('\n');
  const raw = sample + '\n\n> ````txt\n> ```\n> $$ \\[示例\\] [[字面';
  expect(sanitizeStreamingMarkdown(raw, true)).toBe(raw + '\n> ````');
  expect(formulas(render(raw, true))).toEqual([]);
});

it('定稿时保留未配对的标记和原句，流式临时收口不重复前文', () => {
  const raw = '> 已知 \\[x > 0';
  expect(sanitizeStreamingMarkdown(raw, false)).toBe(raw);
  const html = render(raw, true);
  expect(html.match(/已知/g)).toHaveLength(1);
  expect(formulas(html)).toEqual(['x > 0']);
});

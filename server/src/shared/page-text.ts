// The PPTX placeholder is part of the saved extraction and original-file comparison.
// Keep its line in place when filtering it out of the index and the reader.
export const emptySlideText = '（本页主要为图片或公式截图，未提取到可选中文字）';

// Keep the warning in cited excerpts, but out of relevance scores. Otherwise
// a Chinese query can match the same caption on every English diagram.
export const figureNotice = '【图表文字，自动识别，数值、行列与连线须核对原图】';
export const figureRowPrefix = '│ ';
export const figureText = (text: string) => text.startsWith(figureNotice) || text.startsWith(figureRowPrefix);

export function passageText(text: string) {
  if (!text.includes(figureNotice) && !text.includes(figureRowPrefix)) return text;
  return text.split('\n').map(line => {
    if (line === figureNotice) return '';
    return line.startsWith(figureRowPrefix) ? line.slice(figureRowPrefix.length) : line;
  }).join('\n');
}

// Large text boxes in PDFs and PPTX slides can be marked as headings.
// Evaluate those lines the same way during import and evidence selection.
export function hasBodyLine(raw: string) {
  const line = raw.trim();
  const value = line.replace(/^#{1,6}[ \t]+/, '');
  if (!/[\p{L}\p{N}\p{S}]/u.test(value) || line === '> **讲师备注**') return false;
  return (
    !line.startsWith('#') ||
    value.length >= 60 ||
    /[。=]|\.$/.test(value) ||
    (value.length >= 12 &&
      /[！？!?]$/.test(value) &&
      /^(?:(?:problem|question|example|case)\s*\d+|(?:第|题目|例题)\s*\d+)/i.test(value))
  );
}

export function withoutPagePlaceholders(text: string): string {
  return text.replace(/^[^\r\n]+/gm, line => {
    const value = line.trim();
    return value === emptySlideText ||
      /^[\[【（(]?(?:本页|此页|该页)?(?:未提取到(?:可选中)?文字|没有文字|纯图片|无可识别文字)[\]】）)]?$/.test(
        value,
      )
      ? ''
      : line;
  });
}

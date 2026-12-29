import { fromMarkdown } from 'mdast-util-from-markdown';
import type { RootContent } from 'mdast';
import { intersectionError, parseLessonPlot, type LessonPlotData } from '../shared/lesson-plot.js';
import { studyText, type StudyLanguages } from '../shared/language.js';

function plotIssue(data: LessonPlotData, study?: StudyLanguages) {
  const issue = intersectionError(data);
  return issue && studyText(study, issue, 'The marked intersection does not lie on both lines. Recalculate its coordinates and check the axes.');
}

// Don't mistake coordinates for the original inputs of a stats question, or count
// plot JSON as lesson prose. Nested example fences remain ordinary code.
function diagrams(body: string) {
  const spans: { from: number; to: number; lang: string; raw: string }[] = [];
  if (!/(?:`{3,}|~{3,})[ \t]*(?:plot|mermaid|mmd)\b/i.test(body)) return spans;
  function visit(node: RootContent) {
    if ('children' in node) {
      node.children.forEach(visit);
      return;
    }
    if (node.type !== 'code' || !node.lang) return;
    const lang = node.lang.toLowerCase();
    if (lang !== 'plot' && lang !== 'mermaid' && lang !== 'mmd') return;
    const from = node.position?.start.offset,
      to = node.position?.end.offset;
    if (from === undefined || to === undefined) return;
    spans.push({ from, to, lang, raw: node.value });
  }
  fromMarkdown(body).children.forEach(visit);
  return spans;
}

export function inspectDiagrams(body: string, study?: StudyLanguages) {
  const issues: string[] = [];
  const prose: string[] = [];
  let start = 0;
  for (const { from, to, lang, raw } of diagrams(body)) {
    prose.push(body.slice(start, from));
    start = to;
    if (lang !== 'plot') continue;
    const data = parseLessonPlot(raw);
    const issue = data
      ? plotIssue(data, study)
      : studyText(study, '坐标图数据格式有误，请按 plot 格式重写。无法核实数据时改用表格或作图步骤。',
          'Invalid plot data. Use the plot format. If the data cannot be verified, provide a table or plotting steps.');
    if (issue && !issues.includes(issue)) issues.push(issue);
  }
  prose.push(body.slice(start));
  return { prose: prose.join('\n'), issues };
}

// Most Markdown readers do not have LeafBook's plot renderer. Export a compact
// description in reading order; layout coordinates must never become sample data.
export function exportLessonPlots(body: string, study?: StudyLanguages) {
  const plain = (s: string) => s.replace(/[\\|<>*_\x60$[\]~]/g, '\\$&');
  for (const { from, to, lang, raw } of diagrams(body).reverse()) {
    if (lang !== 'plot') continue;
    const data = parseLessonPlot(raw);
    if (!data) continue;
    const rows = [
      '**' + plain(data.title) + (data.schematic ? studyText(study, '（示意图）', ' (schematic)') : '') + '**',
      !data.xLabel || !data.yLabel ? plain(data.xLabel || data.yLabel)
        : studyText(study, '横轴为' + plain(data.xLabel) + '，纵轴为' + plain(data.yLabel) + '。',
        'Horizontal axis: ' + plain(data.xLabel) + '. Vertical axis: ' + plain(data.yLabel) + '.'),
    ];
    for (const line of data.series) {
      const path = data.schematic ? '' : ' · ' + line.points.map(([x, y]) => '(' + x + ', ' + y + ')').join(' → ');
      rows.push('- ' + plain(line.name) + path);
    }
    const issue = plotIssue(data, study);
    if (issue) rows.push(issue);
    else for (const p of data.marks) rows.push('- ' + plain(p.label) + (data.schematic ? '' : ' · (' + p.x + ', ' + p.y + ')'));
    const prefix = body
      .slice(body.lastIndexOf('\n', from - 1) + 1, from)
      .replace(/[-+*]|\d+[.)]/g, (m) => ' '.repeat(m.length));
    body = body.slice(0, from) + rows.join('\n' + prefix) + body.slice(to);
  }
  return body;
}

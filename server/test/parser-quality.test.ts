import { describe, expect, it } from 'vitest';
import { formatPdfPages, markPdfReferences } from '../src/ai/pdf-parser.js';
import { extractPptxTextWithMeta } from '../src/ai/pptx-parser.js';
import { buildOutlineCorpusDigest } from '../src/ai/source-skeleton.js';
import { withoutReferences } from '../src/ai/source-text.js';
import { pptxFixtureFiles, zipFiles } from './pptx-fixture.js';

describe('课件逐页提纲与上下标', () => {
  it('普通文本框和列表没有标题占位符时，按放映顺序保留各页的正文', async () => {
    const files = pptxFixtureFiles();
    delete files['ppt/slides/_rels/slide8.xml.rels'];
    const plainSlide = (body: string) => files['ppt/slides/slide2.xml']!.replace('<p:pic/>',
      '<p:sp><p:txBody>' + body + '</p:txBody></p:sp>');
    files['ppt/slides/slide8.xml'] = plainSlide('<a:p><a:r><a:t>惯性定律</a:t></a:r></a:p>' +
      '<a:p><a:pPr lvl="1"/><a:r><a:t>合外力为零</a:t></a:r></a:p>');
    files['ppt/slides/slide2.xml'] = plainSlide('<a:p><a:r><a:t>动量守恒的条件</a:t></a:r></a:p>');
    const parsed = await extractPptxTextWithMeta(zipFiles(files), '力学');
    expect(parsed.content).toContain('惯性定律');
    expect(parsed.content).toContain('动量守恒的条件');
    const digest = buildOutlineCorpusDigest([{ title: '力学', ...parsed }]);
    for (const text of [parsed.meta.skeletonSummary, digest]) {
      expect(text).toMatch(/p\.1 惯性定律.*合外力为零\np\.2 动量守恒的条件/);
      expect(text).not.toContain('无文字标题');
    }
  });

  it('表格保留列名和数据，备注不重复，纯图片页保留原有提示', async () => {
    const files = pptxFixtureFiles();
    const path = 'ppt/slides/slide8.xml';
    files[path] = files[path]!.replace(/<p:sp>[\s\S]*?<\/p:sp>/g, '');
    files['ppt/slides/slide2.xml'] = files['ppt/slides/slide2.xml']!.replace('<p:pic/>',
      '<p:pic/><p:sp><p:nvSpPr><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr>' +
      '<p:txBody><a:p><a:fld id="2" type="slidenum"><a:t>2</a:t></a:fld></a:p></p:txBody></p:sp>');
    const table = await extractPptxTextWithMeta(zipFiles(files));
    expect(table.meta.skeletonSummary).toMatch(/p\.1 .*符号.*单位.*v.*m\/s.*讲师备注 先验证单位/);
    expect(table.meta.skeletonSummary).not.toContain('---');
    expect(table.meta.skeletonSummary).toContain('p.2 （本页主要为图片或公式截图，未提取到可选中文字）');
    files[path] = files['ppt/slides/slide2.xml']!;
    const notes = await extractPptxTextWithMeta(zipFiles(files));
    expect(notes.meta.skeletonSummary?.split('\n')[0]).toBe('p.1 讲师备注 先验证单位');
  });

  it('仅对明确标记的文字片段应用上下标，普通数字、空格、换行和字段保持原样', async () => {
    const files = pptxFixtureFiles();
    const path = 'ppt/slides/slide8.xml';
    const runs = '<a:r><a:t>10</a:t></a:r><a:r><a:rPr baseline="30000"/><a:t>2</a:t></a:r>' +
      '<a:r><a:t> 和 H</a:t></a:r><a:r><a:rPr baseline="-25000"><a:latin typeface="Arial"/></a:rPr><a:t>2</a:t></a:r>' +
      '<a:r><a:t>O</a:t></a:r><a:br/><a:r><a:rPr baseline="0"/><a:t>10</a:t></a:r>' +
      '<a:r><a:rPr b="1"/><a:t>2</a:t></a:r><a:tab/><a:fld id="1"><a:t>2026</a:t></a:fld>' +
      '<a:br><a:rPr baseline="30000"/></a:br><a:r><a:t>普通文字</a:t></a:r>';
    files[path] = files[path]!.replace('<a:r><a:t>速度 &amp; 位移</a:t></a:r>', runs)
      .replace('<a:r><a:t>m/s</a:t></a:r>', '<a:r><a:t>m/s</a:t></a:r><a:r><a:rPr baseline="30%"/><a:t>2</a:t></a:r>')
      .replace(/\ba:/g, 'dml:').replace('xmlns:a=', 'xmlns:dml=');
    const parsed = await extractPptxTextWithMeta(zipFiles(files));
    expect(parsed.content).toContain('## 10² 和 H₂O 102 2026 普通文字');
    expect(parsed.content).toContain('| v | m/s² |');
    expect(parsed.meta.skeletonSummary).toContain('p.1 10² 和 H₂O 102 2026');
  });
});

describe('PDF 页边内容与文献边界', () => {
  const sizes = Array.from({ length: 4 }, () => ({ width: 600, height: 800 }));
  const item = (str: string, y: number) => ({ str, x: 40, y, width: 180, height: 10, fontSize: 10, hasEOL: true });

  it('页边的不同参数、题号及重复变量和公式不能当作页眉或页码', () => {
    const pages = formatPdfPages(sizes.map((_, i) => [
      item('Thermodynamics 2026', 790),
      item('Given T = ' + (273 + i) + ' K, calculate pressure.', 775),
      item('(' + (i + 1) + ') Derive the result', 760),
      item('Find x for case ' + (i + 1), 745),
      item('Page body ' + (i + 1), 500),
      item('E = mc²', 60),
      item('x', 45),
      item('求速度 v 的大小', 30),
      item('Page ' + (i + 1) + ' of 4', 15),
    ]), sizes);
    pages.forEach((page, i) => {
      expect(page.split('\n')).toEqual([
        'Given T = ' + (273 + i) + ' K, calculate pressure.', '(' + (i + 1) + ') Derive the result',
        'Find x for case ' + (i + 1), 'Page body ' + (i + 1), 'E = mc²', 'x', '求速度 v 的大小',
      ]);
    });
  });

  it('固定页眉和单独页码仍然过滤，题目保留', () => {
    const pages = formatPdfPages(sizes.map((_, i) => [
      item('Lecture notes', 780), item('第 ' + (i + 1) + ' 题', 750),
      item('Calculate the rate of change.', 500), item('第 ' + (i + 1) + ' 页，共 4 页', 20),
    ]), sizes);
    expect(pages[0]).toBe('第 1 题\nCalculate the rate of change.');
  });

  it('短页不恢复固定页眉，页号相同的参数和分数不能与页码合并', () => {
    const pages = formatPdfPages(sizes.map((_, i) => [
      item('Lecture notes', 780), item('样本浓度 ' + (i + 1), 750),
      item('x = 3', 500), item('1/2', 40), item((i + 1) + ' / 4', 12),
    ]), sizes);
    pages.forEach((page, i) => expect(page).toBe('样本浓度 ' + (i + 1) + '\nx = 3\n1/2'));
    const short = formatPdfPages(sizes.map((_, i) => [
      item('Lecture notes', 780), item('x = 3', 500), item(String(i + 21), 12),
    ]), sizes);
    expect(short).toEqual(sizes.map(() => 'x = 3'));
  });

  it('页边最外侧的题号、参数和减式即使逐页递增也不当成页码', () => {
    const pages = formatPdfPages(sizes.map((_, i) => [
      item('题号 ' + (i + 1), 790), item('The temperature is ' + (i + 1), 775),
      item('Conditions for this experiment', 500), item('10 - ' + (i + 1), 25), item('样本浓度 ' + (i + 1), 10),
    ]), sizes);
    pages.forEach((page, i) => expect(page.split('\n')).toEqual([
      '题号 ' + (i + 1), 'The temperature is ' + (i + 1), 'Conditions for this experiment',
      '10 - ' + (i + 1), '样本浓度 ' + (i + 1),
    ]));
  });

  it.each(['Appendices', 'APPENDICES A–C', 'Appendix B', '附录二'])('参考文献后从 %s 恢复正文和页号', title => {
    const pages = formatPdfPages([
      [item('Body text '.repeat(40), 600)],
      [item('References', 600), item('[1] cited work', 500)],
      [item(title, 760), item('Derivation details', 600)],
    ], sizes.slice(0, 3));
    const marked = markPdfReferences(pages);
    expect(marked.referencesExcludedCount).toBe(1);
    expect(withoutReferences(marked.content)).toContain('<!-- page:3 -->\n\n## ' + title + '\nDerivation details');
    expect(withoutReferences(marked.content)).not.toContain('cited work');
  });
});

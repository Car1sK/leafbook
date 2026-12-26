import { describe, expect, it } from 'vitest';
import { extractPdfTextWithMeta, formatPdfPages, markPdfReferences } from '../src/ai/pdf-parser.js';
import { extractPptxTextWithMeta } from '../src/ai/pptx-parser.js';
import { filterReferences, withoutReferences } from '../src/ai/source-text.js';
import { buildOutlineCorpusDigest, buildSourceSkeleton } from '../src/ai/source-skeleton.js';
import { buildGroundedSourceContext } from '../src/ai/source-context.js';
import { buildChunksForSource } from '../src/storage/book-store.js';
import { pptxFixtureFiles, zipFiles } from './pptx-fixture.js';

import { smallPdf } from './pdf-fixture.js';

it('章末书目到下一章即止，旧标记不能吞掉其后的正文和习题', () => {
  const pages = ['前言'.repeat(400), '## References\nexcludedReference', '## CHAPTER 9\nA new discipline',
    '## References\nsecondReference', '## 第十一章 新课\n推导过程'];
  const marked = markPdfReferences(pages);
  expect(marked.referencesExcludedCount).toBe(2);
  const visible = withoutReferences(marked.content);
  expect(visible).toContain('A new discipline');
  expect(visible).toContain('推导过程');
  expect(visible).not.toContain('Reference');
  const legacy = ['<!-- ref-section:start -->', ...pages.slice(1), '<!-- ref-section:end -->'].join('\n');
  expect(withoutReferences(legacy).split('\n')).toEqual(['','','','## CHAPTER 9','A new discipline','','','## 第十一章 新课','推导过程','']);
});

describe('章间参考文献', () => {
  it.each(['Lecture 8', '## Lecture 8: Wave Motion', 'Exercises', '## EXERCISES',
    '第八章边际收益', '## Chapter 8: 3D Geometry', 'Chapter 9 Supply and Demand (II)',
    '第8讲', '## 第八讲 角动量', '习题', '## 8 Rotational Motion', '### 8.1 角动量', '## 8. Waves',
  ])('新旧资料都从 %s 起恢复正文，保留页码与原行号', title => {
    const pages = ['前言'.repeat(300), 'References\n[7] oldpaper', title + '\nnewlesson'];
    const marked = markPdfReferences(pages);
    expect(marked.referencesExcludedCount).toBe(1);
    expect(marked.content).toContain('<!-- page:3 -->\n<!-- ref-section:end -->\n' + title);
    const legacy = ['<!-- page:1 -->', pages[0], '<!-- page:2 -->', '<!-- ref-section:start -->', pages[1],
      '<!-- page:3 -->', pages[2], '<!-- ref-section:end -->'].join('\n').replaceAll('\n', '\r\n');
    for (const content of [legacy, marked.content]) {
      const filtered = filterReferences(content);
      expect(filtered.resumed).toBe(content === legacy);
      expect(filtered.referencesExcludedCount).toBe(1);
      expect(filtered.visible).not.toContain('oldpaper');
      const start = content.split(/\r?\n/).indexOf(title) + 1;
      expect(buildChunksForSource(content).at(-1)).toMatchObject({
        pageNum: 3, lineStart: start, lineEnd: start + 1, text: title + '\nnewlesson',
      });
    }
  });

  it('书目编号、页眉、引用句和论文标题不能提前结束新旧书目段', () => {
    const entries = [
      '[8] Lecture 8: Mechanics', '8 Fourier Analysis', '8. Smith, A. (2019)', '## 8 Smith J. et al.',
      '## 2021 A Survey of Dynamics', '## 8 Wang (2021) Dynamics', '## 8 王明，运动学，2020',
      '## 42 References', 'Chapter 8 | 128', 'Lecture 8   129', '第8讲 · 130',
      'Lecture 8', 'Smith, A. (2022) Dynamics', '## 第8讲', '[4] another reference',
      'See Lecture 8 for details', 'Chapter 8 of this volume', 'Lecture 8 describes the model.',
      '第8讲中的推导见下文。', '## Exercises in Fluid Mechanics', '## Lecture Notes on Physics',
      '## 8 A Study of Motion', '[9] otherpaper', '## 10 Quantum Theory', 'University Press, 2019',
      '## 11 A Survey of Mechanics', '## 12 General Relativity',
    ];
    const marked = markPdfReferences(['正文'.repeat(600), ['## References', ...entries].join('\n')]);
    expect(marked.referencesExcludedCount).toBe(entries.length);
    expect(marked.content).toContain('## 12 General Relativity\n<!-- ref-section:end -->');
    const filtered = filterReferences(marked.content);
    expect(filtered).toMatchObject({ resumed: false, referencesExcludedCount: entries.length });
    expect(buildChunksForSource(marked.content).every(chunk => chunk.pageNum === 1)).toBe(true);
  });

  it('编号标题独占一页时，跨页区分下一条书目和真正的章节正文', () => {
    const marked = markPdfReferences(['正文'.repeat(400), 'References\n[6] firstpaper\n## 7 Statistical Mechanics',
      '[8] secondpaper\n## References\n[9] lastpaper', '## 8 Linear Momentum', 'realderivation']);
    expect(marked.referencesExcludedCount).toBe(4);
    expect(marked.content).toContain('<!-- ref-section:end -->\n## 8 Linear Momentum');
    const legacy = marked.content.replace('<!-- ref-section:end -->\n', '') + '\n<!-- ref-section:end -->';
    for (const content of [legacy, marked.content]) {
      expect(filterReferences(content)).toMatchObject({ resumed: content === legacy, referencesExcludedCount: 4 });
      expect(buildChunksForSource(content).map(c => c.pageNum)).toEqual([1, 4, 5]);
    }
  });
});

describe('论文 PDF', () => {
  it('按通栏标题分段，双栏先左后右，保留附录页码并过滤参考文献', () => {
    const item = (str: string, x: number, y: number, width = 90, fontSize = 10) =>
      ({ str, x, y, width, height: fontSize, fontSize, hasEOL: true });
    const edges = (n: number) => [item('Journal ' + n, 40, 780), item(String(n), 290, 12)];
    const columns = (y: number, left: string[], right: string[]) => left.flatMap((t, i) =>
      [item(t, 40, y - 14 * i), item(right[i]!, 325, y - 14 * i)]);
    const sizes = Array.from({ length: 4 }, () => ({ width: 600, height: 800 }));
    const pages = formatPdfPages([
      [...edges(1), item('The atmosphere', 50, 740, 480, 20),
        ...columns(700, ['left atmo-', 'sphere flows', 'left end'], ['right 1', 'right 2', 'right 3']),
        item('2.1 Circulation', 50, 600, 500, 18),
        ...columns(550, ['L4', 'L5', 'L6'], ['R4', 'R5', 'R6'])],
      [...edges(2), item('Abstract', 40, 710), item('A long body paragraph. '.repeat(18), 40, 680, 480)],
      [...edges(3), item('References', 40, 700), item('[1] excluded citation', 40, 680)],
      [...edges(4), item('[2] excluded citation', 40, 700), item('Appendix A', 40, 650), item('actual appendix', 40, 610)],
    ], sizes);
    expect(pages[0]).toBe('## The atmosphere\nleft atmosphere flows\nleft end\nright 1\nright 2\nright 3\n### 2.1 Circulation\nL4\nL5\nL6\nR4\nR5\nR6');
    const { content, referencesExcludedCount } = markPdfReferences(pages);
    expect(content).not.toContain('Journal');
    expect(content).toContain('<!-- ref-section:start -->\n## References');
    expect(content).toContain('<!-- ref-section:end -->\n## Appendix A');
    expect(referencesExcludedCount).toBe(2);
    expect(content.match(/<!-- page:/g)).toHaveLength(4);
    expect(withoutReferences(content)).toContain('<!-- page:4 -->');
    const chunks = buildChunksForSource(content);
    expect(chunks.some(ch => ch.pageNum === 4 && ch.text.includes('actual appendix'))).toBe(true);
    expect(chunks.map(ch => ch.text).join('')).not.toContain('excluded citation');
    expect(buildGroundedSourceContext({ queryText: '', sources: [{ title: 'PDF', content }] }).promptText).not.toContain('excluded citation');
  });
  it('单栏与前文独立 References 保持阅读顺序', () => {
    const lines = ['Intro', 'References', 'next paragraph', 'A sentence about References.', 'last paragraph'];
    const pages = formatPdfPages([lines.map((str, i) => ({ str, x: 40, y: 500 - i * 14, width: 160,
      height: 10, fontSize: 10, hasEOL: true }))], [{ width: 600, height: 800 }]);
    expect(pages[0]?.replace(/## /g, '')).toBe(lines.join('\n'));
    expect(markPdfReferences(pages).content).not.toContain('ref-section');
    const toc = [1, 2, 3, 4].flatMap(n => [
      { str: 'Section ' + n, x: 35, y: 600 - 20 * n, width: 140, height: 12, fontSize: 12, hasEOL: false },
      { str: String(n * 12), x: 510, y: 600 - 20 * n, width: 28, height: 12, fontSize: 12, hasEOL: true },
    ]);
    expect(formatPdfPages([toc], [{ width: 600, height: 800 }])[0]).toContain('Section 1 12\nSection 2 24');
  });
  it('用真实 PDF 字节验证 unpdf 坐标与无可提取文字的诊断', async () => {
    const found = await extractPdfTextWithMeta(smallPdf('BT /F1 12 Tf 40 600 Td (Selectable text for a real PDF page.) Tj ET'));
    expect(found).toMatchObject({ pageCount: 1, meta: { docFormat: 'pdf' } });
    expect(found.content).toContain('Selectable text for a real PDF page.');
    await expect(extractPdfTextWithMeta(smallPdf('0 0 40 40 re f'))).rejects.toThrow('共 1 页');
    // Searchable OCR PDF (rendering mode 3 = invisible OCR text layer) must still extract cleanly
    const ocrPdf = await extractPdfTextWithMeta(smallPdf('BT 3 Tr /F1 12 Tf 40 600 Td (Searchable OCR atmospheric paper text.) Tj ET'));
    expect(ocrPdf.content).toContain('Searchable OCR atmospheric paper text.');
    // Formatting can discard most text even when all the original coordinates are present.
    const stem = 'Complete the missing steps in the derivation below';
    const worksheet = await extractPdfTextWithMeta(smallPdf(...[1, 2, 3].map(n =>
      'BT /F1 12 Tf 40 780 Td (' + stem + ') Tj 0 -120 Td (Step ' + n + ') Tj 0 -640 Td (Page ' + n + ') Tj ET')));
    expect(worksheet.content.split(stem)).toHaveLength(4);
    expect(worksheet.content).not.toContain('Page ');
  });
  it('不误删位于页顶的编号试题且正确终止于 Supplementary Materials', () => {
    const item = (str: string, x: number, y: number, width = 120, fontSize = 10) =>
      ({ str, x, y, width, height: fontSize, fontSize, hasEOL: true });
    const sizes = Array.from({ length: 3 }, () => ({ width: 600, height: 800 }));
    const pages = formatPdfPages([
      [item('Question 1', 40, 770), item('Derive geostrophic wind balance.', 40, 720)],
      [item('Question 2', 40, 770), item('Explain potential vorticity conservation.', 40, 720)],
      [item('Question 3', 40, 770), item('Compare barotropic and baroclinic instability.', 40, 720)],
    ], sizes);
    expect(pages.join('\n')).toContain('Question 1');
    expect(pages.join('\n')).toContain('Question 2');
    expect(pages.join('\n')).toContain('Question 3');
    const marked = markPdfReferences([
      'Body text '.repeat(40),
      '## References\n[1] Holton 2012\n## Supplementary Materials\nSupplemental equation S1',
    ]);
    expect(marked.content).toContain('<!-- ref-section:start -->\n## References');
    expect(marked.content).toContain('<!-- ref-section:end -->\n## Supplementary Materials');
    expect(withoutReferences(marked.content)).toContain('Supplemental equation S1');
  });
});

describe('PPTX 课件', () => {
  it('用放映顺序定位标题、组合框、表格、备注与空白页', async () => {
    const files = pptxFixtureFiles();
    const parsed = await extractPptxTextWithMeta(zipFiles(files));
    expect(parsed.meta).toMatchObject({ docFormat: 'pptx', pageCount: 2, slideCount: 2, hasExercises: true });
    expect(parsed.content).toContain('<!-- page:1 -->\n## 速度 & 位移');
    expect(parsed.content).toContain('    - 例题 1');
    expect(parsed.content).toContain('| 符号 | 单位 |\n| --- | --- |\n| v | m/s |');
    expect(parsed.content).toContain('> **讲师备注**\n> 先验证单位');
    expect(parsed.content).not.toContain('123456');
    expect(parsed.content).toContain('<!-- page:2 -->\n（本页主要为图片或公式截图');
    expect(parsed.meta.skeletonSummary).toContain('p.1 速度 & 位移 · 讲师备注 先验证单位');
    delete files['ppt/_rels/presentation.xml.rels'];
    expect((await extractPptxTextWithMeta(zipFiles(files))).content).toContain('<!-- page:2 -->\n## 速度');
    // Non-standard XML namespace prefixes (e.g. ns0:/dml:/rel:) must parse identically
    const prefixed = Object.fromEntries(
      Object.entries(pptxFixtureFiles()).map(([k, v]) => [
        k,
        v
          .replace(/xmlns:p=/g, 'xmlns:ns0=')
          .replace(/xmlns:a=/g, 'xmlns:dml=')
          .replace(/xmlns:r=/g, 'xmlns:rel=')
          .replace(/<(\/?)p:/g, '<$1ns0:')
          .replace(/<(\/?)a:/g, '<$1dml:')
          .replace(/\br:id=/g, 'rel:id='),
      ]),
    );
    const parsedPrefixed = await extractPptxTextWithMeta(zipFiles(prefixed), '2025 期末样卷');
    expect(parsedPrefixed.meta).toMatchObject({ docFormat: 'pptx', slideCount: 2, hasExercises: true });
    expect(parsedPrefixed.content).toContain('<!-- page:1 -->\n## 速度 & 位移');
    expect(parsedPrefixed.content).toContain('| 符号 | 单位 |');
    expect(parsedPrefixed.content).toContain('> **讲师备注**\n> 先验证单位');
  });
  it('拒绝旧版、损坏包、越界条目与超出解压配额的声明', async () => {
    await expect(extractPptxTextWithMeta(Buffer.from('d0cf11e0', 'hex'))).rejects.toThrow('另存为 .pptx');
    await expect(extractPptxTextWithMeta(Buffer.from('invalid'))).rejects.toThrow('损坏');
    for (const name of ['../extra', '/absolute']) {
      await expect(extractPptxTextWithMeta(zipFiles({ [name]: 'x' }))).rejects.toThrow('损坏');
    }
    const oversized = zipFiles({ 'ppt/presentation.xml': 'small' });
    const directory = oversized.readUInt32LE(oversized.length - 6);
    oversized.writeUInt32LE(50 * 1024 * 1024 + 1, directory + 24);
    await expect(extractPptxTextWithMeta(oversized)).rejects.toThrow('50 MiB');
    const sum = zipFiles({ a: 'a', b: 'b' });
    const start = sum.readUInt32LE(sum.length - 6);
    for (const offset of [start, start + 47]) sum.writeUInt32LE(26 * 1024 * 1024, offset + 24);
    await expect(extractPptxTextWithMeta(sum)).rejects.toThrow('50 MiB');
    const mismatched = zipFiles({ 'ppt/presentation.xml': 'small example' });
    mismatched.writeUInt32LE(3, mismatched.readUInt32LE(mismatched.length - 6) + 24);
    await expect(extractPptxTextWithMeta(mismatched)).rejects.toThrow('损坏');
  });
});

describe('资料骨架', () => {
  it('七篇长资料均分预算，自动资料保留原编号，排除文献而保留题目', () => {
    const papers = Array.from({ length: 7 }, (_, i) => ({
      title: '讲义' + i, meta: { docFormat: 'pdf' as const, pageCount: 60 },
      content: '<!-- page:1 -->\n## Abstract\n开篇摘要\n' + Array.from({ length: 60 }, (_, p) =>
        '<!-- page:' + (p + 2) + ' -->\n## 模块 ' + p + ' ' + '研究方法'.repeat(22) + '\n实测段落\n').join('') +
        '## Discussion\n横向对照\n例题 1 计算速度\n<!-- ref-section:start -->\n排除的书目\n<!-- ref-section:end -->',
    }));
    const digest = buildOutlineCorpusDigest([{ title: '自动资料', content: '自动补充', provenance: 'auto-secondary' }, ...papers]);
    const blocks = digest.split(/\n\n(?=\[S\d+\])/).filter(b => b.includes('PDF 60 页'));
    expect(blocks).toHaveLength(7);
    blocks.forEach((block, i) => {
      expect(block).toContain('[S' + (i + 2) + '] 讲义' + i);
      expect(block.length).toBeGreaterThan(2700);
      expect(block.length).toBeLessThan(2900);
      expect(block).toContain('例题 1');
    });
    expect(digest.length).toBeLessThanOrEqual(20_000);
    expect(digest).not.toContain('排除的书目');
    expect(buildSourceSkeleton(papers[0]!)).toMatchObject({ hasExercises: true });
  });
});

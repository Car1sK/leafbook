import { expect, it, vi } from 'vitest';
import { checkLesson, markScanPages } from '../src/ai/lesson-check.js';
import { qualitySession } from '../src/ai/quality.js';
import { checkReviewLesson } from '../src/ai/review-lesson.js';
import { renderExcerpts } from '../src/ai/source-context.js';
import type { Book } from '../src/types.js';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SourceInspectorPane } from '../../web/src/components/SourceInspectorPane.js';
import { setLanguagePreferences } from '../../web/src/lib/language.js';
import * as sourceFiles from '../../web/src/lib/sourceFiles.js';

const sources = ['题集', '答案'].map((title, i) => ({
  id: 's' + i, title, kind: 'file' as const, addedAt: '', charCount: 80, meta: { scanPages: i ? [] : [3] },
}));
const chunks = [3, 4, 3].map((pageNum, i) => ({
  pageNum, chunkIndex: i, sourceIndex: i === 2 ? 2 : 1, sourceId: i === 2 ? 's1' : 's0',
  sourceTitle: i === 2 ? '答案' : '题集', sourceKind: 'file' as const, text: '已知 x = 3，求 2x。',
}));
const context = renderExcerpts(sources, chunks, 1000, true);
const reply = (ids: string[]) => ({
  text: JSON.stringify(ids.map(id => ({ id, status: 'clear', reason: '一致。' }))),
  providerUsed: 'api-key' as const, modelUsed: 'test',
});

it('只标注对应资料的扫描页，警示计入预算且不改写引文原文', () => {
  const blocks = context.promptText.split('\n\n');
  expect(blocks[0]).toMatch(/S1:p3.*自动识别.*数字.*公式.*原页/);
  expect(blocks.slice(1).join('')).not.toContain('自动识别');
  expect(context.citations[0]?.snippet).toBe(chunks[0]!.text);
  const clipped = renderExcerpts(sources, chunks, blocks[0]!.length - 2, false);
  expect(clipped.promptText.length).toBeLessThanOrEqual(blocks[0]!.length - 2);
  expect(clipped.promptText).toContain('自动识别');
  expect(clipped.citations[0]?.snippet).toBeTruthy();
  expect(chunks[0]!.text.startsWith(clipped.citations[0]!.snippet)).toBe(true);
});

it('扫描题面即使另引原生解法也需核对，另一题及同一条件有原文佐证时可通过', async () => {
  const tasks = [['S1:p3'], ['S1:p4'], ['S1:p3', 'S1:p4']].map((examples, i) => ({
    name: '计算' + i, examples, support: ['S2:p3'], scope: [],
  }));
  const text = tasks.map(task => [
    '### ' + task.name, '**题目** 已知 x = 3，求 2x。' + task.examples.map(tag => '[' + tag + ']').join(' '),
    '**怎么想** 把已知的三代入，取两倍可得六。[S2:p3]', '**卷面答案** 结果为六。',
  ].join('\n')).join('\n\n');
  const session = qualitySession({ streamText: async () => reply(['t1','t2','t3']) }, new AbortController().signal);
  const result = await checkReviewLesson(text, {
    instructions: '', messages: [], availableCitations: context.citations, evidence: context.promptText,
  }, { tasks, hasSources: true }, session);
  expect(result.text).toBe(text);
  expect(result.notes).toMatchObject([
    { status: 'uncertain', reason: expect.stringMatching(/扫描.*原页/) }, { status: 'clear' }, { status: 'clear' },
  ]);
});

it('手动核对按已保存的资料编号恢复扫描页提示，保留明确的冲突', async () => {
  const book: Book = { id: 'b', title: '题集', sources: [...sources].reverse(), chapters: [], overview: '', createdAt: '', updatedAt: '' };
  const evidence = markScanPages(book, context.citations, '【[S1:p3] 题集】\n已知 x = 3。');
  expect(evidence).toMatch(/自动识别.*数字.*公式/);
  const items = ['a', 'b'].map(id => ({ id, name: 'Test', body: 'x = 3 [S1:p3]', hints: [] }));
  const results = await checkLesson(items, evidence, async () => ({
    ...reply(['a', 'b']), text: JSON.stringify([
      { id:'a', status:'clear', reason:'Verified.' }, { id:'b', status:'conflict', reason:'Wrong sign.' },
    ]),
  }), new AbortController().signal, 'manual', { title: 'Test', explanationLanguage: 'en' }, context.citations);
  expect(results).toMatchObject([
    { status: 'uncertain', reason: expect.stringContaining('original page') }, { status: 'conflict', reason: 'Wrong sign.' },
  ]);
});

it('按页显示双语扫描提醒，原件与提取文字均提示，保留图表提示', () => {
  const source = {
    ...sources[0]!, content: '<!-- page:3 -->x = 3<!-- page:4 -->x = 4', figures: [{ page: 3, text: 'A 3' }],
  };
  const noop = () => {};
  vi.stubGlobal('document', { documentElement: {} });
  const load = vi.spyOn(sourceFiles, 'useSourceDocument').mockImplementation((_, active) => ({
    value: active ? source : undefined, error: undefined, retry: noop,
  }));
  function render(originalPdfBytes: number, page: number) {
    return renderToStaticMarkup(createElement(SourceInspectorPane, {
      book: { id: 'b', title: 'Test', sources: [{ ...source, originalPdfBytes }], chapters: [], overview: '', createdAt: '', updatedAt: '' },
      activeCitation: context.citations[page - 3]!, onSelectSource: noop, onBookUpdated: noop, onBackToTree: noop,
      onOriginalAttached: noop, onOpenSourcesModal: noop, onToast: noop,
    }));
  }
  try {
    for (const uiLanguage of ['zh-CN', 'en'] as const) {
      setLanguagePreferences({ uiLanguage });
      const notice = uiLanguage === 'en' ? 'numbers and formulas' : '数字和公式';
      const html = render(0, 3);
      expect(html.split('x = 3')[0]).toContain(notice);
      expect(html.split('x = 3')[1]).not.toContain(notice);
      expect(html).toContain(uiLanguage === 'en' ? 'Check the original' : '核对原图');
      expect(render(123, 3)).toContain(notice);
      expect(render(123, 4)).not.toContain(notice);
    }
  } finally {
    setLanguagePreferences({ uiLanguage: 'zh-CN' });
    load.mockRestore();
    vi.unstubAllGlobals();
  }
});

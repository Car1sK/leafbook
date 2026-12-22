import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { MarkdownArticle } from '../../web/src/components/MarkdownArticle.js';
import type { NodeCitation } from '../../web/src/types.js';
import { extractAndVerifyCitations } from '../src/ai/source-context.js';
import { browserTest } from './browser-fixture.js';

function cite(pageNum: number, overrides: Partial<NodeCitation> = {}): NodeCitation {
  return {
    tag: `S4:p${pageNum}`,
    pageNum,
    sourceIndex: 4,
    sourceId: 'book',
    sourceTitle: '教材',
    sourceKind: 'file',
    snippet: `原文${pageNum}`,
    ...overrides,
  };
}

function render(markdown: string, citations: NodeCitation[]) {
  return renderToStaticMarkup(
    createElement(MarkdownArticle, {
      markdown,
      citations,
      childNodes: [],
      onCitationClick() {},
      onTermClick() {},
      onTextSelect() {},
      onHighlightClick() {},
    }),
  );
}

it('按实际核实页排序、去重和压缩，正文与溯源依据都不填补缺页', () => {
  const pages = [14, 15, 16, 17, 18, 19, 20];
  const all = pages.map(n => cite(n));
  const full = all.map(c => `[${c.tag}]`).join('');
  expect(render(full, all).match(/S4 · p\.14–20/g)).toHaveLength(2);

  const text = '[S4:p20] [S4:p15][S4:p16]　[S4:p14][S4:p15][S4:p19]';
  const verified = extractAndVerifyCitations(text, all);
  const html = render(text, verified);
  expect(html.match(/S4 · p\.14–16、19–20/g)).toHaveLength(2);
  expect(html.match(/data-citation-tags="S4:p14 S4:p15 S4:p16 S4:p19 S4:p20"/g)).toHaveLength(2);
  expect(verified.map(c => c.pageNum)).toEqual([20, 15, 16, 14, 19]);
});

it('正文、换行、换段、未核实标签、异源、行号和整份资料引用分隔页组', () => {
  const available = [
    cite(14),
    cite(15),
    cite(1, { tag: 'S2:p1', sourceIndex: 2, sourceId: 'other' }),
    cite(14, { tag: 'S4:L3-6', lineStart: 3, lineEnd: 6 }),
  ];
  for (const gap of ['正文', '，', '\n', '\n\n', '[S4:p99]', '[S2:p1]', '[S4:L3-6]', '[S4]']) {
    const text = `[S4:p14]${gap}[S4:p15]`;
    const html = render(text, extractAndVerifyCitations(text, available));
    expect(html, gap).not.toContain('data-citation-tags=');
    for (const tag of ['S4:p14', 'S4:p15'])
      expect(html.match(new RegExp(`data-citation-tag="${tag}"`, 'g'))).toHaveLength(2);
    if (gap === '[S4:p99]') expect(html).toContain('[S4:p99]');
    if (gap === '[S4:L3-6]') expect(html).toContain('S4 · L3-6');
  }
});

it('同页重复仍是单页，编号相同但资料、版本或定位不匹配时保留原角标', () => {
  const same = render('[S4:p14][S4:p14]', [cite(14)]);
  expect(same.match(/data-citation-tag="S4:p14"/g)).toHaveLength(2);
  expect(same).not.toContain('aria-haspopup');
  for (const override of [{ sourceId: 'other' }, { sourceHash: 'new' }, { pageNum: undefined }, { pageNum: 30 }]) {
    const html = render('[S4:p14][S4:p15]', [cite(14), cite(15, override)]);
    expect(html).not.toContain('data-citation-tags=');
  }
});

it('代码示例中的相邻标签不改变正文或底部的分组', () => {
  const markdown = '`[S4:p14][S4:p15]`\n\n~~~text\n[S4:p14][S4:p15]\n~~~\n\n甲 [S4:p14]，乙 [S4:p15]';
  const html = render(markdown, [cite(14), cite(15)]);
  expect(html.match(/\[S4:p14\]\[S4:p15\]/g)).toHaveLength(2);
  expect(html).not.toContain('data-citation-tags=');
});

const references = [14, 15, 16, 19, 20, 30].map(n => cite(n));
browserTest(
  '三主题窄屏选页仅传回原引用，支持键盘、外部点击关闭和单页直达',
  `
  import {createRoot} from 'react-dom/client';
  import {useState} from 'react';
  import {MarkdownArticle} from './components/MarkdownArticle';
  import {SourceInspectorPane} from './components/SourceInspectorPane';
  import {api} from './lib/api';
  import './styles/themes.css';
  import './styles/app.css';
  const citations = ${JSON.stringify(references)};
  const source = {id:'book', title:'教材', kind:'file', meta:{docFormat:'pdf',pageCount:30}};
  api.getBookSource = async () => ({source:{...source, content:citations.map(c => '<!-- page:'+c.pageNum+' -->'+c.snippet).join('\\n')}});
  function Reader() {
    const [active, setActive] = useState(null);
    return <>
      <main style={{marginLeft:'auto', width:215, overflow:'hidden'}}>
        <MarkdownArticle markdown="参考 [S4:p14][S4:p15][S4:p16][S4:p19][S4:p20]，另见 [S4:p30][S4:p30]"
          citations={citations} childNodes={[]} onCitationClick={c => {
            if (!citations.includes(c)) throw Error('引用对象被替换');
            setActive(c);
          }}/>
      </main>
      {active && <div style={{height:300}}><SourceInspectorPane book={{id:'b',sources:[source]}} activeCitation={active}/></div>}
    </>;
  }
  createRoot(document.getElementById('root')).render(<Reader/>);
`,
  async page => {
    await page.setViewportSize({ width: 320, height: 540 });
    const trigger = page.getByRole('button', { name: 'S4 · p.14–16、19–20', exact: true });
    const picker = page.getByRole('dialog', { name: /选择引用页/ });
    for (const theme of ['folio', 'obsidian', 'swiss']) {
      await page.evaluate((theme: string) => {
        document.documentElement.dataset.theme = theme;
      }, theme);
      await trigger.press('Enter');
      await picker.waitFor();
      expect(await picker.getByRole('button').allTextContents()).toEqual(['14', '15', '16', '19', '20']);
      const box = await picker.boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(320);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(540);
      await page.keyboard.press('Escape');
      await picker.waitFor({ state: 'hidden' });
      expect(await trigger.evaluate((el: Element) => el === document.activeElement)).toBe(true);
    }
    await trigger.click();
    await page.mouse.click(5, 5);
    await picker.waitFor({ state: 'hidden' });
    expect(await page.locator('.source-inspector__page.is-highlighted').count()).toBe(0);
    const hit = (n: number) =>
      page
        .locator('.source-inspector__page.is-highlighted')
        .getByText('原文' + n)
        .waitFor();
    await trigger.press('Space');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    await hit(15);
    await picker.waitFor({ state: 'hidden' });
    await page.locator('.citation-pill--footer[aria-haspopup]').click();
    await picker.getByRole('button', { name: '第 19 页' }).click();
    await hit(19);
    await page.getByRole('button', { name: 'S4 · p.30', exact: true }).click();
    await hit(30);
  },
);

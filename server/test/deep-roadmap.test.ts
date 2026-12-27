import { expect } from 'vitest';
import { browserTest } from './browser-fixture.js';

const reader = String.raw`
  import { useState } from 'react';
  import { createRoot } from 'react-dom/client';
  import '@xyflow/react/dist/style.css';
  import './styles/themes.css';
  import './styles/app.css';
  import './styles/languages.css';
  import { BookWorkspace } from './components/BookWorkspace';
  import { api } from './lib/api';
  import { setLanguagePreferences } from './lib/language';

  document.documentElement.dataset.theme = 'folio';
  const noop = () => {};
  const parts = Array.from({length:7}, (_, i) => ({
    id:'p'+(i+1), index:i+1, title:'主题'+(i+1), goal:'目标'+(i+1)+' · 解释推导过程',
  }));
  const chapter = {id:'one', index:1, title:'分组阅读', nodes:{}, rootNodeId:'n1',
    keyConcepts:[], summary:'', status:'ready', outline:{parts}};
  function add(index, status) {
    const part = parts[index-1];
    const id = part.nodeId = 'n'+index;
    const parentId = index === 1 ? null : 'n'+(index-1);
    if (parentId) chapter.nodes[parentId].childrenIds.push(id);
    const content = status === 'ready'
      ? Array.from({length:38}, (_, i) => part.title+' 的第 '+i+' 段正文。').join('\n\n')
      : status === 'error' ? '保留下来的第六节残稿' : '正在写入';
    return chapter.nodes[id] = {id, parentId, childrenIds:[], outlinePartId:part.id,
      kind:parentId?'trunk':'lecture', title:part.title, content, status};
  }
  for (let i=1; i<=5; i++) add(i,'ready');
  add(6,'error');
  chapter.nodes.n3.childrenIds.push('fork');
  chapter.nodes.fork = {id:'fork', kind:'trunk', parentId:'n3', childrenIds:[],
    status:'ready', title:'另一种推导', content:'分支正文。\n\n'.repeat(45)};
  const other = {...chapter, id:'two', title:'只讲了开头', index:2,
    outline:{parts:[parts[0],{...parts[1],nodeId:undefined}]},
    nodes:{n1:{...chapter.nodes.n1,childrenIds:[]}}};
  const book = {id:'book', title:'推导', chapters:[chapter,other]};
  api.latestQuizAnswers = async () => ({answers:[]});
  api.getBook = async () => ({book:structuredClone(book)});
  window.requests = [];
  api.streamGenerateChapterPart = async (_,chapterId,partId,{onEvent}) => {
    window.requests.push([chapterId,partId]);
    await new Promise(resolve => window.start = resolve);
    const node = partId === 'p7' ? add(7,'streaming') : chapter.nodes.n6;
    const nodeId = node.id;
    onEvent({type:'started',chapterId,nodeId,node:{...node,status:'streaming',content:'正在写入'}});
    await new Promise(resolve => window.finish = resolve);
    node.content = '完成了'+partId;
    node.status = 'ready';
    onEvent({type:'done',chapterId,nodeId,node:{...node}});
  };
  api.streamRetryNode = async (_,chapterId,nodeId,{resume,onEvent}) => {
    window.requests.push([chapterId,nodeId,resume]);
    const node = chapter.nodes[nodeId];
    node.status = 'ready';
    node.content += '，接着讲完';
    onEvent({type:'done',chapterId,nodeId,node:{...node}});
  };
  function Demo() {
    const [data,change] = useState(() => structuredClone(book));
    const [mode,layout] = useState('read');
    window.setMode = learningMode => change(prev=>({...prev,learningMode}));
    window.english = () => setLanguagePreferences({uiLanguage:'en'});
    return <div className="app-shell">
      <BookWorkspace book={data} theme="folio" layoutMode={mode} sidebarOpen={window.innerWidth >= 960}
        onLayoutModeChange={layout} onBookChange={change} onHeaderTitleChange={noop}
        onBackToShelf={noop} onToast={noop} onOpenSettings={noop}/>
    </div>;
  }
  createRoot(document.getElementById('root')).render(<Demo/>);
`;

const toggle = (page: any) => page.locator('.chapter-roadmap__toggle');
const step = (page: any, index: number) => page.locator('.chapter-roadmap__item').nth(index - 1);
const go = async (page: any, index: number) => {
  await step(page, index).getByRole('button', { name: /定位|Go to/ }).click();
  await page.locator(`[data-trunk-id="n${index}"]`).waitFor();
};
const enterFork = async (page: any) => {
  await page.locator('[data-trunk-id="n3"] .seam-pill-btn').click();
  await page.locator('.fork-gate__card').filter({hasText:'另一种推导'}).click();
  await page.locator('[data-trunk-id="fork"]').waitFor();
};

browserTest('深学按已讲节数计数，跨组定位残稿，断点续写后更新提纲与侧栏', reader, async page => {
  const toc = page.locator('.toc-item');
  expect(await toc.first().innerText()).toContain('已讲 5 / 7 节 · 已中断');
  expect(await toc.nth(1).innerText()).toContain('已讲 1 / 2 节');
  expect(await page.locator('.sidebar__meta').innerText()).toContain('已生成 0 / 2 章');
  await toggle(page).click();
  expect(await step(page, 1).getAttribute('aria-current')).toBe('step');
  expect(await step(page, 1).innerText()).toContain('已讲');
  expect(await step(page, 6).innerText()).toContain('目标6');
  expect(await step(page, 6).innerText()).toContain('已中断');
  expect(await step(page, 7).innerText()).toContain('未生成');
  expect(await step(page, 7).getByText('定位').count()).toBe(0);
  await go(page, 6);
  expect(await page.evaluate('window.requests')).toEqual([]);
  await page.getByText('保留下来的第六节残稿', {exact:true}).waitFor();
  expect(await toggle(page).getAttribute('aria-expanded')).toBe('false');
  await page.getByRole('button',{name:'从断点继续'}).click();
  await page.getByText('保留下来的第六节残稿，接着讲完').waitFor();
  expect(await page.evaluate('window.requests')).toEqual([['one','n6',true]]);
  expect(await toc.first().innerText()).toContain('已讲 6 / 7 节');
  await toggle(page).click();
  expect(await step(page, 6).innerText()).toContain('已讲');
  await go(page, 2);
  expect(await page.locator('[data-trunk-id="n2"]').evaluate((el: HTMLElement) =>
    Math.abs(el.getBoundingClientRect().top - el.closest('.reader-scroll')!.getBoundingClientRect().top))).toBeLessThan(2);
});

browserTest('分支就地补讲后方主线，生成期间仍可定位，重试中断节后整章才算讲完', reader, async page => {
  await enterFork(page);
  await toggle(page).click();
  await step(page, 7).getByText('讲这一节').click();
  await step(page, 7).getByText('生成中').waitFor();
  expect(await step(page, 6).getByText('重试这一节').isDisabled()).toBe(true);
  await page.evaluate('window.start()');
  await page.locator('[data-trunk-id="n7"]').waitFor();
  await toggle(page).click();
  expect(await step(page, 7).innerText()).toContain('生成中');
  await go(page, 4);
  await page.evaluate('window.finish()');
  await toggle(page).click();
  await step(page, 7).getByText('已讲').waitFor();
  expect(await page.locator('.sidebar__meta').innerText()).toContain('已生成 0 / 2 章');
  await step(page, 6).getByText('重试这一节').click();
  await step(page, 6).getByText('生成中').waitFor();
  await page.evaluate('window.start()');
  const retry = page.locator('[data-trunk-id="n6"]').getByText('正在写入');
  await retry.waitFor();
  expect(await retry.evaluate((el: HTMLElement) => {
    const box = el.getBoundingClientRect();
    const view = el.closest('.reader-scroll')!.getBoundingClientRect();
    return box.top >= view.top && box.bottom <= view.bottom;
  })).toBe(true);
  await page.evaluate('window.finish()');
  await page.getByText('完成了p6').waitFor();
  expect(await page.evaluate('window.requests')).toEqual([['one','p7'],['one','p6']]);
  expect(await page.locator('.sidebar__meta').innerText()).toContain('已生成 1 / 2 章');
  expect(await page.locator('.toc-item').first().innerText()).toContain('已讲 7 / 7 节');
});

browserTest('换章恢复分支阅读位置，提纲跳回主线后翻组保持原路线', reader, async page => {
  const scroll = page.locator('.reader-scroll');
  const toc = page.locator('.toc-item');
  await enterFork(page);
  await scroll.evaluate((el: HTMLElement) => { el.scrollTop = 512; });
  await toc.nth(1).click();
  await toc.first().click();
  await page.locator('[data-trunk-id="fork"]').waitFor();
  expect(await scroll.evaluate((el: HTMLElement) => el.scrollTop)).toBe(512);
  await toggle(page).click();
  await go(page, 3);
  await page.locator('.reading-group-next').click();
  await page.locator('[data-trunk-id="n4"]').waitFor();
  await scroll.evaluate((el: HTMLElement) => { el.scrollTop = 697; });
  await toc.nth(1).click();
  await toc.first().click();
  expect(await scroll.evaluate((el: HTMLElement) => el.scrollTop)).toBe(697);
  await page.locator('.reading-group-prev').click();
  await toggle(page).click();
  await go(page, 5);
  expect(await page.locator('[data-trunk-id]').count()).toBe(3);
  const paragraph = page.getByText('主题5 的第 15 段正文。',{exact:true});
  await paragraph.evaluate((el: HTMLElement) => el.scrollIntoView({block:'center'}));
  const before = (await paragraph.boundingBox()).y;
  await toggle(page).click();
  await go(page, 1);
  await toggle(page).click();
  await go(page, 5);
  expect((await paragraph.boundingBox()).y).toBeCloseTo(before, 0);
});

browserTest('三主题窄屏英文提纲可滚动和跳转，速查与复习保留原先首组入口', reader, async page => {
  await toggle(page).waitFor();
  await page.evaluate('window.english()');
  await page.getByRole('button',{name:'Show outline'}).click();
  const list = page.locator('.chapter-roadmap__list');
  expect(await step(page,6).innerText()).toContain('Interrupted');
  expect(await step(page,7).innerText()).toContain('Not generated');
  for (const theme of ['folio','obsidian','swiss']) {
    await page.evaluate((theme: string) => { document.documentElement.dataset.theme = theme; }, theme);
    expect(await list.evaluate((el: HTMLElement) => el.scrollHeight > el.clientHeight &&
      [el, ...el.querySelectorAll<HTMLElement>('.chapter-roadmap__item, button')].every(child =>
        child.scrollWidth <= child.clientWidth))).toBe(true);
    await step(page,6).getByRole('button',{name:'Retry'}).scrollIntoViewIfNeeded();
    expect(await page.locator('.reader-scroll').evaluate((el: HTMLElement) => el.scrollTop)).toBe(0);
  }
  await go(page, 4);
  await page.getByRole('button',{name:'Show outline'}).click();
  await go(page, 1);
  for (const mode of ['review','fast']) {
    await page.evaluate((mode: string) => (window as any).setMode(mode), mode);
    await page.locator('.chapter-hero-head .chapter-roadmap__toggle').click();
    expect(await page.locator('.deep-roadmap').count()).toBe(0);
    await go(page, 4);
    expect(await toggle(page).count()).toBe(0);
    await page.locator('.reading-group-prev').click();
  }
}, page => page.setViewportSize({width:360,height:740}));

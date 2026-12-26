import type { Page } from 'playwright-core';
import { expect } from 'vitest';
import { browserTest } from './browser-fixture.js';

const app = `
  import { createRoot } from 'react-dom/client';
  import { App } from './App';
  import { api } from './lib/api';
  import { setLanguagePreferences } from './lib/language';
  import '@xyflow/react/dist/style.css';
  import './styles/themes.css';
  import './styles/app.css';

  function chapter(book, index) {
    const name = book + ' 第' + index + '章';
    const node = (id, kind, title, content, childrenIds = []) => ({
      id, kind, title, content, childrenIds, status:'ready', parentId:id === 'main' ? null : 'main',
    });
    return { id:'ch'+index, index, title:name, status:'ready', rootNodeId:'main', keyConcepts:[], summary:'',
      nodes:{
        main:node('main','lecture','开篇', '开篇长文。\\n\\n'.repeat(60), ['next','leaf']),
        next:node('next','trunk','第二节', name + ' 主干正文'),
        leaf:node('leaf','leaf','旁支', name + ' 旁支正文'),
      },
    };
  }
  api.getBook = async id => ({book:{id, title:id, chapters:[chapter(id,1), chapter(id,2)]}});
  api.listBooks = async () => ({books:[]});
  api.getSettings = async () => ({providerMode:'api-key',apiKey:{},chatgpt:{session:{status:'disconnected'}}});
  api.latestQuizAnswers = async () => ({answers:[]});
  api.getReviewCounts = async () => ({dueToday:1, totalCards:1, completedToday:0, deferredCount:0});
  api.getDueReviews = async () => ({cards:[{id:'card', concept:'复习', prompt:{question:'问题'}, ...window.review}]});
  window.language = uiLanguage => setLanguagePreferences({uiLanguage});
  window.searches = [];
  // Keep even aborted responses controllable so a late success or error can race a new query.
  window.fetch = async (url, init) => {
    if (!url.startsWith('/api/search?')) return Response.json({});
    const params = Object.fromEntries(new URLSearchParams(url.split('?')[1]));
    return new Promise(resolve => searches.push({params, signal:init.signal,
      reply:(hits, status) => resolve(Response.json({hits}, {status})),
    }));
  };
  location.hash = '#/book/bookA';
  createRoot(document.getElementById('root')).render(<App />);
`;

browserTest('搜索与设置叠加时键盘焦点留在最上层，关闭后回到原控件', app, async (page: Page) => {
  await page.locator('.workspace').waitFor();
  const settings = page.locator('.conn-btn');
  await settings.focus();
  await settings.press('Enter');
  const close = page.getByLabel('关闭设置');
  await close.waitFor();
  expect(await close.evaluate(el => el === document.activeElement)).toBe(true);
  await page.keyboard.press('Control+k');
  const input = page.locator('.search-modal__input');
  await input.waitFor();
  expect(await input.evaluate(el => el === document.activeElement)).toBe(true);
  await page.keyboard.press('Shift+Tab');
  expect(await page.getByLabel('关闭搜索').evaluate(el => el === document.activeElement)).toBe(true);
  await page.keyboard.press('Tab');
  expect(await input.evaluate(el => el === document.activeElement)).toBe(true);
  await page.keyboard.press('Escape');
  await input.waitFor({state:'detached'});
  expect(await close.evaluate(el => el === document.activeElement)).toBe(true);
  await page.keyboard.press('Escape');
  await close.waitFor({state:'detached'});
  expect(await settings.evaluate(el => el === document.activeElement)).toBe(true);
});

function hit(title: string, bookId = 'bookA', nodeId = 'next') {
  const chapterIndex = nodeId === 'next' ? 2 : 1;
  return { title, bookId, bookTitle:bookId, nodeId, role:nodeId === 'leaf' ? 'leaf' : 'trunk',
    chapterId:'ch'+chapterIndex, chapterIndex, chapterTitle:'章节', snippet:'正文摘录' };
}

async function reply(page: Page, index: number, hits: ReturnType<typeof hit>[], status = 200) {
  await page.waitForFunction(i => (window as any).searches[i], index);
  await page.evaluate(({index, hits, status}) => (window as any).searches[index].reply(hits, status), {index, hits, status});
}

browserTest('换词、切范围和重开只允许打开本次结果，旧请求取消且迟到响应无效', app, async (page: Page) => {
  const input = page.locator('.search-modal__input');
  const items = page.locator('.search-modal__item');
  async function pending() {
    expect(await items.count()).toBe(0);
    await input.press('Enter');
    expect(await input.isVisible()).toBe(true);
    expect(await page.locator('.search-modal__spinner').isVisible()).toBe(true);
  }
  await page.locator('.workspace').waitFor();
  await page.keyboard.press('Control+k');
  await input.fill('旧词');
  await reply(page, 0, [{...hit('旧结果'),snippet:'### **旧词** $[1, 2]$ 价格 $10 - $20'}]);
  await items.waitFor();
  expect(await items.locator('.search-modal__item-snippet').textContent()).toBe('旧词 [1, 2] 价格 $10 - $20');
  expect(await items.locator('strong').textContent()).toBe('旧词');
  await input.fill(' 新词 ');
  await pending();
  await reply(page, 1, [hit('外书结果','bookB')]);
  await items.waitFor();
  await page.getByRole('button', {name:'全部书'}).press('Enter');
  await pending();
  await reply(page, 2, [hit('本书结果')]);
  expect(await page.evaluate('searches[2].params')).toEqual({q:'新词', bookId:'bookA', limit:'24'});
  await items.waitFor();
  await page.getByRole('button', {name:'关闭搜索'}).press('Enter');
  await input.waitFor({state:'detached'});
  expect(await page.locator('.topbar__chapter-title').textContent()).toContain('bookA 第1章');
  await page.keyboard.press('Control+k');
  expect(await input.inputValue()).toBe(' 新词 ');
  await pending();
  await page.waitForFunction('searches.length === 4');
  await page.getByRole('button', {name:'仅本书'}).click();
  await page.waitForFunction('searches.length === 5');
  await input.fill('最终');
  await reply(page, 5, [hit('最终结果')]);
  await items.waitFor();
  expect(await page.evaluate('searches.slice(3,5).map(s => s.signal.aborted)')).toEqual([true,true]);
  expect(await page.evaluate('searches[5].params')).toEqual({q:'最终', limit:'24'});
  await reply(page, 3, [hit('过期')]);
  await reply(page, 4, [], 503);
  await page.evaluate(() => new Promise(requestAnimationFrame));
  expect(await items.innerText()).toContain('最终结果');
  await input.fill('关闭时取消');
  await page.waitForFunction('searches.length === 7');
  await page.keyboard.press('Escape');
  await input.waitFor({state:'detached'});
  expect(await page.evaluate('searches[6].signal.aborted')).toBe(true);
});

browserTest('输入法确认不跳转，方向键循环选择并滚动，回车打开可见选项', app, async (page: Page) => {
  await page.setViewportSize({width:390, height:690});
  await page.locator('.workspace').waitFor();
  await page.locator('.topbar__search-btn').click();
  const input = page.locator('.search-modal__input');
  const active = page.locator('.search-modal__item.is-active');
  await input.fill('中文');
  await reply(page, 0, [hit('已有结果')]);
  await active.waitFor();
  await input.dispatchEvent('keydown', {key:'Enter', isComposing:true});
  await input.dispatchEvent('keydown', {key:'Enter', keyCode:229});
  expect(await input.isVisible()).toBe(true);
  await page.clock.install();
  await input.dispatchEvent('compositionstart');
  await input.fill('pin');
  await page.clock.fastForward(500);
  expect(await page.evaluate('searches.length')).toBe(1);
  await input.press('Enter');
  expect(await active.count()).toBe(0);
  await input.fill('拼音');
  await input.dispatchEvent('compositionend', {data:'拼音'});
  await reply(page, 1, Array.from({length:24}, (_, i) => hit('结果'+i, 'bookA', i === 23 ? 'leaf' : 'id'+i)));
  expect(await page.evaluate('searches[1].params.q')).toBe('拼音');
  await active.hover();
  for (const [key, index] of [['ArrowUp',23], ['ArrowDown',0], ['ArrowUp',23]] as const) {
    await page.keyboard.press(key);
    expect(await active.locator('.search-modal__item-title').textContent()).toBe('结果'+index);
    expect(await active.evaluate(el => {
      const box = el.getBoundingClientRect();
      const list = el.parentElement!.getBoundingClientRect();
      return box.top >= list.top - 1 && box.bottom <= list.bottom + 1;
    })).toBe(true);
  }
  await page.keyboard.press('Enter');
  await page.locator('.leaf-panel__body').getByText('bookA 第1章 旁支正文').waitFor();
});

browserTest('查询失败与没有匹配分别显示，并随界面语言切换', app, async (page: Page) => {
  await page.locator('.workspace').waitFor();
  await page.keyboard.press('Control+k');
  const input = page.locator('.search-modal__input');
  await input.fill('失败');
  await reply(page, 0, [], 503);
  await page.getByText(/搜索失败/).waitFor();
  await page.evaluate('language("en")');
  await page.getByText(/Search failed/).waitFor();
  await input.fill('empty');
  await reply(page, 1, []);
  await page.getByText(/No results for/).waitFor();
  expect(await page.getByRole('alert').count()).toBe(0);
  await page.evaluate('language("zh-CN")');
  await page.getByText(/没有找到与「empty」/).waitFor();
});

for (const width of [1280, 390]) {
  const mode = width < 960 ? 'read' : 'split';
  browserTest(`导图中从搜索、复习进入同书和跨书正文，保留原阅读位置（${width}px）`, app, async (page: Page) => {
    const reader = page.locator('.reader-scroll');
    await reader.waitFor();
    await reader.evaluate(el => { el.scrollTop = 780; });
    let searchIndex = 0;
    async function jump(source: 'search' | 'review', bookId: string, nodeId: 'leaf' | 'next') {
      await page.getByRole('button', {name:'导图', exact:true}).click();
      await page.locator('.workspace[data-view="mindmap"]').waitFor();
      const target = hit('目标', bookId, nodeId);
      if (source === 'search') {
        await page.keyboard.press('Control+k');
        await page.locator('.search-modal__input').fill('目标');
        await reply(page, searchIndex++, [target]);
        await page.locator('.search-modal__item').click();
      } else {
        await page.evaluate(card => { (window as any).review = card; }, target);
        await page.locator('.topbar__review-btn').click();
        await page.getByRole('button', {name:'跳回原书节点'}).click();
      }
      const leaf = nodeId === 'leaf';
      const body = page.locator(leaf ? '.leaf-panel__body' : '.reader-scroll');
      const text = body.getByText(bookId + (leaf ? ' 第1章 旁支正文' : ' 第2章 主干正文'));
      await text.waitFor();
      expect(await page.evaluate('location.hash')).toBe('#/book/'+bookId);
      expect(await page.locator('.workspace').getAttribute('data-view')).toBe(mode);
      const box = (await text.boundingBox())!;
      const panel = (await body.boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(panel.y);
      expect(box.y + box.height).toBeLessThanOrEqual(panel.y + panel.height);
    }
    for (const source of ['search', 'review'] as const) {
      await jump(source, 'bookA', 'leaf');
      if (source === 'search') {
        await page.getByRole('button', {name:'返回章节'}).click();
        expect(await reader.evaluate(el => el.scrollTop)).toBe(780);
      }
      await jump(source, 'bookB', 'leaf');
      await jump(source, 'bookB', 'next');
      await jump(source, 'bookA', 'next');
    }
  }, page => page.setViewportSize({width, height:844}));
}

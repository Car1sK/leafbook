import { expect } from 'vitest';
import { browserTest } from './browser-fixture.js';

const reader = `
  import { StrictMode, useState } from 'react';
  import { createRoot } from 'react-dom/client';
  import '@xyflow/react/dist/style.css';
  import './styles/themes.css';
  import './styles/app.css';
  import { BookWorkspace } from './components/BookWorkspace';
  import { api } from './lib/api';
  api.latestQuizAnswers = async () => ({ answers: [] });
  const noop = () => {};
  function section(id, title, parentId, kind, childrenIds = []) {
    const content = Array.from({ length: 65 }, (_, i) => title + ' 第' + (i + 1) + '段。这里是一段可供反复阅读的长正文。' + (i === 31 ? '实验锚点' : '')).join('\\n\\n');
    return { id, title, kind, parentId, childrenIds, content, status:'ready', updatedAt:'2026-01-01', createdAt:'2026-01-01' };
  }
  function chapter(index) {
    return { id:'ch' + index, title:'章节' + index, index, rootNodeId:'main', status:'ready', keyConcepts:[], summary:'',
      nodes:{
        main:section('main', '主讲', null, 'lecture', ['a','b','next']),
        a:{...section('a', '旁支甲', 'main', 'leaf'), anchor:{ quote:'实验锚点', prefix:'', suffix:'' }},
        b:section('b', '旁支乙', 'main', 'leaf'),
        next:{...section('next', '第二节', 'main', 'trunk',['third','fork']),outlinePartId:'part2'},
        third:{...section('third','第三节','next','trunk',['fourth']),outlinePartId:'part3'},
        fourth:section('fourth','第四节','third','trunk',['fifth']),
        fifth:section('fifth','第五节','fourth','trunk',['sixth']),
        sixth:section('sixth','第六节','fifth','trunk'),
        fork:section('fork', '平行路线', 'next', 'trunk'),
      },
    };
  }
  function Demo() {
    const [layoutMode, setLayoutMode] = useState('split');
    const [book, change] = useState({ id:'sample', title:'验收书', overview:'', chapters:[chapter(1),chapter(2)] });
    return <div className="app-shell">
      <header>
        <button onClick={()=>setLayoutMode('mindmap')}>看导图</button>
        <button onClick={()=>setLayoutMode('read')}>读正文</button>
        <button onClick={()=>change(prev=>({
          ...prev, chapters:prev.chapters.map(ch=>({...ch,nodes:{...ch.nodes,
            main:{...ch.nodes.main,content:ch.nodes.main.content + '\\n\\n新增一段前文。'.repeat(8)},
          }})),
        }))}>补充前文</button>
      </header>
      <BookWorkspace book={book} theme="folio" sidebarOpen={window.innerWidth >= 960} layoutMode={layoutMode} onLayoutModeChange={setLayoutMode}
        onBookChange={change} onHeaderTitleChange={noop} onBackToShelf={noop} onToast={noop} onOpenSettings={noop} />
    </div>;
  }
  createRoot(document.getElementById('root')).render(<StrictMode><Demo /></StrictMode>);
`;

const settle = (page: any) => page.evaluate(() => new Promise<void>(done =>
  requestAnimationFrame(() => requestAnimationFrame(() => done()))));

async function readAt(page: any, panel: string, top?: number) {
  const view = page.locator(panel);
  await view.waitFor({ state:'visible' });
  if (top !== undefined) await view.evaluate((el: HTMLElement, y: number) => { el.scrollTop = y; }, top);
  await settle(page);
  const position = await view.evaluate((el: HTMLElement) => el.scrollTop);
  if (top !== undefined) expect(position).toBe(top);
  return position;
}

const tree = (page: any, title: string) =>
  page.locator('.mindmap-canvas-wrap').getByText(title, { exact:true }).click();
const leaf = '.leaf-panel__body';
const main = '.reader-scroll';

browserTest('三主题下移动节点有独立卡片，滚到底后仍可关闭或选定目标', reader + `
  api.updateNode = async (book, id, node, patch) => {
    window.move = {book, id, node, patch};
    const updated = chapter(1);
    updated.nodes.main.childrenIds = ['b','next'];
    updated.nodes.b.childrenIds = ['a'];
    updated.nodes.a.parentId = 'b';
    return { book: {id: 'sample', title: '验收书', chapters: [updated, chapter(2)]} };
  };
`, async page => {
  await page.setViewportSize({ width: 1280, height: 440 });
  await tree(page, '旁支甲');
  const dialog = page.getByRole('dialog', { name: '移动节点到其他位置' });
  const close = dialog.getByRole('button', { name: '关闭' });
  for (const theme of ['folio', 'obsidian', 'swiss']) {
    await page.evaluate((id: string) => { document.documentElement.dataset.theme = id; }, theme);
    await page.getByTitle('移动到本章其他小节或枝干下').click();
    await dialog.waitFor();
    expect(await dialog.evaluate((el: HTMLElement) => getComputedStyle(el).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
    const top = (await close.boundingBox()).y;
    const body = dialog.locator('.modal-card__body');
    expect(await body.evaluate((el: HTMLElement) => {
      el.scrollTop = el.scrollHeight;
      return el.scrollTop > 0 && el.scrollWidth <= el.clientWidth;
    })).toBe(true);
    expect((await close.boundingBox()).y).toBe(top);
    await dialog.getByText('旁支乙').waitFor();
    expect(await dialog.locator('.move-node-option').getByText('旁支甲').count()).toBe(0);
    if (theme === 'swiss') await dialog.getByText('旁支乙').click();
    else if (theme === 'obsidian') await page.keyboard.press('Escape');
    else await close.click();
    await dialog.waitFor({ state:'detached' });
  }
  expect(await page.evaluate('window.move')).toEqual({book:'sample', id:'ch1', node:'a', patch:{parentId:'b'}});
});

browserTest('旁支之间切换后各自保留位置，返回章节不丢主线，再打开旁支仍在原段落', reader, async page => {
  await readAt(page, main, 957);
  await tree(page, '旁支甲');
  await readAt(page, leaf, 1253);
  await page.getByRole('tab', { name:'旁支乙' }).click();
  expect(await readAt(page, leaf)).toBe(0);
  await readAt(page, leaf, 646);
  await page.getByRole('tab', { name:'旁支甲' }).click();
  expect(await readAt(page, leaf)).toBe(1253);
  await page.keyboard.press('Escape');
  expect(await readAt(page, main)).toBe(957);
  await tree(page, '旁支乙');
  expect(await readAt(page, leaf)).toBe(646);
  await page.getByRole('button', { name:'返回章节' }).click();
  expect(await readAt(page, main)).toBe(957);
});

browserTest('点击知识树切换主线与旁支，两个主线小节各自从阅读处继续', reader, async page => {
  await readAt(page, main, 1111);
  await tree(page, '第二节');
  const start = await readAt(page, main);
  expect(start).toBeGreaterThan(2000);
  await readAt(page, main, start + 772);
  await tree(page, '主讲');
  expect(await readAt(page, main)).toBe(1111);
  await tree(page, '旁支甲');
  await readAt(page, leaf, 430);
  await tree(page, '第二节');
  expect(await readAt(page, main)).toBe(start + 772);
  await tree(page, '旁支甲');
  expect(await readAt(page, leaf)).toBe(430);
  await page.keyboard.press('Escape');
  expect(await readAt(page, main)).toBe(start + 772);
});

browserTest('主文遇分叉提前换组，随后三节一组，知识树仍能直达每节并恢复各组进度', reader, async page => {
  const ids = async () => page.locator('[data-trunk-id]').evaluateAll((els: HTMLElement[]) => els.map(e => e.dataset.trunkId));
  await readAt(page, main, 827);
  expect(await ids()).toEqual(['main', 'next']);
  await page.getByRole('button', { name:/下一组/ }).click();
  expect(await ids()).toEqual(['third','fourth','fifth']);
  await tree(page, '第四节');
  const fourth = await readAt(page, main);
  expect(fourth).toBeGreaterThan(2000);
  await readAt(page, main, fourth + 470);
  await tree(page, '第六节');
  expect(await ids()).toEqual(['sixth']);
  await page.getByRole('button', { name:/上一组/ }).click();
  expect(await ids()).toEqual(['third','fourth','fifth']);
  await tree(page, '第四节');
  expect(await readAt(page, main)).toBe(fourth + 470);
  await tree(page, '主讲');
  expect(await ids()).toEqual(['main', 'next']);
  expect(await readAt(page, main)).toBe(827);
  await tree(page, '平行路线');
  expect(await ids()).toEqual(['fork']);
  await page.getByRole('button', { name:/上一组/ }).click();
  expect(await ids()).toEqual(['main', 'next']);
  await page.getByRole('button', { name:/切回原主线/ }).click();
  expect(await ids()).toEqual(['third','fourth','fifth']);
});

browserTest('平行路线和章节之间切换，恢复曾读分支，跨章同编号的节点互不覆盖', reader, async page => {
  await tree(page, '平行路线');
  const branch = await readAt(page, main);
  await readAt(page, main, branch + 883);
  await tree(page, '旁支甲');
  await readAt(page, leaf, 345);
  await page.getByRole('button', { name:/章节2/ }).click();
  expect(await readAt(page, main)).toBe(0);
  await readAt(page, main, 1280);
  await tree(page, '旁支甲');
  expect(await readAt(page, leaf)).toBe(0);
  await readAt(page, leaf, 711);
  await page.getByRole('button', { name:/章节1/ }).click();
  await page.locator('[data-trunk-id="fork"]').waitFor({state:'visible'});
  expect(await readAt(page, main)).toBe(branch + 883);
  await tree(page, '旁支甲');
  expect(await readAt(page, leaf)).toBe(345);
  await page.getByRole('button', { name:'返回章节' }).click();
  expect(await readAt(page, main)).toBe(branch + 883);
  await tree(page, '第二节');
  await tree(page, '平行路线');
  expect(await readAt(page, main)).toBe(branch + 883);
});

browserTest('手机全屏导图隐藏正文期间不以零覆盖主线或旁支阅读位置', reader, async page => {
  await page.setViewportSize({ width:390, height:844 });
  const map = async () => {
    await page.getByRole('button', { name:'看导图' }).click();
    await page.locator(main).waitFor({state:'hidden'});
    await settle(page);
  };
  await page.getByRole('button', { name:'读正文' }).click();
  await readAt(page, main, 890);
  await map();
  await tree(page, '旁支甲');
  await readAt(page, leaf, 1376);
  const fits = await page.locator('.leaf-panel__top button span').evaluateAll((labels: HTMLElement[]) =>
    labels.map(label => {
      const box = label.getBoundingClientRect();
      const button = label.closest('button')!.getBoundingClientRect();
      return box.top >= button.top && box.bottom <= button.bottom && box.height < 25;
    }));
  expect(fits).toEqual([true, true, true]);
  await map();
  await tree(page, '旁支乙');
  await readAt(page, leaf, 599);
  await map();
  await tree(page, '旁支甲');
  expect(await readAt(page, leaf)).toBe(1376);
  await map();
  await tree(page, '主讲');
  expect(await readAt(page, main)).toBe(890);
});

browserTest('滚动后立即换节点，不依赖下一帧的滚动通知', reader, async page => {
  await tree(page, '旁支甲');
  await readAt(page, leaf, 400);
  await page.evaluate(() => {
    document.querySelector<HTMLElement>('.leaf-panel__body')!.scrollTop = 1244;
    document.querySelector<HTMLButtonElement>('.leaf-cluster-tab[title="旁支乙"]')!.click();
  });
  await page.getByRole('heading', { name:'旁支乙' }).waitFor();
  await tree(page, '旁支甲');
  expect(await readAt(page, leaf)).toBe(1244);
  await page.keyboard.press('Escape');
  await readAt(page, main, 605);
  await page.evaluate(() => {
    document.querySelector<HTMLElement>('.reader-scroll')!.scrollTop = 1458;
    document.querySelector<HTMLElement>('.react-flow__node[data-id="a"]')!.click();
  });
  await page.getByRole('heading', { name:'旁支甲' }).waitFor();
  await page.keyboard.press('Escape');
  expect(await readAt(page, main)).toBe(1458);
});

browserTest('主动回到划词原句只定位一次，继续阅读另一节时不被相同的词拉走', reader, async page => {
  await readAt(page, main, 437);
  await tree(page, '旁支甲');
  await page.getByRole('navigation', { name:'概念枝脉路径' }).getByRole('button').click();
  await settle(page);
  const origin = page.locator('[data-trunk-id="main"] .is-flashing');
  await origin.waitFor({ state:'visible' });
  const top = await origin.evaluate((el: HTMLElement) => el.getBoundingClientRect().top);
  expect(top).toBeGreaterThan(100);
  expect(top).toBeLessThan(600);
  const nextTop = await page.locator('[data-trunk-id="next"]').evaluate((el: HTMLElement) =>
    Math.round(el.getBoundingClientRect().top - el.closest('.reader-scroll')!.getBoundingClientRect().top + el.closest('.reader-scroll')!.scrollTop));
  await readAt(page, main, nextTop + 87);
  await settle(page);
  expect(await readAt(page, main)).toBe(nextTop + 87);
});

browserTest('读旁支期间前一节变长，回主线后仍能看到相同段落', reader, async page => {
  await tree(page, '第二节');
  const start = await readAt(page, main);
  await readAt(page, main, start + 820);
  const paragraph = page.getByText('第二节 第22段。', { exact:false });
  const before = (await paragraph.boundingBox())!.y;
  expect(before).toBeGreaterThan(0);
  expect(before).toBeLessThan(600);
  await tree(page, '旁支甲');
  await page.getByRole('button', { name:'补充前文' }).click();
  await page.getByRole('button', { name:'返回章节' }).click();
  expect(await readAt(page, main)).toBeGreaterThan(start + 820);
  expect(Math.abs((await paragraph.boundingBox())!.y - before)).toBeLessThanOrEqual(1);
});

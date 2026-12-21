import type { Page } from 'playwright-core';
import { expect } from 'vitest';
import { browserTest } from './browser-fixture.js';

const fixture = `
  import { createRoot } from 'react-dom/client';
  import { Companion } from './components/Companion';
  import './styles/themes.css';import './styles/app.css';
  document.documentElement.dataset.theme='folio';
  createRoot(document.getElementById('root')).render(<div className="bookshelf-scroll">
    <section className="create-panel"><Companion connected onSettings={()=>{}} /></section>
  </div>);
`;

async function prepare(page: Page) {
  await page.route('http://127.0.0.1/', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await page.goto('http://127.0.0.1/');
  await page.route('**/api/companion/destination', (r) => r.fulfill({ json: { ticket: 'abc', label: '本地示例' } }));
  await page.route('**/api/companion/projects', (r) => r.fulfill({ json: { projects: [] } }));
}

browserTest(
  '预览能编辑并排除段落，发送前显示目标，只显示有依据的一条讲解',
  fixture,
  async (page: Page) => {
    const messages = [
      { id: 'a', role: 'user', text: '在哪里看耗时？' },
      { id: 'b', role: 'assistant', text: '先缓存所有页面' },
      { id: 'c', role: 'user', text: '这段不要发' },
    ];
    const posts: any[] = [];
    await page.route('**/api/companion/preview', (r) =>
      r.fulfill({ json: { messages, truncated: false, redactions: 1 } }),
    );
    await page.route('**/api/companion/analyze', (r) => {
      posts.push(r.request().postDataJSON());
      return r.fulfill({
        json: {
          project: { id: '1', title: '课件', links: [] },
          entry: {
            id: '1',
            state: 'open',
            createdAt: new Date().toISOString(),
            discussion: [],
            insight: {
              kind: 'evidence',
              title: '首屏要等多久？',
              role: 'assistant',
              quote: messages[1]!.text,
              explanation: '缓存和首屏耗时是两回事。',
              criterion: '看第一张之前是否阻塞。',
              verify: '比较两次加载时间。',
            },
          },
        },
      });
    });
    await page.getByLabel('对话内容').fill('一段测试对话');
    await page.getByRole('button', { name: '预览对话' }).click();
    await page.getByText('本地示例', { exact: false }).first().waitFor();
    expect(posts).toHaveLength(0);
    await page.getByLabel('选择第 3 段').uncheck();
    await page.getByLabel('第 1 段内容').fill('怎么判断首屏耗时？');
    await page.getByRole('button', { name: '开始分析' }).click();
    await page.getByRole('heading', { name: '首屏要等多久？' }).waitFor();
    expect(posts[0].messages.map((m: any) => m.text)).toEqual(['怎么判断首屏耗时？', '先缓存所有页面']);
    expect(posts[0].ticket).toBe('abc');
    expect(await page.getByText('这段不要发').count()).toBe(0);
    expect(await page.getByText('比较两次加载时间。').isVisible()).toBe(true);
  },
  prepare,
);

browserTest(
  '只在读者开启跟随后检查新增，停用时撤销轮询，打开新片段仍要自己确认发送',
  fixture,
  async (page: Page) => {
    await page.getByRole('checkbox', { name: '跟随会话' }).check();
    await page.getByRole('button', { name: /预览新增/ }).click();
    expect(await page.getByLabel('选择第 1 段').isChecked()).toBe(false);
    expect(await page.getByLabel('选择第 2 段').isChecked()).toBe(true);
    expect(await page.getByLabel('第 2 段内容').inputValue()).toBe('新消息');
    expect(await page.evaluate(() => (window as any).checks)).toBe(1);
    expect(await page.evaluate(() => (window as any).sends)).toBe(0);
    expect(await page.getByRole('checkbox', { name: '跟随会话' }).count()).toBe(0);
  },
  async (page: Page) => {
    await prepare(page);
    const threadId = '014c5964-0be8-445e-9181-a49d71801d95';
    const project = { id: 'p', title: '预览实验', links: [{ threadId, lastMessage: 'm0' }] };
    await page.evaluate(() => {
      (window as any).checks = 0;
      (window as any).sends = 0;
    });
    await page.route('**/api/companion/projects', (r) => r.fulfill({ json: { projects: [project] } }));
    await page.route('**/api/companion/projects/p', (r) =>
      r.fulfill({
        json: {
          project,
          entries: [
            {
              id: 'note',
              state: 'open',
              discussion: [],
              insight: { kind: 'decision', title: '依据', role: 'user', quote: '旧消息' },
            },
          ],
        },
      }),
    );
    await page.route('**/api/companion/preview', async (r) => {
      await page.evaluate(() => {
        (window as any).checks++;
      });
      await r.fulfill({
        json: {
          messages: [
            { id: 'm0', role: 'user', text: '旧消息' },
            { id: 'm1', role: 'assistant', text: '新消息' },
          ],
          truncated: false,
          redactions: 0,
        },
      });
    });
    await page.route('**/api/companion/analyze', async (r) => {
      await page.evaluate(() => {
        (window as any).sends++;
      });
      await r.abort();
    });
  },
);

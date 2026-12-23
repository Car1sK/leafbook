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
  await page.route('http://127.0.0.1/', (r) =>
    r.fulfill({ contentType: 'text/html', body: '<!doctype html>' }),
  );
  await page.goto('http://127.0.0.1/');
  await page.route('**/api/companion/destination', (r) =>
    r.fulfill({ json: { ticket: 'abc', label: '本地示例' } }),
  );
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
browserTest(
  '发现与拓展同轮切换，记忆先预览再选，换方向不重发记忆或整段对话',
  fixture,
  async (page: Page) => {
    const posts: any[] = [];
    const messages = [
      { id: 'a', role: 'user', text: '这次完成的也要能读。' },
      { id: 'b', role: 'assistant', text: '失败时保留旧稿。' },
      { id: 'c', role: 'user', text: '单独的其他事' },
    ];
    const project = { id: 'new', title: '写作', links: [] };
    const entry = {
      id: 'disc',
      pair: 'more',
      discussion: [],
      state: 'open',
      insight: {
        kind: 'discovery',
        title: '旧稿和本次进展是两份内容',
        quote: messages[0]!.text,
        role: 'user',
        assistantQuote: messages[1]!.text,
        method: '分段保存',
        application: '保留局部成果',
        explanation: '不要等全部完成。',
        example: '完成一问就保存一问。',
        limit: '旧稿也留着。',
        instruction: '按小问保存，重试只补失败的部分。',
      },
    };
    const related = {
      id: 'more',
      pair: 'disc',
      discussion: [],
      state: 'open',
      insight: {
        kind: 'expansion',
        title: '把所有路线都绕不开的节点找出来',
        quote: messages[0]!.text,
        role: 'user',
        memoryIndex: 1,
        method: '支配关系',
        application: '寻找必经场景',
        explanation: '把分支看成图。',
        example: '三条路经过同一间屋。',
        limit: '经过不保证发生互动。',
        instruction: '只读分析每条必经路径。',
        source: {
          title: 'Dominators',
          url: 'https://www.cs.cornell.edu/courses/cs6120/2020fa/lesson/5/',
          excerpt: '所有路径都经过的节点。',
        },
      },
    };
    await page.route('**/api/companion/preview', (r) =>
      r.fulfill({ json: { messages, truncated: false, redactions: 0 } }),
    );
    let reads = 0;
    await page.route('**/api/companion/memory', (r) => {
      reads++;
      expect(r.request().postDataJSON()).toEqual({ source: 'codex' });
      return r.fulfill({
        json: { items: ['我做剧情工具', '不要发送这个项目'], truncated: false, redactions: 0 },
      });
    });
    await page.route('**/api/companion/analyze', (r) => {
      posts.push(r.request().postDataJSON());
      return r.fulfill({
        json:
          posts.length === 1
            ? { project, entry, related, reused: false }
            : {
                project,
                entry: { id: 'empty', insight: null, discussion: [], state: 'open' },
                skipped: 'duplicate',
                reused: false,
              },
      });
    });
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (text: string) => {
            (window as any).copied = text;
          },
        },
      });
    });
    const click = async (name: string) => page.getByRole('button', { name, exact: true }).click();
    await page.getByLabel('对话内容').fill('对话');
    await click('预览对话');
    expect(reads).toBe(0);
    await page.getByText('Agent 记忆', { exact: true }).click();
    await click('读取本机 Codex 记忆');
    await page.getByLabel('选择记忆 1').check();
    expect(await page.getByLabel('选择记忆 2').isChecked()).toBe(false);
    await page.getByLabel('记忆 1 内容').fill('我想亲自写剧情');
    expect(posts).toHaveLength(0);
    await click('开始分析');
    await page.getByRole('heading', { name: entry.insight.title }).waitFor();
    expect(posts[0].memory).toEqual(['我想亲自写剧情']);
    expect(await page.getByText(messages[1]!.text, { exact: true }).isVisible()).toBe(true);
    await click('复制指令');
    await page.getByText('已复制', { exact: true }).waitFor();
    expect(await page.evaluate(() => (window as any).copied)).toBe(entry.insight.instruction);
    await click('拓展');
    await page.getByRole('heading', { name: related.insight.title }).waitFor();
    expect(await page.getByRole('link', { name: /Dominators/ }).getAttribute('href')).toBe(
      related.insight.source.url,
    );
    expect(posts).toHaveLength(1);
    await page.evaluate(() => {
      navigator.clipboard.writeText = async () => {
        throw Error('no clipboard');
      };
    });
    await click('复制指令');
    const fallback = page.getByLabel('指令内容');
    await fallback.waitFor();
    expect(
      await fallback.evaluate((el: HTMLTextAreaElement) =>
        el.value.slice(el.selectionStart, el.selectionEnd),
      ),
    ).toBe(related.insight.instruction);
    await page.getByLabel('伴学追问').pressSequentially('next');
    expect(await page.getByLabel('伴学追问').inputValue()).toBe('next');
    await page.getByText('结合你选的记忆和这段话').click();
    await page.getByText('我想亲自写剧情', { exact: true }).waitFor();
    await click('发现');
    await page.getByRole('heading', { name: entry.insight.title }).waitFor();
    await click('拓展');
    await click('换个方向');
    expect(posts).toHaveLength(1);
    await click('开始拓展');
    await page
      .getByText(/已经分享过/)
      .first()
      .waitFor();
    expect(reads).toBe(1);
    expect(posts[1].memory).toBeUndefined();
    expect(posts[1].expandOnly).toBe(true);
    expect(JSON.stringify(posts[1])).not.toContain('单独的其他事');
    expect(await page.getByLabel('第 1 段内容').inputValue()).toBe(related.insight.quote);
    await click('发现');
    expect(await page.getByLabel('想弄懂的问题').inputValue()).toBe('');
    await click('返回讲解');
    await page.getByRole('heading', { name: related.insight.title }).waitFor();
  },
  prepare,
);
browserTest(
  '仅用记忆拓展也需主动选择，换回发现不会误发记忆',
  fixture,
  async (page: Page) => {
    const click = async (name: string) => page.getByRole('button', { name, exact: true }).click();
    const posts: any[] = [];
    await page.route('**/api/companion/memory', (r) =>
      r.fulfill({ json: { items: ['做过文字游戏'], truncated: false, redactions: 0 } }),
    );
    await page.route('**/api/companion/analyze', (r) => {
      posts.push(r.request().postDataJSON());
      return r.fulfill({
        json: {
          project: { id: 'one', title: 'test', links: [] },
          entry: {
            id: 'story',
            state: 'open',
            discussion: [],
            insight: {
              kind: 'expansion',
              title: '找出走哪条路都要经过的场景',
              role: 'text',
              quote: '',
              memoryIndex: 1,
              method: '支配关系',
              application: '寻找必经场景',
              explanation: '比较剧情路线。',
              example: '三条路线都经过车站。',
              limit: '要有完整的路线。',
              instruction: '请找出必经场景。',
            },
          },
        },
      });
    });
    await click('拓展');
    await click('仅用 Agent 记忆拓展');
    expect(await page.getByRole('button', { name: '开始拓展' }).isDisabled()).toBe(true);
    await click('读取本机 Codex 记忆');
    await page.getByLabel('选择记忆 1').check();
    await click('发现');
    await page.getByLabel('对话内容').waitFor();
    expect(posts).toHaveLength(0);
    await click('拓展');
    await click('仅用 Agent 记忆拓展');
    expect(await page.getByLabel('选择记忆 1').count()).toBe(0);
    await click('读取本机 Codex 记忆');
    await page.getByLabel('选择记忆 1').check();
    await click('开始拓展');
    await page.getByRole('heading', { name: '找出走哪条路都要经过的场景' }).waitFor();
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ expandOnly: true, memory: ['做过文字游戏'], messages: [] });
    expect(posts[0].threadId).toBeUndefined();
    const source = {
      id: 'one',
      title: 'Dominator analysis',
      url: 'https://www.cs.cornell.edu/courses/cs6120/2020fa/lesson/5/',
      excerpt: 'A node must appear on every path from the starting point.',
    };
    const searches: any[] = [],
      checks: any[] = [];
    await page.route('**/api/companion/references', (r) => {
      searches.push(r.request().postDataJSON());
      return r.fulfill({ json: { sources: [source] } });
    });
    await page.route('**/api/companion/projects/one/entries/story/ask', (r) => {
      checks.push(r.request().postDataJSON());
      return r.fulfill({
        json: {
          entry: {
            id: 'story',
            state: 'open',
            insight: {
              kind: 'expansion',
              title: '找出走哪条路都要经过的场景',
              role: 'text',
              quote: '',
              memoryIndex: 1,
              method: '支配关系',
              application: '寻找必经场景',
              explanation: '比较剧情路线。',
              example: '三条路线都经过车站。',
              limit: '要有完整的路线。',
              instruction: '请找出必经场景。',
            },
            discussion: [{ question: '核对', answer: '支持必经场景的概念。', source }],
          },
        },
      });
    });
    await page.getByText('查找方法出处', { exact: true }).click();
    expect(searches.length).toBe(0);
    await page.getByLabel('公开检索词').fill('Dominators');
    await click('查找资料');
    await page.getByLabel(source.title).check();
    expect(searches).toEqual([{ query: 'Dominators' }]);
    expect(checks).toHaveLength(0);
    await click('核对这份资料');
    await page.getByText('支持必经场景的概念。', { exact: true }).waitFor();
    expect(checks[0].referenceId).toBe(source.id);
    expect(checks[0].memory).toBeUndefined();
    expect(await page.getByRole('link', { name: source.title }).getAttribute('href')).toBe(source.url);
    expect(posts).toHaveLength(1);
  },
  prepare,
);

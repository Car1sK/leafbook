import type { Page } from 'playwright-core';
import { expect } from 'vitest';
import { browserTest } from './browser-fixture.js';

const fixture = `
  import { createRoot } from 'react-dom/client';
  import { Companion } from './components/Companion';
  import './styles/themes.css';import './styles/app.css';
  document.documentElement.dataset.theme='folio';
  let app;
  window.remount = () => {
    app?.unmount();
    app=createRoot(document.getElementById('root'));
    app.render(<div className="bookshelf-scroll">
    <section className="create-panel"><Companion connected onSettings={()=>{}} /></section>
  </div>);
  };
  window.remount();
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
    await page.getByRole('button', { name: '项目设置' }).click();
    await page.getByRole('checkbox', { name: '跟随会话' }).check();
    await page.getByRole('button', { name: /预览新增/ }).click();
    expect(await page.getByLabel('选择第 1 段').isChecked()).toBe(false);
    expect(await page.getByLabel('选择第 2 段').isChecked()).toBe(true);
    expect(await page.getByLabel('第 2 段内容').inputValue()).toBe('新消息');
    expect(await page.getByLabel('第 3 段内容').inputValue()).toBe('提醒之后又收到的消息');
    expect(await page.evaluate(() => (window as any).checks)).toBe(2);
    expect(await page.evaluate(() => (window as any).sends)).toBe(0);
    expect(await page.getByRole('checkbox', { name: '跟随会话' }).count()).toBe(0);
    await page.getByRole('button', { name: '项目设置' }).click();
    await page.getByRole('button', { name: '解除关联' }).click();
    expect(await page.getByLabel('关联会话，方便下次接着读').isChecked()).toBe(false);
  },
  async (page: Page) => {
    await prepare(page);
    const threadId = '014c5964-0be8-445e-9181-a49d71801d95';
    const project = { id: 'p', title: '预览实验', links: [{ threadId, lastMessage: 'm0' }] };
    await page.route('**/api/companion/projects/p/links/' + threadId, (r) =>
      r.fulfill({ json: { project: { ...project, links: [] } } }),
    );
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
      const count = await page.evaluate(() => ++(window as any).checks);
      await r.fulfill({
        json: {
          messages: [
            { id: 'm0', role: 'user', text: '旧消息' },
            { id: 'm1', role: 'assistant', text: '新消息' },
            ...(count > 1 ? [{id:'m2', role:'user', text:'提醒之后又收到的消息'}] : []),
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

const threadA = '36c37cdf-0af8-4cc7-8d53-6eccc3b4cdf1';
const threadB = '36c37cdf-0af8-4cc7-8d53-6eccc3b4cdf2';

async function prepareLinkedChats(page: Page, explanationLanguage = 'zh-CN') {
  await prepare(page);
  const project = {
    id: 'p',
    title: '预览',
    explanationLanguage,
    links: [threadA, threadB].map((threadId) => ({ threadId, lastMessage: 'old' })),
  };
  const entry = {
    id: 'note',
    state: 'open',
    discussion: [],
    insight: { kind: 'decision', title: '依据', role: 'user', quote: '旧消息' },
  };
  await page.route('**/api/companion/projects', (r) => r.fulfill({ json: { projects: [project] } }));
  await page.route('**/api/companion/projects/p', (r) => r.fulfill({ json: { project, entries: [entry] } }));
  await page.route('**/api/companion/projects/p/links/*', (r) => {
    const id = r.request().url().split('/').at(-1);
    project.links = project.links.filter((l) => l.threadId !== id);
    return r.fulfill({ json: { project } });
  });
  await page.route('**/api/companion/preview', (r) =>
    r.fulfill({
      json: {
        messages: [
          { id: 'old', role: 'user', text: '旧消息' },
          { id: 'new', role: 'assistant', text: '新消息' },
          { id: 'last', role: 'user', text: '不发送' },
        ],
        truncated: false,
        redactions: 0,
      },
    }),
  );
  await page.route('**/api/companion/memory', (r) =>
    r.fulfill({ json: { items: ['选中的记忆'], redactions: 0, truncated: false } }),
  );
  await page.route('**/api/companion/analyze', (r) => r.fulfill({ json: { project, entry } }));
}

async function sendPreview(page: Page, name: string) {
  const [response] = await Promise.all([
    page.waitForResponse('**/api/companion/analyze'),
    page.getByRole('button', { name, exact: true }).click(),
  ]);
  return response.request().postDataJSON();
}

for (const ui of ['zh-CN', 'en']) {
  const label = (zh: string, en: string) => (ui === 'en' ? en : zh);
  browserTest(
    `解除关联保留预览和记忆，只有重新勾选才能再次关联（${ui}）`,
    `import { setLanguagePreferences } from './lib/language';
     setLanguagePreferences({ uiLanguage: '${ui}' });${fixture}`,
    async (page: Page) => {
      const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
      const settings = label('项目设置', 'Project settings');
      const unlink = label('解除关联', 'Unlink');
      const remember = page.getByLabel(label('关联会话，方便下次接着读', 'Link chat for next time'));
      const analyze = label('开始分析', 'Analyze');
      await click(label('读取新消息', 'Load updates'));
      await page.getByLabel(label('第 2 段内容', 'Message 2 text')).fill('编辑后');
      await page.getByLabel(label('选择第 3 段', 'Select message 3')).uncheck();
      await click(label('选择记忆', 'Choose notes'));
      await page.getByLabel(label('选择记忆 1', 'Select note 1')).check();
      await page.getByText(label('更多选项', 'More options')).click();
      await page.getByLabel(label('讲解方式', 'Detail')).selectOption('direct');
      await page.getByLabel(label('想弄懂的问题', 'What you want to understand')).fill('目标');
      await click(settings);
      await click(unlink);
      expect(await remember.isChecked()).toBe(false);
      expect(await sendPreview(page, analyze)).toEqual({
        projectId: 'p',
        ticket: 'abc',
        explanationLanguage: ui,
        messages: [{ id: 'new', role: 'assistant', text: '编辑后' }],
        memory: ['选中的记忆'],
        depth: 'direct',
        focus: '目标',
      });

      await click(label('导入对话', 'Import chat'));
      if (ui === 'en') {
        await page.getByLabel('Chat text').fill(threadB);
        await click('Load preview');
      } else {
        await click('读取新消息 · ' + threadB.slice(-8));
      }
      await click(settings);
      await click(unlink);
      expect(await remember.isChecked()).toBe(false);
      await remember.check();
      const relink = await sendPreview(page, analyze);
      expect(relink).toMatchObject({ threadId: threadB, through: 'last' });
      expect(relink).not.toHaveProperty('after');
    },
    (page: Page) => prepareLinkedChats(page, ui),
  );
}

browserTest(
  '最近会话中解除其他关联不影响续读，换来源保留新会话手动取消的勾选',
  fixture,
  async (page: Page) => {
    const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
    const remember = page.getByLabel('关联会话，方便下次接着读');
    const threads = [
      { threadId: threadA, title: '会话甲', updatedAt: 1798000000 },
      { threadId: '36c37cdf-0af8-4cc7-8d53-6eccc3b4cdf3', title: '新会话', updatedAt: 1798000000 },
    ];
    await page.route('**/api/companion/recent', (r) => r.fulfill({ json: { threads } }));
    await click('导入对话');
    await click('最近会话');
    await page.getByText('会话甲', { exact: true }).click();
    await click('项目设置');
    await page.getByLabel('已关联的会话').selectOption(threadB);
    await click('解除关联');
    await page.getByText(/已解除关联/).waitFor();
    expect(await sendPreview(page, '开始分析')).toMatchObject({
      threadId: threadA,
      after: 'old',
      through: 'last',
    });

    await click('导入对话');
    await click('最近会话');
    await page.getByText('会话甲', { exact: true }).click();
    await click('项目设置');
    await click('解除关联');
    expect(await remember.isChecked()).toBe(false);
    await click('更换来源');
    await page.getByText('新会话', { exact: true }).click();
    expect(await remember.isChecked()).toBe(true);
    await remember.uncheck();
    await click('更换来源');
    await page.getByText('新会话', { exact: true }).click();
    expect(await remember.isChecked()).toBe(false);
    expect(await sendPreview(page, '开始分析')).not.toHaveProperty('threadId');
  },
  prepareLinkedChats,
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
    await click('选择记忆');
    const filter = page.getByLabel('搜索记忆');
    await filter.fill('剧情');
    expect(await page.getByLabel('选择记忆 2').count()).toBe(0);
    await page.getByLabel('选择记忆 1').check();
    await filter.fill('发送');
    expect(await page.getByLabel('选择记忆 2').isChecked()).toBe(false);
    await filter.fill('');
    expect(await page.getByLabel('选择记忆 1').isChecked()).toBe(true);
    await click('编辑记忆 1');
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
    expect(await page.getByLabel('伴学追问').inputValue()).toBe('next');
    const direct: any[] = [];
    await page.route('**/api/companion/projects/new/entries/more/explore', (r) => {
      direct.push(r.request().postDataJSON());
      return r.fulfill({ json: { project, entry: null, skipped: 'duplicate', reused: false } });
    });
    await click('换个方向');
    await page
      .getByText(/已经分享过/)
      .first()
      .waitFor();
    expect(direct).toEqual([{ ticket: 'abc', explanationLanguage: 'zh-CN' }]);
    expect(posts).toHaveLength(1);
    expect(reads).toBe(1);
    expect(await page.getByLabel('伴学追问').inputValue()).toBe('next');
    await click('导入对话');
    await page.getByLabel('对话内容').fill('新的一条');
    await click('预览对话');
    await click('沿用上次选择');
    expect(await page.getByText('我想亲自写剧情', { exact: true }).count()).toBe(1);
    expect(await page.getByLabel('选择记忆 1').isChecked()).toBe(true);
    expect(reads).toBe(1);
    await click('返回讲解');
    await page.getByRole('heading', { name: related.insight.title }).waitFor();
  },
  prepare,
);
browserTest(
  '仅用记忆拓展直接打开可选记忆，返回后不会误发记忆',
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
    await click('用记忆拓展');
    expect(await page.getByRole('button', { name: '开始拓展' }).isDisabled()).toBe(true);
    await page.getByLabel('选择记忆 1').check();
    await click('返回导入');
    await page.getByLabel('对话内容').waitFor();
    expect(posts).toHaveLength(0);
    await click('用记忆拓展');
    expect(await page.getByLabel('选择记忆 1').isChecked()).toBe(false);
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
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/api/companion/projects/one/entries/story/ask', async (r) => {
      checks.push(r.request().postDataJSON());
      await pending;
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
    await page.locator('.companion-lookup').getByRole('button', {name:'停止核对'}).waitFor();
    expect(await page.locator('.companion-ask').getByRole('button',{name:'停止'}).count()).toBe(0);
    release();
    await page.getByText('支持必经场景的概念。', { exact: true }).waitFor();
    expect(checks[0].referenceId).toBe(source.id);
    expect(checks[0].memory).toBeUndefined();
    expect(await page.getByRole('link', { name: source.title }).getAttribute('href')).toBe(source.url);
    expect(posts).toHaveLength(1);
  },
  prepare,
);

browserTest(
  '最近会话仅按需取标题，粘贴编号与选会话都直达本地预览，文件不再要求二次预览',
  fixture,
  async (page: Page) => {
    const threadId = '014c5964-0be8-445e-9181-a49d71801d95';
    const previews: any[] = [],
      lists: any[] = [],
      posts: any[] = [];
    const click = async (name: string) => page.getByRole('button', { name, exact: true }).click();
    await page.route('**/api/companion/recent', (r) => {
      lists.push(r.request().postDataJSON());
      return r.fulfill({ json: { threads: [{ threadId, title: '片段编排', updatedAt: 1798000000 }] } });
    });
    await page.route('**/api/companion/preview', (r) => {
      const params = r.request().postDataJSON();
      previews.push(params);
      return r.fulfill({
        json: {
          messages: [{ id: '1', role: 'user', text: params.source === 'codex' ? '剪辑素材' : params.text }],
          truncated: false,
          redactions: 0,
        },
      });
    });
    await page.route('**/api/companion/analyze', (r) => {
      posts.push(r.request().postDataJSON());
      return r.abort();
    });
    await page.getByLabel('对话内容').waitFor();
    expect(lists).toHaveLength(0);
    await click('最近会话');
    await page.getByText('片段编排', { exact: true }).click();
    expect(await page.getByLabel('第 1 段内容').inputValue()).toBe('剪辑素材');
    expect(lists).toEqual([{}]);
    expect(previews).toEqual([{ source: 'codex', threadId }]);
    await click('返回导入');
    await page.getByLabel('对话内容').fill(threadId);
    await click('读取并预览');
    await page.getByLabel('第 1 段内容').waitFor();
    expect(previews[1]).toEqual({ source: 'codex', threadId });
    await click('返回导入');
    await page
      .locator('input[type=file]')
      .setInputFiles({ name: 'chat.md', mimeType: 'text/markdown', buffer: Buffer.from('请区分分镜与对白') });
    expect(await page.getByLabel('第 1 段内容').inputValue()).toBe('请区分分镜与对白');
    expect(previews[2]).toEqual({ source: 'text', text: '请区分分镜与对白' });
    expect(posts).toHaveLength(0);
  },
  prepare,
);
browserTest(
  '接上已关联会话只要一次点击；切换不误跳到旧条目，不丢追问，重新进入记住项目和位置',
  fixture,
  async (page: Page) => {
    const click = async (name: string) => page.getByRole('button', { name, exact: true }).click();
    const select = page.getByLabel('伴学项目');
    const ask = page.getByLabel('伴学追问');
    await select.selectOption('B');
    await page.getByRole('heading', { name: '这次的发现' }).waitFor();
    await click('读取新消息');
    expect(await page.getByLabel('选择第 1 段').isChecked()).toBe(false);
    expect(await page.getByLabel('选择第 2 段').isChecked()).toBe(true);
    await click('返回讲解');
    await ask.fill('发现的问题');
    await click('拓展');
    await page.getByRole('heading', { name: '同一轮的拓展' }).waitFor();
    await ask.fill('待发送的追问');
    await click('发现');
    expect(await ask.inputValue()).toBe('发现的问题');
    await click('拓展');
    expect(await ask.inputValue()).toBe('待发送的追问');
    await click('换个方向');
    await page.getByRole('heading', { name: '另一个方向' }).waitFor();
    await click('发现');
    await page.getByRole('heading', { name: '这次的发现' }).waitFor();
    await click('拓展');
    await page.getByRole('heading', { name: '另一个方向' }).waitFor();
    await click('上一条');
    await page.getByRole('heading', { name: '同一轮的拓展' }).waitFor();
    expect(await ask.inputValue()).toBe('待发送的追问');
    await click('下一条');
    await page.getByRole('heading', { name: '另一个方向' }).waitFor();
    await select.selectOption('A');
    await page.getByRole('heading', { name: '甲的记录' }).waitFor();
    await select.selectOption('B');
    await page.getByRole('heading', { name: '另一个方向' }).waitFor();
    expect(await ask.inputValue()).toBe('');
    const local = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
    expect(local).not.toMatch(/发现的问题|待发送的追问|另一个方向|甲的记录/);
    await page.evaluate(() => (window as any).remount());
    await page.getByRole('heading', { name: '另一个方向' }).waitFor();
    expect(await select.inputValue()).toBe('B');
  },
  async (page: Page) => {
    await prepare(page);
    const threadId = '014c5964-0be8-445e-9181-a49d71801d95';
    const A = { id: 'A', title: '项目甲', links: [] };
    const B = { id: 'B', title: '项目乙', links: [{ threadId, lastMessage: 'v1' }] };
    function record(id: string, title: string, kind: string, pair?: string, basedOn?: string) {
      return {
        id,
        pair,
        state: 'open',
        discussion: [],
        insight: {
          title,
          kind,
          role: 'user',
          method: '对齐',
          application: '找到相同画面',
          quote: '片段',
          explanation: '镜头。',
          example: '匹配。',
          limit: '要有时间轴。',
          instruction: '输出索引。',
          basedOn,
        },
      };
    }
    const entries = [
      record('d', '这次的发现', 'discovery', 'e'),
      record('e', '同一轮的拓展', 'expansion', 'd'),
    ];
    await page.route('**/api/companion/projects', (r) => r.fulfill({ json: { projects: [A, B] } }));
    await page.route('**/api/companion/projects/A', (r) =>
      r.fulfill({ json: { project: A, entries: [record('a', '甲的记录', 'discovery')] } }),
    );
    await page.route('**/api/companion/projects/B', (r) => r.fulfill({ json: { project: B, entries } }));
    await page.route('**/api/companion/preview', (r) => {
      expect(r.request().postDataJSON()).toEqual({ source: 'codex', threadId, projectId: 'B', after: 'v1' });
      return r.fulfill({
        json: {
          messages: [
            { id: 'v1', role: 'assistant', text: '旧的' },
            { id: 'v2', role: 'user', text: '新的' },
          ],
          truncated: false,
          redactions: 0,
        },
      });
    });
    await page.route('**/api/companion/projects/B/entries/e/explore', (r) => {
      const entry = record('x', '另一个方向', 'expansion', undefined, 'd');
      entries.push(entry);
      return r.fulfill({ json: { entry, project: B, reused: false } });
    });
  },
);

browserTest(
  '续读时改选会话，以真正提交的会话为准；单独粘贴不会改掉已选会话',
  fixture,
  async (page: Page) => {
    const first = '36c37cdf-0af8-4cc7-8d53-6eccc3b4cdf1';
    const second = '36c37cdf-0af8-4cc7-8d53-6eccc3b4cdf2';
    const chatA = { threadId: first, lastMessage: 'a0' },
      chatB = { threadId: second, lastMessage: 'b0' };
    const project = { id: 'linked', title: '关联测试', links: [chatB, chatA] };
    const seen: any[] = [];
    const click = async (name: string) => page.getByRole('button', { name, exact: true }).click();
    await page.route('**/api/companion/preview', (r) => {
      const q = r.request().postDataJSON();
      seen.push(q);
      return r.fulfill({
        json: {
          messages: [{ id: q.threadId === second ? 'b0' : 'a1', role: 'user', text: '待分析' }],
          redactions: 0,
          truncated: false,
        },
      });
    });
    let round = 0;
    await page.route('**/api/companion/analyze', (r) => {
      round++;
      expect(r.request().postDataJSON().threadId).toBe(round === 1 ? second : undefined);
      return r.fulfill({
        json: {
          project,
          entry: {
            id: 'result' + round,
            state: 'open',
            discussion: [],
            insight: {
              kind: 'decision',
              title: '结果' + round,
              role: 'user',
              quote: '待分析',
              criterion: '可用',
              verify: '检验',
              explanation: '结果',
            },
          },
        },
      });
    });
    await click('读取新消息');
    await click('更换来源');
    await page.getByLabel('对话内容').fill(second);
    await click('读取并预览');
    await click('开始分析');
    await page.getByRole('heading', { name: '结果1' }).waitFor();
    await click('读取新消息');
    await page.getByText(/没有新的完整回复/).waitFor();
    expect(seen.at(-1)).toMatchObject({ threadId: second, after: 'b0' });
    await click('项目设置');
    await page.getByLabel('已关联的会话').selectOption(first);
    await click('导入对话');
    await page.getByLabel('对话内容').fill('补充一个问题');
    await click('预览对话');
    await click('开始分析');
    await page.getByRole('heading', { name: '结果2' }).waitFor();
    await click('读取新消息');
    await page.getByLabel('第 1 段内容').waitFor();
    expect(seen.at(-1)).toMatchObject({ threadId: first, after: 'a0' });
  },
  async (page: Page) => {
    await prepare(page);
    const project = {
      id: 'linked',
      title: '关联测试',
      links: [{ threadId: '36c37cdf-0af8-4cc7-8d53-6eccc3b4cdf1', lastMessage: 'a0' }],
    };
    await page.route('**/api/companion/projects', (r) => r.fulfill({ json: { projects: [project] } }));
    await page.route('**/api/companion/projects/linked', (r) =>
      r.fulfill({
        json: {
          project,
          entries: [
            {
              id: 'old',
              state: 'open',
              discussion: [],
              insight: { kind: 'knowledge', title: '之前的结果', role: 'user', quote: '之前的信息' },
            },
          ],
        },
      }),
    );
  },
);
browserTest(
  '清空编辑中的记忆不占用名额，换来源保留已选项但不重发未选项',
  fixture,
  async (page: Page) => {
    const click = async (name: string) => page.getByRole('button', { name, exact: true }).click();
    await page.route('**/api/companion/memory', (r) =>
      r.fulfill({
        json: {
          items: r.request().postDataJSON().source === 'text' ? ['粘贴的内容'] : ['第一条内容', '第二条内容'],
          redactions: 0,
          truncated: false,
        },
      }),
    );
    await click('用记忆拓展');
    await page.getByLabel('选择记忆 1').check();
    await click('编辑记忆 1');
    await page.getByLabel('记忆 1 内容').fill('   ');
    await page.getByLabel('搜索记忆').focus();
    expect(await page.getByText(/已选 1/).count()).toBe(0);
    expect(await page.getByRole('button', { name: '开始拓展' }).isDisabled()).toBe(true);
    await page.getByLabel('选择记忆 2').check();
    await click('粘贴记忆');
    await page.getByLabel('粘贴记忆', { exact: true }).fill('粘贴的内容');
    await click('预览粘贴的记忆');
    await page.getByText('粘贴的内容', { exact: true }).waitFor();
    expect(await page.getByLabel('选择记忆 1').isChecked()).toBe(true);
    expect(await page.getByLabel('选择记忆 2').isChecked()).toBe(false);
    expect(await page.getByText('第二条内容', { exact: true }).count()).toBe(1);
  },
  prepare,
);

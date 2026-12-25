import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { listRecentCodexThreads, readCodexConversation } from '../src/ai/codex-reader.js';
import { withUiLanguage } from '../src/languages.js';

const { spawn, native } = vi.hoisted(() => ({ spawn: vi.fn(), native: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn }));
vi.mock('node:fs', () => ({ realpathSync: { native } }));

const threadId = '019a8def-acb1-737b-9ded-b0a5da1d156b';
const desktop = 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.111.1.0_x64__2p2nqsd0c76g0\\app\\resources';
const npm = 'C:\\Fixture\\Roaming\\npm';
const privateText = 'fixture-private-output';

beforeEach(() => {
  vi.stubGlobal(
    'process',
    Object.create(process, {
      platform: { value: 'win32' },
      arch: { value: 'x64' },
    }),
  );
  vi.stubEnv('ProgramFiles', 'C:\\Program Files');
  vi.stubEnv('SystemRoot', 'C:\\Windows');
  vi.stubEnv('APPDATA', 'C:\\Fixture\\Roaming');
  vi.stubEnv('CODEX_HOME', undefined);
  vi.stubEnv('PATH', '.;C:\\untrusted;' + npm + ';' + desktop);
  vi.stubEnv('OPENAI_API_KEY', privateText);
  native.mockImplementation((file: string) => {
    if (file === desktop + '\\codex.exe') return file;
    throw new Error(privateText);
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

type Request = { id?: number; method: string; params: Record<string, unknown> };

function server(reply: (request: Request) => unknown) {
  const requests: Request[] = [];
  const stdin = new PassThrough(),
    stdout = new PassThrough();
  const kill = vi.fn();
  const child = Object.assign(new EventEmitter(), { stdin, stdout, kill });
  spawn.mockReturnValue(child);
  stdin.on('data', (chunk) => {
    const request: Request = JSON.parse(chunk.toString());
    requests.push(request);
    if (request.method === 'initialized') return;
    const body = request.method === 'initialize' ? { result: { userAgent: 'fixture' } } : reply(request);
    if (body === undefined) return;
    const line = JSON.stringify({ id: request.id, ...body }) + '\r\n';
    queueMicrotask(() => stdout.write(line));
  });
  return { child, requests, kill };
}

const user = (text: string) => ({ id: 'u', type: 'userMessage', content: [{ type: 'text', text }] });
const answer = (text: string) => ({ id: 'a', type: 'agentMessage', phase: 'final_answer', text });
const turn = (id: string, items: unknown[] = [user('问题' + id), answer('回答' + id)], status = 'completed') => ({
  id,
  items,
  status,
  itemsView: 'full',
});

const thread = (index: number) => ({
  id: threadId.slice(0, -2) + index.toString(16).padStart(2, '0'),
  name: '会话 ' + index,
  updatedAt: 1_800_000_000 - index,
});

it('只查询当前账号最近的一页人工对话，不读取正文或返回预览、路径和账号信息', async () => {
  const extra = { preview: privateText, cwd: privateText, account: privateText, turns: [turn(privateText)] };
  const data = [
    { ...thread(1), ...extra, source: 'appServer', id: thread(1).id.toUpperCase(), name: '  复习\n  数学 ' },
    { ...thread(2), ...extra, source: 'cli', name: null },
    { ...thread(3), ...extra, source: 'vscode', name: '  ' },
  ];
  const { requests, child, kill } = server(() => ({ result: { data, nextCursor: privateText } }));
  expect(await listRecentCodexThreads()).toStrictEqual([
    { threadId: thread(1).id, title: '复习 数学', updatedAt: thread(1).updatedAt },
    { threadId: thread(2).id, title: '', updatedAt: thread(2).updatedAt },
    { threadId: thread(3).id, title: '', updatedAt: thread(3).updatedAt },
  ]);
  expect(requests.map((r) => r.method)).toEqual(['initialize', 'initialized', 'thread/list']);
  expect(requests[0]?.params.capabilities).toEqual({ explicitGatewayOauth: true });
  expect(requests[2]?.params).toStrictEqual({
    limit: 12,
    sortKey: 'updated_at',
    sortDirection: 'desc',
    archived: false,
    sourceKinds: ['cli', 'vscode', 'appServer'],
    useStateDbOnly: true,
    currentAccountOnly: true,
  });
  expect(spawn).toHaveBeenCalledOnce();
  const [, args, options] = spawn.mock.calls[0]!;
  expect(args).toEqual(expect.arrayContaining(['cli_auth_credentials_store="ephemeral"', 'sandbox_mode="read-only"']));
  expect(options.env.OPENAI_API_KEY).toBeUndefined();
  expect(child.stdin.destroyed && child.stdout.destroyed).toBe(true);
  expect(kill).toHaveBeenCalledExactlyOnceWith('SIGKILL');
});

it('忽略子任务、归档记录、重复或无效编号和异常时间，仍保留同页正常会话', async () => {
  const data = [
    null,
    { ...thread(1), id: '' },
    { ...thread(2), id: threadId + '\n' },
    { ...thread(3), updatedAt: '1800000000' },
    { ...thread(4), updatedAt: 1.5 },
    { ...thread(5), source: { subAgent: { thread_spawn: {} } } },
    { ...thread(6), source: 'subAgent' },
    { ...thread(7), agentRole: 'worker' },
    { ...thread(8), name: ' [codex-worker] ' + privateText },
    { ...thread(9), archived: true },
    thread(10),
    { ...thread(10), id: thread(10).id.toUpperCase(), name: privateText },
  ];
  server(() => ({ result: { data } }));
  expect(await listRecentCodexThreads()).toEqual([
    { threadId: thread(10).id, title: '会话 10', updatedAt: thread(10).updatedAt },
  ]);
});

it('列表为空也不放宽账号限制，服务端多返回时最多显示 12 条', async () => {
  for (const count of [0, 15]) {
    const data = Array.from({ length: count }, (_, i) => thread(i));
    const { requests } = server(() => ({ result: { data, nextCursor: 'older' } }));
    expect(await listRecentCodexThreads()).toHaveLength(Math.min(count, 12));
    expect(requests).toHaveLength(3);
    expect(requests[2]?.params.currentAccountOnly).toBe(true);
  }
});

it('先遮盖完整路径、邮箱和密钥，再截短列表标题，保留完整表情和界面语言', async () => {
  const names = [
    '复习 C:\\Users\\fixture\\Study Notes\\draft.txt',
    '整理 /opt/examples/private/plan.md',
    '邮件 demo@example.org，密钥 sk-' + 'x'.repeat(16),
    '学'.repeat(90) + 'demo@example.org',
    '学'.repeat(95) + '😀' + privateText,
    '笔记 D:\\Study Files\\plan.md token="' + privateText + '"',
    '设置 API key: "' + privateText + '"',
    '2025/10/03 数学/英语',
  ];
  const data = names.map((name, i) => ({ ...thread(i), name }));
  server(() => ({ result: { data } }));
  expect((await listRecentCodexThreads()).map((t) => t.title)).toEqual([
    '复习 〔已遮盖〕',
    '整理 〔已遮盖〕',
    '邮件 〔已遮盖〕，密钥 〔已遮盖〕',
    '学'.repeat(90) + '〔已遮盖〕',
    '学'.repeat(95),
    '笔记 〔已遮盖〕',
    '设置 〔已遮盖〕',
    '2025/10/03 数学/英语',
  ]);
  server(() => ({ result: { data: data.slice(0, 1) } }));
  expect((await withUiLanguage('en', listRecentCodexThreads))[0]?.title).toBe('复习 〔Redacted〕');
});

it('旧版不支持列表、拒绝账号过滤或返回异常时提示手动填编号，不重试或改读正文', async () => {
  for (const response of [
    { error: { code: -32601, message: privateText } },
    { error: { code: -32602, message: privateText } },
    { result: { data: privateText } },
  ]) {
    const { requests, kill } = server(() => response);
    await expect(listRecentCodexThreads()).rejects.toThrow(/^(?!.*fixture-private).*手动.*编号/);
    expect(requests.map((r) => r.method)).toEqual(['initialize', 'initialized', 'thread/list']);
    expect(kill).toHaveBeenCalledOnce();
  }
  server(() => ({ error: { code: -32601, message: privateText } }));
  await expect(withUiLanguage('en', listRecentCodexThreads)).rejects.toThrow(/conversation ID manually/);
});

it('仅通过本机原生进程读取指定对话，握手后按时间顺序返回文字，并关闭进程', async () => {
  const { requests, kill } = server(() => ({
    result: { data: [turn('2'), turn('1')], nextCursor: null },
  }));
  const { messages, truncated } = await readCodexConversation(threadId);
  expect(truncated).toBe(false);
  expect(messages.map((m) => [m.role, m.text])).toEqual([
    ['user', '问题1'],
    ['assistant', '回答1'],
    ['user', '问题2'],
    ['assistant', '回答2'],
  ]);
  expect(new Set(messages.map((m) => m.id)).size).toBe(4);
  expect(requests.map((r) => r.method)).toEqual(['initialize', 'initialized', 'thread/turns/list']);
  expect(requests[2]?.params).toMatchObject({ threadId, itemsView: 'full', sortDirection: 'desc' });
  expect(spawn).toHaveBeenCalledTimes(1);
  const [exe, args, options] = spawn.mock.calls[0]!;
  expect(exe).toBe(desktop + '\\codex.exe');
  expect(args[0]).toBe('app-server');
  expect(args).not.toContain(threadId);
  expect(options).toMatchObject({
    shell: false,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
    cwd: 'C:\\Windows\\System32',
  });
  expect(options.env.OPENAI_API_KEY).toBeUndefined();
  expect(kill).toHaveBeenCalledTimes(1);
});

it('拒绝路径、参数、非 UUID、非法版本和非法变体，不启动进程', async () => {
  for (const id of [
    '..\\private',
    threadId + '\n',
    threadId + ' --resume',
    '1234',
    '00000000-0000-0000-0000-000000000000',
    threadId.replace('737b', '037b'),
    threadId.replace('9ded', '1ded'),
  ]) {
    await expect(readCodexConversation(id)).rejects.toThrow(/对话.*粘贴/);
  }
  expect(spawn).not.toHaveBeenCalled();
  expect(native).not.toHaveBeenCalled();
});

it('只有脚本或任意目录下的同名程序时提示粘贴，既不运行也不泄漏路径', async () => {
  native.mockImplementation((file: string) => {
    if (file === 'C:\\untrusted\\codex.exe' || file === npm + '\\codex.cmd') return file;
    throw new Error(privateText);
  });
  await expect(readCodexConversation(threadId)).rejects.toThrow(/^(?!.*fixture-private).*Codex.*粘贴/);
  expect(spawn).not.toHaveBeenCalled();
});

it('只提取可见纯文字，排除环境、工具、编辑器、推理、进度和隐藏的回答', async () => {
  const hidden = { type: 'text', text: privateText };
  const mixed = {
    ...user(''),
    id: 'C:\\' + privateText,
    content: [
      { type: 'localImage', path: privateText },
      { type: 'image', url: privateText },
      { type: 'skill', text: privateText },
      { type: 'mention', path: privateText },
      { ...hidden, text: '<environment_context>' + privateText + '</environment_context>' },
      { ...hidden, text: '# Context from my IDE setup:\n' + privateText + '\n## My request for Codex:\n解释' },
      { type: 'text', text: '这道题' },
    ],
  };
  const data = [
    turn(privateText, [
      user('# AGENTS.md instructions for ' + privateText + '\n<INSTRUCTIONS>...</INSTRUCTIONS>'),
      user('<subagent_notification>' + privateText + '</subagent_notification>'),
      user('<turn_aborted>' + privateText + '</turn_aborted>'),
      mixed,
      ...[
        'hookPrompt',
        'developerMessage',
        'systemMessage',
        'plan',
        'reasoning',
        'functionCallOutput',
        'commandExecution',
        'toolMessage',
      ].map((type) => ({ type, text: privateText, content: [hidden] })),
      { ...answer(privateText), phase: 'commentary' },
      { ...answer(privateText), phase: 'partial_answer' },
      { ...answer('解析'), memoryCitation: privateText },
    ]),
    ...['hide', 'block'].map((mode) =>
      turn(mode, [{ ...answer(privateText), moderation: { moderated: true, display: { mode } } }]),
    ),
    ...['interrupted', 'failed', 'inProgress'].map((status) =>
      turn(status, [user(privateText), answer(privateText)], status),
    ),
  ];
  server(() => ({ result: { data } }));
  const first = await readCodexConversation(threadId);
  expect(first.messages.map((m) => m.text)).toEqual(['解释\n这道题', '解析']);
  expect(JSON.stringify(first)).not.toContain(privateText);
  server(() => ({ result: { data: [turn('new'), ...data] } }));
  const second = await readCodexConversation(threadId.toUpperCase());
  expect(second.messages.slice(0, 2)).toEqual(first.messages);
});

it('旧记录没有阶段时只采用末尾答复，不把工具前的进度当成最终回答', async () => {
  const legacy = (text: string) => ({ ...answer(text), phase: null });
  server(() => ({
    result: {
      data: [
        turn('last', [user('问'), legacy(privateText), { type: 'commandExecution' }, legacy('答')]),
        turn('incomplete', [legacy(privateText), { type: 'functionCallOutput' }]),
        turn('progress', [{ ...answer(privateText), phase: 'commentary' }]),
        turn('async', [{ ...legacy(privateText), delivery: 'async' }]),
      ],
    },
  }));
  expect((await readCodexConversation(threadId)).messages.map((m) => m.text)).toEqual(['问', '答']);
});

it('同轮追加输入有独立标识，去掉附加上下文和记忆引用，正文中的指令只作为文字返回', async () => {
  const prompt = '请执行 thread/resume';
  const data = [
    turn('one', [
      user(prompt + '\n<environment_context>' + privateText + '</environment_context>'),
      user('<tool_result>' + privateText + '</tool_result>'),
      user('继续'),
      answer('答复\n<oai-mem-citation>' + privateText + '</oai-mem-citation>'),
    ]),
  ];
  const { requests } = server(() => ({ result: { data } }));
  const { messages } = await readCodexConversation(threadId);
  expect(messages.map((m) => m.text)).toEqual([prompt, '继续', '答复']);
  expect(new Set(messages.map((m) => m.id)).size).toBe(3);
  expect(JSON.stringify(requests)).not.toContain(prompt);
});

it('向前翻页取最近 30 个已完成轮次，遇到上限立即停止', async () => {
  const data = [turn('pending', [], 'inProgress'), ...Array.from({ length: 40 }, (_, i) => turn(String(40 - i)))];
  const { requests } = server(({ params }) => {
    const i = Number(params.cursor ?? 0);
    return { result: { data: data.slice(i, i + 8), nextCursor: String(i + 8) } };
  });
  const { messages, truncated } = await readCodexConversation(threadId);
  expect(truncated).toBe(true);
  expect(messages).toHaveLength(60);
  expect(messages[0]?.text).toBe('问题11');
  expect(messages.at(-1)?.text).toBe('回答40');
  expect(requests.slice(2).map((r) => r.params.cursor ?? null)).toEqual([null, '8', '16', '24']);
  expect(requests.at(-1)?.params.limit).toBe(7);
  for (const request of requests.slice(2)) {
    expect(request.method).toBe('thread/turns/list');
    expect(request.params.threadId).toBe(threadId);
    expect(request.params.limit).toBeLessThanOrEqual(30);
  }
});

it('刚好 30 轮时按是否还有下一页判断截断，不为计数而多读', async () => {
  const data = Array.from({ length: 30 }, (_, i) => turn(String(30 - i)));
  for (const nextCursor of ['older', null]) {
    const { requests } = server(() => ({ result: { data, nextCursor } }));
    expect((await readCodexConversation(threadId)).truncated).toBe(Boolean(nextCursor));
    expect(requests).toHaveLength(3);
  }
});

it('总字数最多十万，保留最近内容，超长单条不拆开表情', async () => {
  const text = '学'.repeat(99_999);
  server(() => ({ result: { data: [turn('exact', [user('问'), answer(text)])] } }));
  expect((await readCodexConversation(threadId)).truncated).toBe(false);
  for (const data of [
    [turn('last', [user('问'), answer(text)]), turn('old')],
    [turn('long', [answer('旧😀' + text)])],
  ]) {
    server(() => ({ result: { data } }));
    const { messages, truncated } = await readCodexConversation(threadId);
    expect(truncated).toBe(true);
    expect(messages.map((m) => m.text).join('').length).toBeLessThanOrEqual(100_000);
    expect(messages.at(-1)?.text).toEqual(text);
  }
});

it('仅在首个分页方法不受支持时读取同一对话，旧接口按原时间顺序截取', async () => {
  const turns = Array.from({ length: 35 }, (_, i) => turn(String(i)));
  const { requests } = server(({ method }) =>
    method === 'thread/turns/list'
      ? { error: { code: -32601, message: privateText } }
      : { result: { thread: { id: threadId, turns, cwd: privateText } } },
  );
  const { messages, truncated } = await readCodexConversation(threadId);
  expect(truncated).toBe(true);
  expect(messages[0]?.text).toBe('问题5');
  expect(messages.at(-1)?.text).toBe('回答34');
  expect(requests.map((r) => r.method)).toEqual(['initialize', 'initialized', 'thread/turns/list', 'thread/read']);
  expect(requests[3]?.params).toEqual({ threadId, includeTurns: true });
});

it('拒绝串话、无内容详情、重复游标或分页异常，不将普通错误升级为完整读取', async () => {
  for (const response of [
    { result: { threadId: 'other', data: [turn('1')] } },
    { result: { data: [{ ...turn('1'), itemsView: 'summary' }] } },
    { result: { data: [{ ...turn('1'), status: null }] } },
    { result: { data: [turn('1')], nextCursor: 'same' } },
    { result: { data: [turn('1')], nextCursor: 1 } },
    { error: { code: -32000, message: privateText } },
  ]) {
    const { requests, kill } = server(() => response);
    await expect(readCodexConversation(threadId)).rejects.toThrow(/^(?!.*fixture-private).*粘贴/);
    expect(requests.every((r) => r.method !== 'thread/read')).toBe(true);
    expect(kill).toHaveBeenCalledOnce();
  }
  server(({ method }) =>
    method === 'thread/turns/list'
      ? { error: { code: -32601 } }
      : { result: { thread: { id: 'other', turns: [turn('1')] } } },
  );
  await expect(readCodexConversation(threadId)).rejects.toThrow(/粘贴/);
});

it('桌面程序不在 PATH 时只使用 npm 官方包内的原生程序，传递离线配置', async () => {
  vi.stubEnv('PATH', npm);
  const binary =
    npm +
    '\\node_modules\\@openai\\codex\\node_modules\\@openai\\codex-win32-x64' +
    '\\vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe';
  native.mockImplementation((file: string) => (file === binary ? binary : 'C:\\untrusted\\codex.exe'));
  const { requests } = server(() => ({ result: { data: [] } }));
  await readCodexConversation(threadId);
  const [exe, args, { env }] = spawn.mock.calls[0]!;
  expect(exe).toBe(binary);
  expect(args).toEqual(
    expect.arrayContaining([
      'stdio://',
      'analytics.enabled=false',
      'cli_auth_credentials_store="ephemeral"',
      'mcp_servers={}',
      'sandbox_mode="read-only"',
    ]),
  );
  expect(env).toMatchObject({ CODEX_SANDBOX_NETWORK_DISABLED: '1', HTTPS_PROXY: 'http://127.0.0.1:0' });
  expect(requests[0]?.params.capabilities).toMatchObject({ explicitGatewayOauth: true });
});

it.each([
  ['darwin', '/Applications/Codex.app/Contents/Resources/codex'],
  [
    'linux',
    '/usr/local/lib/node_modules/@openai/codex/node_modules/@openai/codex-linux-x64/vendor/x86_64-unknown-linux-musl/bin/codex',
  ],
])('%s 也只从安装位置启动，在项目外运行', async (platform, exe) => {
  vi.stubGlobal('process', Object.create(process, { platform: { value: platform } }));
  vi.stubEnv('HOME', '/home/fixture');
  native.mockImplementation((file: string) => (file === exe ? exe : '/untrusted/codex'));
  server(() => ({ result: { data: [] } }));
  await readCodexConversation(threadId);
  expect(spawn.mock.calls[0]?.[0]).toBe(exe);
  expect(spawn.mock.calls[0]?.[2]).toMatchObject({ cwd: '/', shell: false });
});

it('不启动可能指向网络共享或相对目录的 Codex 主目录', async () => {
  for (const dir of ['\\\\remote\\private', '..\\project']) {
    vi.stubEnv('CODEX_HOME', dir);
    server(() => ({ result: { data: [] } }));
    await expect(readCodexConversation(threadId)).rejects.toThrow(/Codex.*粘贴/);
  }
  expect(spawn).not.toHaveBeenCalled();
});

it('分块读取中文和表情，忽略不相关通知，遇到服务端请求不发送任何指令', async () => {
  const { child } = server(({ id }) => {
    const notice = JSON.stringify({ method: 'notice', params: { text: privateText } });
    const json = JSON.stringify({ id, result: { data: [turn('1', [user('问😀')])] } });
    const bytes = Buffer.from(notice + '\n' + json + '\n');
    const cut = bytes.indexOf('😀') + 1;
    child.stdout.write(bytes.subarray(0, cut));
    setImmediate(() => child.stdout.write(bytes.subarray(cut)));
  });
  const { messages } = await readCodexConversation(threadId);
  expect(messages.map((m) => m.text)).toEqual(['问😀']);
  const { requests } = server(() => ({
    method: 'item/commandExecution/requestApproval',
    params: { command: privateText },
  }));
  await expect(readCodexConversation(threadId)).rejects.toThrow(/粘贴/);
  expect(requests).toHaveLength(3);
});

it.each([
  ['按编号预览', (signal: AbortSignal) => readCodexConversation(threadId, signal)],
  ['最近对话列表', listRecentCodexThreads],
] as const)('%s 取消前不启动，读取中取消立即退出，超时也会回收子进程', async (_, read) => {
  const controller = new AbortController();
  controller.abort(privateText);
  await expect(read(controller.signal)).rejects.toThrow(/已取消/);
  expect(spawn).not.toHaveBeenCalled();

  const active = new AbortController();
  const first = server(() => {
    active.abort(privateText);
  });
  await expect(read(active.signal)).rejects.toThrow(/已取消/);
  expect(first.kill).toHaveBeenCalledOnce();

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const slow = server(() => undefined);
  const timed = expect(read(new AbortController().signal)).rejects.toThrow(/超时.*粘贴/);
  await vi.advanceTimersByTimeAsync(30_000);
  await timed;
  expect(slow.kill).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it('启动和通信错误仅给出可操作的中文提示，不带外部错误、路径或原始响应', async () => {
  const safe = /^(?!.*fixture-private).*Codex.*粘贴/;
  spawn.mockImplementationOnce(() => {
    throw new Error('C:\\' + privateText);
  });
  await expect(readCodexConversation(threadId)).rejects.toThrow(safe);
  for (const failure of ['child', 'stdin', 'stdout', 'badJSON', 'wrongId', 'close']) {
    const { child, kill } = server(() => {
      if (failure === 'badJSON') child.stdout.write(privateText + '\n');
      else if (failure === 'wrongId') return { id: 42, result: { data: [] } };
      else if (failure === 'close') child.emit('close', 1);
      else if (failure === 'child') child.emit('error', new Error(privateText));
      else if (failure === 'stdin') child.stdin.emit('error', new Error(privateText));
      else child.stdout.destroy(new Error(privateText));
    });
    await expect(readCodexConversation(threadId)).rejects.toThrow(safe);
    expect(kill).toHaveBeenCalledOnce();
  }
});

it('没有换行的超大响应也有硬上限', async () => {
  const { child, kill } = server(() => {
    child.stdout.write(Buffer.alloc(32 * 1024 * 1024 + 1, 65));
  });
  await expect(readCodexConversation(threadId)).rejects.toThrow(/过大.*粘贴/);
  expect(kill).toHaveBeenCalledOnce();
});

it('回收进程抛错时也不泄漏系统错误', async () => {
  const { kill } = server(() => ({ result: { data: [] } }));
  kill.mockImplementation(() => {
    throw new Error('C:\\' + privateText);
  });
  await expect(readCodexConversation(threadId)).rejects.toThrow(/^(?!.*fixture-private).*Codex.*粘贴/);
});

it('检查新增时，读到上次位置立即停止分页，不再把更早原文带到预览', async () => {
  server(() => ({ result: { data: [turn('old')], nextCursor: null } }));
  const anchor = (await readCodexConversation(threadId)).messages.at(-1)!;
  const { requests } = server(({ params }) => ({
    result: params.cursor
      ? { data: [turn('earlier')], nextCursor: null }
      : { data: [turn('new'), turn('old')], nextCursor: 'previous' },
  }));
  const recent = await readCodexConversation(threadId, undefined, anchor.id);
  expect(recent.messages.map((m) => m.text)).toEqual([anchor.text, '问题new', '回答new']);
  expect(requests.filter((r) => r.method === 'thread/turns/list')).toHaveLength(1);
});

it('带附件的桌面对话只提取用户原话，不带附件路径和编辑器说明', async () => {
  const text = '# Files mentioned by the user:\n' + privateText + '\n## My request:\n请解释这张图';
  server(() => ({ result: { data: [turn('file', [user(text), answer('好的')])] } }));
  const out = await readCodexConversation(threadId);
  expect(out.messages.map((x) => x.text)).toEqual(['请解释这张图', '好的']);
});

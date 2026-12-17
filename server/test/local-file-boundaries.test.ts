import { once } from 'node:events';
import { link, lstat, mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { checkLocalFileChanged, previewLocalPath, readLocalFileForSource } from '../src/ai/local-files.js';
import { createApp, type CreateAppOptions } from '../src/app.js';
import { BookStore } from '../src/storage/book-store.js';
import { SettingsStore } from '../src/storage/settings-store.js';

vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, lstat: vi.fn(fs.lstat) };
});

let root: string;
const marker = 'fixture must never be imported';
const encryption = { id: 'fixture', isAvailable: () => false, encrypt: vi.fn(), decrypt: vi.fn() };
async function fixture(path: string, content = marker) {
  const file = join(root, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content);
  return file;
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'study-local-')));
  for (const key of ['HOME', 'USERPROFILE', 'LOCALAPPDATA']) vi.stubEnv(key, root);
  vi.stubEnv('STUDY_BOOK_SECRET_DIR', join(root, 'custom'));
  vi.stubEnv('STUDY_BOOK_DATA_DIR', join(root, 'library'));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.mocked(lstat).mockReset();
  await rm(root, { recursive: true, force: true });
});

it('模拟末级文件报告符号链接，即使路径文本没有变化，也在读取内容前拒绝', async () => {
  const file = await fixture('project/link.md');
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  vi.mocked(lstat).mockImplementation(async (path, options) => {
    const info = await actual.lstat(path, options);
    if (path === file) info.isSymbolicLink = () => true;
    return info;
  });
  await blocked(file);
  expect((await previewLocalPath(root)).items).toEqual([]);
});

async function blocked(file: string) {
  const preview = await previewLocalPath(file);
  expect(preview.items[0]).toMatchObject({ readable: false, reason: expect.stringMatching(/安全|链接/) });
  expect(JSON.stringify(preview)).not.toContain(marker);
  await expect(readLocalFileForSource(file)).rejects.toThrow(/安全|链接/);
  expect(await checkLocalFileChanged(file)).toEqual({ changed: false });
}

it.each([
  '.ssh',
  '.AWS',
  '.env.local',
  '.gnupg',
  '.kube',
  '.config/gcloud',
  'custom',
  '.config/study-book',
  'Library/Application Support/StudyBook',
  'AppData/Local/StudyBook',
])('单选、扫描和自动更新都跳过 %s', async directory => {
  const file = await fixture(directory + '/sub/readme.md');
  await blocked(file);
  expect((await previewLocalPath(dirname(file))).items).toMatchObject([
    { readable: false, reason: expect.stringMatching(/安全/) },
  ]);
  expect((await previewLocalPath(root)).items).toEqual([]);
});

it('保护本应用实际使用的设置目录、凭据目录的真实目标和数据中的密钥，保留同名前缀的项目文件', async () => {
  const configured = await fixture('instance/session/state.json');
  const settingsStore = new SettingsStore(join(root, 'instance'), encryption);
  createApp({ settingsStore, port: 4310 } as CreateAppOptions);
  const actual = await fixture('actual/nested/state.json');
  await symlink(join(root, 'actual'), join(root, 'custom'), 'junction');
  await blocked(configured);
  await blocked(actual);
  for (const name of [
    'chatgpt-auth.json',
    'chatgpt-host.json',
    'search.enc.json',
    'api-key.enc.json',
    '.study-book-server.json',
    'keys.json',
    'token.json',
  ]) {
    await blocked(await fixture('library/' + name));
  }
  if (process.platform === 'win32') await blocked(await fixture('StudyBook/settings.json'));
  const ok = await fixture('instance-notes/src/settings.json', 'ordinary project settings');
  const notes = await fixture('library/notes.md', 'ordinary course notes');
  expect((await previewLocalPath(root)).items.map(item => item.path).sort()).toEqual([ok, notes].sort());
  const original = await readLocalFileForSource(ok);
  expect(original.content).toBe('ordinary project settings');
  await writeFile(ok, 'updated project settings');
  expect(await checkLocalFileChanged(ok, { contentHash: original.meta.contentHash })).toMatchObject({
    changed: true,
    content: 'updated project settings',
  });
});

it('改名的凭据数据没有预览或正文，代码中的环境变量引用和文档示例仍可选', async () => {
  await blocked(await fixture('library/copy.json', JSON.stringify({ apiKey: marker })));
  await blocked(await fixture('library/state.json', JSON.stringify({ provider: 'fixture', ciphertext: marker })));
  await blocked(
    await fixture('library/config.json', JSON.stringify({ proxyUrl: 'http://fixture:fixture@localhost:7890' })),
  );
  await blocked(await fixture('library/readme.txt', '-----BEGIN OPENSSH PRIVATE KEY-----\n' + marker));
  const source = await fixture('src/config.ts', 'export const key = process.env.API_KEY;');
  const docs = await fixture('docs/api.md', '配置示例 {"apiKey":"此处填入密钥"}');
  const listed = await previewLocalPath(root);
  expect(JSON.stringify(listed)).not.toContain(marker);
  expect(
    listed.items
      .filter(it => it.readable)
      .map(it => it.path)
      .sort(),
  ).toEqual([docs, source].sort());
});

it.each([
  ['settings.yml', '  api_key: '],
  ['settings.yaml', '  - access-token: '],
  ['settings.ini', 'client_secret = '],
  ['app.toml', 'auth.refresh_token = '],
  ['local.cfg', 'API_KEY='],
])('伴读中的 %s 后续写入凭据时停止刷新，仍可读取普通设置', async (name, key) => {
  const file = await fixture('project/' + name, 'theme = dark');
  const previous = await readLocalFileForSource(file);
  await writeFile(file, key + '"' + marker + '"');
  expect(await checkLocalFileChanged(file, { ...previous.meta, mtimeMs: 0 })).toEqual({ changed: false });
  await blocked(file);
  await writeFile(file, key + '${SERVICE_VARIABLE}');
  expect((await readLocalFileForSource(file)).content).toContain('SERVICE_VARIABLE');
});

it('允许系统临时目录下直接创建的普通资料，包含系统提供的目录别名', async () => {
  const original = await mkdtemp(join(tmpdir(), 'study-book-file-origin-'));
  try {
    const file = join(original, 'readme.md');
    await writeFile(file, 'visible notes');
    expect((await readLocalFileForSource(file)).content).toBe('visible notes');
  } finally {
    await rm(original, { recursive: true, force: true });
  }
});

it.runIf(process.platform === 'win32')(
  '本机目录长名与系统短名指向同一份资料，短名不能还原受保护的配置',
  async () => {
    const long = await fixture('long directory for notes/lesson.md', 'public test note');
    const alias = spawnSync('cmd.exe', ['/d', '/c', 'for %I in (.) do @echo %~sI'], {
      cwd: dirname(long),
      encoding: 'utf8',
      windowsHide: true,
    }).stdout.trim();
    const p = existsSync(alias) ? alias : dirname(long);
    expect((await readLocalFileForSource(join(p, 'lesson.md'))).content).toBe('public test note');
    const store = new SettingsStore(dirname(long), encryption);
    createApp({ settingsStore: store, port: 4310 } as CreateAppOptions);
    await blocked(join(p, 'lesson.md'));
  },
);

it('首次预览后的目录替换、直接指定的目录链接、硬链接都不能把关联指向别处', async () => {
  const file = await fixture('notes/lesson.md', 'original study text');
  expect((await previewLocalPath(file)).items[0]?.readable).toBe(true);
  await rename(dirname(file), join(root, 'previous'));
  const target = await fixture('outside/lesson.md');
  await symlink(dirname(target), dirname(file), 'junction');
  await blocked(file);
  expect((await previewLocalPath(dirname(file))).items).toMatchObject([
    { readable: false, reason: expect.stringMatching(/链接/) },
  ]);
  const hard = join(root, 'alias.txt');
  await link(target, hard);
  await blocked(hard);
  expect(JSON.stringify(await previewLocalPath(root))).not.toContain(marker);
});

it('文件符号链接无法伪装成普通文档', async context => {
  const file = join(root, 'report.md');
  const target = await fixture('outside.txt');
  try {
    await symlink(target, file);
  } catch (error) {
    if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') {
      return context.skip('当前 Windows 账户无文件符号链接创建权限。');
    }
    throw error;
  }
  await blocked(file);
});

it('设置目录变化后拒绝重新挂载、手工和自动同步，重开书库仍保留上次授权的正文', async () => {
  const file = await fixture('project/lesson.md', 'original authorized notes');
  const data = join(root, 'library');
  let store = new BookStore(data);
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const { port } = server.address() as AddressInfo;
    const origin = 'http://127.0.0.1:' + port;
    const book = await store.createBook({
      title: '示例',
      overview: '',
      chapters: [{ title: '第一章', summary: '', keyConcepts: [] }],
    });
    const { source } = await store.addBookSource(book.id, {
      kind: 'local-file',
      ...(await readLocalFileForSource(file)),
    });
    const settingsStore = new SettingsStore(dirname(file), encryption);
    server.on('request', createApp({ settingsStore, bookStore: store, port } as CreateAppOptions));
    await writeFile(file, marker);
    const post = (path: string, body: unknown) =>
      fetch(origin + '/api/' + path, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const preview = await post('local-files/preview', { path: file });
    expect(await preview.json()).toMatchObject({ items: [{ readable: false }] });
    const path = 'books/' + book.id + '/sources';
    expect((await post(path, { kind: 'local-file', filePath: file })).status).toBe(400);
    expect((await post(path + '/' + source.id + '/sync', {})).status).toBe(400);
    expect((await store.refreshStaleLocalSources(book.id)).refreshedIds).toEqual([]);
    store.close();
    store = new BookStore(data);
    expect((await store.getBookSource(book.id, source.id))?.content).toBe('original authorized notes');
  } finally {
    server.closeAllConnections();
    server.close();
    store.close();
  }
});

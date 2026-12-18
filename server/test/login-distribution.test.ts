import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
let dir: string;
let root: string;

const write = (file: string, data: string | object = '') => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data));
};
function run(script: string, ...args: string[]) {
  const result = spawnSync(process.execPath, ['scripts/' + script + '.mjs', ...args], {
    cwd: root,
    encoding: 'utf8',
  });
  return { status: result.status, output: result.stdout + result.stderr };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sb-distribution-'));
  root = join(dir, 'source');

  mkdirSync(join(root, 'scripts'), { recursive: true });
  for (const name of ['check-source', 'select-login', 'runtime']) {
    const file = 'scripts/' + name + '.mjs';
    copyFileSync(new URL('../../' + file, import.meta.url), join(root, file));
  }
  const helper = 'server/src/ai/account-install.ts';
  mkdirSync(dirname(join(root, helper)), { recursive: true });
  copyFileSync(new URL('../../' + helper, import.meta.url), join(root, helper));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

it.runIf(process.platform === 'win32')('中文目录停用登录后清掉旧组件资源和脚本，预览不清理', () => {
  const web = join(root, '离线验收', 'web');
  const script = join(web, 'scripts/run-vite.mjs');
  mkdirSync(dirname(script), { recursive: true });
  copyFileSync(new URL('../../web/scripts/run-vite.mjs', import.meta.url), script);
  write(join(web, 'node_modules/vite/package.json'), { name: 'vite' });
  write(join(web, 'node_modules/vite/bin/vite.js'), 'process.exit(0)');
  const stale = ['assets/old-account.js', 'siwc/login.svg', 'index.html', 'THIRD-PARTY-NOTICES.txt'].map(file => join(web, 'dist', file));
  stale.forEach(file => write(file, 'old'));
  const input = join(web, 'public/siwc/login.svg');
  write(input, 'source');
  const start = (arg: string) =>
    spawnSync(process.execPath, [script, arg], { cwd: web, windowsHide: true, encoding: 'utf8' });
  expect(start('preview').status).toBe(0);
  expect(stale.every(file => existsSync(file))).toBe(true);
  const build = start('build');
  expect(build.status, build.stderr).toBe(0);
  expect(stale.some(file => existsSync(file))).toBe(false);
  expect(readFileSync(input, 'utf8')).toBe('source');
});

it('不支持凭据存储的系统既不尝试读取安装文件，也不在启动时加载其他系统的旧组件', () => {
  const platform = "Object.defineProperty(process, 'platform', { value: 'linux' });";
  const runModule = (code: string) =>
    spawnSync(process.execPath, ['--input-type=module', '-e', platform + code], {
      cwd: root, encoding: 'utf8', windowsHide: true,
    });
  const cli = runModule("process.argv.push('select-login', 'enable', 'missing.sb-login'); await import('./scripts/select-login.mjs');");
  expect(cli.status).toBe(1);
  expect(cli.stderr).toMatch(/Windows.*macOS/);
  expect(existsSync(join(root, '.study-book-components'))).toBe(false);

  const entry = 'server/src/ai/account.ts';
  write(join(root, entry), readFileSync(new URL('../../' + entry, import.meta.url), 'utf8')
    .replace('./account-install.js', './account-install.ts'));
  write(join(root, '.study-book-components/chatgpt.sb-login'), 'previous version');
  const startup = runModule(`
    const { accountModule, componentState, installAccountModule } = await import('./${entry}');
    console.log(componentState, Boolean(accountModule));
    try { await installAccountModule(Buffer.alloc(0)); } catch (error) { console.log(error.message) }
  `);
  expect(startup.status, startup.stderr).toBe(0);
  expect(startup.stdout).toContain('absent false');
  expect(startup.stdout).toMatch(/Windows.*macOS/);
  expect(startup.stderr).not.toContain('过期或损坏');
  expect(readFileSync(join(root, '.study-book-components/chatgpt.sb-login'), 'utf8')).toBe('previous version');
});

it('ZIP 允许 Node 生成的编译缓存，但其他临时文件仍须检查', () => {
  manifests();
  write(join(root, '.tmp/node-compile-cache/current/compiled'));
  expect(run('check-source', '--distribution').output).toContain('缺少交付文件 LICENSE');
});

it('安装版的可选组件使用用户目录，程序安装路径保持只读', () => {
  const profile = join(dir, '用户资料');
  write(join(profile, '.study-book-components/chatgpt.disabled'), 'disabled');
  write(join(profile, '.study-book-components/chatgpt.sb-login'), 'fixture');
  const result = spawnSync(process.execPath, ['--input-type=module', '-e',
    "import {readLoginFile} from './server/src/ai/account-install.ts'; console.log(readLoginFile().state)"], {
    cwd: root, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, LEAFBOOK_COMPONENT_ROOT: profile },
  });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.trim()).toBe('disabled');
  expect(existsSync(join(root, '.study-book-components'))).toBe(false);
});

function manifests() {
  const pkg = { version: '1.0.0', type: 'module', license: 'MIT', dependencies: {} };
  write(join(root, 'package.json'), {
    ...pkg,
    workspaces: ['server', 'web'],
    scripts: { 'enable:chatgpt': 'enable', 'disable:chatgpt': 'disable' },
  });
  for (const name of ['server', 'web']) write(join(root, name, 'package.json'), pkg);
  write(join(root, 'package-lock.json'), { version: pkg.version, packages: { '': pkg, server: pkg, web: pkg } });
}

function emptyRepo(path: string) {
  write(join(path, '.git/HEAD'), 'ref: refs/heads/main\n');
  for (const name of ['refs', 'objects']) mkdirSync(join(path, '.git', name));
}

it('ZIP 只检查解压目录，当前目录有 Git 时仍要求交付文件纳入索引', () => {
  manifests();
  emptyRepo(dir);
  write(join(root, 'LICENSE'));
  expect(run('check-source').output).toContain('缺少交付文件 README.md');
  emptyRepo(root);
  const checkout = run('check-source');
  expect(checkout.status).not.toBe(0);
  expect(checkout.output).toMatch(/缺少交付文件 LICENSE|spawnSync git ENOENT/);
});

it.runIf(process.platform === 'win32')('Windows 同一仓库从长目录名和系统短名进入时检查结果相同', () => {
  manifests();
  emptyRepo(root);
  write(join(root, 'LICENSE'));
  const short = spawnSync('cmd.exe', ['/d', '/c', 'for %I in (.) do @echo %~sI'], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
  });
  expect(short.status).toBe(0);
  // Volumes without short aliases return the original name.
  const alias = short.stdout.trim();
  const result = spawnSync(process.execPath, [join(existsSync(alias) ? alias : root, 'scripts/check-source.mjs')], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
  });
  expect(result.status).not.toBe(0);
  expect(result.stdout + result.stderr).toMatch(/缺少交付文件 LICENSE|spawnSync git ENOENT/);
});

it('源码和已安装的账号功能分开，默认分发无需额外登录或品牌素材', () => {
  const base = new URL('../../', import.meta.url);
  const pkg = JSON.parse(readFileSync(new URL('package.json', base), 'utf8'));
  const lock = JSON.parse(readFileSync(new URL('package-lock.json', base), 'utf8'));
  expect(pkg.workspaces).toEqual(['server', 'web']);
  expect(
    Object.keys(lock.packages).filter(p =>
      /(?:^vendor\/|@siwc\/|node_modules\/(?:jose|openai|proper-lockfile)$)/.test(p),
    ),
  ).toEqual([]);
  expect(existsSync(new URL('vendor/siwc/LICENSE', base))).toBe(false);
  expect(existsSync(new URL('web/public/siwc/chatgpt-card-24.svg', base))).toBe(false);
  expect(pkg.scripts['enable:chatgpt']).toContain('select-login.mjs enable');
});

it('直接启动会识别老版本的构建，明确提示先重新构建', () => {
  manifests();
  write(join(root, 'server/dist/index.js'), 'console.log("old-build")');
  write(join(root, 'web/dist/index.html'));
  const old = run('runtime', 'start');
  expect(old.status).not.toBe(0);
  expect(old.output).toContain('npm run build');
  expect(old.output).not.toContain('old-build');
  write(join(root, 'server/dist/http/component-install.js'));
  expect(run('runtime', 'mark').status).toBe(0);
  expect(run('runtime', 'check').status).toBe(0);
  const prev = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  write(join(root, 'package.json'), { ...prev, version: '1.0.1' });
  expect(run('runtime', 'check').status).not.toBe(0);
});

it.each([
  '.env.local',
  'data/test.db',
  'web/private/tool.ts',
  'vendor/siwc/LICENSE',
  'asset.sb-login',
  '.study-book-components/chatgpt.sb-login',
  'AGENTS.md',
  'debug.log',
  'specs/INDEX.md',
  'specs/source-release.md',
  '.tmp/private.txt',
  'private.p12',
])('独立源码自检拒绝不应交付的 %s', path => {
  manifests();
  write(join(root, path), 'placeholder');
  const checked = run('check-source', '--distribution');
  expect(checked.status).not.toBe(0);
  expect(checked.output).toMatch(/不应交付|本地数据|私有文件/);
});

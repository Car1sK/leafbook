import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';

const windows = process.platform === 'win32';
const win = it.runIf(windows);
const windowsCI = windows && process.env.GITHUB_ACTIONS === 'true';
const launchTimeout = windowsCI ? 25_000 : 8_000;
const recoveryTimeout = windowsCI ? 90_000 : 20_000;
const project = new URL('../../', import.meta.url);
const start = JSON.parse(readFileSync(new URL('package.json', project), 'utf8')).scripts.start;
const install = 'ci --no-audit --no-fund';
const build = 'run build';
let bin: string;
let root: string;

function write(name: string, contents: string | object = '') {
  const path = join(root, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof contents === 'string' ? contents : JSON.stringify(contents));
}

// Isolate PATH from the real npm, even when testing a missing or failed installation.
beforeAll(() => {
  bin = mkdtempSync(join(tmpdir(), 'sb-bin-'));
  if (windows) copyFileSync(process.execPath, join(bin, 'node.exe'));
});
afterAll(() => rm(bin, { recursive: true, force: true }));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), '学习 目录 '));
  write('package.json', { type: 'module', workspaces: ['server', 'web'], scripts: { start }, overrides: { example: '1.0.0' } });
  write('server/package.json', { dependencies: { example: '^1.0.0' } });
  write('web/package.json', { scripts: { build: 'node scripts/run-vite.mjs build && node scripts/browser-notices.mjs' } });
  write('web/scripts/run-vite.mjs');
  write('web/scripts/browser-notices.mjs');
  write('package-lock.json', { lockfileVersion: 3, version: '1.0.0', packages: {
    '': { workspaces: ['server', 'web'] },
    server: { dependencies: { example: '^1.0.0' } },
    web: {},
    'node_modules/example': { version: '1.0.0' },
    'node_modules/typescript': { version: '5.9.3', dev: true },
  } });
  write('scripts/runtime.mjs', readFileSync(new URL('scripts/runtime.mjs', project), 'utf8'));
  copyFileSync(new URL('start.cmd', project), join(root, 'start.cmd'));
  write('old.cjs', `
    Object.defineProperty(process.versions, 'node', { value: '22.14.0' });
    Object.defineProperty(process, 'version', { value: 'v22.14.0' });
  `);
  write('data/study-book.db', 'sentinel');
  write('npm.cmd', '@echo off\r\nnode npm.cjs %*\r\nexit /b %errorlevel%\r\n');
  write('npm.cjs', `
    const fs = require('node:fs');
    const args = process.argv.slice(2).join(' ');
    fs.appendFileSync('events', args + '\\n');
    function put(name, value = '') {
      fs.mkdirSync(require('node:path').dirname(name), { recursive: true });
      fs.writeFileSync(name, value);
    }
    if (process.argv[2] === 'ci') {
      fs.rmSync('node_modules', { force: true, recursive: true });
      put('node_modules/typescript/bin/tsc');
      const lock = require('./package-lock.json');
      for (const [dir, pkg] of Object.entries(lock.packages)) {
        if (dir.startsWith('node_modules/')) put(dir + '/package.json', JSON.stringify(pkg));
      }
      if (process.env.FAIL === 'ci') process.exit(-1);
      put('node_modules/.package-lock.json', JSON.stringify(lock));
    } else if (args === 'run build') {
      if (process.env.FAIL === 'build') process.exit(1);
      put('server/dist/index.js', "import { appendFileSync } from 'node:fs'; appendFileSync('events', 'start\\\\n')");
      put('server/dist/http/component-install.js');
      put('web/dist/index.html');
      require('node:child_process').execFileSync(process.execPath, ['scripts/runtime.mjs', 'mark'], { stdio: 'inherit' });
    } else process.exit(2);
  `);
});
afterEach(async () => {
  try {
    expect(readFileSync(join(root, 'data/study-book.db'), 'utf8')).toBe('sentinel');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

function run(command = 'start.cmd', options: Record<string, string> = {}) {
  const system = join(process.env.SystemRoot ?? '', 'System32');
  const cli = command === start;
  const result = spawnSync(cli ? process.execPath : 'cmd.exe',
    cli ? start.split(' ').slice(1) : ['/d', '/c', command], {
      cwd: root, windowsHide: true, timeout: launchTimeout, encoding: 'utf8',
      env: {
        SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec, PATHEXT: process.env.PATHEXT,
        // Give Windows its usual temporary folders without inheriting npm or a user's profile.
        TEMP: root, TMP: root, USERPROFILE: root, SystemDrive: process.env.SystemDrive,
        PATH: bin + ';' + system, STUDY_BOOK_OPEN_BROWSER: '0', ...options,
      },
    });
  expect(result.error).toBeUndefined();
  if (!cli) expect(result.stderr).toMatch(/^(?:\[LeafBook\] [^\r\n]+\r?\n)?$/);
  return { code: result.status, output: result.stdout + result.stderr };
}

function events() {
  const file = join(root, 'events');
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : [];
}

it('命令行启动先提示实际 Node 版本和最低要求', () => {
  const old = run(start, { NODE_OPTIONS: '--require=./old.cjs' });
  expect(old.code).toBe(1);
  expect(old.output).toContain('22.14.0');
  expect(old.output).toContain('Node.js 24');
  expect(events()).toEqual([]);
});

win.each(['package.json', 'package-lock.json', 'scripts/runtime.mjs', 'server/package.json',
  'web/package.json', 'web/scripts/run-vite.mjs', 'web/scripts/browser-notices.mjs'])(
  '缺少 %s 先提示完整解压，不安装也不启动', name => {
    unlinkSync(join(root, name));
    for (const [locale, message] of [['zh_CN.UTF-8', '解压'], ['en_US.UTF-8', 'Extract the entire archive']] as const) {
      const result = run('start.cmd', { LC_ALL: locale });
      expect(result.code).toBe(1);
      expect(result.output).toContain(message);
      expect(events()).toEqual([]);
    }
  }, recoveryTimeout,
);

win.each([
  [{ LC_ALL: 'zh', LC_MESSAGES: 'en_US.UTF-8' }, '完整解压'],
  [{ LC_ALL: 'C', LC_MESSAGES: 'cmn-Hans', LANG: 'en' }, '完整解压'],
  [{ LC_ALL: 'C.UTF-8', LANG: 'en' }, 'Extract the entire archive'],
  [{ LC_ALL: 'fr-FR', LANG: 'zh_CN.UTF-8' }, 'Extract the entire archive'],
] as const)('Windows 早期启动提示遵循语言优先级（%j）', (locale, expected) => {
  unlinkSync(join(root, 'package.json'));
  const result = run('start.cmd', locale);
  expect(result.code).toBe(1);
  expect(result.output).toContain(expected);
  expect(events()).toEqual([]);
}, recoveryTimeout);

win('旧版 Node 无法解析启动脚本时，双击也先显示版本和升级提示', () => {
  write('scripts/runtime.mjs', 'unparseable source');
  const old = run('start.cmd', { NODE_OPTIONS: '--require=./old.cjs' });
  expect(old.code).toBe(1);
  expect(old.output).toContain('22.14.0');
  expect(old.output).toContain('Node.js 24');
  expect(old.output).not.toContain('SyntaxError');
  expect(events()).toEqual([]);
}, recoveryTimeout);

win.each([
  ['zh_CN.UTF-8', '未找到 Node.js', '未找到 npm'],
  ['en_US.UTF-8', 'Node.js was not found', 'npm was not found'],
])('双击分别提示缺少 Node 和缺少 npm（%s）', (locale, nodeMessage, npmMessage) => {
  const missing = run('start.cmd', { PATH: join(process.env.SystemRoot!, 'System32'), LC_ALL: locale });
  expect(missing.code).toBe(1);
  expect(missing.output).toContain(nodeMessage);
  unlinkSync(join(root, 'npm.cmd'));
  const npm = run('start.cmd', { LC_ALL: locale });
  expect(npm.code).toBe(1);
  expect(npm.output).toContain(npmMessage);
  expect(events()).toEqual([]);
}, recoveryTimeout);

win('安装中断即使留下编译器也只在下次启动时补装一次', () => {
  const failure = run('start.cmd', { FAIL: 'ci' });
  expect(failure.code).toBe(1);
  expect(failure.output).toContain('npm ci');
  expect(events()).toEqual([install]);
  expect(run().code).toBe(0);
  expect(run().code).toBe(0);
  expect(events()).toEqual([install, install, build, 'start', 'start']);
}, recoveryTimeout);

win('安装成功后构建失败只需重建，缺少组件入口也不能直接启动', () => {
  const failure = run('start.cmd', { FAIL: 'build' });
  expect(failure.code).toBe(1);
  expect(failure.output).toContain('npm run build');
  expect(events()).toEqual([install, build]);
  expect(run().code).toBe(0);
  unlinkSync(join(root, 'server/dist/http/component-install.js'));
  const stale = run(start);
  expect(stale.code).toBe(1);
  expect(stale.output).toContain('npm run build');
  expect(stale.output).not.toContain('npm ci');
  expect(run().code).toBe(0);
  expect(events()).toEqual([install, build, build, 'start', build, 'start']);
}, recoveryTimeout);

win('修复残缺依赖时若构建中断，下次不复用修复前的构建', () => {
  expect(run().code).toBe(0);
  unlinkSync(join(root, 'node_modules/example/package.json'));
  expect(run('start.cmd', { FAIL: 'build' }).code).toBe(1);
  expect(run(start).code).toBe(1);
  expect(run().code).toBe(0);
  expect(events()).toEqual([install, build, 'start', install, build, build, 'start']);
}, recoveryTimeout);

win('手动安装构建后反复双击可复用，已有构建也能发现依赖目录残缺', () => {
  expect(run('npm.cmd ci').code).toBe(0);
  expect(run('npm.cmd run build').code).toBe(0);
  expect(run().code).toBe(0);
  expect(run(start).code).toBe(0);
  expect(run().code).toBe(0);
  unlinkSync(join(root, 'node_modules/example/package.json'));
  expect(run().code).toBe(0);
  unlinkSync(join(root, 'node_modules/typescript/bin/tsc'));
  expect(run().code).toBe(0);
  unlinkSync(join(root, 'npm.cmd'));
  expect(run().code).toBe(0);
  expect(events()).toEqual(['ci', build, 'start', 'start', 'start', install, build, 'start', install, build, 'start', 'start']);
}, recoveryTimeout);

win('首次双击时也能发现旧版手动安装留下的锁文件版本不符', () => {
  expect(run('npm.cmd ci').code).toBe(0);
  expect(run('npm.cmd run build').code).toBe(0);
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
  write('package-lock.json', { ...lock, version: '1.0.1' });
  expect(run().code).toBe(0);
  expect(events()).toEqual(['ci', build, install, build, 'start']);
}, recoveryTimeout);

win.each(['package.json', 'package-lock.json', 'server/package.json', 'web/package.json'])(
  '%s 的依赖变化不能被单独构建掩盖，升级后只安装一次', name => {
    expect(run().code).toBe(0);
    const prev = JSON.parse(readFileSync(join(root, name), 'utf8'));
    if (name === 'package-lock.json') prev.packages['node_modules/example'].version = '1.1.0';
    else prev.devDependencies = { example: '^1.1.0' };
    write(name, prev);
    expect(run(start).code).toBe(1);
    expect(run('npm.cmd run build').code).toBe(0);
    expect(run(start).code).toBe(1);
    expect(run().code).toBe(0);
    expect(run().code).toBe(0);
    expect(events()).toEqual([install, build, 'start', build, install, build, 'start', 'start']);
  }, recoveryTimeout,
);

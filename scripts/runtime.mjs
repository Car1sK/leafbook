import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

const file = name => new URL('../' + name, import.meta.url);
const read = name => readFileSync(file(name), 'utf8');
const buildMarker = file('server/dist/app-build.sha256');
const installMarker = file('node_modules/.study-book-install.sha256');
const mode = process.argv[2];

// npm records the resolved packages, but omits root overrides in both lockfiles.
function dependencySpec({ dependencies, devDependencies, optionalDependencies, peerDependencies }) {
  return { dependencies, devDependencies, optionalDependencies, peerDependencies };
}

function source() {
  const manifest = read('package.json');
  const lock = read('package-lock.json');
  const root = JSON.parse(manifest);
  const inputs = [manifest, lock];
  const specs = { '': dependencySpec(root) };
  for (const dir of ['server', 'web']) {
    if (!root.workspaces?.includes(dir)) continue;
    const text = read(dir + '/package.json');
    const pkg = JSON.parse(text);
    inputs.push(text);
    specs[dir] = dependencySpec(pkg);
    if (dir === 'web') {
      for (const script of ['scripts/run-vite.mjs', 'scripts/browser-notices.mjs']) {
        if (pkg.scripts?.build?.includes(script) && !existsSync(file('web/' + script))) throw Error(script);
      }
    }
  }
  const digest = createHash('sha256').update(lock).update(JSON.stringify([specs, root.overrides])).digest('hex');
  return { inputs, digest, specs, lock: JSON.parse(lock) };
}

// npm ci clears node_modules, including our receipt. For an existing or manual
// install, use npm's own completed tree before accepting the current inputs.
function installed({ digest, lock, specs }) {
  if (!existsSync(file('node_modules/typescript/bin/tsc'))) return false;
  const required = Object.entries(lock.packages ?? {}).filter(
    ([path, pkg]) => path.includes('node_modules/') && !pkg.optional,
  );
  if (required.some(([path]) => !existsSync(file(path + '/package.json')))) return false;
  try {
    if (existsSync(installMarker)) return readFileSync(installMarker, 'utf8') === digest;
    const snapshot = JSON.parse(read('node_modules/.package-lock.json'));
    if (snapshot.version !== lock.version) return false;
    const tree = snapshot.packages;
    for (const [dir, spec] of Object.entries(specs)) {
      const entry = dir ? tree[dir] : lock.packages?.[''];
      if (entry && !isDeepStrictEqual(dependencySpec(entry), spec)) return false;
    }
    return required.every(([path, pkg]) =>
      tree[path] && tree[path].version === pkg.version && tree[path].integrity === pkg.integrity &&
      tree[path].resolved === pkg.resolved);
  } catch {
    return false;
  }
}

// The build includes both workspaces and the separate component installer.
// A successful rebuild alone never changes the installation receipt.
function built({ inputs }) {
  const hash = createHash('sha256');
  for (const input of inputs) hash.update(input);
  try {
    for (const path of ['server/dist/index.js', 'server/dist/http/component-install.js', 'web/dist/index.html'])
      hash.update(readFileSync(file(path)));
    const digest = hash.digest('hex');
    if (mode === 'mark') writeFileSync(buildMarker, digest);
    return existsSync(buildMarker) && readFileSync(buildMarker, 'utf8') === digest;
  } catch {
    return false;
  }
}

function fail(zh, en) {
  // This script also runs before dependencies or compiled modules are available.
  const locale = [process.env.LC_ALL, process.env.LC_MESSAGES, process.env.LANG]
    .find(value => value && /^[a-z]{2,3}(?:[-_.@]|$)/i.test(value)) || Intl.DateTimeFormat().resolvedOptions().locale;
  if (mode !== 'check') console.error('[LeafBook] ' + (/^(?:zh|cmn)(?:[-_.@]|$)/i.test(locale) ? zh : en));
  process.exitCode = 1;
}

async function main() {
  // start.cmd checks before parsing this module. npm start comes here directly.
  const version = process.versions.node;
  if (mode === 'start' && Number(version.split('.')[0]) < 24)
    return fail(`当前 Node.js 版本为 v${version}。请到 https://nodejs.org/ 安装 Node.js 24 或更高版本后重试。`,
      `You have Node.js v${version}. Install Node.js 24 or later from https://nodejs.org/ and try again.`);

  let state;
  try {
    state = source();
  } catch {
    return fail('文件不完整。请先完整解压压缩包，再从解压目录启动。',
      'Some files are missing. Extract the entire archive, then start LeafBook from the extracted folder.');
  }

  if (mode === 'installed' || mode === 'prepare') {
    // start.cmd runs each requested step at most once. 2 = install and build, 3 = build only.
    if (mode === 'prepare' && !installed(state)) {
      process.exitCode = 2;
      return;
    }
    try {
      // A failed build after a repair must not leave the old build eligible for launch.
      if (mode === 'installed' && existsSync(buildMarker)) writeFileSync(buildMarker, '');
      if (mode === 'installed' || !existsSync(installMarker)) {
        mkdirSync(file('node_modules'), { recursive: true });
        writeFileSync(installMarker, state.digest);
      }
    } catch {
      return fail('无法记录安装结果。请检查项目文件夹的写入权限后重试。',
        'LeafBook could not save the installation status. Check that you can write to the project folder and try again.');
    }
    if (mode === 'prepare' && !built(state)) process.exitCode = 3;
    return;
  }

  if (mode === 'start' && !installed(state))
    return fail('当前版本的依赖不完整。请运行 npm ci --no-audit --no-fund 和 npm run build 后重试。',
      'Some dependencies are missing or out of date. Run npm ci --no-audit --no-fund and then npm run build. Try again when both finish.');
  if (!['start', 'check', 'mark'].includes(mode) || !built(state))
    return fail('当前版本还没有构建完成。请在项目目录运行 npm run build 后重试。',
      'This version is not ready to run. Run npm run build in the project folder and try again.');
  if (mode === 'start') await import('../server/dist/index.js');
}

await main();

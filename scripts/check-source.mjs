// Check source, licensing and the chosen runtime independently.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = path => readFileSync(join(root, path), 'utf8');
const json = path => JSON.parse(read(path));
const lock = json('package-lock.json');
const main = json('package.json');
const application = json('web/package.json');
const candidate = process.argv.includes('--distribution') || !application.devDependencies?.agentation;
const requireLogin = process.argv.includes('--with-chatgpt');
const checkout = existsSync(join(root, '.git'));
function sourceFiles() {
  if (checkout) {
    const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
    // Ask Git for the prefix from this directory. The same location can have
    // different absolute spellings on Windows, especially in a runner's temp folder.
    const [inside, prefix] = git('rev-parse', '--is-inside-work-tree', '--show-prefix').split(/\r?\n/);
    assert.ok(inside === 'true' && prefix === '', 'Git 仓库根目录不匹配');
    return git('ls-files', '-z').split('\0').filter(Boolean);
  }
  // ZIPs can be extracted under an unrelated checkout. Inspect only this tree,
  // excluding the install and build outputs needed to run this check.
  const paths = [];
  function walk(folder) {
    for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
      const path = posix.join(folder, entry.name);
      if (entry.isDirectory() && path === '.tmp/node-compile-cache') continue;
      // During an installation check, the ignored component is local state. A source export must exclude it.
      if (
        !process.argv.includes('--distribution') &&
        entry.isFile() &&
        (path === '.study-book-components/chatgpt.sb-login' || path === '.study-book-components/chatgpt.disabled')
      )
        continue;
      if (entry.name === 'node_modules' || /^(?:web|server)\/dist$/.test(path)) continue;
      if (entry.name === 'data' || entry.name === '.git')
        throw Error('不应交付本地数据，请在干净的解压目录检查源码，发现 ' + path);
      if (entry.isDirectory()) walk(path);
      else {
        assert.ok(entry.isFile(), '源码目录中含非普通文件 ' + path);
        paths.push(path);
      }
    }
  }
  walk('');
  return paths;
}
const files = new Set(sourceFiles());
for (const path of files) {
  assert.doesNotMatch(
    path,
    /(^|\/)(?:data|release|node_modules|dist|vendor|\.study-book-components|\.tmp|\.cache|\.claude|\.agents|\.codex|\.aws|\.ssh|\.config|\.git)(?:\/|$)|(^|\/)(?:\.env(?:\.|$)|\.npmrc|chatgpt-auth\.json|settings\.local\.json)|\.(?:db(?:-shm|-wal)?|sqlite3?|enc\.json|key|pem|log|zip|pfx|p12|exe|bak|sb-login)$/i,
    '不应交付本地数据、账号组件或构建产物 ' + path,
  );
  if (candidate)
    assert.doesNotMatch(
      path,
      /^(?:preview\/|specs\/(?:INDEX|source-release)\.md$|web\/(?:private|public\/siwc)\/|(?:ADAPTATION|AGENTS|STATUS|TODO|DECISIONS|PROJECT)\.md$|scripts\/(?:prepare-source|.*portable)|server\/test\/(?:portable|private)|批注预览\.cmd$)/i,
      '不应交付私有文件 ' + path,
    );
}

for (const folder of ['', 'server', 'web']) {
  const pkg = json(posix.join(folder, 'package.json'));
  assert.equal(pkg.version, main.version, folder + ' 版本未同步');
  assert.equal(lock.packages[folder].version, main.version, folder + ' 锁文件版本未同步');
  assert.equal(pkg.license, 'MIT');
  if (folder)
    assert.ok(!Object.keys(pkg.dependencies).some(name => name.startsWith('@siwc/')), '核心不应依赖非商业登录组件');
}
assert.equal(main.version, lock.version);
for (const required of [
  'LICENSE',
  'README.md',
  'README.en.md',
  'SECURITY.md',
  'CONTRIBUTING.md',
  'THIRD_PARTY_NOTICES.md',
  'scripts/select-login.mjs',
  'scripts/runtime.mjs',
  'web/scripts/browser-notices.mjs',
  'web/licenses/remark-math.txt',
  '.github/ISSUE_TEMPLATE/config.yml',
  '.github/ISSUE_TEMPLATE/bug_report.yml',
  'server/src/ai/account-install.ts',
  'server/vitest.config.ts',
  'web/src/components/LoginSetup.tsx',
  'examples/bounds/study-book.json',
  'examples/bounds/study-book.en.json',
  'examples/bounds/scope.pdf',
  'examples/bounds/practice.pdf',
  'docs/media/folio.png',
  'docs/media/obsidian.png',
  'docs/media/swiss.png',
  'docs/media/study-book.gif',
]) {
  assert.ok(files.has(required) && existsSync(join(root, required)), '缺少交付文件 ' + required);
}
for (const path of files) {
  if (!path.endsWith('.md')) continue;
  for (const [, href] of read(path).matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^(?:https?:|#)/.test(href)) continue;
    const target = posix.normalize(posix.join(posix.dirname(path), decodeURIComponent(href.split('#')[0])));
    assert.ok(files.has(target) && existsSync(join(root, target)), path + ' 中的链接指向不存在的文件 ' + href);
  }
}

assert.ok(existsSync(join(root, 'server/dist/ai/account.js')), '请先在项目根目录运行 npm ci 和 npm run build。');
assert.ok(read('.github/ISSUE_TEMPLATE/bug_report.yml').includes('placeholder: ' + main.version + ','),
  '请同步更新问题反馈模板中的示例版本。');
for (const lang of ['eng','chi_sim']) {
  const target = 'server/dist/ocr/'+lang+'.traineddata.gz';
  assert.ok(existsSync(join(root,target)), '缺少本机图表识别数据，请重新构建。');
}
const { componentInfo: release } = await import('../server/src/ai/account-install.ts');
const { componentInfo: built } = await import('../server/dist/ai/account-install.js');
assert.deepEqual(built, release, '登录组件资料已变化，请重新构建。');
assert.match(main.chatgptComponentVersion, /^\d+\.\d+\.\d+$/);
assert.equal(release.filename, 'sign-in-chatgpt-leafbook-' + main.chatgptComponentVersion + '.sb-login', '请同步更新登录组件版本。');
const base = 'https://github.com/' + release.repository + '/tree/';
const notes = read('THIRD_PARTY_NOTICES.md');
const links = [...notes.matchAll(/\]\((https:\/\/[^)\s]+)\)/g)].map(m => m[1]).filter(url => url.startsWith(base));
assert.ok(links.length && links.every(url => url === base + release.revision), '第三方声明应链接到当前登录组件提交。');
assert.ok(notes.includes(release.licenseUrl) && read('docs/guide.md').includes(release.filename),
  '请核对第三方声明中的许可链接和使用指南中的组件文件名。');
const { accountModule } = await import('../server/dist/ai/account.js');
const signIn = Boolean(accountModule);
if (requireLogin || process.argv.includes('--default'))
  assert.equal(signIn, requireLogin, '后端登录组件与预期不一致');
assert.deepEqual(main.workspaces, ['server', 'web']);
assert.ok(main.scripts['enable:chatgpt'] && main.scripts['disable:chatgpt'], '缺少登录组件启停命令');
for (const [path, entry] of Object.entries(lock.packages)) {
  assert.doesNotMatch(path, /^(?:vendor\/|node_modules\/(?:@siwc\/|openai$|proper-lockfile$|jose$))/);
  if (candidate) {
    assert.doesNotMatch(path, /node_modules\/agentation$/);
    assert.doesNotMatch(entry.license ?? '', /PolyForm|Noncommercial/i);
  }
}
assert.ok(!existsSync(join(root, 'web/dist/siwc')), '请清理过期的登录素材并重新构建。');
assert.ok(!existsSync(join(root, 'node_modules/@siwc/local')), '请重新安装主程序依赖。');
execFileSync(process.execPath, ['web/scripts/browser-notices.mjs', '--check'], { cwd: root, stdio: 'inherit' });
execFileSync(process.execPath, ['scripts/runtime.mjs', 'check'], { cwd: root, stdio: 'inherit' });
for (const name of [
  'LICENSE',
  'cmaps/LICENSE',
  'standard_fonts/LICENSE_LIBERATION',
  'standard_fonts/LICENSE_FOXIT',
  'iccs/LICENSE',
  'wasm/LICENSE_JBIG2',
  'wasm/LICENSE_OPENJPEG',
  'wasm/LICENSE_QCMS',
  'wasm/LICENSE_PDFJS_JBIG2',
  'wasm/LICENSE_PDFJS_OPENJPEG',
  'wasm/LICENSE_PDFJS_QCMS',
]) {
  assert.ok(existsSync(join(root, 'web/dist/pdf-assets', name)), '缺少 PDF 资源许可 ' + name);
}
for (const name of ['PDFJS', 'JBIG2', 'OPENJPEG', 'PDFJS_JBIG2', 'PDFJS_OPENJPEG']) {
  const file = 'LICENSE_' + name;
  assert.ok(existsSync(join(root, 'node_modules/unpdf/dist/licenses', file)), '缺少 unpdf 内嵌组件许可 ' + file);
}
console.log(
  'LeafBook ' + main.version,
  signIn ? 'with optional sign-in' : 'API key / local Ollama',
  files.size,
  checkout ? 'tracked files checked' : 'ZIP source files checked',
);

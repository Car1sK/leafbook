// Build from a clean checkout. Never archive the checkout or a user's library.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, posix, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
process.chdir(root);
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const { version } = read('package.json');
const { packages } = read('package-lock.json');
const pins = read('installers/node-sha256.json');
const target = join(root, 'dist', 'payload');
const app = join(target, 'app');
const runtime = join(target, 'runtime');
const platform = process.platform;
const windows = platform === 'win32';
const run = (exe, args) => execFileSync(exe, args, { windowsHide: true, stdio: 'inherit' });

function copy(src, dest) {
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(src, dest, {
    recursive: true,
    filter: path => {
      if (path !== src && basename(path) === 'node_modules') return false;
      assert(!lstatSync(path).isSymbolicLink(), 'Unexpected link: ' + path);
      return !/\.map$/i.test(path);
    },
  });
}

// Follow the lockfile at each module's own location. Some production packages
// need two different versions of a transitive dependency.
function copyDependencies() {
  const tree = new Set(['server']);
  for (const dir of tree) {
    const pkg = packages[dir];
    const deps = { ...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies };
    for (const name of Object.keys(deps)) {
      let parent = dir;
      for (;;) {
        const key = posix.join(parent, 'node_modules', name);
        const pin = packages[key];
        if (pin) {
          assert(!pin.link && !pin.dev && pin.integrity, 'Not a locked runtime package: ' + key);
          assert.match(key, /^(?:server\/)?(?:node_modules\/(?:@[\w.-]+\/)?[\w.-]+\/?)+$/);
          assert(!key.split('/').includes('..'));
          tree.add(key);
          break;
        }
        if (!parent) {
          assert(pkg.optionalDependencies?.[name] || pkg.peerDependenciesMeta?.[name]?.optional, 'Missing dependency ' + name);
          break;
        }
        parent = parent.includes('/node_modules/') ? parent.slice(0, parent.lastIndexOf('/node_modules/')) : '';
      }
    }
  }
  tree.delete('server');
  for (const dir of tree) {
    const pkg = read(dir + '/package.json');
    assert.equal(pkg.version, packages[dir].version, 'Stale ' + dir);
    if (dir.endsWith('/onnxruntime-web')) {
      // Only the Node CPU build and its single-threaded WASM runtime are used.
      for (const file of ['package.json','dist/ort.node.min.mjs','dist/ort-wasm-simd-threaded.mjs','dist/ort-wasm-simd-threaded.wasm']) {
        copy(join(dir,file),join(app,dir,file));
      }
    } else copy(dir, join(app, dir));
  }
  console.log('Bundled server packages:', tree.size);
}

function bundleRuntime() {
  const temp = mkdtempSync(join(tmpdir(), 'leafbook-runtime-'));
  mkdirSync(runtime, { recursive: true });
  try {
    const binaries = [];
    const system = windows ? 'win' : platform;
    for (const arch of platform === 'darwin' ? ['x64', 'arm64'] : [process.arch]) {
      const suffix = '-' + system + '-' + arch + (windows ? '.zip' : platform === 'darwin' ? '.tar.gz' : '.tar.xz');
      const name = Object.keys(pins).find(key => key.endsWith(suffix));
      assert(name, 'No verified Node.js runtime for ' + suffix);
      const release = name.split('-')[1];
      const archive = join(process.env.LEAFBOOK_NODE_CACHE || temp, name);
      if (!existsSync(archive)) {
        run(windows ? 'curl.exe' : 'curl', ['--fail', '--silent', '--show-error', '--location',
          '--proto', '=https', '--proto-redir', '=https', '--retry', '3', '--max-time', '240',
          '--output', archive, 'https://nodejs.org/dist/' + release + '/' + name]);
      }
      assert.equal(createHash('sha256').update(readFileSync(archive)).digest('hex'), pins[name], 'Node.js digest mismatch');
      const folder = name.replace(/(?:\.tar\.(?:gz|xz)|\.zip)$/, '');
      const member = folder + (windows ? '/node.exe' : '/bin/node');
      run(windows ? 'tar.exe' : 'tar', ['-xf', archive, '-C', temp, member, folder + '/LICENSE']);
      binaries.push(join(temp, member));
      copyFileSync(join(temp, folder, 'LICENSE'), join(runtime, 'LICENSE'));
    }
    const bin = join(runtime, windows ? 'node.exe' : 'node');
    if (platform === 'darwin') {
      run('lipo', ['-create', ...binaries, '-output', bin]);
      run('lipo', [bin, '-verify_arch', 'x86_64', 'arm64']);
    } else copyFileSync(binaries[0], bin);
    if (!windows) chmodSync(bin, 0o755);
    run(bin, ['--no-warnings=ExperimentalWarning', '-e',
      "new (require('node:sqlite').DatabaseSync)(':memory:').exec('CREATE VIRTUAL TABLE pages USING fts5(text)')"]);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

run(process.execPath, ['scripts/check-source.mjs', '--default', '--distribution']);
assert(!existsSync(target), 'Please start from an empty dist/payload directory.');
mkdirSync(join(root, 'dist', 'out'), { recursive: true });
copy('installers/art', join(root, 'dist', 'art'));
run(process.execPath, ['scripts/semantic-model.mjs']);
run(process.execPath, ['scripts/prepare-scan-models.mjs']);
copy('server/dist', join(app, 'server', 'dist'));
writeFileSync(join(app, 'server', 'package.json'), JSON.stringify({ type: 'module', version, private: true }));
copy('web/dist', join(app, 'web', 'dist'));
for (const name of ['scope.pdf', 'practice.pdf', 'study-book.json', 'study-book.en.json']) {
  copy('examples/bounds/' + name, join(app, 'examples', 'bounds', name));
}
copyDependencies();
run(process.execPath, ['scripts/check-semantic.mjs', join(app,'server','dist')]);
for (const name of ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'web/licenses/remark-math.txt']) {
  copy(name, join(target, name));
}
copy('installers/launcher.mjs', join(target, 'launcher.mjs'));
bundleRuntime();

const paths = readdirSync(target, { recursive: true });
for (const path of paths) {
  const segments = path.split(/[\\/]/);
  assert(!segments.some(s => ['.git', '.env', '.study-book-components', '.ssh'].includes(s)), path);
  assert(!/\.(?:db|sqlite3?|enc\.json|sb-login|node|pem|key|pfx|log|map)$/i.test(path), path);
  assert(!/(^|[\\/])(?:chatgpt-auth|settings)\.json$/i.test(path), path);
}
console.log('Staged LeafBook', version, platform, process.arch, paths.length, 'entries.');

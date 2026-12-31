// Exercise the installed bytes from outside the checkout, including a second launch.
// This script only creates a temporary OS user profile and never calls an AI service.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

assert(process.argv[2], 'Provide the directory containing launcher.mjs.');
const root = resolve(process.argv[2]);
const node = join(root, 'runtime', process.platform === 'win32' ? 'node.exe' : 'node');
const args = ['--no-warnings=ExperimentalWarning', join(root, 'launcher.mjs')];
const manifest = JSON.parse(readFileSync(join(import.meta.dirname, '../package.json')));
const home = mkdtempSync(join(tmpdir(), 'LeafBook 安装-'));
const profile = process.platform === 'darwin'
  ? join(home, 'Library', 'Application Support', 'LeafBook')
  : join(home, process.platform === 'win32' ? 'LeafBook' : 'leafbook');
const data = join(profile, 'data');
const prefs = join(home, 'prefs');
const options = { cwd: home, windowsHide: true, env: {
  SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec, PATH: process.env.PATH,
  HOME: home, USERPROFILE: home, LOCALAPPDATA: home, XDG_DATA_HOME: home, LANG: 'en_US.UTF-8',
  TMPDIR: home, TMP: home, TEMP: home,
  STUDY_BOOK_PORT: '0', STUDY_BOOK_OPEN_BROWSER: '0', STUDY_BOOK_SECRET_DIR: prefs,
}};
const read = (...parts) => readFileSync(join(root, ...parts));
const entry = join(data, '.study-book-server.json');

async function launch(previous) {
  // Synchronous recognition can outlast a pooled HTTP connection on slower hosts.
  // Finish it before opening any sockets to the test server.
  const png = previous ? undefined : execFileSync(node, [join(import.meta.dirname,'../scripts/check-scans.mjs'),
    join(root,'app','server','dist')], { ...options, timeout: 90_000 });
  const child = spawn(node, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
  const closed = once(child, 'close');
  let output = '';
  for (const pipe of [child.stdout,child.stderr]) pipe.on('data', chunk => {output += chunk});
  try {
    let port;
    for (let i = 0; i < 300; i++) {
      if (child.exitCode !== null) break;
      if (existsSync(entry)) {
        const address = JSON.parse(readFileSync(entry,'utf8'));
        if (address.instanceId !== previous?.instanceId) { port = address.port; break; }
      }
      await sleep(100);
    }
    assert(port, 'LeafBook failed to start. ' + output.slice(-500));
    const url = 'http://127.0.0.1:' + port;
    const get = async (path, init) => {
      const res = await fetch(url + path, { ...init, signal: AbortSignal.timeout(10000), redirect: 'error' });
      assert(res.ok, path + ' returned ' + res.status);
      return res;
    };
    const json = async path => (await get(path)).json();
    const { instanceId, ok } = await json('/api/health');
    assert(ok && instanceId);
    assert.match(await (await get('/')).text(), /<title>LeafBook<\/title>/);
    const {chatgpt, apiKey, systemLanguage, uiLanguage} = await json('/api/settings');
    assert.equal(systemLanguage, 'en');
    assert.equal(uiLanguage, 'system');
    assert.equal(chatgpt.available, false);
    assert.equal(apiKey.configured, false);
    const installed = JSON.parse(readFileSync(join(root, 'app', 'server', 'package.json'), 'utf8'));
    assert.equal(installed.version, manifest.version);
    const updates = await json('/api/updates');
    assert.equal(updates.currentVersion, manifest.version);
    assert.equal(updates.checkedAt, null);
    const companion = await get('/api/companion/projects', { headers: { 'x-leafbook-companion': '1' } });
    assert.deepEqual((await companion.json()).projects, []);
    assert.equal(chatgpt.installer.filename, 'sign-in-chatgpt-leafbook-' + manifest.chatgptComponentVersion + '.sb-login');
    assert.equal(chatgpt.installer.state, previous && process.platform !== 'linux' ? 'invalid' : 'absent');
    const { books } = await json('/api/books');
    assert.equal(books.length, 1);
    const book = books[0];
    assert(book.isExample);
    assert.equal(book.explanationLanguage, 'en');
    const sample = JSON.parse(read('app', 'examples', 'bounds', 'study-book.en.json'));
    assert.equal(book.title, sample.title);
    assert.equal(book.generatedChapterCount, 2);
    if (previous) assert.equal(book.id, previous.id);
    const { book: opened } = await json('/api/books/' + book.id);
    assert.equal(opened.explanationLanguage, 'en');
    const { sources, chapters } = opened;
    assert.equal(chapters[0].nodes.bounds.content, sample.chapters[0].nodes.bounds.content);
    assert.equal(chapters[0].nodes.bounds.quality.quizzes[0].status, 'conflict');
    assert.equal(chapters[0].nodes.equality.turns.length, 2);
    assert.deepEqual(sources.map(x=>x.origin).sort(), ['practice.pdf','scope.pdf']);
    for (const s of sources) {
      const path = '/api/books/' + book.id + '/sources/' + s.id;
      const { source } = await json(path);
      const expected = sample.sources.find(item => item.origin === s.origin);
      assert.equal(source.content, expected.content);
      assert.equal(source.meta.pageCount, expected.meta.pageCount);
      const pdf = read('app','examples','bounds',s.origin);
      const original = await get(path + '/original.pdf');
      assert(Buffer.from(await original.arrayBuffer()).equals(pdf));
    }
    if (png) {
      const response = await fetch(url + '/api/source-drafts/png', {
        method:'POST', headers:{'Content-Type':'application/octet-stream','X-File-Name':'paper.png', Origin:url},
        body:png, signal:AbortSignal.timeout(90_000),
      });
      assert.equal(response.status,201);
      const draft = await response.json();
      assert.deepEqual(draft.source.meta.scanPages,[1]);
      const { sources } = await json('/api/source-drafts/' + draft.draftId);
      assert.equal(sources[0].id,draft.source.id);
    }
    const again = await get('/api/books/example', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    });
    assert.equal((await again.json()).book.id, book.id);
    const reportedPort = execFileSync(node, [...args, '--print-port'], { ...options, encoding: 'utf8', timeout: 15000 });
    assert.equal(Number(reportedPort.trim()), port);
    assert(existsSync(join(data,'study-book.db')));
    assert(!existsSync(join(root,'app','data')));
    assert(!existsSync(join(root,'app','.study-book-components')));
    return { id: book.id, instanceId };
  } finally {
    if (child.exitCode === null) child.kill('SIGTERM');
    await closed;
  }
}

try {
  mkdirSync(prefs);
  writeFileSync(join(prefs, 'settings.json'), JSON.stringify({ proxyMode: 'direct', providerMode:'api-key', uiLanguage: 'system' }));
  const sqlite = "new (require('node:sqlite').DatabaseSync)(':memory:').exec('CREATE VIRTUAL TABLE pages USING fts5(text)')";
  execFileSync(node, ['--no-warnings=ExperimentalWarning','-e', sqlite], options);
  for (const file of ['LICENSE','runtime/LICENSE','THIRD_PARTY_NOTICES.md','app/web/dist/THIRD-PARTY-NOTICES.txt']) {
    assert(read(file).length > 50, file);
  }
  for (const file of ['study-book.json', 'study-book.en.json', 'scope.pdf', 'practice.pdf']) {
    const original = readFileSync(join(import.meta.dirname, '..', 'examples', 'bounds', file));
    assert(read('app', 'examples', 'bounds', file).equals(original), 'Packaged sample differs: ' + file);
  }
  const first = await launch();
  if (process.platform !== 'linux') {
    const components = join(profile, '.study-book-components');
    mkdirSync(components, { recursive: true });
    writeFileSync(join(components, 'chatgpt.sb-login'), 'untrusted test file');
  }
  await launch(first);
  console.log('OK: installed LeafBook', manifest.version, process.platform, process.arch, 'SQLite/FTS5, page, both samples, offline en_US library, both PDFs and reuse after restart');
} finally {
  rmSync(home, { recursive: true, force: true, maxRetries: 3 });
}

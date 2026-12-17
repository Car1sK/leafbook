// Generate the full installed runtime dependency notices, including packages used
// inside prebuilt distributions. This is a superset of what tree shaking keeps.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const read = f => readFileSync(resolve(root, f), 'utf8').replaceAll('\r\n', '\n').trimEnd();
const packages = JSON.parse(read('package-lock.json')).packages;
const app = packages.web;
// Math plugins live at the root so npm applies one KaTeX override across the workspace.
const keys = new Set(['web', '']);
for (const dir of keys) {
  const { dependencies, optionalDependencies } = packages[dir];
  for (const name of Object.keys({ ...dependencies, ...optionalDependencies })) {
    let current = dir;
    for (;;) {
      const target = posix.join(current, 'node_modules', name);
      if (packages[target]) {
        keys.add(target);
        break;
      }
      if (!current) {
        assert.ok(optionalDependencies?.[name], 'Missing dependency ' + name);
        break;
      }
      current = current.includes('/node_modules/') ? current.slice(0, current.lastIndexOf('/node_modules/')) : '';
    }
  }
}
keys.delete('web');
keys.delete('');
const elk = 'https://github.com/kieler/elkjs/tree/4ef2a1def157aab8a5ba6ae0807f888c982f8f7d';
const sources = {
  'elkjs@0.12.2': elk,
  'dompurify@3.5.1': 'https://github.com/cure53/DOMPurify/tree/64db587148c15e3c7be227f360e0c6d2f139e536',
  'remark-math@6.0.0': 'https://github.com/remarkjs/remark-math/tree/d5d0660b150810a535bbb07eac6cc96a4510aa24',
  'rehype-katex@7.0.1': 'https://github.com/remarkjs/remark-math/tree/88a9497e1ede93b958237c85edbf5651faeca7af',
};
const lines = [
  'LeafBook ' + app.version + ' — Browser runtime notices',
  'The source code for elkjs 0.12.2 is available under the Eclipse Public License 2.0 at ' + elk,
  'See the included license below. LeafBook uses the EPL-2.0 option for elkjs and the Apache-2.0 option for DOMPurify.',
  'The PDF.js character maps, fonts, color profiles and decoder notices accompany those files under pdf-assets/.',
  'Installed frontend runtime dependencies follow. Some entries are not included in every build.',
];
for (const dir of [...keys].sort()) {
  assert(!dir.includes('..') && /^(?:web\/)?node_modules\/[\w@./-]+$/.test(dir));
  const pin = packages[dir];
  const pkg = JSON.parse(read(dir + '/package.json'));
  const key = pkg.name + '@' + pkg.version;
  assert.equal(pkg.version, pin.version, 'Installed version mismatch ' + dir);
  const license = pin.license ?? (key === 'khroma@2.1.0' ? 'MIT' : null);
  assert(license, 'Missing license metadata ' + key);
  if (['dompurify', 'elkjs'].includes(pkg.name)) assert(sources[key], 'Verify source and terms for ' + key);
  lines.push('', '=== ' + key + ' (' + license + ') ===', 'Package: ' + pin.resolved);
  if (sources[key]) lines.push('Source: ' + sources[key]);
  const files = readdirSync(resolve(root, dir), { withFileTypes: true })
    .filter(e => e.isFile() && /^(?:licen[cs]e|copying|notice|third[-_ ]?party|copyright)/i.test(e.name))
    .map(e => e.name)
    .sort();
  if (!files.length && ['rehype-katex@7.0.1', 'remark-math@6.0.0'].includes(key)) {
    lines.push('', read('web/licenses/remark-math.txt'));
    continue;
  }
  assert(files.length, 'No installed license for ' + key);
  for (const file of files) lines.push('', file, read(dir + '/' + file));
}
const content = lines.join('\n') + '\n';
const target = 'web/dist/THIRD-PARTY-NOTICES.txt';
if (process.argv.includes('--check')) {
  assert.ok(read(target) === content.trimEnd(), 'Rebuild frontend notices from the locked packages.');
} else writeFileSync(resolve(root, target), content);
console.log('Browser runtime notices:', keys.size);

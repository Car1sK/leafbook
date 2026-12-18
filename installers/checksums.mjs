import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const arch = process.arch;
const files = process.platform === 'linux'
  ? ['Linux-' + (arch === 'arm64' ? 'arm64' : 'amd64') + '.deb', 'Linux-' + (arch === 'arm64' ? 'aarch64' : 'x86_64') + '.rpm']
  : [process.platform === 'darwin' ? 'macOS-universal.pkg' : 'Windows-x64-Setup.exe'];
const expected = files.map(file => 'LeafBook-' + version + '-' + file).sort();
process.chdir('dist/out');
assert.deepEqual(readdirSync('.').filter(f => f !== 'SHA256SUMS.txt').sort(), expected);
const checksums = expected.map(name => createHash('sha256').update(readFileSync(name)).digest('hex') + '  ' + name + '\n').join('');
writeFileSync('SHA256SUMS.txt', checksums);
process.stdout.write(checksums);

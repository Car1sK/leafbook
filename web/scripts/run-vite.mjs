import { createRequire } from 'node:module';
import { lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(__dirname, '../..');
const localTmp = resolve(projectRoot, '.tmp');
mkdirSync(localTmp, { recursive: true });

const args = process.argv.slice(2);
const viteBin = resolve(dirname(createRequire(import.meta.url).resolve('vite/package.json')), 'bin/vite.js');
// On Windows a synchronous removal can silently leave the previous bundle in
// a non-ASCII path. Clean only our generated entries before switching builds.
if (args[0] === 'build' && process.platform === 'win32' && /[^\x00-\x7f]/.test(projectRoot)) {
  const web = realpathSync(resolve(__dirname, '..'));
  const dist = resolve(web, 'dist');
  if (lstatSync(dist, { throwIfNoEntry: false })) {
    if (realpathSync(dist) !== dist || !lstatSync(dist).isDirectory()) {
      throw new Error('请让 web/dist 使用项目内的普通构建目录，再重新构建。');
    }
    for (const name of ['index.html', 'assets', 'siwc', 'pdf-assets', 'THIRD-PARTY-NOTICES.txt']) {
      const target = resolve(dist, name);
      if (!lstatSync(target, { throwIfNoEntry: false })) continue;
      if (realpathSync(target) !== target) throw new Error('构建输出不应链接到其他位置，请检查 web/dist。');
      await rm(target, { recursive: true, force: true });
    }
  }
}

const result = spawnSync(process.execPath, [viteBin, ...args], {
  stdio: 'inherit',
  env: {
    ...process.env,
    TEMP: localTmp,
    TMP: localTmp,
  },
});

process.exit(result.status ?? 1);

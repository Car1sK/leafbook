// Explicit preparation for source builds and official installer staging.
// Reading or importing a book never contacts the model host.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { assets, readAsset, revision } from '../server/src/ai/semantic-assets.ts';
import { prepareRuntime } from './prepare-semantic-runtime.mjs';

const destination = resolve(import.meta.dirname, '../server/dist/models/multilingual-e5-small');
const host = process.argv.includes('--mirror') ? 'hf-mirror.com' : 'huggingface.co';
const cache = process.env.LEAFBOOK_MODEL_CACHE;
mkdirSync(destination, { recursive: true });
for (const asset of assets) {
  const target = join(destination, asset.path);
  if (existsSync(target)) {
    try {
      readAsset(destination, asset);
      continue;
    } catch {
      /* only replace after validation */
    }
  }
  const tmp = mkdtempSync(join(destination, '.fetch-'));
  try {
    const part = join(tmp, asset.path);
    mkdirSync(dirname(part), { recursive: true });
    if (cache) writeFileSync(part, readAsset(cache, asset), { flag: 'wx' });
    else {
      const url = 'https://' + host + '/Xenova/multilingual-e5-small/resolve/' + revision + '/' + asset.path;
      console.log('正在获取本地语义模型', asset.path);
      execFileSync(
        process.platform === 'win32' ? 'curl.exe' : 'curl',
        [
          '--fail',
          '--location',
          '--silent',
          '--show-error',
          '--retry',
          '2',
          '--max-time',
          '300',
          '--max-filesize',
          String(asset.bytes),
          '--proto',
          '=https',
          '--proto-redir',
          '=https',
          '--output',
          part,
          url,
        ],
        { windowsHide: true, stdio: 'inherit' },
      );
    }
    readAsset(tmp, asset);
    mkdirSync(dirname(target), { recursive: true });
    renameSync(part, target);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
prepareRuntime();
console.log('已核对本地语义模型和分词文件。');

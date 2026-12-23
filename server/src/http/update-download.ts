import { createHash, randomUUID } from 'node:crypto';
import { open, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { Response as LocalResponse } from 'express';
import { uiText } from '../languages.js';
import type { UpdateAsset, UpdateSource } from '../shared/updates.js';
import { fetchPublic, responseBytes } from './update-fetch.js';
import { assetUrl } from './update-release.js';

const mirrorPrefix = 'https://gh-proxy.com/';
const assetHosts = new Set(['release-assets.githubusercontent.com', 'objects.githubusercontent.com']);

async function fetchAsset(request: typeof fetch, official: string, source: UpdateSource, signal: AbortSignal) {
  let url = source === 'mirror' ? mirrorPrefix + official : official;
  for (let hop = 0; ; hop++) {
    const response = await fetchPublic(request, url, signal, 'application/octet-stream');
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    await response.body?.cancel();
    const location = response.headers.get('location');
    const next = location && URL.parse(location, url);
    if (
      hop >= 3 ||
      !next ||
      next.protocol !== 'https:' ||
      next.username ||
      next.password ||
      (next.href !== official && !assetHosts.has(next.host))
    ) {
      throw new Error(uiText('安装包跳转地址无效。', 'The installer download redirected to an invalid address.'));
    }
    url = next.href;
  }
}

async function* verifiedBytes(
  response: Response,
  asset: UpdateAsset,
  signal: AbortSignal,
  received: (bytes: number) => void,
) {
  const hash = createHash('sha256');
  for await (const chunk of responseBytes(response, signal, asset.size, true)) {
    hash.update(chunk);
    received(chunk.length);
    yield chunk;
  }
  if (hash.digest('hex') !== asset.sha256) throw new Error(uiText('安装包校验失败。', 'Installer verification failed.'));
}

export async function sendInstaller(
  res: LocalResponse,
  request: typeof fetch,
  version: string,
  asset: UpdateAsset,
  source: UpdateSource,
  signal: AbortSignal,
  received: (bytes: number) => void,
) {
  // 临时文件独占创建，写入与发送共用同一文件句柄。校验完成之前不发送响应头或文件内容。
  const path = join(tmpdir(), 'leafbook-update-' + randomUUID());
  const file = await open(path, 'wx+', 0o600);
  try {
    const response = await fetchAsset(request, assetUrl(version, asset.filename), source, signal);
    await file.writeFile(verifiedBytes(response, asset, signal, received), { signal });
    signal.throwIfAborted();
    res.set({
      'Content-Disposition': 'attachment; filename="' + asset.filename + '"',
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(asset.size),
    });
    // The client finishes at Content-Length. Stop at that same byte instead of
    // waiting for a second asynchronous EOF read before releasing the download slot.
    const verified = file.createReadStream({ start: 0, end: asset.size - 1, autoClose: false });
    await pipeline(verified, res, { signal });
  } finally {
    await file.close();
    await unlink(path);
  }
}

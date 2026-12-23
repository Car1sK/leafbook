import { Readable } from 'node:stream';
import { uiText } from '../languages.js';

// 走项目通过全局 dispatcher 配置的代理。请求头只含公开常量。
export function fetchPublic(request: typeof fetch, url: string, signal: AbortSignal, accept: string) {
  signal.throwIfAborted();
  return request(url, {
    signal,
    redirect: 'manual',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    headers: { 'user-agent': 'LeafBook', accept, 'accept-encoding': 'identity' },
  });
}

export async function* responseBytes(response: Response, signal: AbortSignal, limit: number, exact = false) {
  const length = response.headers.get('content-length');
  const badLength =
    length !== null && (!/^\d+$/.test(length) || (exact ? Number(length) !== limit : Number(length) > limit));
  if (response.status !== 200 || !response.body || badLength) {
    await response.body?.cancel();
    throw new Error(uiText('响应无效。', 'The update server returned an invalid response.'));
  }

  let received = 0;
  for await (const chunk of Readable.fromWeb(response.body, { signal })) {
    received += chunk.byteLength;
    if (received > limit) throw new Error(uiText('响应过大。', 'The update response is too large.'));
    yield chunk as Buffer;
  }
  if (exact && received !== limit) throw new Error(uiText('安装包大小不符。', 'The installer size does not match the expected size.'));
}

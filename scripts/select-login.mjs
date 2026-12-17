import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import {
  componentInfo as release,
  LOGIN_FILE_HINT,
  requireLoginSupport,
  verifyLoginBytes,
  installLoginFile,
  disableLogin,
  readLoginFile,
} from '../server/src/ai/account-install.ts';

function fromFile(path) {
  const stat = statSync(path, { throwIfNoEntry: false });
  if (!stat?.isFile()) throw Error('请选择已下载的 .sb-login 文件。');
  if (stat.size > release.size) throw Error(LOGIN_FILE_HINT);
  return readFileSync(path);
}

async function download() {
  // This code is only in the command-line tool. The HTTP service cannot invoke GitHub CLI.
  try {
    const json = execFileSync(
      'gh',
      ['api', '--hostname', 'github.com', 'repos/' + release.repository + '/git/blobs/' + release.blob],
      {
        windowsHide: true,
        encoding: 'utf8',
        timeout: 60_000,
        maxBuffer: 4 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore'],
        env: { ...process.env, GH_PROMPT_DISABLED: '1' },
      },
    );
    const result = JSON.parse(json);
    if (result.sha === release.blob && result.encoding === 'base64') return Buffer.from(result.content, 'base64');
  } catch {
    /* A public release also works without GitHub CLI. */
  }
  const url =
    'https://raw.githubusercontent.com/' +
    release.repository +
    '/' +
    release.revision +
    '/download/' +
    release.filename;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(45_000), redirect: 'error' });
    if (response.ok && response.body) {
      const chunks = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > release.size) break;
        chunks.push(chunk);
      }
      if (size === release.size) return Buffer.concat(chunks);
    } else await response.body?.cancel();
  } catch {
    /* Never echo network errors or a signed URL. */
  }
  throw Error('未能下载组件。请检查网络后重试，或从设置页下载后选取本地文件。\n' + release.downloadUrl);
}

try {
  const [, , mode, path, ...rest] = process.argv;
  if (mode === 'disable') {
    disableLogin();
    console.log('已停用 ChatGPT 登录。重启 LeafBook 后生效。账号与书库保留。');
  } else if (mode === 'enable' && !rest.length) {
    requireLoginSupport();
    console.log('可选 ChatGPT 组件仅限许可允许的非商业用途。许可见 ' + release.licenseUrl);
    const bytes = path ? fromFile(path) : (readLoginFile(undefined, 'activate').bytes ?? (await download()));
    verifyLoginBytes(bytes);
    installLoginFile(bytes);
    console.log('组件校验和安装完成。请启动或重启 LeafBook，在设置中选择「ChatGPT 账号登录」。');
  } else throw Error('请使用 npm run enable:chatgpt，可在 -- 后指定一个登录文件。');
} catch (error) {
  console.error(error?.code ? '无法读写组件文件，请检查文件位置和目录权限。' : error.message);
  process.exitCode = 1;
}

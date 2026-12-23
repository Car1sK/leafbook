import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, parse, resolve, sep } from 'node:path';
import { uiText } from '../languages.js';
import { CompanionError } from '../shared/companion.js';
import { redact } from './companion.js';

const maxBytes = 256 * 1024;
const maxItems = 60;
const maxLength = 480;
const unsafe = '请使用本机的普通文件，不能通过链接读取记忆摘要。';
const changed = '记忆摘要已变化，请重新加载。';

const maskLabel = /〔(?:已遮盖|Redacted)〕/gi;
// Mask the complete path before redact() shortens home directories to a marker.
const quotedPath = /(["'`])(?:(?:[a-z]:|~)[\\/]|\\\\|\/)[^"'`\n]+\1/gi;
const pathOrUrl =
  /(?:\b(?:https?|file):\/\/|(?:\b[a-z]:|~)[\\/]|\\\\|(?<![\p{L}\p{N}_.])\/)[^\s"'`<>()\[\]，。、；！？,;]+(?:[ \t]+[^\s"'`<>()\[\]，。、；！？,;\\/]+[\\/][^\s"'`<>()\[\]，。、；！？,;]*)*/giu;
const namedId =
  /\b(?:thread|turn|rollout|session|run|trace|agent|project|task)[_ -]?id["'`]?[ \t]*[:=：][ \t]*["'`]?[\w./:-]+["'`]?/gi;
const opaqueId =
  /\b(?:[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}|[\da-f]{16,64}|(?:call|msg|turn|thread|session|rollout)_[\w-]{8,})\b/gi;
const hiddenBlock =
  /<(system|developer|instructions|environment_context|tool_result|tool_response|permissions|skill|subagent_notification)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi;
const genericHeading =
  /^(?:memory[ _-]?summary|user profile|user preferences|general tips|what['’]s in memory|older memory topics|\d{4}-\d\d-\d\d|记忆摘要|用户画像|用户偏好|通用建议|记忆索引)$/i;
const instructions =
  /^(?:(?:system|developer|assistant|codex|tools?|metadata)\s*(?:[:：]|$)|(?:(?:system|developer|agent) )?(?:prompts?|instructions?)\b|AGENTS\.md\b|you (?:are|must)\b|ignore (?:all )?(?:previous|prior|above) instructions|系统(?:提示词?|指令)|开发者指令|提示词|请?忽略.*(?:指令|提示))/i;
const metadata =
  /^(?:(?:cwd|updated_at|rollout_path|rollout_summary_files|keywords|authorization|cookie|set-cookie)\s*[:=：]|rollout_summaries[\\/]|(?:MEMORY|memory_summary)\.md\b)/i;

function useful(text: string) {
  return (
    /[\p{L}\p{N}]/u.test(text.replace(maskLabel, '')) && !instructions.test(text) && !metadata.test(text)
  );
}

export function previewMemory(raw: string) {
  let redactions = 0;
  const mask = () => {
    redactions++;
    return uiText('〔已遮盖〕', '〔Redacted〕');
  };
  let truncated = raw.length > maxBytes;
  const text = raw
    .slice(0, maxBytes)
    .replace(/\r\n?/g, '\n')
    .replace(hiddenBlock, '\n')
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '\n')
    .replace(quotedPath, mask)
    .replace(pathOrUrl, mask)
    // Normalize formatted field names before masking, preserving code fences.
    .replace(/\*\*|(?<!`)`(?!`)/g, '')
    .replace(namedId, mask)
    .replace(opaqueId, mask)
    .replace(/\bapi[ \t]+key(?=["']?[ \t]*[:=：])/gi, 'api_key');
  // Redact before segmenting so private key blocks cannot become separate items.
  const lines = redact(text, mask).split('\n');
  const items: string[] = [];
  const headings: string[] = [];
  let skipLevel = 7;
  let fence = '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim().replace(/^>\s*/, '');
    if (fence) {
      if (line.startsWith(fence)) fence = '';
      continue;
    }
    if (line.startsWith('```') || line.startsWith('~~~')) {
      fence = line.slice(0, 3);
      continue;
    }
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) {
      const level = heading[1]!.length;
      if (level > skipLevel) continue;
      const title = heading[2]!.replace(/\s+#+$/, '').trim();
      skipLevel = instructions.test(title) ? level : 7;
      headings.length = level - 1;
      if (useful(title) && !genericHeading.test(title)) headings.push(title);
      continue;
    }
    if (skipLevel < 7) continue;
    let body = line.replace(/^(?:[-*+•]|\d+[.)])\s+(?:\[[ xX]\]\s*)?/, '').trim();
    if (!useful(body) || /^v\d+(?:\.\d+)*$/i.test(body)) continue;

    // Codex indexes use a topic and keywords followed by an indented summary.
    // Keep that summary with its topic, never with an adjacent list item.
    while (i + 1 < lines.length) {
      const detail = /^\s+[-*+]\s+(desc|learnings)\s*:\s*(.+)$/i.exec(lines[i + 1]!);
      if (!detail) break;
      i++;
      if (detail[1]!.toLowerCase() === 'desc') body = body.replace(/[:：].*$/, '');
      if (useful(detail[2]!)) body += ' ' + detail[2]!.trim();
    }
    if (items.length === maxItems) {
      truncated = true;
      break;
    }
    const context = headings.filter(Boolean).join(' · ');
    const item = context ? context + ' · ' + body : body;
    if (item.length > maxLength) truncated = true;
    items.push(item.slice(0, maxLength).replace(/[\uD800-\uDBFF]$/, ''));
  }
  return { items, truncated, redactions };
}

async function readSummary(root: string, signal: AbortSignal) {
  // Reject shares and device namespaces before any filesystem access.
  if (!isAbsolute(root) || /^[\\/]{2}/.test(root)) throw new CompanionError(unsafe);
  const dir = resolve(root);
  if (
    process.platform === 'win32' &&
    (!/^[a-z]:\\/i.test(dir) ||
      /:|[. ](?:\\|$)/.test(dir.slice(2)) ||
      /\\(?:con|prn|aux|nul|com\d|lpt\d)(?:[.\\]|$)/i.test(dir))
  )
    throw new CompanionError(unsafe);

  let parent = parse(dir).root;
  for (const name of dir.slice(parent.length).split(sep)) {
    signal.throwIfAborted();
    parent = join(parent, name);
    const info = await lstat(parent);
    if (info.isSymbolicLink() || !info.isDirectory()) throw new CompanionError(unsafe);
  }
  signal.throwIfAborted();
  const path = join(dir, 'memory_summary.md');
  const info = await lstat(path, { bigint: true });
  if (info.isSymbolicLink() || !info.isFile() || info.nlink !== 1n) throw new CompanionError(unsafe);
  if (info.size > maxBytes) throw new CompanionError('记忆摘要过大，请粘贴需要的部分。');

  // Pin the checked file and bound the read even if it grows after lstat.
  signal.throwIfAborted();
  const file = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const current = await file.stat({ bigint: true });
    if (!current.isFile() || current.nlink !== 1n || current.dev !== info.dev || current.ino !== info.ino)
      throw new CompanionError(unsafe);
    if (current.size !== info.size) throw new CompanionError(changed);
    const data = Buffer.alloc(Number(info.size) + 1);
    let offset = 0;
    while (offset < data.length) {
      signal.throwIfAborted();
      const { bytesRead } = await file.read(data, offset, data.length - offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== data.length - 1) throw new CompanionError(changed);
    const bytes = data.subarray(0, offset);
    if (bytes.includes(0)) throw new CompanionError('记忆摘要需要是纯文本。');
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } finally {
    await file.close();
  }
}

// root is a test fixture directory. The HTTP layer never supplies a path.
export async function readMemoryPreview(signal: AbortSignal, root?: string) {
  try {
    signal.throwIfAborted();
    root ??= (process.env.CODEX_HOME || join(homedir(), '.codex')) + sep + 'memories';
    const raw = await readSummary(root, signal);
    signal.throwIfAborted();
    return previewMemory(raw);
  } catch (error) {
    if (signal.aborted) throw new CompanionError('已取消读取记忆摘要。');
    if (error instanceof CompanionError) throw error;
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      throw new CompanionError('未找到本机 Codex 记忆摘要，可以直接粘贴记忆。');
    throw new CompanionError('无法读取本机 Codex 记忆摘要，请检查文件或直接粘贴记忆。');
  }
}

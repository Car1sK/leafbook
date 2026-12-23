import { createHash } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, extname, join, parse, relative, resolve, sep } from 'node:path';
import type { BookSourceMeta, LocalFilePreviewItem } from '../types.js';
import { SourceError } from './source-text.js';

export function sourceContentHash(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex').slice(0, 16);
}

function expandUserPath(inputPath: string): string {
  const cleaned = inputPath.trim().replace(/^["']|["']$/g, '');
  if (cleaned === '~') return homedir();
  if (cleaned.startsWith('~/') || cleaned.startsWith('~\\')) {
    return join(homedir(), cleaned.slice(2));
  }
  return cleaned;
}

const MAX_LOCAL_FILE_BYTES = 5 * 1024 * 1024; // 5 MB text/code limit per file
const MAX_BROWSE_ENTRIES = 120;
const MAX_BROWSE_DEPTH = 4;

const ALLOWED_EXTENSIONS = new Set([
  '.gd', '.tscn', '.tres', '.cfg', '.ini', '.shader', '.gdshader',
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '.jsonc',
  '.py', '.pyi', '.rs', '.go', '.java', '.kt', '.kts', '.scala',
  '.c', '.h', '.cpp', '.cc', '.cxx', '.hpp', '.hh', '.cs', '.fs',
  '.rb', '.php', '.swift', '.lua', '.zig', '.nim', '.r', '.jl', '.dart',
  '.sh', '.bash', '.zsh', '.ps1', '.bat', '.cmd', '.sql', '.graphql', '.proto',
  '.html', '.htm', '.css', '.scss', '.less', '.vue', '.svelte', '.xml', '.svg',
  '.yaml', '.yml', '.toml', '.md', '.mdx', '.txt', '.rst', '.tex', '.org', '.csv', '.tsv',
  '.gradle', '.cmake', '.mk',
]);

const ALLOWED_FILENAMES = new Set([
  'dockerfile', 'makefile', 'cmakelists.txt', 'rakefile', 'gemfile', 'procfile', 'readme', 'license',
]);

const SKIPPED_DIRS = new Set([
  'node_modules', '.git', '.hg', '.svn', 'dist', 'build', 'out', 'target',
  '.godot', '.import', '__pycache__', '.venv', 'venv', '.next', '.nuxt', '.cache',
  'coverage', 'vendor', 'bin', 'obj', '.idea', '.vscode',
]);

const SENSITIVE_NAME_PATTERNS = [
  /^\.env($|\.)/i,
  /\.(pem|key|p12|pfx|jks|keystore|kdbx|sqlite|sqlite3|db|enc\.json)$/i,
  /^(id_rsa|id_ed25519|id_dsa|id_ecdsa)(\.|$)/i,
  /^\.(npmrc|netrc|pypirc|aws|docker)/i,
  /^(?:chatgpt-(?:auth|host)|auth|tokens?|keys?|\.study-book-server)\.json$/i,
  /(^|[._-])(secret|secrets|credential|credentials|password|passwd|private[_-]?key|api[_-]?key|access[_-]?token|refresh[_-]?token)([._-]|$)/i,
];
const PRIVATE_DIR = /^(?:\.ssh|\.aws|\.azure|\.gnupg|\.kube|\.docker|\.git|\.env(?:\..*)?|\.secrets?|\.credentials?|secrets?|credentials?)$/i;
const PRIVATE_PATH = /(?:^|\/)(?:\.config\/(?:gh|gcloud|study-book)|(?:library\/application support|appdata\/local)\/studybook)(?:\/|$)/i;
const privateFile = () => new SourceError('出于安全保护，不能读取凭据目录、密钥或数据库文件。',
  'For your security, LeafBook cannot read credential folders, keys or database files.');
const linkedFile = () => new SourceError('为保护本地文件，请直接选择原文件或目录，不能通过链接读取。',
  'For your security, select the original file or folder directly. LeafBook cannot follow links.');
const fileChanged = () => new SourceError('文件已变化，请重新选择。', 'The file has changed. Select it again.');
const readFailure = () => new SourceError('读取文件内容失败。', 'Could not read the file. Check that you have permission to open it.');

// An application can use a different directory from the platform default. Protect
// all active stores, including when BookStore refreshes old sources automatically.
const credentialDirs = new Set<string>();
export function protectCredentialDirectory(directory: string) {
  credentialDirs.add(resolve(directory));
}

function pathKey(path: string) {
  const normalized = path.split(sep).join('/');
  return process.platform === 'linux' ? normalized : normalized.normalize('NFC').toLowerCase();
}

async function protectedPaths() {
  const home = homedir();
  const dirs = new Set(credentialDirs);
  if (process.env.STUDY_BOOK_SECRET_DIR) dirs.add(resolve(process.env.STUDY_BOOK_SECRET_DIR));
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    dirs.add(resolve(process.env.LOCALAPPDATA, 'StudyBook'));
  } else if (process.platform === 'darwin') {
    dirs.add(join(home, 'Library', 'Application Support', 'StudyBook'));
  } else {
    dirs.add(join(home, '.config', 'study-book'));
  }
  // A configured directory may itself be a symlink, or created after startup.
  const paths = new Set<string>();
  for (const dir of dirs) {
    paths.add(pathKey(dir));
    try {
      paths.add(pathKey(await realpath(dir)));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw privateFile();
    }
  }
  return paths;
}

function isPrivate(path: string, protectedDirs: Set<string>) {
  const key = pathKey(path);
  if (PRIVATE_PATH.test(key) || key.split('/').some(part => PRIVATE_DIR.test(part))) return true;
  for (const dir of protectedDirs) {
    if (key === dir || key.startsWith(dir.endsWith('/') ? dir : dir + '/')) return true;
  }
  return false;
}

// Directory scans only need to know whether to skip a file.
function fileProblem(path: string): (() => SourceError) | undefined {
  const name = basename(path).toLowerCase();
  if (SENSITIVE_NAME_PATTERNS.some(pattern => pattern.test(name))) return privateFile;
  const ext = extname(name);
  if (!ALLOWED_EXTENSIONS.has(ext) && !ALLOWED_FILENAMES.has(name)) {
    return () => new SourceError('暂不支持该文件类型（' + (ext || '无扩展名') + '），仅支持纯文本与源代码文件。',
      `Unsupported file type (${ext || 'no extension'}). Choose a plain text or source code file.`);
  }
}

function hasCredentialData(path: string, text: string) {
  if (/^-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/m.test(text)) return true;
  // Copies of settings and account records can be renamed. Match literal
  // values in data files, leaving source code and documentation usable.
  if (!/\.(?:jsonc?|txt|ya?ml|toml|ini|cfg)$/i.test(path)) return false;
  if (/\.(?:ya?ml|toml|ini|cfg|txt)$/i.test(path)) {
    // Match literal configuration entries only. Keep references to environment variables usable.
    const assignment = /^[ \t]*(?:-[ \t]+)?(?:[\w-]+\.)*["']?(?:api[_-]?key|access[_-]?token|refresh[_-]?token|private[_-]?key|client[_-]?secret|password)["']?[ \t]*[:=][ \t]*(.*)$/gim;
    for (const [, value] of text.matchAll(assignment)) {
      const raw = (value ?? '').trim();
      if (!raw || /^[#;]/.test(raw) || /^(?:""|'')$/.test(raw)) continue;
      if (!/^["']?\$(?:\{[\w.:-]+\}|[A-Za-z_]\w*)["']?(?:[ \t]+[#;].*)?$/.test(raw)) return true;
    }
  }
  return /"(?:api[_-]?key|access[_-]?token|refresh[_-]?token|private[_-]?key|client[_-]?secret)"\s*:\s*"[^"\s$]/i.test(text)
    || (/"ciphertext"\s*:\s*"[^"]/.test(text) && /"(?:provider|encryptedBy)"\s*:/.test(text))
    || /"proxyUrl"\s*:\s*"(?:https?:\/\/)?[^"\/\s@]+@/i.test(text);
}

function localPath(input: string) {
  const path = expandUserPath(input);
  if (!path) throw new SourceError('请输入本地文件或目录的完整路径。', 'Enter the full path to a local file or folder.');
  const abs = resolve(path);
  // No network shares, device namespaces, alternate data streams or ambiguous names.
  if (process.platform === 'win32' && (!/^[a-z]:\\/i.test(abs) || /:|[. ](?:\\|$)/.test(abs.slice(2)))) {
    throw new SourceError('请选择本机磁盘上的普通文件或目录。', 'Choose a regular file or folder on a local drive.');
  }
  return abs;
}

async function checkedPath(path: string, protectedDirs: Set<string>) {
  if (isPrivate(path, protectedDirs)) throw privateFile();
  // macOS exposes system-owned /var and /tmp under /private. Check the full
  // canonical prefix without granting the same exception to arbitrary links.
  const physical = process.platform === 'darwin' && /^\/(?:var|tmp)\//.test(path)
    ? '/private' + path
    : path;
  const root = parse(physical).root;
  let current = root;
  let info: BigIntStats | undefined;
  for (const name of physical.slice(root.length).split(sep)) {
    current = join(current, name);
    info = await lstat(current, { bigint: true });
    if (info.isSymbolicLink()) throw linkedFile();
  }
  const actual = await realpath(path);
  if (isPrivate(actual, protectedDirs)) throw privateFile();
  if (pathKey(physical) !== pathKey(actual)) {
    if (process.platform !== 'win32' || !/~\d/.test(path)) throw linkedFile();
    const longName = await lstat(actual, {bigint:true});
    if (longName.isSymbolicLink() || longName.dev !== info!.dev || longName.ino !== info!.ino) {
      throw linkedFile();
    }
    if (longName.isFile() && fileProblem(actual)) throw privateFile();
  }
  if (info!.isFile() && info!.nlink !== 1n) throw linkedFile();
  return info!;
}

async function readCheckedFile(path: string, st: BigIntStats) {
  if (!st.isFile()) throw new SourceError('请勾选具体的普通文件。', 'Select a regular file.');
  const problem = fileProblem(path);
  if (problem) throw problem();
  if (st.size === 0n) throw new SourceError('文件为空。', 'The file is empty.');
  if (st.size > MAX_LOCAL_FILE_BYTES) throw new SourceError('单个本地文本或代码文件请控制在 5 MB 以内。',
    'Each local text or code file must be 5 MB or smaller.');

  // Pin the object we checked. Never reopen by name or follow a replacement
  // link between checking size/identity and reading the preview or source.
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const opened = await file.stat({ bigint: true });
    if (!opened.isFile() || opened.nlink !== 1n || opened.dev !== st.dev || opened.ino !== st.ino) {
      throw linkedFile();
    }
    if (opened.size !== st.size) throw fileChanged();
    const raw = Buffer.alloc(Number(st.size) + 1);
    let offset = 0;
    while (offset < raw.length) {
      const { bytesRead } = await file.read(raw, offset, raw.length - offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== raw.length - 1) throw fileChanged();
    if (raw.subarray(0, offset).includes(0)) throw new SourceError('检测到二进制内容，仅支持纯文本与代码文件。',
      'This file contains binary data. Choose a plain text or source code file.');
    const text = raw.toString('utf8', 0, offset).replace(/\r\n?/g, '\n');
    if (hasCredentialData(path, text)) throw privateFile();
    return text;
  } finally {
    await file.close();
  }
}

function lineCount(text: string) {
  let count = 1;
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) count++;
  return count;
}

function previewItem(path: string, root: string, sizeBytes = 0): LocalFilePreviewItem {
  return { path, name: basename(path), relativePath: relative(root, path) || basename(path),
    sizeBytes, ext: extname(path).toLowerCase(), readable: false };
}

async function inspectSingleFile(path: string, root: string, st: BigIntStats) {
  const item = previewItem(path, root, Number(st.size));
  try {
    const text = await readCheckedFile(path, st);
    item.readable = true;
    item.lineCount = lineCount(text);
    item.previewSnippet = text.split('\n', 4).join('\n').trim().slice(0, 220);
  } catch (error) {
    item.reason = error instanceof SourceError ? error.message : readFailure().message;
  }
  return item;
}

export async function previewLocalPath(inputPath: string) {
  const abs = localPath(inputPath);
  const protectedDirs = await protectedPaths();
  const items: LocalFilePreviewItem[] = [];
  const result = { resolvedPath: abs, isDirectory: false, items, truncated: false };
  let st;
  try {
    st = await checkedPath(abs, protectedDirs);
  } catch (error) {
    if (!(error instanceof SourceError)) throw new SourceError('找不到路径或无读取权限。',
      'The path was not found or you do not have permission to read it.');
    items.push({ ...previewItem(abs, dirname(abs)), reason: error.message });
    return result;
  }
  if (st.isFile()) {
    items.push(await inspectSingleFile(abs, dirname(abs), st));
    return result;
  }
  if (!st.isDirectory()) throw new SourceError('仅支持本地普通文件或文件夹路径。', 'Choose a regular local file or folder.');
  result.isDirectory = true;

  async function walk(dir: string, depth: number): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => {
      throw new SourceError('无法读取目录，请检查读取权限。', 'Could not read the folder. Check your access permissions.');
    });
    entries.sort((a, b) => Number(a.isDirectory()) - Number(b.isDirectory()) || a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (items.length >= MAX_BROWSE_ENTRIES) {
        result.truncated = true;
        return;
      }
      if (entry.isSymbolicLink()) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth >= MAX_BROWSE_DEPTH || SKIPPED_DIRS.has(entry.name.toLowerCase()) || entry.name.startsWith('.')) continue;
        const sub = await checkedPath(full, protectedDirs).catch(() => undefined);
        if (sub?.isDirectory()) await walk(full, depth + 1).catch(() => undefined);
      } else if (entry.isFile() && !fileProblem(full)) {
        const file = await checkedPath(full, protectedDirs).catch(() => undefined);
        if (file?.isFile()) items.push(await inspectSingleFile(full, abs, file));
      }
    }
  }

  await walk(abs, 0);
  return result;
}

async function readSource(abs: string, st: BigIntStats, customTitle?: string) {
  const content = (await readCheckedFile(abs, st)).trimEnd();
  if (content.trim().length < 5) throw new SourceError('文件有效正文过短。', 'The file contains too little text to import.');
  return {
    title: (customTitle?.trim() || basename(abs)).slice(0, 100),
    origin: abs,
    content,
    meta: {
      mtimeMs: Math.round(Number(st.mtimeNs) / 1e6),
      contentHash: sourceContentHash(content),
      lineCount: lineCount(content),
    },
  };
}

export async function readLocalFileForSource(inputPath: string, customTitle?: string) {
  const path = localPath(inputPath);
  try {
    const st = await checkedPath(path, await protectedPaths());
    return await readSource(path, st, customTitle);
  } catch (error) {
    if (error instanceof SourceError) throw error;
    throw readFailure();
  }
}

export async function checkLocalFileChanged(
  originPath: string,
  prevMeta?: BookSourceMeta,
): Promise<{ changed: false } | { changed: true; content: string; meta: BookSourceMeta }> {
  try {
    const path = localPath(originPath);
    const st = await checkedPath(path, await protectedPaths());
    if (prevMeta?.mtimeMs === Math.round(Number(st.mtimeNs) / 1e6)) return { changed: false };
    const fresh = await readSource(path, st);
    if (prevMeta?.contentHash === fresh.meta.contentHash) return { changed: false };
    return { changed: true, content: fresh.content, meta: fresh.meta };
  } catch {
    return { changed: false };
  }
}

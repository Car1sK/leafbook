import { decodedSourceName, sourceTitle } from './source-name.js';
import { buildChunksForSource, spreadIndexes } from './source-chunks.js';
import { extractPdfTextWithMeta } from './pdf-parser.js';
import { parseDocument } from './document-parser.js';
import { MAX_HTML_BYTES } from './html-parser.js';
import { SourceError, sourceLabel, sourceLimitError } from './source-text.js';
import { passageText } from '../shared/page-text.js';
import { searchTerms } from '../shared/search-terms.js';
import { aborted } from 'node:util';
import { parseWebUrl, resolvePublicUrl } from '../http/public-url.js';
import { sourceDispatcher } from '../http/proxy.js';
import type { Book, BookSource, BookSourceKind, BookSourceProvenance, BookSourceMeta, NodeCitation } from '../types.js';

export { extractPdfTextWithMeta };
export { extractTextFromHtml } from './html-parser.js';
export { assertSafePublicUrl, isPrivateOrLoopbackIp } from '../http/public-url.js';
export { cleanExtractedText, MAX_SOURCE_CHARS, sourceLabel } from './source-text.js';
import { MAX_AUTO_SOURCES_PER_BOOK, MAX_SOURCES_PER_BOOK } from '../source-limits.js';
export { MAX_AUTO_SOURCES_PER_BOOK, MAX_SOURCES_PER_BOOK };
import { readerSelection } from './review-materials.js';

export const SOURCE_PRIORITY = { user: 1.35, 'auto-primary': 1, 'auto-secondary': 0.72 } as const;

export function assertSourceCapacity(sources: readonly { provenance?: string }[]): void {
  const userCount = sources.filter(s => !s.provenance || s.provenance === 'user').length;
  if (userCount > MAX_SOURCES_PER_BOOK) throw sourceLimitError(MAX_SOURCES_PER_BOOK, true);
  if (sources.length - userCount > MAX_AUTO_SOURCES_PER_BOOK) throw sourceLimitError(MAX_AUTO_SOURCES_PER_BOOK, false);
}

export const DEFAULT_SOURCE_CONTEXT_BUDGET = 10_000;
export function chapterSourceBudget(book: Pick<Book, 'learningMode'>): number {
  return book.learningMode === 'review' ? 18_000 : DEFAULT_SOURCE_CONTEXT_BUDGET;
}
const MAX_FETCH_BYTES = 15 * 1024 * 1024; // Remote PDF and plain text. HTML also needs space for its tree.
const FETCH_TIMEOUT_MS = 15_000;

export function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&hellip;/gi, '…')
    .replace(/&ldquo;/gi, '“')
    .replace(/&rdquo;/gi, '”')
    .replace(/&lsquo;/gi, '‘')
    .replace(/&rsquo;/gi, '’')
    .replace(/&laquo;/gi, '«')
    .replace(/&raquo;/gi, '»')
    .replace(/&middot;/gi, '·')
    .replace(/&times;/gi, '×')
    .replace(/&copy;/gi, '©')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    });
}

export async function extractPdfText(buffer: Buffer): Promise<string> {
  const { content } = await extractPdfTextWithMeta(buffer);
  return content;
}

async function readResponseWithLimit(response: Response, maxBytes: number): Promise<ArrayBuffer> {
  const limit = Math.round(maxBytes / 1024 / 1024);
  const reader = response.body?.getReader();
  if (!reader) {
    const ab = await response.arrayBuffer();
    if (ab.byteLength > maxBytes) throw new SourceError(`目标资料体积超过 ${limit}MB 限制。`, `This source exceeds the ${limit} MB limit.`);
    return ab;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value?.byteLength) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new SourceError(`目标网页或文档体积超过 ${limit}MB 限制。`, `This page or document exceeds the ${limit} MB limit.`);
    }
    chunks.push(value);
  }
  // Own a single transferable buffer, independent of pooled network chunks.
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes.buffer;
}

async function downloadWebSource(rawUrl: string, signal: AbortSignal, acceptUrl?: (url: string) => boolean) {
  let url = parseWebUrl(rawUrl);
  for (let hop = 0; ; hop++) {
    signal.throwIfAborted();
    if (acceptUrl && !acceptUrl(url.href)) throw new SourceError('此地址不在允许的资料来源范围内。', 'This URL is outside the list of allowed sources.');
    // 系统解析接口不接收 signal，取消后即使解析稍后完成也不能继续连接。
    const lookup = await Promise.race([resolvePublicUrl(url), aborted(signal, url)]);
    if (signal.aborted || !lookup) throw signal.reason;
    const dispatcher = sourceDispatcher(lookup);
    try {
      const response = await fetch(url.href, {
        redirect: 'manual',
        signal,
        dispatcher,
        headers: {
          'User-Agent': 'StudyBook/1.0 (Personal Learning Reference Fetcher)',
          Accept: 'text/html,text/markdown,text/plain,application/pdf;q=0.9,*/*;q=0.5',
        },
      });
      if (response.ok) {
        const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
        const format = contentType.includes('application/pdf') || url.pathname.toLowerCase().endsWith('.pdf')
          ? 'pdf' : contentType.includes('text/html') || contentType.includes('application/xhtml') ? 'html' : 'text';
        const buf = await readResponseWithLimit(response, format === 'html' ? MAX_HTML_BYTES : MAX_FETCH_BYTES);
        return { currentUrl: url, format, buf } as const;
      }

      await response.body?.cancel();
      if (![301, 302, 303, 307, 308].includes(response.status)) {
        throw new SourceError(`抓取网页失败（HTTP ${response.status}），如果页面需要登录或有反爬限制，可以直接复制正文后粘贴。`,
          `Could not download the page (HTTP ${response.status}). If it requires a login or blocks automated access, copy and paste the text instead.`);
      }
      if (hop >= 3) throw new SourceError('网页跳转次数过多，请使用最终页面的链接。', 'Too many redirects. Use the link to the final page.');
      const location = response.headers.get('location')?.trim();
      const next = location && URL.parse(location, url.href);
      if (!next) throw new SourceError('网页跳转地址无效，请检查链接。', 'The redirect URL is invalid. Check the link.');
      url = next;
    } finally {
      await dispatcher.destroy();
    }
  }
}

export async function fetchWebSource(
  rawUrl: string,
  customTitle?: string,
  signal?: AbortSignal,
  acceptUrl?: (url: string) => boolean,
): Promise<{ title: string; content: string; origin: string; pageCount?: number; meta?: BookSourceMeta }> {
  const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let downloading = true;
  try {
    const { currentUrl, format, buf } = await downloadWebSource(rawUrl, combined, acceptUrl);
    downloading = false;

    let extractedTitle: string | undefined;
    let content: string;
    let meta: BookSourceMeta = { docFormat: 'web' };

    if (format === 'pdf') {
      const pdf = await parseDocument({ format, bytes: new Uint8Array(buf), title: '' }, signal);
      content = pdf.content;
      meta = pdf.meta;
      extractedTitle = decodedSourceName(currentUrl.pathname.split('/').pop(), currentUrl.hostname);
    } else {
      const parsed = await parseDocument({ format, bytes: buf }, signal);
      extractedTitle = parsed.title;
      content = parsed.content;
    }

    if (signal?.aborted) throw new SourceError('已取消抓取网页。', 'Page download canceled.');
    if (content.length < 20) {
      throw new SourceError('该网页未能提取出有效正文（可能是纯前端动态渲染或需要登录），建议直接复制正文后粘贴。',
        'Could not extract enough text. The page may load dynamically or require a login. Copy and paste the text instead.');
    }

    const fallbackTitle = extractedTitle || currentUrl.hostname + (currentUrl.pathname !== '/' ? currentUrl.pathname.slice(0, 40) : '');
    const title = sourceTitle(customTitle?.trim() || fallbackTitle, currentUrl.hostname);
    return { title, content, origin: currentUrl.toString(), meta, ...(meta.pageCount ? { pageCount: meta.pageCount } : {}) };
  } catch (error) {
    if (signal?.aborted) throw new SourceError('已取消抓取网页。', 'Page download canceled.');
    if (downloading && timeout.aborted) {
      throw new SourceError('抓取网页超时（15 秒），请检查网络或改用粘贴文本。',
        'The page download timed out after 15 seconds. Check your connection or paste the text instead.');
    }
    if (error instanceof SourceError) throw error;
    // Fetch and response stream errors may include private URLs or proxy credentials.
    if (downloading) throw new SourceError('无法连接目标网页，请检查网址、网络或代理设置。',
      'Could not connect to the page. Check the URL, your network connection or your proxy settings.');
    throw new SourceError('网页解析失败，请复制正文后粘贴。', 'Could not read the page. Copy and paste the text instead.');
  }
}

/**
 * Lightweight bilingual ZH <-> EN expansion dictionary so Chinese study queries
 * reliably recall English PDFs, official docs, and source code via SQLite FTS5.
 */
const BILINGUAL_SYNONYMS: Array<[RegExp, string]> = [
  [/信号|事件/, 'signal emit connect event callback listener'],
  [/生命周期|初始化|就绪/, 'lifecycle _ready _process _enter_tree _exit_tree init mount'],
  [/协程|异步|等待/, 'coroutine async await promise future yield'],
  [/节点|场景树|子节点/, 'node scene tree child parent get_node'],
  [/碰撞|物理|刚体|区域/, 'collision physics body rigidbody characterbody area2d move_and_slide'],
  [/渲染|着色器|管线|材质/, 'render shader pipeline material canvas draw'],
  [/状态机/, 'state machine fsm transition'],
  [/向量|矩阵|点积|叉积/, 'vector matrix dot cross transform normalized'],
  [/反向传播|梯度|损失函数|激活函数/, 'backpropagation gradient loss activation chain rule'],
  [/注意力|自注意力|变换器/, 'attention self-attention transformer query key value'],
  [/熵|概率|贝叶斯|分布|方差|期望/, 'entropy probability bayes distribution variance expectation'],
  [/闭包|作用域|词法/, 'closure lexical scope'],
  [/所有权|借用|生命周期/, 'ownership borrow lifetime reference'],
  [/指针|引用|内存|堆栈|垃圾回收/, 'pointer reference memory heap stack gc allocation'],
  [/并发|多线程|锁|互斥|死锁/, 'concurrency thread mutex lock deadlock atomic channel'],
  [/索引|事务|数据库|查询|范式/, 'index transaction database sql query btree wal'],
  [/网络|协议|请求|响应|缓存/, 'network http tcp socket request response cache'],
  [/组件|状态|属性|钩子|路由/, 'component state props hook router'],
  [/算法|复杂度|递归|动态规划|贪心/, 'algorithm complexity recursion dynamic programming greedy'],
  [/二叉树|遍历|搜索|最短路径|拓扑/, 'tree traversal bfs dfs shortest path graph'],
  [/哈希|散列|映射|字典/, 'hash map dict table'],
  [/类型|泛型|接口|继承|多态/, 'type generic interface inheritance polymorphism class'],
  [/异常|错误|调试|测试|断言/, 'error exception debug test assert mock'],
  [/函数|方法|参数|返回值|导出/, 'function func def method parameter return export'],
  [/变量|常量|静态|数组|列表/, 'variable var const static array list'],
  [/定时器|计时器|帧率|增量/, 'timer timeout delta fps frame'],
  [/输入|按键|鼠标|交互/, 'input action key mouse event'],
  [/动画|补间|过渡/, 'animation tween lerp'],
  [/音频|声音/, 'audio sound player'],
  [/打包|构建|导出|部署/, 'build export bundle deploy'],
];

export function expandBilingualQuery(queryText: string): string {
  const extras: string[] = [];
  for (const [pattern, expansion] of BILINGUAL_SYNONYMS) {
    if (pattern.test(queryText)) {
      extras.push(expansion);
    }
  }
  if (extras.length === 0) return queryText;
  return `${queryText} ${extras.slice(0, 6).join(' ')}`;
}

function tokenizeQuery(text: string): { phrases: string[]; tokens: string[] } {
  const lower = text.trim().toLowerCase();
  const tokens = new Set<string>();
  const phrases = new Set<string>();

  // The scorer compares literal substrings of the original passage. Account
  // for both Unicode spellings without rewriting the text used for citations.
  function add(target: Set<string>, term: string) {
    target.add(term);
    target.add(term.normalize('NFC'));
    target.add(term.normalize('NFD'));
  }
  for (const term of searchTerms(text)) {
    if (term.length <= 40) add(tokens, term);
  }
  for (const [run] of lower.matchAll(/\p{Script=Han}{2,}|[\p{Script=Hiragana}\p{Script=Katakana}ー]{2,}/gu)) {
    if (run.length <= 12) phrases.add(run);
  }
  for (const [code] of lower.matchAll(/[\p{L}\p{N}\p{M}_@.-]{2,}/gu)) {
    if (code.length <= 40 && /[@.-]/.test(code) && /[\p{L}\p{N}]/u.test(code)) add(phrases, code);
  }
  if (tokens.size && lower.length <= 40 && /\s/.test(lower)) add(phrases, lower);

  return { phrases: [...phrases], tokens: [...tokens] };
}

interface IndexedTextChunk {
  sourceId: string;
  sourceIndex: number;
  sourceTitle: string;
  sourceKind: BookSourceKind;
  sourceOrigin?: string;
  provenance?: BookSourceProvenance;
  authorityLabel?: string;
  chunkIndex: number;
  pageNum?: number;
  lineStart?: number;
  lineEnd?: number;
  heading?: string;
  text: string;
}

type ContextSource = Pick<BookSource, 'title'> & Partial<BookSource>;

function splitSourceWithLocation(source: ContextSource, sourceIndex: number, targetSize = 900): IndexedTextChunk[] {
  return buildChunksForSource(source.content ?? '', targetSize).map(chunk => ({
    ...chunk, sourceIndex, sourceId: source.id ?? `s_${sourceIndex}`, sourceTitle: source.title,
    sourceKind: source.kind ?? 'text', sourceOrigin: source.origin,
    provenance: source.provenance, authorityLabel: source.meta?.authorityLabel,
  }));
}

export function formatCitationTag(
  sourceIndex: number,
  loc: { pageNum?: number; lineStart?: number; lineEnd?: number },
): string {
  if (loc.pageNum !== undefined && loc.pageNum > 0) {
    return `S${sourceIndex}:p${loc.pageNum}`;
  }
  if (loc.lineStart !== undefined && loc.lineStart > 0) {
    const end = loc.lineEnd && loc.lineEnd > loc.lineStart ? `-${loc.lineEnd}` : '';
    return `S${sourceIndex}:L${loc.lineStart}${end}`;
  }
  return `S${sourceIndex}`;
}

export interface ExternalSourceChunkHit {
  sourceId: string;
  sourceTitle: string;
  sourceKind: BookSourceKind;
  sourceOrigin?: string;
  provenance?: BookSourceProvenance;
  authorityLabel?: string;
  chunkIndex: number;
  pageNum?: number;
  lineStart?: number;
  lineEnd?: number;
  heading?: string;
  text: string;
}

export interface GroundedSourceContext {
  reviewFocus?: import('../types.js').ReviewFocus[];
  problemNumbers?: number[];
  locationNotes?: string[];
  promptText: string;
  citations: NodeCitation[];
  usedFts: boolean;
  excerptChars?: number;
  /** The tags actually sent per task. Scope-only material cannot substantiate a worked example. */
  evidence?: Array<{examples:string[]; support:string[]; answers?:string[]; contrasts?:string[]; linkedQuestions?:string[]; unreadable?:string}>;
}

function buildCompactSourceToc(number: (s: ContextSource) => number, sources: ContextSource[], budget: number): string {
  const lines = ['【已挂载参考资料清单】'];
  let remaining = Math.floor(budget * 0.15) - lines[0]!.length;
  for (const source of sources) {
    const detail = source.meta?.pageCount ? source.meta.pageCount + ' 页'
      : source.meta?.lineCount ? source.meta.lineCount + ' 行' : (source.charCount ?? source.content?.length ?? 0) + ' 字';
    const label = sourceLabel(source.provenance, source.meta?.authorityLabel);
    const line = `- [S${number(source)}] ${source.title}（${label}，${detail}）`;
    if (line.length + 1 > remaining) break;
    remaining -= line.length + 1;
    lines.push(line);
  }
  return lines.length === 1 ? '' : lines.join('\n');
}

function excerptHeader(ch: IndexedTextChunk) {
  const tag = formatCitationTag(ch.sourceIndex, ch);
  return `【[${tag}] ${ch.sourceTitle} · ${sourceLabel(ch.provenance, ch.authorityLabel)}${ch.heading ? ` · ${ch.heading}` : ''}】`;
}

export function excerptCost(ch: IndexedTextChunk) {
  return excerptHeader(ch).length + 3 + ch.text.length;
}

// A short slide deck can still overflow after every page gets a heading
// and citation. Only skip retrieval if the *rendered* context fits.
function completeExcerpts(sources: ContextSource[], selected: ContextSource[], budget: number) {
  if (selected.some(s => s.content === undefined)) return;
  const number = (source: ContextSource) => sources.indexOf(source) + 1;
  const toc = buildCompactSourceToc(number, selected, budget);
  const chunks = selected.flatMap(src => splitSourceWithLocation(src, number(src), 1600));
  if (chunks.reduce((size, ch) => size + excerptCost(ch), toc.length) <= budget)
    return renderExcerpts(sources, chunks, budget, false, toc);
}

/**
 * Builds grounded source excerpts with exact stable citation tags (`[S1:p14]` / `[S2:L12-45]`)
 * plus a verified citation registry. Uses SQLite FTS5 hits when provided for large corpora,
 * with bilingual query expansion and reading-order restoration.
 */
export function buildGroundedSourceContext(params: {
  sources: ContextSource[] | undefined;
  queryText: string;
  budgetChars?: number;
  ftsHits?: ExternalSourceChunkHit[];
  sourceIds?: string[];
}): GroundedSourceContext {
  const budgetChars = params.budgetChars ?? DEFAULT_SOURCE_CONTEXT_BUDGET;
  if (!params.sources || params.sources.length === 0) {
    return { promptText: '', citations: [], usedFts: false };
  }
  const allSources = params.sources;
  const sourceNumber = (source: typeof allSources[number]) => allSources.indexOf(source) + 1;
  const ids = params.sourceIds && new Set(params.sourceIds);
  const valid = allSources.filter(s => (s.content?.trim() || s.charCount) && (!ids || (s.id && ids.has(s.id))));
  if (valid.length === 0) {
    return { promptText: '', citations: [], usedFts: false };
  }

  const sourceIndexById = new Map<string, number>();
  valid.forEach(s => {
    if (s.id) sourceIndexById.set(s.id, sourceNumber(s));
  });

  const totalChars = valid.reduce((sum, s) => sum + (s.charCount ?? s.content?.length ?? 0), 0);
  const hitIds = params.ftsHits?.length ? new Set(params.ftsHits.map(hit => hit.sourceId)) : undefined;
  const toc = buildCompactSourceToc(sourceNumber, hitIds ? valid.filter(s => s.id && hitIds.has(s.id)) : valid, budgetChars);

  let selected: IndexedTextChunk[] = [];
  let usedFts = false;
  if (totalChars <= budgetChars && !params.ftsHits?.length) {
    const full = completeExcerpts(allSources, valid, budgetChars);
    if (full) return full;
  }
  if (params.ftsHits?.length) {
    usedFts = true;
    const picked: IndexedTextChunk[] = [];
    let usedChars = toc.length + 40;
    const dedup = new Set<string>();

    for (const hit of params.ftsHits) {
      const sIdx = sourceIndexById.get(hit.sourceId);
      if (sIdx === undefined || (ids && !ids.has(hit.sourceId))) continue;
      const key = `${hit.sourceId}#${hit.chunkIndex}`;
      if (dedup.has(key)) continue;
      dedup.add(key);

      const chunk: IndexedTextChunk = {
        sourceId: hit.sourceId,
        sourceIndex: sIdx,
        sourceTitle: hit.sourceTitle,
        sourceKind: hit.sourceKind,
        ...(hit.sourceOrigin ? { sourceOrigin: hit.sourceOrigin } : {}),
        provenance: hit.provenance ?? allSources[sIdx - 1]?.provenance,
        authorityLabel: hit.authorityLabel ?? allSources[sIdx - 1]?.meta?.authorityLabel,
        chunkIndex: hit.chunkIndex,
        ...(hit.pageNum !== undefined ? { pageNum: hit.pageNum } : {}),
        ...(hit.lineStart !== undefined ? { lineStart: hit.lineStart } : {}),
        ...(hit.lineEnd !== undefined ? { lineEnd: hit.lineEnd } : {}),
        ...(hit.heading ? { heading: hit.heading } : {}),
        text: hit.text,
      };
      const cost = excerptCost(chunk);
      if (picked.length > 0 && usedChars + cost > budgetChars) continue;
      picked.push(chunk);
      usedChars += cost;
      if (usedChars >= budgetChars * 0.92) break;
    }

    // Restore coherent reading order per source
    picked.sort((a, b) => a.sourceIndex - b.sourceIndex || a.chunkIndex - b.chunkIndex);
    selected = picked;
  }

  // Fallback to bilingual in-memory lexical scoring if FTS returned nothing or wasn't provided
  if (selected.length === 0) {
    const expanded = expandBilingualQuery(params.queryText);
    const { phrases, tokens } = tokenizeQuery(expanded);
    const allChunks: IndexedTextChunk[] = [];
    valid.forEach(src => {
      allChunks.push(...splitSourceWithLocation(src, sourceNumber(src)));
    });

    const scored = allChunks.map((chunk, globalOrder) => {
      const lower = passageText(chunk.text).toLowerCase();
      let score = 0;
      for (const phrase of phrases) {
        if (lower.includes(phrase)) score += 4;
      }
      for (const token of tokens) {
        if (lower.includes(token)) {
          score += token.length >= 4 && /^[a-z0-9_@.-]+$/.test(token) ? 3 : 1.5;
        }
      }
      return { chunk, globalOrder, matched: score > 0,
        score: (score + (chunk.chunkIndex === 0 ? 1.5 : 0)) * SOURCE_PRIORITY[chunk.provenance ?? 'user'] };
    });

    scored.sort((a, b) => b.score - a.score || a.globalOrder - b.globalOrder);

    const picked: Array<{ chunk: IndexedTextChunk; globalOrder: number }> = [];
    let usedChars = toc.length + 40;
    const matches = scored.filter(entry => entry.matched);
    const candidates = matches.length ? matches
      : spreadIndexes(allChunks.length, 48).map(globalOrder => ({chunk: allChunks[globalOrder]!, globalOrder}));
    for (const entry of candidates) {
      const cost = excerptCost(entry.chunk);
      if (picked.length > 0 && usedChars + cost > budgetChars) continue;
      picked.push({ chunk: entry.chunk, globalOrder: entry.globalOrder });
      usedChars += cost;
      if (usedChars >= budgetChars * 0.92) break;
    }
    picked.sort((a, b) => a.globalOrder - b.globalOrder);
    selected = picked.map((p) => p.chunk);
  }

  return renderExcerpts(allSources, selected, budgetChars, usedFts, toc);
}

export const scanNotice = ' · 扫描页文字由系统自动识别，数字和公式须核对原页】';

// Both retrieval paths must use the same source numbering, line clipping and citation registry.
export function renderExcerpts(allSources:ContextSource[], selected:IndexedTextChunk[], budgetChars:number, usedFts:boolean, toc=''):GroundedSourceContext {
  const blocks: string[] = toc ? [toc] : [];
  let remaining = budgetChars - toc.length;
  let excerptChars = 0;
  const citations: NodeCitation[] = [];
  const seenTags = new Set<string>();

  for (const ch of selected) {
    const tag = formatCitationTag(ch.sourceIndex, ch);
    const scanned = ch.pageNum !== undefined && allSources[ch.sourceIndex - 1]?.meta?.scanPages?.includes(ch.pageNum);
    const base = excerptHeader(ch);
    const header = scanned ? base.slice(0, -1) + scanNotice : base;
    const room = remaining - header.length - 3;
    if (room <= 0) break;
    if (ch.text.length > room && ch.pageNum === undefined && ch.lineStart !== undefined) {
      ch.lineEnd = ch.lineStart + ch.text.slice(0, room).split('\n').length - 1;
    }
    const boundedTag = formatCitationTag(ch.sourceIndex, ch);
    const excerpt = ch.text.slice(0, room);
    blocks.push(header.replace('[' + tag + ']', '[' + boundedTag + ']') + '\n' + excerpt);
    remaining -= header.length + 3 + excerpt.length;
    excerptChars += excerpt.length;
    if (!seenTags.has(boundedTag)) {
      seenTags.add(boundedTag);
      citations.push({
        tag: boundedTag,
        sourceId: ch.sourceId,
        sourceIndex: ch.sourceIndex,
        ...(allSources[ch.sourceIndex - 1]?.meta?.contentHash
          ? { sourceHash: allSources[ch.sourceIndex - 1]!.meta!.contentHash } : {}),
        sourceTitle: ch.sourceTitle,
        sourceKind: ch.sourceKind,
        ...(ch.sourceOrigin ? { sourceOrigin: ch.sourceOrigin } : {}),
        ...(ch.pageNum !== undefined ? { pageNum: ch.pageNum } : {}),
        ...(ch.lineStart !== undefined ? { lineStart: ch.lineStart } : {}),
        ...(ch.lineEnd !== undefined ? { lineEnd: ch.lineEnd } : {}),
        ...(ch.heading ? { heading: ch.heading } : {}),
        snippet: excerpt.slice(0, 320),
      });
    }
  }

  return { promptText: blocks.join('\n\n'), citations, usedFts, excerptChars };
}

// Recognize explicitly named material before running a global keyword query.
// Constrain the match to the chapter bindings, and distinguish HW3 from HW30, S1 from S10.
function namedReviewMaterial(sources: BookSource[], scope: BookSource[], hint: string, budget: number) {
  const text = hint.normalize('NFKC').toLowerCase();
  const numbered = new Set([...text.matchAll(/(?<![a-z0-9])s([1-9]\d*)(?![a-z0-9])/g)].map(m => Number(m[1])));
  const names = scope.flatMap(source => {
    if (source.provenance && source.provenance !== 'user') return [];
    const index = sources.indexOf(source) + 1;
    const stem = source.title.normalize('NFKC').replace(/\.(pdf|pptx|md|txt)$/i, '').trim().toLowerCase();
    let pos = -1;
    if (stem.length >= 2 && /[\p{L}]/u.test(stem)) {
      while ((pos = text.indexOf(stem, pos + 1)) >= 0) {
        if (/^[a-z0-9]/.test(stem) && /[a-z0-9]/.test(text[pos-1] ?? '')) continue;
        if (/[a-z0-9]$/.test(stem) && /[a-z0-9]/.test(text[pos+stem.length] ?? '')) continue;
        break;
      }
    }
    return pos >= 0 || numbered.has(index) ? [{source, pos:pos < 0 ? Infinity : pos}] : [];
  }).sort((a,b) => a.pos - b.pos).map(match => match.source);
  // A short worksheet or exam-scope note must survive even next to a whole textbook.
  // Leave space for per-page headers. Never materialize an entire large collection.
  let room = budget;
  const complete = names.filter(source => {
    const count = source.charCount ?? source.content?.length ?? 0;
    const units = Math.max(source.meta?.pageCount ?? 0, Math.ceil(count/1600), 1);
    const cost = count + (source.title.length + 100) * (units + 1);
    if (cost > room) return false;
    room -= cost;
    return true;
  });
  return { names, complete };
}

function chapterRetrieval(
  sources: BookSource[],
  queryText: string,
  budget: number,
  refs?: string[],
  hints?: string,
  question?: string,
  restricted = false,
) {
  const preferred = sources.filter(source => refs?.includes(source.id));
  const scope = refs?.length || restricted ? preferred : sources;
  const { names, complete } = hints
    ? namedReviewMaterial(sources, scope, hints, budget)
    : { names: [], complete: [] };
  const group = complete.length ? complete : names.length ? names : scope;
  function request(group: BookSource[], budgetChars: number) {
    return { sources, queryText, budgetChars, sourceIds: group === sources ? undefined : group.map(s => s.id) };
  }
  if (question !== undefined) {
    // A comparison needs the named paper and the student's original task. Only the
    // actual question can add files, never the automatically appended chapter title.
    const {requested,omitted,only} = readerSelection(sources, question);
    const allowed = (s:BookSource) => !omitted.has(sources.indexOf(s)+1);
    const selected = sources.filter((s, i) => requested.has(i+1) && allowed(s));
    const remaining = preferred.filter(s => allowed(s) && !selected.includes(s));
    const balance = !only && selected.length > 0 && remaining.length > 0;
    return {
      primary: request(requested.size ? selected : omitted.size ? scope.filter(allowed) : scope, balance ? Math.floor(budget * 0.6) : budget),
      supplement(primary: GroundedSourceContext) {
        const room = budget - primary.promptText.length - 2;
        if (balance && room > 0) return request(remaining, room);
      },
    };
  }
  return {
    primary: request(group, budget),
    supplement(primary: GroundedSourceContext) {
      const room = budget - primary.promptText.length - 2;
      if (room < 1) return;
      if (names.length) {
        const remainingNames = names.filter(s => !group.includes(s));
        if (remainingNames.length) return request(remainingNames, room);
        if ((primary.excerptChars ?? 0) >= budget * 0.45) return;
        const otherBound = scope.filter(s => !group.includes(s));
        if (otherBound.length) return request(otherBound, room);
        return;
      }
      if (!restricted && preferred.length && (primary.excerptChars ?? 0) < budget * 0.45) {
        const others = sources.filter(source => !preferred.includes(source));
        if (others.length) return request(others, room);
      }
    },
  };
}

export function combineExcerpts(first: GroundedSourceContext, second: GroundedSourceContext): GroundedSourceContext {
  const locationNotes = [...(first.locationNotes ?? []), ...(second.locationNotes ?? [])];
  return { ...first, promptText: [first.promptText, second.promptText].filter(Boolean).join('\n\n'),
    ...(locationNotes.length ? { locationNotes } : {}),
    citations: [...first.citations, ...second.citations], usedFts: first.usedFts || second.usedFts,
    excerptChars: (first.excerptChars ?? 0) + (second.excerptChars ?? 0) };
}

export function reviewSourceHints(book: Book, query: string, summary?: string) {
  if (book.learningMode !== 'review') return;
  return [query, summary, book.focusDirective].filter(Boolean).join('\n');
}

export function chapterExcerpts(book: Book, chapter: Pick<Book['chapters'][number], 'sourceRefs'> & { summary?: string }, query: string): GroundedSourceContext {
  const plan = chapterRetrieval(book.sources ?? [], query, chapterSourceBudget(book), chapter.sourceRefs,
    reviewSourceHints(book, query, chapter.summary));
  const first = buildGroundedSourceContext(plan.primary);
  const extra = plan.supplement(first);
  return extra ? combineExcerpts(first, buildGroundedSourceContext(extra)) : first;
}

export async function groundChapterSources(
  sources: BookSource[], queryText: string, budgetChars: number, sourceRefs: string[] | undefined,
  search: (query: string, ids?: string[]) => Promise<ExternalSourceChunkHit[]>,
  readSmall?: (ids: string[]) => Promise<BookSource[]>,
  hints?: string,
  question?: string,
  restricted = false,
  exact?: (ids: string[] | undefined, budget: number) => GroundedSourceContext | undefined,
  questionsOnly = false,
): Promise<GroundedSourceContext> {
  const plan = chapterRetrieval(sources, queryText, budgetChars, sourceRefs, hints, question, restricted);
  async function retrieve(request: typeof plan.primary, allowExact = true): Promise<GroundedSourceContext> {
    const scope = request.sourceIds && new Set(request.sourceIds);
    const selected = scope ? sources.filter(s => scope.has(s.id)) : sources;
    const total = selected.reduce((sum, s) => sum + (s.charCount ?? s.content?.length ?? 0), 0);
    if (!total) return { promptText: '', citations: [], usedFts: false };
    const rubric = selected.filter(s=>/考纲|大纲|考试范围|复习范围|评分|给分|判分|rubric|marking scheme|exam scope/i.test(s.title));
    if (allowExact && exact && (question !== undefined || !rubric.length || total > request.budgetChars)) {
      const byNumber=exact(request.sourceIds,request.budgetChars);
      if (byNumber) {
        // Named marking guidance can live outside the numbered question
        // and solution documents. Keep it without adding unrelated lectures.
        const rest=rubric.filter(s=>!byNumber.citations.some(c=>c.sourceId===s.id));
        const room=request.budgetChars-byNumber.promptText.length-2;
        if (!questionsOnly && rest.length && room>150 && byNumber.problemNumbers?.length && !/只看|只用|仅限|仅用/.test(question??'')) {
          return combineExcerpts(byNumber,await retrieve({...request,sourceIds:rest.map(s=>s.id),budgetChars:room},false));
        }
        return byNumber;
      }
    }
    let available = sources;
    if (total <= request.budgetChars) {
      if (selected.length <= 30 && readSmall && selected.some(s => s.content === undefined)) {
        const loaded = new Map((await readSmall(selected.map(s => s.id))).map(s => [s.id, s]));
        available = sources.map(s => loaded.get(s.id) ?? s);
      }
      const full = completeExcerpts(available, scope ? available.filter(s => scope.has(s.id)) : available, request.budgetChars);
      if (full) return full;
    }
    const hits = await search(expandBilingualQuery(queryText), request.sourceIds);
    return buildGroundedSourceContext({ ...request, sources: available, ftsHits: hits });
  }
  const first = await retrieve(plan.primary);
  if (exact && first.problemNumbers?.length && question === undefined) return first;
  const extra = plan.supplement(first);
  return extra ? combineExcerpts(first, await retrieve(extra)) : first;
}

/**
 * Backward-compatible helper returning only the prompt excerpt string.
 */
export function selectRelevantSourceContext(
  sources: Array<Pick<BookSource, 'title' | 'content'>> | undefined,
  queryText: string,
  budgetChars = DEFAULT_SOURCE_CONTEXT_BUDGET,
): string {
  return buildGroundedSourceContext({ sources, queryText, budgetChars }).promptText;
}

const INLINE_CITATION_RE = /\[(S(\d+)(?::(?:p(\d+)|L(\d+)(?:-(\d+))?))?)\]/g;

// Transform prose between Markdown code spans, keeping fence contents (including an open fence) opaque.
function mapCitationProse(markdown: string, prose: (part: string, offset: number) => string, code = (part: string) => part): string {
  function inline(part: string, offset: number): string {
    const spans = /(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g;
    let start = 0;
    let output = '';
    for (const match of part.matchAll(spans)) {
      output += prose(part.slice(start, match.index), offset + start) + code(match[0]);
      start = match.index + match[0].length;
    }
    return output + prose(part.slice(start), offset + start);
  }

  const fences = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)/gm;
  let output = '';
  let start = 0;
  let opening: { index: number; marker: string } | undefined;
  for (const match of markdown.matchAll(fences)) {
    const marker = match[1]!;
    if (!opening) {
      if (marker[0] === '`' && match[2]!.includes('`')) continue;
      opening = { index: match.index, marker };
      output += inline(markdown.slice(start, match.index), start);
    } else if (marker.startsWith(opening.marker) && !match[2]!.trim()) {
      start = match.index + match[0].length;
      output += code(markdown.slice(opening.index, start));
      opening = undefined;
    }
  }
  return output + (opening ? code(markdown.slice(opening.index)) : inline(markdown.slice(start), start));
}

export function sanitizeUnverifiedCitations(markdown: string, verifiedTags: Set<string>): string {
  return mapCitationProse(markdown, (prose, offset) => {
    let output = '';
    let start = 0;
    for (const match of prose.matchAll(INLINE_CITATION_RE)) {
      if (verifiedTags.has(match[1]!)) continue;
      output += prose.slice(start, match.index);
      start = match.index + match[0].length;
      let next = start;
      while (prose[next] === ' ' || prose[next] === '\t') next++;
      const following = markdown[offset + next];
      if (following === undefined || /[\r\n，。；：！？、）】》”’.,;:!?)}\]]/.test(following)) {
        output = output.replace(/[ \t]+$/, '');
        start = next;
      } else if ((!output && offset === 0) || /[\r\n]$/.test(output)) {
        start = next;
      } else if (/[ \t]$/.test(output)) {
        output = output.replace(/(\S)[ \t]+$/, '$1 ');
        start = next;
      }
    }
    return output + prose.slice(start);
  });
}

export function verifyAndSanitizeNodeCitations(
  markdown: string,
  availableCitations: NodeCitation[],
  sources?: BookSource[],
): { sanitizedMarkdown: string; verifiedCitations: NodeCitation[] } {
  const verifiedCitations = extractAndVerifyCitations(markdown, availableCitations, sources);
  const verifiedTags = new Set(verifiedCitations.map((citation) => citation.tag));
  return { sanitizedMarkdown: sanitizeUnverifiedCitations(markdown, verifiedTags), verifiedCitations };
}

/**
 * Post-validates inline citation tags emitted by the model against the actual excerpts injected
 * into that turn's prompt, ensuring fabricated page numbers or non-existent sources are NEVER
 * persisted as verified clickable citations.
 */
export function extractAndVerifyCitations(
  markdown: string,
  availableCitations: NodeCitation[],
  sources?: BookSource[],
): NodeCitation[] {
  if (!markdown || !availableCitations.length) {
    return [];
  }
  const outsideCode = mapCitationProse(markdown, (prose) => prose, () => '\n');
  const byTag = new Map<string, NodeCitation>();
  for (const c of availableCitations) {
    byTag.set(c.tag, c);
  }

  const verified: NodeCitation[] = [];
  const seen = new Set<string>();
  INLINE_CITATION_RE.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = INLINE_CITATION_RE.exec(outsideCode)) !== null) {
    const fullTag = match[1]!;
    if (seen.has(fullTag)) continue;

    // 1. Exact match against injected chunk citation
    const exact = byTag.get(fullTag);
    if (exact) {
      seen.add(fullTag);
      verified.push(exact);
      continue;
    }

    // 2. Match same source + same page or contained line range from injected citations
    const sourceIdx = Number(match[2]);
    const pageNum = match[3] ? Number(match[3]) : undefined;
    const lineStart = match[4] ? Number(match[4]) : undefined;
    const lineEnd = match[5] ? Number(match[5]) : lineStart;

    const sameSourceCites = availableCitations.filter((c) => c.sourceIndex === sourceIdx);
    if (pageNum !== undefined) {
      const pageHit = sameSourceCites.find((c) => c.pageNum === pageNum);
      if (pageHit) {
        seen.add(fullTag);
        verified.push({ ...pageHit, tag: fullTag });
      }
      continue;
    }

    if (lineStart !== undefined) {
      const lineHit = sameSourceCites.find(
        (c) =>
          c.lineStart !== undefined &&
          c.lineEnd !== undefined &&
          lineStart >= c.lineStart &&
          (lineEnd ?? lineStart) >= lineStart &&
          (lineEnd ?? lineStart) <= c.lineEnd,
      );
      if (lineHit) {
        seen.add(fullTag);
        verified.push({
          ...lineHit,
          tag: fullTag,
          lineStart,
          ...(lineEnd !== undefined ? { lineEnd } : {}),
        });
      }
      continue;
    }

    // 3. Bare [S1] referencing an actually injected source
    const firstForSource = sameSourceCites[0];
    if (firstForSource) {
      seen.add(fullTag);
      verified.push({ ...firstForSource, tag: fullTag });
      continue;
    }

  }

  return verified;
}

/**
 * Collects mastered concepts across BOTH trunk and leaf nodes of a book so future AI explanations
 * naturally build on what the user already understands instead of re-explaining basics.
 */
export function collectMasteredConcepts(book: Book, excludeNodeId?: string, limit = 24): string[] {
  const seen = new Set<string>();
  const labels: string[] = [];

  for (const chapter of book.chapters) {
    for (const node of Object.values(chapter.nodes)) {
      if (node.id === excludeNodeId) continue;
      if (node.mastery !== 'mastered') continue;
      const label = (node.anchor?.quote || node.title).trim();
      if (!label || seen.has(label)) continue;
      seen.add(label);
      labels.push(label);
      if (labels.length >= limit) return labels;
    }
  }
  return labels;
}

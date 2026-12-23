import { createHash } from 'node:crypto';
import { z } from 'zod';
import { uiText } from '../languages.js';
import { studyText, type Language, type StudyLanguages } from '../shared/language.js';
import type { BookReferenceAnchor, DiscoveredSourceCandidate, DiscoverSourcesResponse } from '../types.js';
import type { AIProviderManager } from './provider.js';
import type { SupplementalSearch } from './web-search.js';
import { sourceTitle } from './source-name.js';
import { authorityText, parseReferenceAnchors } from './reference-anchors.js';
import { studyLanguageInstructions } from './language.js';
import { cleanExtractedText, decodeHtmlEntities, expandBilingualQuery, fetchWebSource, MAX_AUTO_SOURCES_PER_BOOK } from './source-context.js';

type Authority = Pick<DiscoveredSourceCandidate, 'provenance' | 'authorityLabel' | 'domain'>;
type Hint = { url: string; titleHint?: string };
type DiscoveryParams = {
  title: string;
  explanationLanguage?: Language;
  preferredReference?: string;
  aiProvider?: Pick<AIProviderManager, 'streamText'>;
  fetchImpl?: typeof fetch;
  webFetcher?: typeof fetchWebSource;
  supplementalSearch?: SupplementalSearch;
  excludeUrls?: string[];
  primaryOnly?: boolean;
  signal?: AbortSignal;
};

const BLOCKED = 'csdn.net jianshu.com zhihu.com baidu.com jb51.net cnblogs.com 51cto.com runoob.com w3cschool.cn medium.com towardsdatascience.com geeksforgeeks.org tutorialspoint.com javatpoint.com scribd.com chegg.com coursehero.com youtube.com bilibili.com reddit.com quora.com stackoverflow.com'.split(' ');
const TEXTBOOKS = 'openstax.org d2l.ai craftinginterpreters.com eloquentjavascript.net automatetheboringstuff.com natureofcode.com linear.axler.net immersivemath.com greenteapress.com composingprograms.com csapp.cs.cmu.edu seeing-theory.brown.edu'.split(' ');
const PAPERS = 'arxiv.org openreview.net aclanthology.org jmlr.org distill.pub proceedings.neurips.cc proceedings.mlr.press pmc.ncbi.nlm.nih.gov'.split(' ');
const DOCS = 'docs.godotengine.org docs.python.org developer.mozilla.org doc.rust-lang.org react.dev vuejs.org nextjs.org typescriptlang.org nodejs.org go.dev kotlinlang.org swift.org learn.microsoft.com developer.apple.com developer.android.com developer.chrome.com web.dev cppreference.com pytorch.org tensorflow.org scikit-learn.org numpy.org pandas.pydata.org postgresql.org sqlite.org redis.io kubernetes.io docs.docker.com git-scm.com w3.org rfc-editor.org datatracker.ietf.org tc39.es'.split(' ');
const ENCYCLOPEDIAS = new Set(['en.wikipedia.org', 'zh.wikipedia.org', 'mathworld.wolfram.com', 'wiki.archlinux.org']);

export function classifyAuthorityUrl(rawUrl: string): Authority | null {
  let url: URL;
  try { url = new URL(rawUrl); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
  const domain = url.hostname.toLowerCase().replace(/\.$/, '');
  const under = (base: string) => domain === base || domain.endsWith(`.${base}`);
  if (BLOCKED.some(under) || /(?:^|\.)(?:libgen|z-lib|annas-archive)\./.test(domain)) return null;
  if (ENCYCLOPEDIAS.has(domain)) return { domain, provenance: 'auto-secondary', authorityLabel: '百科参考' };
  let authorityLabel: string;
  if (TEXTBOOKS.some(under) || ((under('git-scm.com') || under('doc.rust-lang.org')) && /^\/book(?:\/|$)/.test(url.pathname))) {
    authorityLabel = '开源教材';
  } else if (PAPERS.some(under)) {
    authorityLabel = '开放论文';
  } else if (/\.(?:edu|(?:edu|ac)\.[a-z]{2})$/.test(domain) || domain === 'cs231n.github.io') {
    authorityLabel = '名校公开课';
  } else if (DOCS.some(under)) {
    authorityLabel = '官方文档';
  } else if (/\.readthedocs\.(?:io|org)$/.test(domain) || /^docs\.(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(domain)) {
    authorityLabel = '公开文档';
  } else {
    return null;
  }
  return { domain, provenance: 'auto-primary', authorityLabel };
}

type CuratedEntry = {
  pattern: RegExp;
  url: string;
  anchor?: Omit<BookReferenceAnchor, 'name' | 'role'> & {
    name: [zh: string, en: string];
    role: [zh: string, en: string];
  };
};

const CURATED: CuratedEntry[] = [
  {
    pattern: /godot|gdscript/i,
    url: 'https://docs.godotengine.org/en/stable/tutorials/scripting/gdscript/index.html',
    anchor: {
      name: ['Godot 4 官方文档（GDScript & 场景树）', 'Godot 4 documentation (GDScript and the scene tree)'],
      kind: 'docs',
      role: [
        '以 Godot 4 稳定版语法、节点生命周期与信号规范为准',
        'Use the stable Godot 4 documentation for syntax, node lifecycles, and signals.',
      ],
      confidence: 'high', url: 'https://docs.godotengine.org/en/stable/tutorials/scripting/gdscript/index.html',
    },
  },
  {
    pattern: /\bpython\b/i,
    url: 'https://docs.python.org/3/tutorial/',
    anchor: {
      name: ['Python 3 官方教程与文档', 'Python 3 tutorial and documentation'],
      kind: 'docs',
      role: [
        '对齐现代 Python 3 核心语法、数据模型与标准库边界',
        'Cover modern Python 3 syntax, the data model, and the scope of the standard library.',
      ],
      confidence: 'high', url: 'https://docs.python.org/3/tutorial/',
    },
  },
  {
    pattern: /\brust\b|所有权与借用/i,
    url: 'https://doc.rust-lang.org/book/',
    anchor: {
      name: ['The Rust Programming Language（官方 Rust Book）', 'The Rust Programming Language (the official Rust Book)'],
      kind: 'textbook',
      role: [
        '按所有权、借用、生命周期到泛型特征的官方学习顺序编排',
        'Follow the book’s progression from ownership, borrowing, and lifetimes to generics and traits.',
      ],
      confidence: 'high', url: 'https://doc.rust-lang.org/book/',
    },
  },
  {
    pattern: /\btypescript\b/i,
    url: 'https://www.typescriptlang.org/docs/handbook/intro.html',
    anchor: {
      name: ['TypeScript 官方 Handbook', 'The TypeScript Handbook'],
      kind: 'docs',
      role: [
        '对齐类型收窄、泛型与结构化类型系统的官方主线',
        'Follow the official guide to narrowing, generics, and structural typing.',
      ],
      confidence: 'high', url: 'https://www.typescriptlang.org/docs/handbook/intro.html',
    },
  },
  {
    pattern: /javascript|\bmdn\b/i,
    url: 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide',
    anchor: {
      name: ['MDN JavaScript 指南', 'MDN JavaScript Guide'],
      kind: 'docs',
      role: [
        '对齐现代 ECMAScript 核心机制、异步与原型链',
        'Cover modern ECMAScript fundamentals, asynchronous programming, and the prototype chain.',
      ],
      confidence: 'high', url: 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide',
    },
  },
  {
    pattern: /\breact\b/i,
    url: 'https://react.dev/learn',
    anchor: {
      name: ['React 官方文档（react.dev）', 'React documentation (react.dev)'],
      kind: 'docs',
      role: [
        '按组件心智模型、状态管理与 Effect 边界编排',
        'Build a mental model of components, then explore state management and when to use Effects.',
      ],
      confidence: 'high', url: 'https://react.dev/learn',
    },
  },
  {
    pattern: /\bvue\b/i,
    url: 'https://vuejs.org/guide/introduction.html',
    anchor: {
      name: ['Vue 3 官方指南', 'Vue 3 Guide'],
      kind: 'docs',
      role: [
        '按组合式 API 与响应式原理的主线编排',
        'Follow the guide’s approach to the Composition API and the principles of reactivity.',
      ],
      confidence: 'high', url: 'https://vuejs.org/guide/introduction.html',
    },
  },
  {
    pattern: /c\+\+|cppreference/i,
    url: 'https://en.cppreference.com/cpp/language',
    anchor: {
      name: ['cppreference & 现代 C++ 标准体系', 'cppreference and modern C++ standards'],
      kind: 'docs',
      role: [
        '对齐现代 C++ 内存模型、RAII 与标准库规范',
        'Cover the modern C++ memory model, RAII, and standard library requirements.',
      ],
      confidence: 'high',
    },
  },
  { pattern: /\bgolang\b|\bgo\b/i, url: 'https://go.dev/tour/' },
  { pattern: /\bsql(?:ite)?\b/i, url: 'https://sqlite.org/lang.html' },
  { pattern: /\bsql\b|postgres(?:ql)?/i, url: 'https://www.postgresql.org/docs/current/tutorial.html' },
  {
    pattern: /\bgit\b|版本控制/i,
    url: 'https://git-scm.com/book/en/v2',
    anchor: {
      name: ['Pro Git（第 2 版）', 'Pro Git (2nd edition)'],
      kind: 'textbook',
      role: [
        '按提交对象模型、分支合并到底层原理的顺序编排',
        'Start with commit objects, then cover branching, merging, and Git internals.',
      ],
      confidence: 'high', url: 'https://git-scm.com/book/en/v2',
    },
  },
  { pattern: /docker/i, url: 'https://docs.docker.com/learn/' },
  { pattern: /kubernetes|\bk8s\b/i, url: 'https://kubernetes.io/docs/concepts/overview/' },
  {
    pattern: /linear algebra|线性代数|线代|18\.06\b/i,
    url: 'https://ocw.mit.edu/courses/18-06-linear-algebra-spring-2010/',
    anchor: {
      name: ['MIT 18.06 线性代数（Gilbert Strang）', 'MIT 18.06 Linear Algebra (Gilbert Strang)'],
      kind: 'course',
      role: [
        '从方程组几何直觉、四个基本子空间到特征值与 SVD 的经典主线',
        'Start with the geometry of linear systems and the four fundamental subspaces, then explore eigenvalues and SVD.',
      ],
      confidence: 'high', url: 'https://ocw.mit.edu/courses/18-06-linear-algebra-spring-2010/',
    },
  },
  {
    pattern: /algorithms?|算法|6\.006\b/i,
    url: 'https://ocw.mit.edu/courses/6-006-introduction-to-algorithms-fall-2011/',
    anchor: {
      name: ['MIT 6.006 算法导论 & CLRS', 'MIT 6.006 Introduction to Algorithms and CLRS'],
      kind: 'course',
      role: [
        '按复杂度分析、数据结构、图论与动态规划的经典脉络编排',
        'Progress from complexity analysis and data structures to graph theory and dynamic programming.',
      ],
      confidence: 'high', url: 'https://ocw.mit.edu/courses/6-006-introduction-to-algorithms-fall-2011/',
    },
  },
  {
    pattern: /operating systems?|\bostep\b|操作系统/i,
    url: 'https://pages.cs.wisc.edu/~remzi/OSTEP/',
    anchor: {
      name: ['Operating Systems: Three Easy Pieces（OSTEP）', 'Operating Systems: Three Easy Pieces (OSTEP)'],
      kind: 'textbook',
      role: [
        '按虚拟化、并发、持久化三大主干递进讲解',
        'Study virtualization, concurrency, and persistence in sequence.',
      ],
      confidence: 'high', url: 'https://pages.cs.wisc.edu/~remzi/OSTEP/',
    },
  },
  {
    pattern: /操作系统|operating systems?|6\.s081\b|\bxv6\b/i,
    url: 'https://pdos.csail.mit.edu/6.S081/2021/',
    anchor: {
      name: ['MIT 6.S081 操作系统工程（xv6）', 'MIT 6.S081 Operating System Engineering (xv6)'],
      kind: 'course',
      role: [
        '结合内核实现视角理解页表、陷阱与文件系统',
        'Use the kernel implementation to explore page tables, traps, and file systems.',
      ],
      confidence: 'high', url: 'https://pdos.csail.mit.edu/6.S081/2021/',
    },
  },
  {
    pattern: /distributed systems?|分布式系统|6\.(?:824|5840)\b/i,
    url: 'https://pdos.csail.mit.edu/6.824/',
    anchor: {
      name: ['MIT 6.824 / 6.5840 分布式系统', 'MIT 6.824 / 6.5840 Distributed Systems'],
      kind: 'course',
      role: [
        '围绕容错、Raft 共识、分布式事务与一致性模型展开',
        'Focus on fault tolerance, Raft consensus, distributed transactions, and consistency models.',
      ],
      confidence: 'high', url: 'https://pdos.csail.mit.edu/6.824/',
    },
  },
  {
    pattern: /deep learning|深度学习|\bd2l\b/i,
    url: 'https://d2l.ai/',
    anchor: {
      name: ['《动手学深度学习》（Dive into Deep Learning）', 'Dive into Deep Learning'],
      kind: 'textbook',
      role: [
        '按张量基础、反向传播、现代网络架构与注意力机制递进',
        'Progress from tensors and backpropagation to modern network architectures and attention mechanisms.',
      ],
      confidence: 'high', url: 'https://d2l.ai/',
    },
  },
  { pattern: /pytorch|deep learning|深度学习/i, url: 'https://docs.pytorch.org/tutorials/beginner/basics/intro.html' },
  {
    pattern: /machine learning|机器学习|cs229/i,
    url: 'https://cs229.stanford.edu/',
    anchor: {
      name: ['Stanford CS229 机器学习讲义', 'Stanford CS229 Machine Learning lecture notes'],
      kind: 'course',
      role: [
        '从监督学习、泛化理论到无监督与强化学习的严谨主线',
        'Start with supervised learning and generalization theory, then cover unsupervised learning and reinforcement learning.',
      ],
      confidence: 'high', url: 'https://cs229.stanford.edu/',
    },
  },
  {
    pattern: /compilers?|interpreters?|编译原理|编译器|解释器/i,
    url: 'https://craftinginterpreters.com/contents.html',
    anchor: {
      name: ['Crafting Interpreters（Bob Nystrom）', 'Crafting Interpreters (Bob Nystrom)'],
      kind: 'textbook',
      role: [
        '按词法、语法解析、语义求值到字节码虚拟机的工程主线',
        'Build an interpreter step by step, from scanning, parsing, and evaluation to a bytecode virtual machine.',
      ],
      confidence: 'high', url: 'https://craftinginterpreters.com/contents.html',
    },
  },
  { pattern: /computer network|networking|计算机网络|网络协议/i, url: 'https://gaia.cs.umass.edu/kurose_ross/index.php' },
  {
    pattern: /information theory|信息论|香农/i,
    url: 'https://ocw.mit.edu/courses/6-441-information-theory-spring-2016/',
    anchor: {
      name: ['MIT 6.441 信息论 & Cover-Thomas《信息论基础》', 'MIT 6.441 Information Theory and Elements of Information Theory by Cover and Thomas'],
      kind: 'course',
      role: [
        '按熵、互信息、无损压缩到信道容量的经典体系编排',
        'Progress from entropy and mutual information to lossless compression and channel capacity.',
      ],
      confidence: 'high', url: 'https://ocw.mit.edu/courses/6-441-information-theory-spring-2016/',
    },
  },
  { pattern: /probability|statistics|概率|统计/i, url: 'https://seeing-theory.brown.edu/' },
  { pattern: /calculus|微积分/i, url: 'https://openstax.org/details/books/calculus-volume-1' },
  { pattern: /cs231n|computer vision|计算机视觉/i, url: 'https://cs231n.github.io/' },
  { pattern: /missing semester|计算机教育中缺失/i, url: 'https://missing.csail.mit.edu/' },
];

export function getCuratedSourceHints(queryText: string): Hint[] {
  return CURATED.filter((entry) => entry.pattern.test(queryText)).slice(0, 3).map((entry) => ({ url: entry.url }));
}

function getCuratedFallbackAnchors(queryText: string, study: StudyLanguages): BookReferenceAnchor[] {
  const anchors: BookReferenceAnchor[] = [];
  for (const entry of CURATED) {
    if (!entry.anchor || !entry.pattern.test(queryText)) continue;
    const name = studyText(study, ...entry.anchor.name);
    if (!anchors.some((a) => a.name === name)) {
      anchors.push({ ...entry.anchor, name, role: studyText(study, ...entry.anchor.role) });
    }
    if (anchors.length >= 2) break;
  }
  return anchors;
}

function extractJsonObject(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) return fenced[1].trim();
  const first = trimmed.indexOf('{');
  const last = trimmed.lastIndexOf('}');
  if (first >= 0 && last > first) return trimmed.slice(first, last + 1);
  return trimmed;
}

const proposalSchema = z.object({
  referenceAnchors: z.unknown().optional(),
  referenceNote: z.string().trim().max(400).optional().catch(undefined),
  isAcademicOrScientific: z.boolean().catch(false),
});

async function propose(aiProvider: NonNullable<DiscoveryParams['aiProvider']>, title: string, signal: AbortSignal, study: StudyLanguages) {
  const response = await aiProvider.streamText({
    signal,
    instructions: [
      studyLanguageInstructions(study),
      '你是课程编排助手。只输出严格 JSON，格式为',
      '{"referenceAnchors":[{"name":"作品名","kind":"textbook|course|docs|paper|standard","role":"参照范围","confidence":"high|medium|low"}],"referenceNote":"","isAcademicOrScientific":false}。',
      '每个枚举字段只选一个值。列出 1 到 3 项公认的教材、课程或官方文档。新兴或小众主题缺少经典体系时返回 []，在 referenceNote 中简述原因。',
      'name 保留作品原名。role 和 referenceNote 是给读者的讲解，保留原有参照范围。',
      '判断是否属于学术或科学主题。无需提供检索词或网址。',
    ].join('\n'),
    messages: [{ role: 'user', content: JSON.stringify({ title }) }],
  });
  const json = extractJsonObject(response.text);
  return proposalSchema.parse(JSON.parse(json));
}

// Also settle when an injected transport ignores cancellation. Keep completed sibling results.
async function within<T>(parent: AbortSignal, ms: number, fallback: T, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(ms)]);
  if (signal.aborted) return fallback;
  let onAbort!: () => void;
  const cancelled = new Promise<T>((resolve) => { onAbort = () => resolve(fallback); });
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    return await Promise.race([work(signal), cancelled]);
  } catch {
    return fallback;
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

export function urlKey(raw: string): string {
  const url = new URL(raw);
  url.hash = '';
  for (const key of [...url.searchParams.keys()]) {
    if (key.startsWith('utm_')) url.searchParams.delete(key);
  }
  url.searchParams.sort();
  return url.href.replace(/\/$/, '');
}

function candidate(rawUrl: string, title: string, rawContent: string, pageCount?: number): DiscoveredSourceCandidate | undefined {
  const authority = classifyAuthorityUrl(rawUrl);
  const content = cleanExtractedText(rawContent, 40_000).slice(0, 40_000).trimEnd();
  const label = sourceTitle(title, '');
  if (!authority || !content || !label) return undefined;
  const url = new URL(rawUrl);
  url.hash = '';
  return {
    ...authority, url: url.href, id: 'auto_' + createHash('sha256').update(urlKey(url.href)).digest('hex').slice(0, 16),
    title: label, content, excerpt: content.slice(0, 320), charCount: content.length,
    ...(pageCount ? { pageCount } : {}), recommended: false,
  };
}

async function requestApi(rawUrl: string, query: Record<string, string>, fetchImpl: typeof fetch, signal: AbortSignal) {
  const url = new URL(rawUrl);
  url.search = new URLSearchParams(query).toString();
  const response = await fetchImpl(url.href, { signal, redirect: 'error', headers: { 'User-Agent': 'StudyBook/1.0 (learning references)' } });
  if (!response.ok) throw new Error(uiText('公开检索暂不可用', 'Public search is temporarily unavailable.'));
  return response;
}

function extractSignificantTokens(term: string): string[] {
  const lower = term.toLowerCase();
  const tokens: string[] = [];
  const seen = new Set<string>();
  const add = (t: string) => {
    if (!t || seen.has(t)) return;
    seen.add(t);
    tokens.push(t);
  };
  for (const w of lower.match(/[a-z][a-z0-9_+#.-]{1,}/g) ?? []) {
    if (w.length >= 2) add(w);
  }
  for (const run of lower.match(/[\u4e00-\u9fff]{2,}/g) ?? []) {
    add(run);
    for (let i = 0; i < run.length - 1; i += 1) {
      add(run.slice(i, i + 2));
    }
  }
  return tokens;
}

function isTopicallyRelevant(term: string, title: string, body: string): boolean {
  const tokens = extractSignificantTokens(term);
  if (tokens.length === 0) return true;
  const hay = `${title}\n${body}`.toLowerCase();
  return tokens.some((tok) => hay.includes(tok));
}

export function chapterSources(candidates: DiscoveredSourceCandidate[], chapterTitle: string, bookTitle: string) {
  const terms = extractSignificantTokens(expandBilingualQuery(chapterTitle));
  const common = new Set(extractSignificantTokens(expandBilingualQuery(bookTitle)));
  const specific = terms.filter(term => !common.has(term));
  const keywords = specific.length ? specific : terms;
  return candidates.filter(item => item.provenance === 'auto-primary').map(item => {
    const heading = (item.title + ' ' + new URL(item.url).pathname).toLowerCase();
    const text = item.content.toLowerCase();
    const score = keywords.reduce((total, term) =>
      total + (heading.includes(term) ? 4 : text.includes(term) ? 1 : 0), 0);
    return { item, score };
  }).filter(hit => hit.score > 0 || !keywords.length)
    .sort((a, b) => b.score - a.score)
    .map(hit => hit.item);
}

const WIKI_MODIFIER_RE = /\b(?:mit|stanford|harvard|berkeley|ocw|syllabus|course|lecture|lectures|notes|tutorial|guide|textbook|book|documentation|docs|reference|primer|introduction|intro|basics|101|\d+\.\w+)\b/gi;

function sanitizeWikipediaTerm(term: string): string {
  const cleaned = term.replace(WIKI_MODIFIER_RE, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.length >= 2 ? cleaned : term.trim();
}

function isWikipediaRelevant(term: string, title: string, body: string): boolean {
  const tokens = extractSignificantTokens(term);
  if (tokens.length === 0) return true;
  const titleLower = title.toLowerCase();
  // Direct title hit is strong evidence
  if (tokens.some((tok) => titleLower.includes(tok))) return true;
  // Otherwise require at least 2 distinct query tokens (or all tokens if only 1) in body
  const hay = `${titleLower}\n${body.toLowerCase()}`;
  const needed = Math.min(2, tokens.length);
  let hits = 0;
  for (const tok of tokens) {
    if (hay.includes(tok)) {
      hits += 1;
      if (hits >= needed) return true;
    }
  }
  return false;
}

async function wikipedia(lang: 'en' | 'zh', term: string, fetchImpl: typeof fetch, signal: AbortSignal) {
  const cleanTerm = sanitizeWikipediaTerm(term);
  if (!cleanTerm) return [];
  const host = lang + '.wikipedia.org';
  const response = await requestApi('https://' + host + '/w/api.php', {
    action: 'query', generator: 'search', gsrsearch: cleanTerm, gsrlimit: '2', prop: 'extracts|info',
    exintro: '1', explaintext: '1', exchars: '4000', exlimit: '2', inprop: 'url', format: 'json',
  }, fetchImpl, signal);
  const data = await response.json() as { query?: { pages?: Record<string, { title?: string; fullurl?: string; extract?: string }> } };
  const results: DiscoveredSourceCandidate[] = [];
  for (const page of Object.values(data.query?.pages ?? {}).slice(0, 2)) {
    if (!page?.fullurl || classifyAuthorityUrl(page.fullurl)?.domain !== host) continue;
    if (typeof page.title !== 'string' || typeof page.extract !== 'string') continue;
    if (!isWikipediaRelevant(cleanTerm, page.title, page.extract)) continue;
    const entry = candidate(page.fullurl, page.title, page.extract);
    if (entry && entry.charCount >= 180) results.push(entry);
  }
  return results;
}

function buildArxivSearchQuery(term: string): string | null {
  const words = (term.toLowerCase().match(/[a-z][a-z0-9_-]{1,}/g) ?? [])
    .filter((w) => w.length >= 2)
    .slice(0, 4);
  if (words.length > 0) {
    return words.map((w) => `all:${w}`).join(' AND ');
  }
  const clean = term.trim();
  return clean.length >= 2 ? `all:${clean}` : null;
}

async function arxiv(term: string, fetchImpl: typeof fetch, signal: AbortSignal) {
  const searchQuery = buildArxivSearchQuery(term);
  if (!searchQuery) return [];
  const response = await requestApi('https://export.arxiv.org/api/query', {
    search_query: searchQuery, start: '0', max_results: '2', sortBy: 'relevance',
  }, fetchImpl, signal);
  const xml = await response.text();
  const results: Hint[] = [];
  for (const [entry] of xml.matchAll(/<entry\b[^>]*>[\s\S]*?<\/entry>/g)) {
    const field = (tag: string, source = entry) => {
      const inner = new RegExp('<' + tag + '\\b[^>]*>([\\s\\S]*?)</' + tag + '>').exec(source)?.[1] ?? '';
      return decodeHtmlEntities(inner.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')).replace(/\s+/g, ' ').trim();
    };
    const id = field('id').replace(/^http:/, 'https:');
    if (!/^https:\/\/arxiv\.org\/abs\//i.test(id)) continue;
    const title = field('title');
    const summary = field('summary');
    if (!summary || !isTopicallyRelevant(term, title, summary)) continue;
    // The Atom summary only selects candidates. A citation requires separately fetched text.
    results.push({ url: id, titleHint: title });
    if (results.length >= 2) break;
  }
  return results;
}

async function openAlex(term: string, fetchImpl: typeof fetch, signal: AbortSignal): Promise<Hint[]> {
  const response = await requestApi('https://api.openalex.org/works', {
    search: term, filter: 'is_oa:true', 'per-page': '3',
  }, fetchImpl, signal);
  const data = await response.json() as { results?: Array<{
    open_access?: { oa_url?: string | null }; primary_location?: { landing_page_url?: string | null };
  }> };
  return (data.results ?? []).slice(0, 3).flatMap((work) =>
    [work.open_access?.oa_url, work.primary_location?.landing_page_url]
      .filter((url): url is string => typeof url === 'string' && !!classifyAuthorityUrl(url))
      .map((url) => ({ url })),
  );
}

const GATE = /404 not found|page not found|access denied|enable javascript|cloudflare|just a moment|sign in to continue/i;
function preferredAnchor(name: string, study: StudyLanguages): BookReferenceAnchor {
  let kind: BookReferenceAnchor['kind'] = 'textbook';
  if (/课程|公开课|course|(?:MIT|CS)\s*\d/i.test(name)) kind = 'course';
  else if (/文档|手册|docs|documentation|manual/i.test(name)) kind = 'docs';
  else if (/标准|规范|\bRFC\b|standard/i.test(name)) kind = 'standard';
  else if (/论文|paper|arxiv/i.test(name)) kind = 'paper';
  const role = studyText(study, '按读者指定的参照安排学习顺序与术语', 'Follow your chosen reference for topic order and terminology.');
  return { name, kind, role, confidence: 'high' };
}

const ACADEMIC = /数学|算法|物理|科学|机器学习|深度学习|概率|计算机|线性代数|信息论|人工智能|微积分|\b(?:math\w*|physics|science|cs|ai|ml|algorithms?|learning|probability|calculus|algebra)\b/i;

export async function discoverAuthoritativeSources(params: DiscoveryParams): Promise<DiscoverSourcesResponse> {
  const deadline = AbortSignal.timeout(20_000);
  const signal = params.signal ? AbortSignal.any([deadline, params.signal]) : deadline;
  const fetchImpl = params.fetchImpl ?? fetch;
  const webFetcher = params.webFetcher ?? fetchWebSource;
  // Keep every outbound lookup, including the selection of curated sites, scoped to the visible title.
  const publicQuery = params.title.trim().slice(0, 180);
  const excluded = new Set((params.excludeUrls ?? []).filter(url => classifyAuthorityUrl(url)).map(urlKey));
  const queued = new Set(excluded);
  const pages: Array<Promise<DiscoveredSourceCandidate | undefined>> = [];
  function verify(hints: Hint[], limit = 4) {
    for (const { url: hint, titleHint } of hints) {
      const url = hint.replace(/^https?:\/\/(?:export\.)?arxiv\.org\/abs\//i, 'https://arxiv.org/pdf/');
      if (pages.length >= limit || signal.aborted) break;
      if (classifyAuthorityUrl(url)?.provenance !== 'auto-primary') continue;
      const key = urlKey(url);
      if (queued.has(key)) continue;
      queued.add(key);
      pages.push(within(signal, 6500, undefined, async (child) => {
        // Use the actual page title for gate detection. Check every redirect and its final authority.
        const page = await webFetcher(url, undefined, child, (next) => !!classifyAuthorityUrl(next));
        if (GATE.test(page.title) || GATE.test(page.content.trimStart().slice(0, 400))) return undefined;
        const isArxiv = /^https?:\/\/(?:[\w.-]+\.)?arxiv\.org\//i;
        if ((isArxiv.test(url) || isArxiv.test(page.origin)) && !page.pageCount) return undefined;
        const item = candidate(page.origin, titleHint ?? page.title, page.content, page.pageCount);
        if (item && params.primaryOnly && item.provenance !== 'auto-primary') return undefined;
        return item && item.charCount >= 220 ? item : undefined;
      }));
    }
  }
  // Never forward a learner's notes, uploaded files, background or model-generated queries to a search provider.
  const extra = params.supplementalSearch;
  const additional = extra
    ? within<string[] | undefined>(signal, 12_000, undefined, child => extra(publicQuery, child))
        .then(urls => {
          if (urls) verify(urls.map(url => ({ url })), pages.length + 2);
          return urls !== undefined;
        })
    : Promise.resolve(true);
  verify(getCuratedSourceHints(publicQuery));
  const provider = params.aiProvider;
  const proposal = provider ? await within(signal, 14_000, undefined, child => propose(provider, publicQuery, child, params)) : undefined;
  // The model may suggest a reading order. Its URLs and search terms must never trigger requests.
  const anchors: BookReferenceAnchor[] = parseReferenceAnchors(proposal?.referenceAnchors) ?? [];
  const preferred = params.preferredReference?.trim();
  if (preferred) {
    const match = anchors.findIndex(anchor => anchor.name === preferred);
    anchors.unshift(match < 0 ? preferredAnchor(preferred, params) : anchors.splice(match, 1)[0]!);
    anchors.splice(3);
  }
  if (!anchors.length && !proposal?.referenceNote) {
    anchors.push(...getCuratedFallbackAnchors(publicQuery, params));
  }
  const isPaper = (hint: Hint) => classifyAuthorityUrl(hint.url)?.authorityLabel === '开放论文';
  const isAcademic = Boolean(proposal?.isAcademicOrScientific || ACADEMIC.test(publicQuery));
  const openAccess = isAcademic
    ? within(signal, 5500, [], (child) => openAlex(publicQuery, fetchImpl, child))
    : Promise.resolve<Hint[]>([]);
  const papers = isAcademic
    ? within(signal, 5500, [], child => arxiv(publicQuery, fetchImpl, child))
    : Promise.resolve<Hint[]>([]);
  const pageResults = Promise.all([openAccess, papers, additional]).then(([hints, articles]) => {
    verify(hints.filter((hint) => !isPaper(hint)));
    verify([...articles, ...hints].filter(isPaper));
    return Promise.all(pages);
  });
  const groups = await Promise.all([
    pageResults,
    params.primaryOnly ? [] : within(signal, 5500, [], (child) => wikipedia('zh', publicQuery, fetchImpl, child)),
    params.primaryOnly ? [] : within(signal, 5500, [], (child) => wikipedia('en', publicQuery, fetchImpl, child)),
  ]);
  const unique = new Map<string, DiscoveredSourceCandidate>();
  for (const item of groups.flat()) {
    if (item && !excluded.has(urlKey(item.url)) && !unique.has(urlKey(item.url))) unique.set(urlKey(item.url), item);
  }
  const rank = (item: DiscoveredSourceCandidate) => item.provenance === 'auto-secondary' ? 2 : Number(item.authorityLabel === '开放论文');
  const candidates = [...unique.values()].sort((a, b) => rank(a) - rank(b)).slice(0, MAX_AUTO_SOURCES_PER_BOOK);
  // Selection and ranking use the original categories, regardless of the teaching language.
  candidates.forEach((item, i) => {
    item.recommended = i < 3;
    item.authorityLabel = authorityText(item.authorityLabel, params);
  });
  const searchUnavailable = !(await additional);
  const notice = searchUnavailable
    ? uiText(
        '所选搜索服务暂不可用，已改用免密钥公开资料。请检查登录状态或搜索密钥。',
        'The selected search service is unavailable. LeafBook used public sources that require no key. Check your sign-in status or search API key.',
      )
    : !candidates.length ? uiText(
        '暂时未能取得可用的公开资料。仍可继续创建书本，已选的参照体系会用于编排目录。',
        'No usable public sources were found. You can still create the book. Your chosen references will guide the outline.',
      ) : undefined;
  return {
    referenceAnchors: anchors,
    ...(proposal?.referenceNote ? { referenceNote: proposal.referenceNote } : {}),
    candidates,
    ...(notice ? { notice } : {}),
    ...(searchUnavailable ? { searchUnavailable: true } : {}),
  };
}

import { describe, expect, it, vi } from 'vitest';
import type { BookSource, NodeCitation } from '../src/types.js';
import { buildGroundedSourceContext, verifyAndSanitizeNodeCitations } from '../src/ai/source-context.js';
import { classifyAuthorityUrl, discoverAuthoritativeSources, getCuratedSourceHints } from '../src/ai/source-discovery.js';
import { buildOutlinePrompt, parseOutlineResponse } from '../src/ai/prompts.js';

const anchor = { name: '示例教材', kind: 'textbook', role: '术语与概念顺序', confidence: 'high' } as const;
const provider = (text: string) => ({
  streamText: vi.fn(async () => ({ text, modelUsed: 'fixture', providerUsed: 'api-key' as const })),
});
const extract = '这份大学公开课大纲介绍迭代、递归与归纳证明。'.repeat(14);

describe('公开资料发现', () => {
  it('公开匹配只使用书名或章名，不采用模型给出的检索词和候选网址', async () => {
    const tag = 'private-detail-fixture';
    const title = '算法 Algorithms';
    const model = provider(JSON.stringify({
      searchQueries: { zh: tag, en: tag }, isAcademicOrScientific: true,
      candidateUrls: ['https://docs.python.org/' + tag, 'https://ocw.mit.edu/course?name=' + tag],
    }));
    const requests: string[] = [];
    const fetchImpl: typeof fetch = async address => {
      requests.push(String(address));
      return Response.json({});
    };
    const extra = vi.fn(async (query: string) => { requests.push(query); return []; });
    const webFetcher = vi.fn(async (url: string) => {
      requests.push(url);
      return { title: '课程', origin: url, content: extract };
    });
    const input = { title, goal: tag + ' GDScript', background: tag, preferredReference: tag + ' Python' };
    const result = await discoverAuthoritativeSources({
      ...input, aiProvider: model, supplementalSearch: extra, fetchImpl, webFetcher,
    });
    expect(extra.mock.calls[0]?.[0]).toBe(title);
    expect(JSON.stringify(model.streamText.mock.calls)).not.toContain(tag);
    expect(requests.join('\n')).not.toContain(tag);
    expect(requests.join('\n')).not.toMatch(/docs\.python\.org|docs\.godotengine\.org/);
    expect(requests.filter(s => /wikipedia|arxiv|openalex/.test(s))).toHaveLength(4);
    expect(result.referenceAnchors?.[0]?.name).toBe(input.preferredReference);
  });

  it('按域名和教材路径区分资料，封锁名单优先于通用文档规则', () => {
    for (const host of ['mit.edu', 'ocw.mit.edu', 'oyc.yale.edu', 'cs231n.github.io', 'maths.ox.ac.uk', 'tsinghua.edu.cn']) {
      expect(classifyAuthorityUrl('https://' + host)).toMatchObject({ domain: host, provenance: 'auto-primary', authorityLabel: '名校公开课' });
    }
    for (const host of ['arxiv.org', 'export.arxiv.org', 'pmc.ncbi.nlm.nih.gov']) {
      expect(classifyAuthorityUrl('https://' + host)?.authorityLabel).toBe('开放论文');
    }
    for (const host of ['docs.godotengine.org', 'doc.rust-lang.org']) {
      expect(classifyAuthorityUrl('https://' + host)?.authorityLabel).toBe('官方文档');
    }
    for (const host of ['docs.example.org', 'project.readthedocs.io']) {
      expect(classifyAuthorityUrl('https://' + host)?.authorityLabel).toBe('公开文档');
    }
    for (const item of ['doc.rust-lang.org/book/', 'git-scm.com/book/en/v2', 'seeing-theory.brown.edu', 'csapp.cs.cmu.edu']) {
      expect(classifyAuthorityUrl('https://' + item)?.authorityLabel).toBe('开源教材');
    }
    for (const host of ['en.wikipedia.org', 'zh.wikipedia.org', 'mathworld.wolfram.com', 'wiki.archlinux.org']) {
      expect(classifyAuthorityUrl('https://' + host)).toMatchObject({ provenance: 'auto-secondary', authorityLabel: '百科参考' });
    }
    for (const item of ['csdn.net', 'docs.zhihu.com', 'docs.medium.com', 'docs.baike.baidu.com', 'libgen.is', 'docs.z-lib.gs',
      'annas-archive.org', 'other-blog.example.com', 'mit.edu.random.com', 'arxiv.org.example.com', 'docs.localhost']) {
      expect(classifyAuthorityUrl('https://' + item)).toBeNull();
    }
    expect(classifyAuthorityUrl('file:///docs.python.org')).toBeNull();
    expect(classifyAuthorityUrl('about:blank')).toBeNull();
    expect(getCuratedSourceHints('Godot GDScript')).toEqual([{ url: expect.stringContaining('docs.godotengine.org') }]);
    expect(getCuratedSourceHints('Python React Git Docker Godot')).toHaveLength(3);
    expect(getCuratedSourceHints('陶艺手捏壶')).toEqual([]);
  });

  it('合并真实页面和开放检索结果，拦截虚构域名、错误页面、重复地址及越界跳转', async () => {
    const official = 'https://docs.python.org/syllabus';
    const gate = 'https://ocw.mit.edu/gone';
    const oa = 'https://ocw.mit.edu/course';
    const rejected = 'https://blog.example.com/unverified';
    const model = provider(JSON.stringify({
      referenceAnchors: [anchor], searchQueries: { en: 'probability', zh: '概率' }, isAcademicOrScientific: true,
      candidateUrls: [rejected, gate, official, official + '#toc', 'https://arxiv.org/abs/redirect'],
    }));
    const webFetcher = vi.fn(async (url: string) => {
      if (url === gate) return { title: '404 Not Found', origin: gate, content: extract };
      if (url.endsWith('/redirect')) return { title: 'Redirect', origin: rejected, content: extract };
      return { title: '公开课', origin: url, content: extract.repeat(200), pageCount: 6 };
    });
    const fetchImpl = vi.fn<typeof fetch>(async (raw) => {
      const url = new URL(String(raw));
      if (url.host === 'export.arxiv.org') {
        return new Response('<feed><entry><id>http://arxiv.org/abs/1234.56789</id><title>Probability &amp; Entropy</title>' +
          '<author><name>Author A</name></author><author><name>Author B</name></author><summary>Probability ordered samples.</summary></entry></feed>');
      }
      if (url.host === 'api.openalex.org') {
        return Response.json({ results: [
          { open_access: { oa_url: rejected }, primary_location: { landing_page_url: gate } },
          { open_access: { oa_url: official }, primary_location: { landing_page_url: official + '#toc' } },
          { open_access: { oa_url: oa } },
        ] });
      }
      return Response.json({ query: { pages: { 1: { title: '熵与 Entropy 百科', fullurl: 'https://' + url.host + '/wiki/Entropy', extract } } } });
    });
    const result = await discoverAuthoritativeSources({ title: 'Entropy', aiProvider: model, fetchImpl, webFetcher, preferredReference: '示例教材' });
    expect(model.streamText).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(model.streamText.mock.calls)).not.toContain('示例教材');
    expect(webFetcher.mock.calls.map(([url]) => url)).toEqual([gate, official, oa, 'https://arxiv.org/pdf/1234.56789']);
    expect(fetchImpl.mock.calls).toHaveLength(4);
    expect(result.referenceAnchors).toEqual([anchor]);
    expect(result.candidates.map((c) => c.url)).toEqual([official, oa, 'https://arxiv.org/pdf/1234.56789',
      'https://zh.wikipedia.org/wiki/Entropy', 'https://en.wikipedia.org/wiki/Entropy']);
    expect(result.candidates.map((c) => c.recommended)).toEqual([true, true, true, false, false]);
    expect(result.candidates[0]).toMatchObject({ pageCount: 6, charCount: 40_000, authorityLabel: '官方文档' });
    expect(result.candidates[0]!.content).toHaveLength(40_000);
    expect(result.candidates[2]).toMatchObject({ title: 'Probability & Entropy', pageCount: 6 });
    expect(result.candidates[2]!.content).toBe(extract.repeat(200).slice(0, 40_000));
    expect(result.candidates[3]).toMatchObject({ provenance: 'auto-secondary', content: extract });
  });

  it('学术摘要只作线索，拿不到论文正文时不会把摘要当作已核实原文', async () => {
    const fetchImpl: typeof fetch = async url => String(url).includes('export.arxiv.org')
      ? new Response('<feed><entry><id>http://arxiv.org/abs/1234.56789</id><title>Entropy probability</title><summary>Probability is important.</summary></entry></feed>')
      : Response.json({results:[]});
    const result = await discoverAuthoritativeSources({
      title: 'probability', primaryOnly: true, fetchImpl,
      webFetcher: async () => { throw new Error('无正文'); },
    });
    expect(result.candidates).toEqual([]);
  });

  it('联网失败、提案格式错误和短页面都允许继续建书，保留用户指定参照，且非学术技术主题不误触发 arXiv', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => { throw new Error('离线'); });
    const result = await discoverAuthoritativeSources({
      title: 'GDScript', preferredReference: '指定课程', aiProvider: provider('invalid JSON'), fetchImpl,
      webFetcher: async (url) => ({ title: '空页面', content: 'too short', origin: url }),
    });
    expect(result).toMatchObject({ referenceAnchors: [{ name: '指定课程', kind: 'course', confidence: 'high' }], candidates: [], notice: expect.stringContaining('仍可继续创建') });
    // Only zh + en Wikipedia are queried for non-academic GDScript (no arXiv noise!)
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const niche = await discoverAuthoritativeSources({
      title: '手捏壶', aiProvider: provider('{"referenceAnchors":[],"referenceNote":"暂无经典教材"}'), fetchImpl,
    });
    expect(niche.referenceAnchors).toEqual([]);
    expect(niche.referenceNote).toBe('暂无经典教材');
  });

  it('过滤不相关百科和短词条、学术查询精确拼接 AND、并在提案超时时保留精选参照兜底', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (raw) => {
      const url = new URL(String(raw));
      if (url.host === 'zh.wikipedia.org') {
        return Response.json({
          query: {
            pages: {
              1: { title: '模除', fullurl: 'https://zh.wikipedia.org/wiki/%E6%A8%A1%E9%99%A4', extract: '在数论中，模除是求余数的运算。'.repeat(20) },
              2: { title: 'Godot', fullurl: 'https://zh.wikipedia.org/wiki/Godot', extract: '太短的词条。' },
            },
          },
        });
      }
      return Response.json({ query: { pages: {} } });
    });
    const result = await discoverAuthoritativeSources({
      title: 'Godot 4 GDScript',
      aiProvider: provider('broken json'),
      fetchImpl,
      webFetcher: async (url) => ({ title: 'GDScript — Godot Engine', content: extract, origin: url }),
    });
    expect(result.referenceAnchors[0]?.name).toContain('Godot 4');
    expect(result.candidates.map((c) => c.title)).toEqual(['GDScript — Godot Engine']);
    expect(fetchImpl.mock.calls.every(([u]) => !String(u).includes('export.arxiv.org'))).toBe(true);
  });

  it('保留最先核实的一手页面，每次最多抓四页，候选最多五份且推荐最多三份', async () => {
    const urls = Array.from({ length: 5 }, (_, i) => 'https://docs.example.org/topic/' + i);
    const webFetcher = vi.fn(async (url: string) => ({ title: '专题', content: extract, origin: url }));
    const fetchImpl: typeof fetch = async (raw) => {
      const host = new URL(String(raw)).host;
      return Response.json({ query: { pages: { 1: { title: '专题百科', fullurl: 'https://' + host + '/wiki/Topic', extract } } } });
    };
    const run = (urls: string[]) => discoverAuthoritativeSources({
      title: '专题', aiProvider: provider(JSON.stringify({ isAcademicOrScientific: true })), webFetcher,
      fetchImpl: async (raw, init) => {
        const host = new URL(String(raw)).host;
        if (host === 'api.openalex.org') {
          return Response.json({ results: [0, 2, 4].map(i => ({
            open_access: { oa_url: urls[i] }, primary_location: { landing_page_url: urls[i+1] },
          })) });
        }
        return fetchImpl(raw, init);
      },
    });
    const full = await run(urls);
    expect(webFetcher).toHaveBeenCalledTimes(4);
    expect(full.candidates).toHaveLength(5);
    expect(full.candidates.filter((c) => c.recommended).map((c) => c.url)).toEqual(urls.slice(0, 3));
    const two = await run(urls.slice(0, 2));
    expect(two.candidates.filter((c) => c.recommended).map((c) => c.provenance)).toEqual(['auto-primary', 'auto-primary', 'auto-secondary']);
  });

  it('慢模型、慢检索及超时页面不丢失先返回的页面，整轮在总时限内结束', async () => {
    vi.useFakeTimers();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), ms);
      return controller.signal;
    });
    try {
      const hung = () => new Promise<never>(() => {});
      const result = discoverAuthoritativeSources({
        title: 'Git Python', preferredReference: '指定书目', aiProvider: { streamText: hung }, fetchImpl: hung,
        webFetcher: async (url) => url.includes('python.org') ? { title: '教程', content: extract, origin: url } : hung(),
      });
      await vi.advanceTimersByTimeAsync(20_000);
      const discovery = await result;
      expect(discovery.candidates.map((c) => c.title)).toEqual(['教程']);
      expect(discovery.referenceAnchors[0]?.name).toBe('指定书目');
    } finally {
      timeout.mockRestore();
      vi.useRealTimers();
    }
  });

  it('即使模型和抓取器忽略取消，也会立即结束且不新发检索请求', async () => {
    const controller = new AbortController();
    const hung = vi.fn(() => new Promise<never>(() => {}));
    const fetchImpl = vi.fn<typeof fetch>();
    const discovery = discoverAuthoritativeSources({
      title: 'Python', aiProvider: { streamText: hung }, webFetcher: hung, fetchImpl, signal: controller.signal,
    });
    controller.abort();
    expect((await discovery).candidates).toEqual([]);
    expect(hung).toHaveBeenCalledTimes(2);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('引用核验与资料优先级', () => {
  const citation: NodeCitation = { tag: 'S1:p2', sourceId: 'book', sourceIndex: 1, sourceKind: 'file', sourceTitle: '教材', pageNum: 2, snippet: '摘录' };
  it('只保留已核实的正文引用，逐字保留围栏和行内代码', () => {
    const code = ['`arr[S1]`', '``arr[`key`][S1:p99]``', '```js', 'arr[S9:p42]', '```'].join('\n');
    const text = '可核实 [S1:p2]，未核实 [S9:p42]，错误页 [S1:p99]。two [S8] words.\n' + code;
    expect(verifyAndSanitizeNodeCitations(text, [citation])).toEqual({
      sanitizedMarkdown: '可核实 [S1:p2]，未核实，错误页。two words.\n' + code,
      verifiedCitations: [citation],
    });
    expect(verifyAndSanitizeNodeCitations('`code[S1:p2]`', [citation]).verifiedCitations).toEqual([]);
    const unmounted = verifyAndSanitizeNodeCitations('术语 [S1]。\n[S1:p2]\n[S2:L10-20]\n' + code, [], []);
    expect(verifyAndSanitizeNodeCitations('[S1]  words  [S2] before `code` [S3].\nend [S4]', []).sanitizedMarkdown).toBe('words before `code`.\nend');
    expect(unmounted).toEqual({ sanitizedMarkdown: '术语。\n\n\n' + code, verifiedCitations: [] });
    expect(verifyAndSanitizeNodeCitations('a[S1:L2-999], b[S1:L4-3].', [{ ...citation, tag: 'S1:L2-5', lineStart: 2, lineEnd: 5 }]).sanitizedMarkdown).toBe('a, b.');
  });

  it('小资料、中英文回退检索和数据库命中均标明来源，预算只够一个片段时优先用户资料', () => {
    const sources: BookSource[] = (['auto-secondary', 'auto-primary', 'user'] as const).map((provenance, i) => ({
      id: 's' + i, title: '资料' + i, kind: 'text', content: extract, charCount: extract.length, addedAt: '', provenance,
      meta: i === 1 ? { authorityLabel: '官方文档' } : {},
    }));
    const small = buildGroundedSourceContext({ sources, queryText: '归纳' });
    for (const label of ['自动核实·百科参考', '自动核实·官方文档', '用户提供']) {
      expect(small.promptText.split(label)).toHaveLength(3);
    }
    const limited = buildGroundedSourceContext({ sources, budgetChars: 220, queryText: '归纳' });
    expect(limited.citations.map((c) => c.sourceId)).toEqual(['s2']);
    const fromDb = buildGroundedSourceContext({ sources, budgetChars: 220, queryText: '归纳', ftsHits: [
      { sourceId: 's1', sourceTitle: '资料1', sourceKind: 'text', chunkIndex: 0, text: extract, lineStart: 1, lineEnd: 1 },
    ] });
    expect(fromDb.usedFts).toBe(true);
    expect(fromDb.promptText).toContain('【[S2:L1] 资料1 · 自动核实·官方文档】');
  });

  it('目录提案可省略参照，逐条清理非法条目与过长文本', () => {
    const chapters = [{ title: '第一个概念' }];
    const parse = (referenceAnchors?: unknown) => parseOutlineResponse(JSON.stringify({ chapters, referenceAnchors }));
    expect(parse().referenceAnchors).toBeUndefined();
    expect(parse('bad').chapters).toHaveLength(1);
    const parsed = parse([null, { ...anchor, kind: 'bad' }, anchor, { ...anchor, name: '长'.repeat(210), url: 'javascript:void(0)' }]);
    expect(parsed.referenceAnchors?.map((a) => a.name.length)).toEqual([4, 200]);
    expect(parsed.referenceAnchors?.[1]?.url).toBeUndefined();
    expect(buildOutlinePrompt({ title: '课程' }).instructions).toContain('"referenceAnchors"');
    const supplied = buildOutlinePrompt({ title: '课程', referenceAnchors: [anchor] });
    expect(supplied.instructions).not.toContain('"referenceAnchors"');
    expect(supplied.messages[0]!.content).toContain('严禁虚构页码');
  });
});

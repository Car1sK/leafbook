import type { SupplementalSearch } from './web-search.js';
import type { Language } from '../shared/language.js';
import type { CompanionSource } from '../shared/companion.js';

// Editorial references for offline use. Only the narrow fact belongs to
// the source. Applications in another field are proposals, not quotations.
const library = [
  [
    'viewport',
    'Intersection Observer',
    'https://developer.mozilla.org/en-US/docs/Web/API/Intersection_Observer_API',
    '观察元素与视口的交叉状态，按可见性加载媒体或列表。',
    'Observe when elements enter a viewport to load content on demand.',
  ],
  [
    'dominators',
    '支配关系 · Dominators',
    'https://www.cs.cornell.edu/courses/cs6120/2020fa/lesson/5/',
    '从入口到某点的所有路径都经过的节点。',
    'Find which nodes every path from the entry to a destination must visit.',
  ],
  [
    'dag',
    '先修依赖 · NetworkX',
    'https://networkx.org/documentation/stable/reference/algorithms/generated/networkx.algorithms.dag.ancestors.html',
    '从一个目标反查所有能沿有向路径到达它的节点。',
    'Trace all nodes with a directed path to a target.',
  ],
  [
    'capture',
    'Playwright',
    'https://playwright.dev/docs/videos',
    '把可重复的网页操作录制成视频。',
    'Record repeatable browser tasks as video.',
  ],
  [
    'async',
    '异步请求与响应 · Asynchronous request-reply',
    'https://learn.microsoft.com/en-us/azure/architecture/patterns/async-request-reply',
    '长任务先确认受理，再单独查询进展与结果。',
    'Acknowledge long jobs, then poll for status and results.',
  ],
  [
    'vtt',
    '时间标记 · WebVTT',
    'https://developer.mozilla.org/en-US/docs/Web/API/WebVTT_API',
    '把字幕或元数据按时间段挂到音视频。',
    'Attach captions or timed metadata to audio or video.',
  ],
  [
    'solver',
    '约束求解 · CP-SAT',
    'https://developers.google.com/optimization/cp/cp_solver',
    '把离散条件交给求解器寻找可行组合或枚举解。',
    'Find or enumerate feasible combinations of integer constraints.',
  ],
  [
    'page',
    '整页视觉检索 · ColPali',
    'https://huggingface.co/docs/transformers/en/model_doc/colpali',
    '把文档页当作图像匹配，利用图形和排版找原页。',
    'Retrieve pages using visual features including layout and figures.',
  ],
  [
    'lineage',
    '来源追踪 · PROV',
    'https://www.w3.org/TR/prov-primer/',
    '记录数据、参与者和加工步骤之间的来源关系。',
    'Record which entities, people and activities produced an artifact.',
  ],
  [
    'schema',
    'JSON Schema',
    'https://json-schema.org/overview/what-is-jsonschema',
    '用共享结构约束不同工具或模型交接的数据。',
    'Specify data structure and constraints across tools.',
  ],
  [
    'journal',
    '事件溯源 · Event sourcing',
    'https://learn.microsoft.com/en-us/azure/architecture/patterns/event-sourcing',
    '保存有序事件，可回放重建状态。',
    'Reconstruct state by replaying recorded events.',
  ],
  [
    'access',
    '对比度 · WCAG',
    'https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html',
    '对照可读性标准选择文字与背景的亮度对比。',
    'Check relative luminance contrast of text against its background.',
  ],
  [
    'state',
    '状态机 · Statecharts',
    'https://stately.ai/docs/state-machines-and-statecharts',
    '用状态、事件和转换描述交互路径。',
    'Describe interactive paths using states, events and transitions.',
  ],
  [
    'ink',
    '互动叙事 · ink',
    'https://github.com/inkle/ink/blob/master/Documentation/WritingWithInk.md',
    '通过选择、汇合和条件组织可分支的剧本。',
    'Organize a branching narrative with choices, conditions and joins.',
  ],
  [
    'sprite',
    '精灵图集 · Sprite sheets',
    'https://docs.godotengine.org/en/stable/tutorials/2d/2d_sprite_animation.html',
    '在二维动画中按帧播放图集或多张图片。',
    'Animate a 2D sprite with frames from a sheet or image sequence.',
  ],
  [
    'transcribe',
    '语音转写 · Whisper',
    'https://github.com/openai/whisper',
    '从音频识别语音，生成多语种文字记录。',
    'Transcribe speech in multiple languages.',
  ],
  [
    'ocr',
    '光学字符识别 · OCR',
    'https://tesseract-ocr.github.io/tessdoc/',
    '从扫描图像提取可搜索文字。',
    'Extract searchable text from scanned images.',
  ],
  [
    'feedback',
    '用户访谈 · In-depth interviews',
    'https://www.gov.uk/service-manual/user-research/using-in-depth-interviews',
    '围绕真实经历追问具体情境，找出用户实际需要。',
    'Ask about concrete experiences to understand a user’s needs.',
  ],
  [
    'history',
    '版本二分 · Git bisect',
    'https://git-scm.com/docs/git-bisect',
    '在可用和出错版本之间逐步缩小问题首次出现的范围。',
    'Narrow down which revision introduced a change.',
  ],
  [
    'matching',
    '序列差异 · SequenceMatcher',
    'https://docs.python.org/3/library/difflib.html',
    '对齐序列，标出相同与改动的片段。',
    'Align sequences to locate matching and changed sections.',
  ],
] as const;

function localTitle(title: string, language: Language) {
  return language === 'en' ? title.split(' · ').at(-1)! : title;
}
const normalize = (name: string) =>
  name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s.·_-]/g, '');
export function methodNotes(language: Language) {
  return library.map(([key, method, , zh, en]) => ({
    key,
    method: localTitle(method, language),
    fact: language === 'en' ? en : zh,
  }));
}

export function methodReference(
  key: string | undefined,
  language: Language,
  method: string,
): CompanionSource | undefined {
  const row = library.find(([id]) => key === id);
  if (!row) return;
  const [, title, url, zh, en] = row;
  const offered = normalize(method);
  const refers = title.split(' · ').some((alias) => {
    const name = normalize(alias);
    if (name.length <= 4 && /^[a-z]+$/.test(name))
      return method
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .includes(name);
    return offered.includes(name);
  });
  if (!refers) return;
  return { title: localTitle(title, language), url, excerpt: language === 'en' ? en : zh };
}
// Supply known URLs only from the local bibliography. They still pass through
// the regular source-discovery allowlist, fetch and redirect checks.
export function companionSearch(search?: SupplementalSearch): SupplementalSearch {
  return async (query, signal) => {
    const name = normalize(query);
    const match = library.find(([, title]) => title.split(' · ').some((alias) => normalize(alias) === name));
    const found = (await search?.(query, signal)) ?? [];
    return match ? [match[2], ...found] : found;
  };
}

export function passageFor(content: string, query: string) {
  const text = content.replace(/\s+/g, ' ');
  const limit = 1300;
  if (text.length <= limit) return text;
  const hit = text.toLowerCase().indexOf(query.toLowerCase());
  const start = Math.max(0, Math.min(text.length - limit, hit - 260));
  return text.slice(start, start + limit).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, '');
}
// Source discovery groups by authority. Preserve that order among equally
// relevant pages, but lead with the complete method name rather than one word.
export function rankSources<T extends { title: string; content: string }>(sources: T[], query: string) {
  const term = normalize(query);
  return sources
    .map((source) => {
      const title = normalize(source.title);
      const relevance =
        title === term ? 3 : title.includes(term) ? 2 : normalize(source.content).includes(term) ? 1 : 0;
      return { source, relevance };
    })
    .sort((a, b) => b.relevance - a.relevance)
    .map((v) => v.source);
}

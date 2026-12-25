export type Topic = { method: string; application: string };

const fold = (s: string) => s.normalize('NFKC').toLowerCase().trim();
const han = /\p{Script=Han}/u;
const words = new Intl.Segmenter('zh', { granularity: 'word' });
const bilingual = /(?<=\p{Script=Han}{2})\s+(?=[a-z]{2})|(?<=[a-z]{2})\s+(?=\p{Script=Han}{2})/gu;

function names(method: string) {
  // 只比完整短名，保留 C++、C#、B+树等名称中有意义的符号。
  return fold(method)
    .replace(bilingual, '|')
    .replace(/(?<=[a-z])\.(?=[a-z])/g, '')
    .split(/[(),|·]|\s+\/\s+|(?<=\p{Script=Han})\/|\/(?=\p{Script=Han})/u)
    .map((name) => name.replace(/[^\p{L}\p{N}+#*./]/gu, ''))
    .filter((name) => /[\p{L}\p{N}]/u.test(name));
}

function sameMethod(a: string[], b: string[]) {
  if (!a.some((name) => b.includes(name))) return false;
  // 两边都给出了同一语种的不同全名时，共用简称不足以判重。
  const left = a.filter((name) => !b.includes(name));
  const right = b.filter((name) => !a.includes(name));
  return !left.some((x) => right.some((y) => han.test(x) === han.test(y)));
}

export function repeatsMethod(method: string, prior: string[]) {
  const candidate = names(method);
  return prior.some((name) => sameMethod(candidate, names(name)));
}

const useText = (s: string) => fold(s).replace(/^(如何|怎么|how to\s+)/, '');
const compact = (s: string) => s.replace(/[^\p{L}\p{N}+#*]/gu, '');
const identifiers = (s: string) => s.match(/[a-z0-9][a-z0-9+#*]*/g)?.join(' ');

function terms(text: string) {
  const result = new Set<string>();
  for (const { segment, isWordLike } of words.segment(text)) {
    if (isWordLike && !/^(的|了|the|a|an)$/.test(segment)) result.add(segment);
  }
  return [...result];
}

function sameApplication(a: string, b: string) {
  const x = compact(a);
  const y = compact(b);
  if (!x || !y) return false;
  if (x === y) return true;

  // 保留中文用途里专名出现的顺序，以免把来源和目标相反的工作合并。
  if ((han.test(a) || han.test(b)) && identifiers(a) !== identifiers(b)) return false;
  const left = terms(a);
  const right = terms(b);
  // 同样的动词和句式只替换了一个词，可能换了工作对象。
  if (
    left.length === right.length &&
    left[0] === right[0] &&
    left.filter((w, i) => w !== right[i]).length === 1
  )
    return false;
  const common = left.filter((term) => right.includes(term)).length;
  return common >= 3 && (2 * common) / (left.length + right.length) >= 0.75;
}

export function repeatsTopic(candidate: Topic, history: Topic[]): boolean {
  const method = names(candidate.method);
  const application = useText(candidate.application);
  return history.some(
    (t) => sameMethod(method, names(t.method)) && sameApplication(application, useText(t.application)),
  );
}

function brief(value: string, max: number) {
  const first = value
    .trim()
    .split(/[\r\n。！？!?；;]|\.(?=\s|$)/, 1)[0]!
    .replace(/\s+/g, ' ')
    .trim();
  if (/[:："“”「」]/.test(first)) return '';
  return Array.from(first).slice(0, max).join('');
}

export function recentTopics(history: Topic[], limit = 8): Topic[] {
  const recent: Topic[] = [];
  for (const item of history) {
    if (recent.length >= limit) break;
    const topic = { method: brief(item.method, 48), application: brief(item.application, 80) };
    if (topic.method && topic.application && !repeatsTopic(topic, recent)) recent.push(topic);
  }
  return recent;
}

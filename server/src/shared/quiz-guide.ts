// A reading check is practice, never a second graded quiz. Keep the exact
// phrases and answer labels together when a quiz travels in a backup.
export interface ReadingStep {
  quote: string;
  prompt: string;
  options: string[];
  answerLetter: string;
  answerText: string;
  why: string;
}

export const pointRoles = ['goal', 'given', 'constraint'] as const;
export interface ReadingPoint {
  role: typeof pointRoles[number];
  text: string;
  quote: string;
}

export interface QuizGuide {
  foreign: boolean;
  steps: ReadingStep[];
  points?: ReadingPoint[];
  feedback?: string[];
}

// A second, on-demand request may fill a partial guide. Keep the original
// steps (and their indexes) intact, even when the first guide was temporary.
export function extendQuizGuide(guide: QuizGuide | undefined, extra: QuizGuide): QuizGuide | undefined {
  const addSteps = !guide?.steps.length && extra.steps.length > 0;
  const addPoints = !guide?.points?.length && extra.points?.length;
  if (!addSteps && !addPoints) return;
  return {
    ...guide, foreign: guide?.foreign ?? extra.foreign,
    steps: guide?.steps.length ? guide.steps : extra.steps,
    points: guide?.points ?? extra.points,
  };
}

function short(value: unknown, limit: number) {
  return typeof value === 'string' && value.length <= limit ? value.trim() : '';
}

function object(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
}

function plain(value: string) {
  return value.normalize('NFKC').replace(/\*\*|[$\x60]/g, '').replace(/\s+/g, ' ').trim();
}

function normalized(value: string) {
  return plain(value).toLowerCase();
}

// Explicit verdicts can give away numbers or option text as well as letters.
// Bare English articles in phrases such as “choose a direction” are not labels.
function givesAnswer(text: string) {
  const s = plain(text);
  return /(?:答案|正确选项)\s*(?:为|是|选|:)|\b(?:(?:correct|final)\s+(?:option|answer|choice)|answer)\s*(?:is\b|:)/i.test(s)
    || /\b[A-H]\s*(?:是正确(?:选项|答案)|is (?:the )?(?:correct|right)\b)/i.test(s)
    || /(?:应选|选择|选项|选)\s*:?\s*[A-H]\b/.test(s)
    || /\b(?:[Cc]hoose|[Pp]ick|[Oo]ption)\s*:?\s*[A-H]\b/.test(s);
}

// Keep the source text exactly as printed, even if the model flattened line breaks.
// Do not match a fragment cut out of a number, word or negated comparison.
function sourceQuote(question: string, quote: string) {
  if (!quote) return;
  const flat = question.replace(/\s+/g, ' ');
  const phrase = quote.replace(/\s+/g, ' ');
  const pos = flat.indexOf(phrase);
  if (pos < 0 || flat.lastIndexOf(phrase) !== pos) return;
  const before = flat.slice(0, pos);
  const after = flat.slice(pos + phrase.length);
  if (/[a-z0-9]$/i.test(before) && /^[a-z0-9]/i.test(phrase)) return;
  if (/[a-z0-9]$/i.test(phrase) && /^[a-z0-9]/i.test(after)) return;
  if (/(?:\b(?:not|no|never|without|except)|不|非|未|不得|不能|不超过|至少|至多)\s*$/i.test(before)) return;
  if (/\d$/.test(phrase) && /^(?:[.,:]\d|[%‰])/.test(after)) return;
  if (/^\d/.test(phrase) && /(?:[−-]|\d[.,:]|\b(?:at least|at most|less than|more than|up to)\s+|[<>≤≥]=?\s*)$/i.test(before)) return;
  if (question.includes(phrase)) return phrase;
  // Restore the original whitespace without building a regex from input.
  let start = pos;
  let end = pos + phrase.length;
  for (const match of question.matchAll(/\s+/g)) {
    if (match.index >= end) break;
    if (match.index < start) start += match[0].length - 1;
    end += match[0].length - 1;
  }
  return question.slice(start, end);
}

function quantities(text: string) {
  return plain(text).replaceAll('−', '-').replaceAll('\\%', '%')
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
    .match(/-?\d+(?:[.:]\d+)*(?:\s*[%‰])?/g)?.map(v => v.replace(/\s/g, '')) ?? [];
}

function supportedPoint(quote: string, text: string) {
  const numbers = new Set(quantities(quote));
  if (quantities(text).some(value => !numbers.has(value))) return false;
  // Compare explicit measurement symbols, not ordinary words following a number.
  const units = /(\d+(?:\.\d+)?)\s*((?:[pnµμmkMG]?)(?:g|m|s|L|l|W|V|Hz|Pa|J|B|mol)|kg|cm|mm|km|h|min|ft|lb|mph|°[CF])\b/g;
  const source = [...quote.matchAll(units)];
  for (const [, value, unit] of text.matchAll(units)) {
    const matches = source.filter(m => m[1] === value);
    if (matches.length && !matches.some(m => m[2] === unit)) return false;
  }
  const lower = /至少|不低于|不少于|\b(?:at least|(?:no|not) less than)\b|≥|>=/i;
  const upper = /至多|最多|不高于|不超过|\b(?:at most|(?:no|not) more than|up to)\b|≤|<=/i;
  if (lower.test(quote) && !upper.test(quote) && upper.test(text)) return false;
  if (upper.test(quote) && !lower.test(quote) && lower.test(text)) return false;
  return !/(?:代入.*(?:得到|可得)|所以选|可排除选项|the result is|therefore choose|\bsubstitut\w* .*gives\b)/i.test(text);
}

function readPoints(raw: unknown, question: string, choices: string[]) {
  const points: ReadingPoint[] = [];
  if (!Array.isArray(raw)) return points;
  for (const value of raw.slice(0, 8)) {
    const item = object(value);
    const role = pointRoles.find(name => item?.role === name);
    const text = short(item?.text, 200);
    const quote = sourceQuote(question, short(item?.quote, 360));
    if (!role || !quote || !text || givesAnswer(text) || choices.includes(normalized(text)) ||
        !supportedPoint(quote, text) || points.some(p => normalized(p.text) === normalized(text))) continue;
    points.push({ role, text, quote });
  }
  return points.sort((a, b) => pointRoles.indexOf(a.role) - pointRoles.indexOf(b.role)).slice(0, 6);
}

// This layer can be discarded independently. In particular, never reindex
// the options around a blank value or accept a guessed quote.
export function readQuizGuide(raw: unknown, question: string, choices: string[]): QuizGuide | undefined {
  const source = object(raw);
  if (!source) return;
  const steps: ReadingStep[] = [];
  const finalChoices = choices.map(normalized);
  const points = readPoints(source.points, question, finalChoices);
  const candidates = Array.isArray(source.steps) && source.steps.length <= 3 ? source.steps : [];
  for (const rawStep of candidates) {
    const step = object(rawStep);
    if (!step || !Array.isArray(step.options) || step.options.length < 2 || step.options.length > 4) continue;
    const quote = short(step.quote, 180);
    const prompt = short(step.prompt, 240);
    const why = short(step.why, 400);
    const pos = question.indexOf(quote);
    if (!quote || !prompt || !why || pos < 0 || question.lastIndexOf(quote) !== pos ||
        steps.some(s => pos < question.indexOf(s.quote) + s.quote.length && question.indexOf(s.quote) < pos + quote.length)) continue;
    const options = step.options.map(v => short(v, 180));
    const answerLetter = short(step.answerLetter, 2).toUpperCase();
    const answerText = short(step.answerText, 180);
    if (!/^[A-D]$/.test(answerLetter) || !answerText || options[answerLetter.charCodeAt(0) - 65] !== answerText ||
        options.some(s => !s) || new Set(options.map(normalized)).size !== options.length) continue;
    if ([prompt, why, ...options].some(s => givesAnswer(s) || finalChoices.includes(normalized(s))) ||
        normalized(prompt) === normalized(question)) continue;
    steps.push({ quote, prompt, options, answerLetter, answerText, why });
  }
  if (!steps.length && !points.length) return;
  const feedback = Array.isArray(source.feedback) && source.feedback.length === choices.length
    ? source.feedback.map(value => short(value, 320)) : undefined;
  return { foreign: source.foreign === true, steps, ...(points.length ? { points } : {}),
    ...(feedback?.every(Boolean) ? { feedback } : {}) };
}

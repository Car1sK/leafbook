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

export interface QuizGuide {
  foreign: boolean;
  steps: ReadingStep[];
  feedback?: string[];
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
    || /(?:应选|选择|选项|选)\s*:?\s*[A-H]\b/.test(s)
    || /\b(?:[Cc]hoose|[Pp]ick|[Oo]ption)\s*:?\s*[A-H]\b/.test(s);
}

// This layer can be discarded independently. In particular, never reindex
// the options around a blank value or accept a guessed quote.
export function readQuizGuide(raw: unknown, question: string, choices: string[]): QuizGuide | undefined {
  const source = object(raw);
  if (!source || !Array.isArray(source.steps) || source.steps.length > 3) return;
  const steps: ReadingStep[] = [];
  const finalChoices = choices.map(normalized);
  for (const rawStep of source.steps) {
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
  if (!steps.length) return;
  const feedback = Array.isArray(source.feedback) && source.feedback.length === choices.length
    ? source.feedback.map(value => short(value, 320)) : undefined;
  return { foreign: source.foreign === true, steps, ...(feedback?.every(Boolean) ? { feedback } : {}) };
}

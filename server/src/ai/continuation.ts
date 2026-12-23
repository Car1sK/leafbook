import type { TokenUsage } from '../types.js';
import { studyText, type StudyLanguages } from '../shared/language.js';
import { uiText } from '../languages.js';
import { ProviderRequestError, type AIProviderManager, type StreamTextParams, type StreamTextResult } from './provider.js';

const MAX_CONTINUATIONS = 2;
const MIN_INTERRUPTED_CHARS = 4_096;
const OUTLINE = '<<<OUTLINE_JSON>>>';
const PART = '<<<PART_1>>>';

function bodyOnly(text: string): string {
  const start = text.trimStart();
  if (!start.startsWith(OUTLINE) && !start.startsWith(PART)) return text;
  const boundary = start.indexOf(PART);
  return boundary < 0 ? '' : start.slice(boundary + PART.length).replace(/^\r?\n+/, '');
}

function canContinue(error: ProviderRequestError, added: string): boolean {
  if (!error.retryable || (error.status ?? 0) >= 400) return false;
  const body = bodyOnly(added).trim();
  if (!body) return false;
  if (error.code === 'output_truncated' || error.code === 'response_incomplete') return true;
  // Only this attempt's new body counts. A short outage after a long answer still stops.
  return error.code === 'stream_interrupted' && body.replace(/\s/g, '').length >= MIN_INTERRUPTED_CHARS;
}

function resumePrompt(params: StreamTextParams, previous: string, study?: StudyLanguages): StreamTextParams {
  // Keep the original question, sources and plan. Bound the extra history, not the source material.
  const context = previous.length <= 32_000 ? previous
    : previous.slice(0, 4_000) + studyText(study, '\n…（中间已写内容略）…\n', '\n… [middle omitted] …\n') + previous.slice(-28_000);
  return {
    ...params,
    instructions: params.instructions + '\n' + studyText(study,
      '本轮只续写上一条回答。开头、提纲和分隔标记已经输出，不再重复。沿用原问、各部分的语言约定、原资料、引用编号和提纲，只完成当前问题或当前小节，不进入下一节。只出题的要求继续有效。',
      'Continue the interrupted response only. Keep the original request, language choices for each part, sources, citation IDs and plan. Honor any questions-only restriction. Finish the current question or section without repeating the opening, outline or delimiters. Stop before the next section.'),
    messages: [
      ...params.messages,
      { role: 'assistant', content: context },
      { role: 'user', content: studyText(study,
        '请从中断处的下一个字直接接着写，补全未完的句子、引语、公式或代码，保持原有格式，自然收尾。只输出新增正文，不复述、不加过渡说明。',
        'Resume at the very next character, including any needed space. Complete unfinished words, quotes, formulas, code or JSON in the original format. Return only new text, with no recap or introduction.') },
    ],
  };
}

// A provider may echo the last sentence or replay the whole answer across many deltas.
// Delay only the ambiguous prefix. Once joined, send every subsequent delta unchanged.
function joinContinuation(previous: string, emit: (delta: string) => void) {
  const before = bodyOnly(previous).trim();
  let pending = '';
  let joined = false;
  let checkAt = 1;
  const flush = (finished: boolean) => {
    const start = pending.trimStart();
    if (!finished && (OUTLINE.startsWith(start) || PART.startsWith(start))) return;
    const body = bodyOnly(pending);
    const next = body.trimStart();
    if (!next) return;
    if (!finished && before.includes(next.trimEnd())) {
      // Check long verbatim replays in batches instead of rescanning them token by token.
      checkAt = pending.length + Math.min(next.length, 256);
      return;
    }
    if (next.trimEnd() === before) return;
    joined = true;
    pending = '';
    const separated = /\s$/.test(previous) || body !== next;
    // Avoid treating a single repeated character or Markdown whitespace as an echo.
    for (let size = Math.min(before.length, next.length); size >= 2; size--) {
      if (before.endsWith(next.slice(0, size))) {
        // Across a space, a partial word match ("can" + "answer") is not a replay.
        const overlapStart = before.length - size;
        if (separated && (/\p{Script=Latin}{2}/u.test(before.slice(overlapStart - 1, overlapStart + 1)) ||
          /\p{Script=Latin}{2}/u.test(next.slice(size - 1, size + 1)))) continue;
        if (size < next.length) emit(next.slice(size));
        return;
      }
    }
    emit(body);
  };
  return {
    push(delta: string) {
      if (joined) return emit(delta);
      pending += delta;
      if (pending.length >= checkAt) flush(false);
    },
    finish() {
      if (!joined) flush(true);
    },
  };
}

/** Continue a single answer inside the caller's existing stream, without creating a new turn or node. */
export async function streamTextWithContinuation(
  provider: Pick<AIProviderManager, 'streamText'>,
  params: StreamTextParams,
  previous = '',
  study?: StudyLanguages,
): Promise<StreamTextResult> {
  let text = previous;
  let interrupted: ProviderRequestError | undefined;
  const usage: TokenUsage = {};
  const addUsage = (part?: TokenUsage) => {
    for (const key of ['inputTokens', 'outputTokens', 'cachedTokens'] as const) {
      if (part?.[key] !== undefined) usage[key] = (usage[key] ?? 0) + part[key];
    }
  };
  const checkCancelled = () => {
    if (!params.signal?.aborted) return;
    if (params.signal.reason instanceof ProviderRequestError) throw params.signal.reason;
    throw new ProviderRequestError('cancelled', uiText('已停止生成。', 'Generation stopped.'));
  };
  for (let attempt = 0; ; attempt++) {
    checkCancelled();
    const offset = text.length;
    let deliveryError: unknown;
    const emit = (delta: string) => {
      if (params.signal?.aborted) return;
      text += delta;
      try {
        params.onDelta?.(delta);
      } catch (error) {
        // Both transports can translate callback exceptions into a connection error.
        deliveryError = error;
        throw error;
      }
    };
    const join = offset ? joinContinuation(text, emit) : undefined;
    let result: StreamTextResult;
    try {
      result = await provider.streamText({
        ...(join ? resumePrompt(params, text, study) : params),
        onDelta: join?.push ?? emit,
      });
    } catch (error) {
      checkCancelled();
      if (deliveryError !== undefined) throw deliveryError;
      join?.finish();
      if (!(error instanceof ProviderRequestError) || attempt >= MAX_CONTINUATIONS ||
          !canContinue(error, text.slice(offset))) throw error;
      addUsage(error.usage);
      interrupted = error;
      continue;
    }
    join?.finish();
    checkCancelled();
    if (join && !text.slice(offset).trim()) {
      throw interrupted ?? new ProviderRequestError('empty_response', uiText('没有收到新的正文，原文已保留。', 'No new text was received. The original answer is intact.'), true);
    }
    addUsage(result.usage);
    return { ...result, text, ...(Object.keys(usage).length ? { usage } : {}) };
  }
}

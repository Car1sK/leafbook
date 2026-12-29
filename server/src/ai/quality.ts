import { checkQuizGroup } from './quiz-check.js';
import { contradictoryQuestions, newQuizId, quizzesIn, type QuizRef } from './quiz-blocks.js';
import { hashQuizQuestion, type QuizCheck } from '../shared/quiz.js';
import { studyText, type StudyLanguages } from '../shared/language.js';
import { quizConflict } from '../shared/quality-rules.js';
import type { AIProviderManager, StreamTextParams, StreamTextResult } from './provider.js';
import type { TokenUsage } from '../types.js';

export type QualitySend = (p: Pick<StreamTextParams, 'instructions' | 'messages'>) => Promise<StreamTextResult>;

// A verification outage must not cancel the original answer. The caller's signal
// still wins for an explicit stop, a closed tab, or a superseded generation.
export function qualitySession(
  provider: Pick<AIProviderManager, 'streamText'>,
  signal: AbortSignal,
  onProgress?: () => void,
  maxRequests = 2,
  timeoutMs: number | 'generation' = 90_000,
) {
  const consumed: TokenUsage = {};
  let requests = 0;
  const send: QualitySend = async prompt => {
    signal.throwIfAborted();
    // A stray quiz in a corrected exam lesson must not start an unbounded
    // second review pipeline. A single-question rewrite also pays for its new draft.
    if (requests >= maxRequests) throw new Error('本轮核对次数已用完。');
    requests++;
    // Retrieval shares the generation watchdog. Unlike post-answer checks,
    // a long, actively streaming lookup should not expire at a fixed deadline.
    const limit = timeoutMs === 'generation' ? signal : AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
    let rejectAbort: (e: unknown) => void;
    const cancelled = new Promise<never>((_, reject) => {
      rejectAbort = reject;
    });
    const abort = () => rejectAbort(limit.reason);
    limit.addEventListener('abort', abort, { once: true });
    try {
      onProgress?.();
      const reply = await Promise.race([
        provider.streamText({
          ...prompt,
          signal: limit,
          onDelta: delta => {
            if (delta && !limit.aborted) onProgress?.();
          },
        }),
        cancelled,
      ]);
      limit.throwIfAborted();
      for (const key of ['inputTokens', 'outputTokens', 'cachedTokens'] as const) {
        if (reply.usage?.[key] !== undefined) consumed[key] = (consumed[key] ?? 0) + reply.usage[key];
      }
      return reply;
    } finally {
      limit.removeEventListener('abort', abort);
    }
  };
  return {
    send,
    signal,
    usage(first?: TokenUsage) {
      if (!Object.keys(consumed).length) return first;
      const result = { ...first };
      for (const key of ['inputTokens', 'outputTokens', 'cachedTokens'] as const) {
        if (consumed[key] !== undefined) result[key] = (result[key] ?? 0) + consumed[key];
      }
      return result;
    },
  };
}
export type QualitySession = ReturnType<typeof qualitySession>;

// The parser's original conflict string is part of quizKey. Only localize the check.
function parserConflict(reason: string | undefined, study?: StudyLanguages) {
  if (reason === '标出的答案与选项内容不一致。')
    return studyText(study, reason, 'The marked answer does not match the option text.');
  if (reason === '题目含空白或重复选项。')
    return studyText(study, reason, 'The question contains blank or duplicate options.');
  return reason;
}

export async function checkNewQuizzes(
  rows: QuizRef[],
  evidence: string,
  session: QualitySession,
  study?: StudyLanguages,
): Promise<QuizCheck[]> {
  const ids = new Map<string, string>();
  const distinct = [...new Map(rows.map(row => [row.key, row])).values()];
  const conflicts = contradictoryQuestions(distinct);
  const tasks = distinct.map(({ key, item, raw }, i) => {
    const id = 'q' + (i + 1);
    ids.set(id, key);
    const multiple = conflicts.has(hashQuizQuestion(item.question, item.options));
    const values = raw as Record<string, unknown>;
    const conflict =
      parserConflict(item.conflict, study) ??
      quizConflict(item, study) ??
      (multiple
        ? studyText(study, '相同题目给出了不同的正确选项。', 'The same question has different marked answers.')
        : (typeof values.answerLetter === 'string') !== (typeof values.answerText === 'string')
          ? studyText(study, '答案缺少对应的选项字母或原文。', 'The answer is missing its option letter or exact text.')
          : undefined);
    return { id, ...item, conflict };
  });
  const checks = await checkQuizGroup(tasks, evidence, session.send, session.signal, study);
  return checks.map(({ id, ...check }) => ({
    ...check,
    key: ids.get(id)!,
    id: newQuizId(),
  }));
}

export function newQuizChecks(
  text: string,
  evidence: string,
  session: QualitySession,
  notify: () => void,
  study?: StudyLanguages,
) {
  const rows = quizzesIn(text);
  if (rows.length) notify();
  return checkNewQuizzes(rows, evidence, session, study);
}

import { createHmac, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { ProviderRequestError, type AIProviderManager, type StreamTextParams } from './provider.js';
import type { ChatMessage } from '../types.js';
import type { ReviewEngine } from '../storage/review-engine.js';

export const conceptSelection = z
  .object({
    ticket: z.string().length(64),
    sourceId: z.string().min(1).max(80),
    labels: z.array(z.string().trim().min(1).max(32)).min(1).max(4),
  })
  .strict();

type Selection = z.infer<typeof conceptSelection>;
const salt = randomBytes(32);
function ticket(destination: string, bookId: string, engine: ReviewEngine) {
  return createHmac('sha256', salt)
    .update(JSON.stringify([destination, bookId, engine.conceptRevision]))
    .digest('hex');
}

export async function conceptPreview(provider: AIProviderManager, engine: ReviewEngine, bookId: string) {
  const { id, label } = await provider.describeDestination();
  return { to: label, ticket: ticket(id, bookId, engine), books: engine.conceptChoices(bookId) };
}

// Bind the initial answer, automatic continuations and quality checks to the same actual receiver.
// The opaque ticket lives only in the question form, never in saved node or retry data.
export function forGeneration(
  provider: Pick<AIProviderManager, 'streamText'>,
  engine: ReviewEngine,
  bookId: string,
  selected?: Selection,
) {
  let firstDestination: string | undefined;
  const checkDestination = (id: string) => {
    if (
      (firstDestination && firstDestination !== id) ||
      (selected && selected.ticket !== ticket(id, bookId, engine))
    ) {
      throw new ProviderRequestError(
        'connection_changed',
        '模型连接已变化或选中的书已切换学习档位。请重新确认后再提问。',
        false,
        409,
      );
    }
    firstDestination = id;
    if (!selected) return;
    const source = engine.conceptChoices(bookId, selected.sourceId)[0];
    if (!source || !selected.labels.every(label => source.concepts.includes(label))) {
      throw new ProviderRequestError('concepts_changed', '所选概念已不可用，请重新选择。', false, 409);
    }
  };
  return { streamText: (params: StreamTextParams) => provider.streamText({ ...params, checkDestination }) };
}

export function withConcepts(messages: ChatMessage[], selection: Selection): ChatMessage[] {
  // Reference data belongs to the reader's message, never to developer-level instructions.
  const copy = [...messages];
  let question = copy.length - 1;
  while (question >= 0 && copy[question]!.role !== 'user') question--;
  if (question < 0) throw new Error('找不到提问内容。');
  const content =
    copy[question]!.content +
    '\n本次提问选了以下概念供类比，仅作参考，不能作为资料证据。\n' +
    JSON.stringify(selection.labels);
  copy[question] = { role: 'user', content };
  return copy;
}

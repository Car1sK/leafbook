// The local retriever can use the selection itself when the entire
// question is just the reader's choice of explanation style.
export const selectionQuestions = {
  definition: [
    '这是什么？请先给出准确的定义，再结合原文简要解释关键词。如果是定理，请说清它的前提和结论。',
    'What is this? Give a precise definition, then briefly explain the key terms in context. For a theorem, state its assumptions and conclusion.',
  ],
  example: [
    '请先用通俗易懂的话解释这段内容，再举一个具体的例子，说明例子中的细节怎样对应原文。',
    'Explain this passage in plain language. Give a concrete example and show how its details match the text.',
  ],
  diagram: [
    '请画一张最能解释选中内容的图，带我从图上读出关键一步和结论。若只有定性条件就画无刻度示意图，不能编造数据。若图不能说明问题，用简短对照表。',
    'Draw a diagram to explain the selection. Walk me through the key step and the conclusion. If the information is qualitative, use an unscaled sketch and never invent data. If a diagram would not help, use a short comparison table.',
  ],
  principle: [
    '请深挖这背后的底层原因和推导逻辑',
    'Explain the underlying principles and walk me through the reasoning step by step.',
  ],
} as const;

const presetText = new Set<string>(Object.values(selectionQuestions).flat());
export function isSelectionQuestion(text: string) {
  const q = text.trim();
  return presetText.has(q) ||
    /^(?:请|帮我|给我|please\s+)*(?:这是什么|这个是什么意思|这是什么意思|解释一下|举个例子|通俗讲|深挖原理|画图讲|what (?:is|does) this(?: mean)?|define it|give (?:me )?an example)[\s。.!?？]*$/i.test(q);
}

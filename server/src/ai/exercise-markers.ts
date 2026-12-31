// Grammar for printed ordinal headings and answer boundaries, shared by
// indexing, lookup and question-only rendering. Never translate the source.
export const exerciseWord =
  /(?:problem|question|exercise|example|q|aufgabe|frage|exercice|pregunta|problema|ejercicio|exercício|questão|вопрос|задача|設問|問|問題|问题|문제|السؤال|سؤال|प्रश्न|câu(?:[ \t]+hỏi)?)/
    .source;
export const answerWord =
  /(?:参考答案|答案|解析|解答|解説|answers?|solutions?|réponse|lösung|antwort|respuesta|solución|resposta|solução|ответ|решение|정답|해답|الإجابة|الحل|उत्तर|đáp án)/
    .source;

export const exerciseHeading = new RegExp(
  String.raw`(?:${exerciseWord}[ \t]*[.#№]?[ \t]*\p{Nd}+(?![a-z0-9]|\.\d)|第[ \t]*\p{Nd}+[ \t]*题|(?:例题?|题目|习题)[ \t]*\p{Nd}+)`,
  'iu',
);
export const answerHeading = new RegExp('^[ \\t>#*•-]*' + answerWord + '[ \\t]*(?:[：:]|[.。](?=\\s|$)|$)', 'im');
export const numberedLine = new RegExp('^[ \\t]*(?:#{1,6}[ \\t]*)?' + exerciseHeading.source, 'imu');
export const printedLabel = new RegExp(
  '^[\\t ]*(?:#{1,6}[ \\t]*)?(?:[-*•][ \\t]+)?(?:' +
    exerciseWord +
    '[\\t ]*[.#№]?[ \\t]*0*(\\d{1,5})(?![a-z0-9]|\\.\\d)|(?:第[ \\t]*0*(\\d{1,5})[ \\t]*题|(?:例题?|题目|习题)[ \\t]*0*(\\d{1,5})(?!\\d))|([1-9]\\d{0,2})[.．、](?!\\d)(?=[ \\t]*(?:求|计算|已知|设|选|下列|判断|试|请|给定|假设|证明|[（(]|\\b(?:solve|find|verify|compute|suppose|let|choose|which|explain|calculate|given|what|how|show|evaluate)\\b)|[^\\n]{0,160}[?？]))',
  'gimu',
);
const answerFor = new RegExp('^[ \\t>#*•-]*' + answerWord +
  '[ \\t]*(?:[:：.]|to\\b|for\\b)?\\s*(' + exerciseHeading.source + ')', 'iu');
export function answerNumber(text: string) {
  const heading = answerFor.exec(ordinalDigits(text));
  if (heading) return Number(heading[1]!.match(/\d+/)?.[0]);
}
// A single worked answer ends at the next problem. Only an answer-key
// section, e.g. "Solutions", marks the rest of a combined volume.
export const answerBook =
  /^[ \t]*#{0,6}[ \t]*(?:(?:worked )?solutions|answer key|answers|参考答案|答案解析|试题解析|解答集|lösungen|soluciones|corrigé|gabarito|ответы|الإجابات)[ \t]*(?:〔第 \d+ (?:章 · 第 \d+ )?段〕)?[ \t]*$/im;
export const answerFile =
  /(?:^|[\s_.–—-])(?:worked[ _-]+solutions?|solutions?|answer[ _-]+key|answers|lösungen|soluciones|corrigé|gabarito|ответы)(?:[\s_.–—-]*\d+)?$|(?:参考答案|试题解析|答案解析|解答集?|정답|الإجابات|उत्तर|đáp án)$/i;
export const markingGuide = /(?:\brubric\b|\bmarking[ _-]+scheme\b|评分标准|评分细则|给分标准|评分说明)/i;

// These decimal scripts use one UTF-16 code unit per digit. Preserve all
// offsets into the original text, including when looking up a printed span.
export function ordinalDigits(text: string) {
  return text.replace(/[０-９٠-٩۰-۹०-९]/g, (digit) => {
    const n = digit.charCodeAt(0);
    return String(n - (n >= 0xff10 ? 0xff10 : n >= 0x966 ? 0x966 : n >= 0x6f0 ? 0x6f0 : 0x660));
  });
}

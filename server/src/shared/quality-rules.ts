import { languageOf, studyText, type StudyLanguages } from './language.js';

export function checkReasonLimit(study?: StudyLanguages) {
  return languageOf(study) === 'en' ? 480 : 120;
}

// 题卡和程序示例可能含有故意写错的选项。按整句判断语境，兼顾另起一行的公式。
const quoted = /[“”‘’「」『』"'`]|引用|(?:有人|学生|同学|老师)(?:说|认为|主张)|反[例面证驳]|错[误解写在的了]|误[算解写区把判认]|误以为/;
const uncertain = /假[设定如]|如果|若|并非|而非|不[是应该能可要对选]|别[写选算]|不成立|不正确|有误|为假|[勿莫]|为什么|是否|[吗呢?？]|矛盾/;
const reported = /\b(?:quotes?|quoted|said|says?|claims?|claimed|wrote|writes?|reported|answered|replied|argues?|argued|thinks?|believes?|counter[- ]?examples?|contradiction|misconceptions?|mistakes?|errors?|wrong(?:ly)?|incorrect(?:ly)?|false|invalid)\b/i;
const hypothetical = /\b(?:if|unless|suppose|supposing|assuming|assume|imagine|whether|might|could|would|not|never|cannot|avoid|instead of|rather than|reject(?:ed)?|exclud(?:e|ed)|eliminat(?:e|ed)|rul(?:e|ed) out|discard(?:ed)?)\b/i;
const refersBack = /^\s*(?:(?:this|that|it)(?: (?:claim|statement|answer|result|equation))? (?:is|was|would be)|rounded (?:to|up|down))\b/i;

function* statements(text: string, skip?: RegExp) {
  let fence = '';
  const lines: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const marker = line.match(/^\s*(`{3,}|~{3,})/)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = '';
      continue;
    }
    if (marker) {
      fence = marker;
      lines.push('');
      continue;
    }
    if (!/^(?:\s*>| {4}|\t)/.test(line)) lines.push(line);
  }
  // 引语可能包含多句。先隐藏内部句号和问号，再划分断言。
  const plain = lines.join('\n')
    .replace(/`[^`\n]*`/g, '…')
    .replace(/“[^“”]*”|‘[^‘’]*’|「[^「」]*」|『[^『』]*』|"[^"]*"|(?<![a-z])'[^']*'(?![a-z])/gi, '“…”')
    .replace(/\\[,;!]/g, ' ');
  const skipPart = (s: string) =>
    quoted.test(s) || uncertain.test(s) || reported.test(s) || hypothetical.test(s) || skip?.test(s);
  for (const paragraph of plain.split(/(?<=[。；;！？?])|\n[ \t]*\n/)) {
    const marked = paragraph.replace(/^([ \t]*(?:(?:option|choice) )?[A-H])\.(?=\s)/gim, '$1:');
    const sentences = marked.split(/(?<=\.)(?<!\b(?:approx|e\.g|i\.e)\.)(?=\s)/i);
    for (const [i, part] of sentences.entries()) {
      const next = sentences[i + 1];
      if (skipPart(part) || (next && refersBack.test(next) && skipPart(next))) continue;
      for (const line of part.replace(/\\[()[\]]|\${1,2}|\*\*/g, ' ').split('\n')) {
        if (line.trim()) yield line.trim();
      }
    }
  }
}

function normalizeNumbers(text: string) {
  return text.replace(/[０-９．＋－＝／＊]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/−/g, '-');
}

const skipArithmetic = /约|近似|舍入|四舍五入|取整|保留|估算|≈|误差|进制|取模|(?:模|mod)\s*\d|选项|排除|不等|错|\b[A-H][：:)]|\b(?:options?|choices?|distractors?|round(?:ed|ing)?|nearest|approx(?:imate(?:ly)?)?|roughly|about|estimat(?:e|ed|ion)|truncat(?:e|ed|ion)|decimal places?|significant (?:figures?|digits?)|binary|base|mod(?:ulo|ular)?|integer division)\b/i;
const englishLead = /\b(?:is|are|get|obtain|have|gives?|yields?|equals?|becomes?|so|therefore|thus|hence|then|since|because|calculate|compute)\s+$/i;
const operand = String.raw`-?\d{1,6}(?:\.\d{1,4})?`;
const fraction = new RegExp(String.raw`\\[dt]?frac\s*\{\s*(${operand})\s*\}\s*\{\s*(${operand})\s*\}`, 'g');
const equation = new RegExp(String.raw`(${operand})\s*([+×÷-])\s*(${operand})\s*=\s*(${operand})`, 'g');

// 用万分之一作整数单位。超出安全精度或需要舍入的结果留给审校。
const scale = 10_000;
const units = (value: string) => Math.round(Number(value) * scale);

function calculate(a: number, op: string, b: number) {
  if (op === '+') return a + b;
  if (op === '-') return a - b;
  if (op === '×') return Number.isSafeInteger(a * b) ? a * b / scale : undefined;
  if (b !== 0) return a * scale / b;
}

export function arithmeticConflicts(text: string, study?: StudyLanguages): string[] {
  const reasons = new Set<string>();
  for (const part of statements(text, skipArithmetic)) {
    if (!/[=＝]/.test(part)) continue;
    const math = normalizeNumbers(part)
      .replace(fraction, ' $1÷$2 ')
      .replace(/\\(?:times|cdot|ast)(?![a-zA-Z])|[·⋅*]/g, '×')
      .replace(/\\div(?![a-zA-Z])|\//g, '÷');
    for (const match of math.matchAll(equation)) {
      // 两端必须是明确的行文边界，不能截取变量、连算、千分位或单位的一部分。
      const prefix = math.slice(0, match.index);
      const left = prefix.trimEnd();
      const right = math.slice(match.index + match[0].length).trimStart();
      const a = match[1]!, op = match[2]!, b = match[3]!, given = match[4]!;
      if (left && !/[\u4e00-\u9fff，,：:]$/.test(left) && !englishLead.test(prefix)) continue;
      if (/\d[，,]$/.test(left) && /^\d{3}\b/.test(a)) continue;
      if (right && !/^(?:[。；;！]|[，,](?!\d{3}\b)|\.(?!\d)|因此|所以|故|从而|\[S\d+)/.test(right)) continue;
      const result = calculate(units(a), op, units(b));
      if (result === undefined || !Number.isSafeInteger(result)) continue;
      // 小数最后一位可能是按显示精度舍入的。
      const precision = given.split('.')[1]?.length;
      const tolerance = precision ? scale / (2 * 10 ** precision) : 0;
      if (Math.abs(result - units(given)) <= tolerance) continue;
      reasons.add(studyText(study,
        a + op + b + ' 的结果应为 ' + result / scale + '，文中写成了 ' + given,
        a + op + b + ' equals ' + result / scale + '. The text gives ' + given + '.',
      ));
      if (reasons.size === 3) return [...reasons];
    }
  }
  return [...reasons];
}

// 只读正向结论，选项的提及、排除和评价都不等于答案。
const conclusion = /^(?:本题的?)?(?:应[当该]?选择?|(?:故|因此|所以)应?选择?|(?:故|因此|所以)?(?:正确)?答案[是为：:])[：:]?(?:选项)?([A-H])项?[。.；;！!]?$/i;
const answerFirst = /^(?:(?:the )?(?:correct )?(?:answer|choice|option)(?: is\b|:)\s*|(?:we (?:should )?)?(?:choose|select) )(?:(?:option|choice) )?([A-H])$/i;
const letterFirst = /^(?:(?:option|choice) )?([A-H]) is (?:correct|the (?:correct )?(?:answer|choice|option))$/i;

function* conclusions(part: string) {
  const english = part.replace(/\s+/g, ' ').trim()
    .replace(/^(?:explanation|conclusion):\s*/i, '')
    .replace(/^(?:.*,\s*)?(?:therefore|hence|thus|so),?\s+/i, '')
    .replace(/,?\s+(?:because|since)\s+.*$/i, '')
    .replace(/\(([A-H])\)/i, '$1')
    .replace(/[。.；;！!]$/, '').trim();
  const letter = english.match(answerFirst)?.[1] ?? english.match(letterFirst)?.[1];
  if (letter) yield letter.toUpperCase();
  // “应选 A，B”不能截成单选结论。
  for (const clause of part.replace(/\s/g, '').split(/[，,](?![A-H])/i)) {
    const text = clause.replace(/^(?:排除[A-H]|(?:解析|结论)[：:])/i, '');
    const choice = text.match(conclusion)?.[1];
    if (choice) yield choice.toUpperCase();
  }
}

export function quizConflict(quiz: {
  question: string;
  options: string[];
  answerIndex: number;
  explanation: string;
}, study?: StudyLanguages): string | undefined {
  const arithmetic = arithmeticConflicts(quiz.explanation, study)[0];
  if (arithmetic) return arithmetic;
  let answer: string | undefined;
  // “A 错误，故选 B”开头排除的是干扰项。保留条件句和引语让语境检查跳过。
  const explanation = quiz.explanation.replace(
    /(^|[。;；])\s*(?:选项\s*)?[A-H]\s*(?:错误|不正确|有误)\s*[，,]/gi, '$1',
  ).replace(
    /(^|[.。;；])\s*(?:(?:option |choice )?[A-H] is (?:wrong|incorrect|false)|(?:we (?:can |should )?)?(?:rule out|eliminate|exclude|reject|discard) (?:option |choice )?[A-H])\s*,\s*/gi, '$1 ',
  );
  for (const part of statements(explanation)) {
    for (const letter of conclusions(part)) {
      if (answer && answer !== letter) return;
      answer = letter;
    }
  }
  if (!answer) return;
  const index = answer.charCodeAt(0) - 65;
  if (index < quiz.options.length && index !== quiz.answerIndex) {
    const marked = String.fromCharCode(65 + quiz.answerIndex);
    return studyText(study, '解析选了 ' + answer + '，题目标注的答案是 ' + marked,
      'The explanation selects ' + answer + ', but the marked answer is ' + marked + '.');
  }
}

interface Condition {
  name: string;
  op: string;
  value: string;
}

const threshold = String.raw`-?\d{1,12}(?:\.\d{1,10})?%?`;
const firstValue = new RegExp('^' + threshold);
const lastValue = new RegExp('(?:^|[^\\w.])(' + threshold + ')$');
const interval = new RegExp(String.raw`([[(])\s*(${threshold}|[a-z])\s*[,，]\s*(${threshold}|[a-z])\s*([\])])`, 'gi');
const reverse: Record<string, string> = { '>': '<', '<': '>', '≥': '≤', '≤': '≥' };

function conditions(input: string) {
  const result: Condition[] = [];
  function add(op: string, raw = '', name = '') {
    const value = raw.replace(/(\.\d*?)0+(?=%?$)/, '$1').replace(/\.(?=%?$)/, '');
    result.push({ name, op, value });
  }
  const text = normalizeNumbers(input)
    .replace(/\[S\d+[^\]\n]{0,32}\]|\\(?:left|right)(?![a-z])|\*\*|[$`]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/％/g, '%')
    .replace(/＞/g, '>')
    .replace(/＜/g, '<')
    .replace(/> ?=|\\geq?(?:slant)?|大于或?等于|不小于|不低于|不少于|至少为?|not less than|at least|greater than or equal to/gi, '≥')
    .replace(/< ?=|\\leq?(?:slant)?|小于或?等于|不大于|不高于|不超过|[至最]多为?|not greater than|at most|less than or equal to/gi, '≤')
    .replace(/大于|高于|超过|\\gt|(?:strictly )?(?:greater|more) than/gi, '>')
    .replace(/小于|低于|少于|\\lt|(?:strictly )?(?:less|fewer) than/gi, '<')
    .replace(/等于|为(?= ?-?\d)/g, '=');

  // 区间和链式不等式都按端点比较，左侧的数字要调转比较方向。
  for (const m of text.matchAll(interval)) {
    add(m[1] === '(' ? '>' : '≥', m[2]);
    add(m[4] === ')' ? '<' : '≤', m[3]);
    if (result.length >= 32) return result;
  }
  for (const m of text.matchAll(/左[开闭]右[开闭]|[开闭]区间|[><≥≤=]/g)) {
    if (result.length >= 32) break;
    const op = m[0];
    if (op.length > 1) {
      add(op.startsWith('左开') || op === '开区间' ? '>' : '≥');
      add(op.endsWith('右开') || op === '开区间' ? '<' : '≤');
      continue;
    }
    const left = text.slice(Math.max(0, m.index - 32), m.index).trimEnd();
    const right = text.slice(m.index + 1, m.index + 33).trimStart();
    const value = right.match(firstValue)?.[0];
    const name = left.match(/\b[a-z](?:_?\d+)?$/i)?.[0];
    if (op === '=') {
      const subject = name ?? left.match(/[\u4e00-\u9fff]{2}$/)?.[0];
      if (subject && value && !/^\s*[+\-×÷*/^\\]/.test(right.slice(value.length))) add(op, value, subject);
    } else {
      const lower = left.match(lastValue)?.[1];
      if (lower && !value) add(reverse[op]!, lower, right.match(/^[a-z]\w*/i)?.[0]);
      else add(op, value, name);
    }
  }
  return result;
}

function changedCondition(body: Condition[], evidence: Condition[], study?: StudyLanguages) {
  for (const original of evidence) {
    const candidates = body.filter(c =>
      (c.op === '=') === (original.op === '=') && (!original.name || !c.name || original.name === c.name));
    if (candidates.some(c => c.op === original.op && c.value === original.value)) continue;
    const other = candidates.find(c => c.value && c.value === original.value)
      ?? candidates.find(c => c.op === original.op)
      ?? candidates.find(c => /[>≥]/.test(c.op) === /[>≥]/.test(original.op))
      ?? (candidates.length === 1 ? candidates[0] : undefined);
    if (!other || (other.op === original.op && (!other.value || !original.value))) continue;
    const label = other.op === original.op ? '数值条件' : '边界';
    const show = (c: Condition) => c.name + c.op + c.value;
    return studyText(study,
      '请核对' + label + '，题目写「' + show(original) + '」，正文写「' + show(other) + '」',
      'Check the ' + (other.op === original.op ? 'value' : 'boundary') +
        '. The question gives “' + show(original) + '” and the lesson gives “' + show(other) + '”.',
    );
  }
}

export function reviewHints(body: string, evidence: string, study?: StudyLanguages): string[] {
  const hints: string[] = [];
  const changed = changedCondition(conditions(body), conditions(evidence), study);
  if (changed) hints.push(changed);
  const vague = body.match(/详见(?:材料|资料|原文|教材|讲义|课本)|自行查阅|(?:过程|答案|推导)省?略/)
    ?? body.match(/(?:套用?|代入)公式即可|按步骤(?:求解|作答|计算)即可|(?:综合|根据题意|结合材料(?:进行)?)分析(?:即可|[，,]?得出结论)/)
    ?? body.match(/(?:仔细|认真)审题[，,](?:套用?公式[，,])?注意细节/)
    ?? body.match(/\b(?:(?:just|simply) (?:apply the formula|follow the steps)|(?:steps|solution|proof|details) (?:are |is )?omitted|(?:see|refer to) the (?:textbook|source material))\b/i);
  if (vague) hints.push(studyText(study,
    '请核对「' + vague[0] + '」处是否缺少具体步骤或依据',
    'Check whether “' + vague[0] + '” leaves out a step or supporting evidence.',
  ));
  return hints;
}

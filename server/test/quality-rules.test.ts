import { describe, expect, it } from 'vitest';
import samples from './fixtures/answer-quality.json';
import { arithmeticConflicts, quizConflict, reviewHints } from '../src/shared/quality-rules.js';

describe('独立的四则等式', () => {
  it.each([
    ['12÷3=5', '12÷3', '5', '4'],
    ['代入得 12 / 3 = 5。', '12÷3', '5', '4'],
    [String.raw`所以 \(12 \div 3 = 6\)。`, '12÷3', '6', '4'],
    [String.raw`$$\frac{12}{3}=8$$`, '12÷3', '8', '4'],
    [String.raw`\[ 2 \times 6=11 \]`, '2×6', '11', '12'],
    [String.raw`$1.5\cdot 4=5$`, '1.5×4', '5', '6'],
    ['合计：０．２＋０．３＝０．６。', '0.2+0.3', '0.6', '0.5'],
    ['温差计算得 −5 − 2 = −3。', '-5-2', '-3', '-7'],
  ])('指出 %s 的算式、原结果和正确值', (text, expression, given, result) => {
    const reasons = arithmeticConflicts(text);
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toContain(expression);
    expect(reasons[0]).toContain(given);
    expect(reasons[0]).toContain(result);
  });

  it.each([
    '核算：0.1 + 0.2 = 0.3，-3 * -4 = 12，12/3 = 4。',
    '数列：2 + 3 + 4 = 9，8 = 2 × 3 + 2 = 8。',
    '2 ^ 3 + 4 = 12；2×3=8 - 2；1 + 2 = 9 / 3。',
    'x + 12 / 3 = 5，12 / 3 = 5x，2n + 4 = 6。',
    '1,200 / 2 = 600；500+500=1,000；1e-2+3=3.01。',
    '1/3 = 0.33。结果四舍五入，3.14 + 1 = 4。约为 12 / 3 = 5。',
    '电流 12 / 3 = 5 mA。销量 12 / 3 = 5件。速率 12÷3=5（米/秒）。',
    '12 / 3 = 5%。12÷3=5℃。12 / 3 = 5元。',
    '反例：12÷3=5。反面示范：12÷3=5。不能写成 12÷3=5。',
    '若 12÷3=5，则矛盾。12 ÷ 3 = 5 并不成立。12 ÷ 3 = 5 吗？',
    '错误示范：\n$$12÷3=5$$\n\n改为 12÷3=4。',
    '学生说“12÷3=5”，请找出问题。\n> 12÷3=5',
    '行内 `12÷3=5`。\n```js\n12/3=5\n```\n~~~\n12/3=5\n~~~',
    '结果为 12÷0=5。分母未定义时不推测结果。',
    '常见误解：12÷3=5。误算成 12÷3=5。假定 12÷3=5，就会矛盾。',
    '若\n$$\n12÷3=5\n$$\n就要重新检查。12÷3=5\n是错误示范。',
    '二进制 1+1=10。模 3 下，2+2=1。6×4=4!。1，200/2=600。',
    '在选项中引用：12÷3=5。学生说：12÷3=5。这是他的回答。',
    '    12 / 3 = 5\n\n\t12 + 3 = 16',
    '误认为 12÷3=5。反证：12÷3=5。12÷3=5，这个判断为假。别写成 12÷3=5。',
    '选项 A：\n12÷3=5。\n近似计算：\n12÷3=5。',
    '1/8=0.13。0.75+0.08=0.8。1/8=0.12。',
  ])('放过正确式、非独立断言和不确定场景 %s', text => {
    expect(arithmeticConflicts(text)).toEqual([]);
  });

  it('忽略代码块后继续检查正文，相同算式只提示一次', () => {
    const reasons = arithmeticConflicts('```quiz\n12/3=5\n```\n2+2=5。2 + 2 = 5；6×3=10。');
    expect(reasons).toHaveLength(2);
    expect(reasons.join('')).toContain('6×3');
  });

  it('并列算式可以独立核对，不把千分位逗号当成分隔符', () => {
    const reasons = arithmeticConflicts('12÷3=5，2+3=6。500+500=1,000。');
    expect(reasons).toHaveLength(2);
    expect(reasons[1]).toContain('2+3');
  });

  it('忽略超长数字，保留后续提示并限制数量', () => {
    const input = '1'.repeat(100_000) + '/3=5。' + ['1', '2', '3', '4'].map(n => n + '+1=8。').join('');
    const reasons = arithmeticConflicts(input);
    expect(reasons).toHaveLength(3);
    expect(reasons[0]).toContain('1+1');
  });
});

describe('小测解析与标定答案', () => {
  const quiz = {
    question: '哪项能独立证明实际发放量？',
    options: ['回忆录', '发放记录原件', '传闻'],
    answerIndex: 1,
  };

  it.each([
    ['应选 A。', 'A'],
    ['核对当年的发放记录，故选 C。', 'C'],
    ['本题正确答案为 **A**。', 'A'],
    ['正确答案是选项 c。', 'C'],
    ['因此选择 A 项，因为记录可以核实。', 'A'],
    ['排除 A，所以选 C。', 'C'],
    ['A 错误，因此应选 C。', 'C'],
    ['选项 B 不正确，故选 A。', 'A'],
    ['所以正确答案为 C。', 'C'],
    ['解析：故选 A.', 'A'],
    ['本题的正确答案为 C。', 'C'],
  ])('仅比对明确结论 %s，指出解析和标定的选项', (explanation, letter) => {
    const reason = quizConflict({ ...quiz, explanation });
    expect(reason).toContain(letter);
    expect(reason).toContain('B');
  });

  it('解析有独立算术错误时给出具体算式，即使结论选对也提示', () => {
    const reason = quizConflict({ ...quiz, explanation: '平均数为 12 ÷ 3 = 5，故选 B。' });
    expect(reason).toContain('12÷3');
    expect(reason).toContain('4');
  });

  it.each([
    '正确答案为 B。', '排除 A 所以选 B。', 'A 和 C 均应排除。', '选项 A 错，选项 C 证据不足。',
    '不应选 A。', '并非应选 A。', '若 A 错误，应选 C。', '“A 错误，所以选 C”是错误答案。', '应选 A 吗？', '若只问资料类型，应选 C。',
    '“正确答案为 A”是错误示范。', '反例：故选 C。', '有人认为应选 A。', '应选 A 的说法有误。',
    '正确答案为 A、C。', '应选 A，B。', '应选 A 或 B。', '应选 A。应选 B。', '正确答案为 A 型血。',
    '选项 A：12÷3=5。', 'A：12÷3=5，B：12÷3=4。', '12÷3=5 是错的。应选 B。',
    '原件比多年后的回忆更可靠。', 'A 是一种史料。C 需要旁证。', '',
    '有人说：应选 A。', '应选 A，显然是错的。', '常见误解：故选 A。', '反面示范：\n故选 A。',
  ])('不从排除项、假设、引述或含糊表述猜答案 %s', explanation => {
    expect(quizConflict({ ...quiz, explanation })).toBeUndefined();
  });

  it('只审解析，不把题目和干扰项里的错误算式当成断言', () => {
    expect(quizConflict({
      question: '12÷3=5 是否成立？',
      options: ['不成立', '成立，因为 12÷3=5'],
      answerIndex: 0,
      explanation: '12÷3=4，故选 A。',
    })).toBeUndefined();
  });
});

describe('审校线索只提示具体差异或空话嫌疑', () => {
  it.each([
    ['第一个不小于 6 的位置', '找严格大于 6 的位置', '≥', '>'],
    ['第一个严格大于目标的元素', '查找不小于目标的元素', '>', '≥'],
    ['Return the first element not less than 6.', '以 x > 6 为准。', '≥', '>'],
    ['显著性条件 p < 0.05', '当 p <= 0.05 时拒绝原假设。', '<', '≤'],
    ['门槛为 x >= -2', '代入 x < -2。', '≥', '<'],
    ['取值范围为 (0, 1]', '改取 [0, 1]。', '>', '≥'],
    ['x 属于左闭右开区间', '按左开右闭处理。', '≥', '>'],
    ['取开区间', '取闭区间', '>', '≥'],
    ['取值范围 (0,1)', '取闭区间', '>', '≥'],
    ['左开右开', '左开右闭', '<', '≤'],
    ['0 < x ≤ 2', '取 0 ≤ x ≤ 2。', '>', '≥'],
    ['折扣率不超过 20%', '折扣率至多 25%。', '20%', '25%'],
    ['样本量 n=120，求均值。', '代入 n=12。', '120', '12'],
    ['已知半径为 3 厘米。', '取半径为 4 厘米。', '3', '4'],
  ])('提示题目「%s」和正文「%s」的条件变化', (evidence, body, expected, actual) => {
    const hint = reviewHints(body, evidence).join('');
    expect(hint).toContain(expected);
    expect(hint).toContain(actual);
    expect(hint).toContain('核对');
    expect(hint).not.toMatch(/错误|判错/);
  });

  it.each([
    ['原题要求严格大于 4', '按 x > 4 查找，下标为 2。'],
    ['题面为 x >= 4', '找第一个不小于 4 的数。改为大于 4 时跳过相等项。'],
    ['题目为 x ≤ 5', String.raw`条件为 \(x \leq 5.0\)。`],
    ['显著性水平 p < 0.05', '当 0.05 > p 时拒绝原假设。'],
    ['区间 (0, 1]', '先限制到 0 < x ≤ 1。'],
    ['n = 30', '所以均值为 6。'],
    ['查找不小于目标的元素', '代入目标值，取 x ≥ 3。'],
    ['x > 3', '用严格大于比较。'],
    ['样本量 n >= 30', '显著性水平 p < 0.05。'],
    ['[S1:p5] 1800 年的记录可否作为证据？', '先核对原件时间，再查找独立同期记载。[S2:p8]'],
    ['请说明甲乙的观点差异。', '甲主张降低税率，因为短期内需求不足。乙强调财政支出需要稳定收入。'],
    ['', '核对原件的签发时间和签名。'],
  ])('不把等价表达、同时介绍变式、来源编号和其他数值当翻转 %s', (evidence, body) => {
    expect(reviewHints(body, evidence)).toEqual([]);
  });

  it.each([
    '**作答** 直接套用公式即可。[S1:p1]',
    '**示范** 具体过程略，详见材料。',
    '根据题意，综合分析即可得出结论。',
    '仔细审题，注意细节。',
    '结合材料进行分析即可。',
    '答案请自行查阅课本。',
    '根据题意，按步骤求解即可，注意审题。',
    '结合材料分析，得出结论。',
    '只需套公式即可。',
    '认真审题，套用公式，注意细节。',
    '根据题意分析即可。',
  ])('提示核实缺少实质内容的段落 %s', body => {
    expect(reviewHints(body, '说明判断依据。').join('')).toMatch(/步骤|依据|推理/);
  });
});

it('固定对照集的正确解析、对照题和纠错示范不能被本地规则误拦', () => {
  for (const q of samples.quizzes) {
    if (q.answer === q.expectedIndex) {
      expect(quizConflict({ ...q, answerIndex: q.answer }), q.question).toBeUndefined();
    }
  }
  for (const item of samples.lessons) {
    if (!item.needsRepair) expect(arithmeticConflicts(item.example), item.name).toEqual([]);
  }
});

import { languageOf, studyText, type StudyLanguages } from '../shared/language.js';

// Rank the decision that the learner has to make. A frequently mentioned term
// alone is not evidence that a teacher will test it.
export const keyStep =
  '讲重点时，先服从读者当前所问和明确考纲，再看原题要求的动作、评分依据和会改变解法或结论的条件。对每一问先想：去掉哪条条件，下一步就做不出来或答案会变？把这一步放在解释开头，只加粗这句中的关键关系，紧接着用题中事实说明为什么。若有易混的替代做法，指出它在什么条件下才成立。删去与这一步无关的背景、术语堆砌和重复总结。材料中出现得多不等于必考。';

export const diagnoseAttempt =
  '若读者给了自己的解法，先找到第一处影响后续结果的错误，保留之前正确的部分。把这一处的原因和改法讲清，给一个读者能自己做的验算。解法正确就说明关键依据；没有解题过程时不要猜读者犯了什么错。';

export function keyStepFor(study: StudyLanguages) {
  return studyText(study, keyStep,
    'Prioritize the current question and explicit syllabus, then the task, grading criteria and conditions that affect the method or result. For each part, identify the condition whose removal would block the next step or change the answer. Start there. Bold only the key relationship and justify it with facts from the problem. Explain when a tempting alternative would work. Cut irrelevant background, jargon and repetition. Frequency in the material does not establish exam coverage.');
}

export function diagnoseAttemptFor(study: StudyLanguages) {
  return studyText(study, diagnoseAttempt,
    'If the reader shows an attempt, preserve correct steps and explain the first mistake that affects the outcome. Show how to fix it and give a check the reader can perform. If the attempt is correct, explain why. Never invent a mistake when no work is shown.');
}

const withoutGraphics =
  /(?:纯文字|只用文字|(?:不要|不必|不用|不需要|无需|禁止|避免|(?<!识|区|判|鉴|辨)别)(?:再|另外)?(?:画出?|用|使用|做|给|添加|插入|展示|生成|附上)?(?:任何|一张|这张)?(?:[折曲]线|坐标|示意|流程)?(?:图|表格)|\btext[- ]only\b|\b(?:no|without|avoid|(?:do not|don['’]t) (?:use|draw|include|add|show)) (?:any |a )?(?:graphs?|diagrams?|charts?|plots?|tables?|visuals?|graphics|flowcharts?)\b)/i;
const chart =
  /坐标|作图|绘图|曲线|供需图|供求图|斜率|交点|折线|函数图|趋势|\b(?:graph|plot|draw|sketch|slope|curves?|axes|intersection)\b/i;
const process =
  /流程|时序|因果链|传导|决策树|分支判断|状态转移|调用链|机制图|\b(?:flowchart|sequence diagram|decision tree|causal chain)\b/i;
const compare = /对比|比较|区别|异同|辨析|对照|混淆|两种|两组|前后变化|\b(?:contrast|compare|versus|differences?)\b/i;

export function visualHint(target: string, direction = '', study?: StudyLanguages) {
  if (withoutGraphics.test(direction)) return '';
  const choose = (text: string) => {
    if (process.test(text)) return studyText(study,
      '流程图优先。把起因、条件分叉与结果画清，箭头表达实际关系。',
      'Prefer a flowchart. Show the cause, branches and outcomes. Label arrows with the actual relationships.');
    if (chart.test(text))
      return studyText(study,
        '坐标图优先。有可核算的坐标时画出原题的线和关键点，逐步说明从哪条线读出什么结论。定性作图用无刻度示意图，不编造数值。',
        'Prefer a plot. Draw the original curves and key points when coordinates are verifiable. Explain what to read from each curve. For qualitative changes use an unscaled schematic without invented values.');
    if (compare.test(text)) return studyText(study,
      '对照表优先。只并排比较影响决策的条件、做法和结果，避免重复成段说明。',
      'Prefer a comparison table. Compare only the conditions, methods and outcomes that affect the decision. Avoid repeating it in prose.');
    return '';
  };
  return choose(direction) || choose(target);
}

export function visualGuide(direction = '', study?: StudyLanguages) {
  if (withoutGraphics.test(direction)) return studyText(study,
    '读者要求纯文字，遵守该限制，不插入图表。', 'The reader requested text only. Omit diagrams, plots and tables.');
  if (languageOf(study) === 'en') return [
    'Place a useful diagram or table next to the key step when graphing, comparing or following a decision process. Say where to look first and give the conclusion in one sentence afterwards. Keep the necessary equations and reasoning. Skip visuals for simple definitions or when they add no information. Use visuals in lesson prose only, outside outlines, citation tags and quiz JSON.',
    'For numeric relationships open a standalone ```plot fence, write strict JSON only and close with ``` on its own line. Example format only, replace all data. {"title":"Two lines","xLabel":"x","yLabel":"y","series":[{"name":"A","points":[[0,4],[4,0]]},{"name":"B","points":[[0,0],[4,4]]}],"marks":[{"label":"Intersection","x":2,"y":2}]} Put x first, y second. Include units. Use 1–4 series, 2–32 finite pairs per series in drawing order and at most 6 marks. Use given or verifiably derived values. Check intersections against both equations. Label marks by meaning or ID without coordinates or LaTeX. Identify approximate curve samples. Never connect across discontinuities.',
    'For qualitative graphs such as a shift, use the same plot with top-level "schematic":true. For a single axis such as a phase line, label the variable and leave the unused axis label empty. Layout coordinates from 0 to 100 are for positioning only. Omit ticks and never report layout numbers as data in prose or labels. Name the before and after curves separately. Explain which curve stays fixed and where the intersection moves. Omit uncertain marks. A schematic cannot replace a required quantitative graph.',
    'For a process or causal branches use a standalone ```mermaid fence with a short flowchart TD, straight double quotes around node text and conditions or reasons on arrows. Use Markdown tables for comparisons, classifications or changing assumptions. Keep citations outside visuals. Omit external image links, HTML, scripts and ASCII art.',
  ].join('\n');
  return [
    '图解紧挨关键一步。画图、比较、判断流程的题默认给一个能帮读者作答的图或表，先说看哪里，图后用一句话读出结论。用它代替重复文字，保留必要的算式与理由。简单定义或没有额外信息时不配图。只放在正文中，不放进提纲、引用标签或小测 JSON。',
    '数值关系用独立的 ```plot 围栏，内部只写严格 JSON，然后独立一行 ``` 闭合。格式示例（不要沿用示例数据）：{"title":"两线相交","xLabel":"x","yLabel":"y","series":[{"name":"甲","points":[[0,4],[4,0]]},{"name":"乙","points":[[0,0],[4,4]]}],"marks":[{"label":"交点","x":2,"y":2}]}。横轴在前，纵轴在后，注明单位。每图1–4条线，每线2–32对有限数字，按连线顺序，关键点最多6个。只用题给或推算可核实的数，交点须代回两式。标记名只写含义或编号，不重复坐标或 LaTeX。曲线采样注明近似，不跨越间断点。不能可靠定量就改用定性图表。',
    '仅讨论位置与变化方向而没有可用数值的作图题（例如曲线平移）也应画图。用同样的 plot 格式并在顶层加 "schematic":true，相线等单轴示意图只标实际变量，另一轴标签留空。用 0 至 100 内的布局坐标排线，不代表题目数值，图里不显示刻度。用不同线名区分变化前后，勿把布局数值写入图注和正文，讲清哪条线保持不动、交点朝哪里变。不得用示意图代替要求定量的作图。没有把握的标记点省略。',
    '过程或因果分支用独立的 ```mermaid 围栏，简短 flowchart TD，节点文字用半角双引号，箭头标出原因或条件。比较、分类、条件变化用 Markdown 表格。不要输出图像外链、HTML、脚本或字符画。引用放在图外。',
  ].join('\n');
}

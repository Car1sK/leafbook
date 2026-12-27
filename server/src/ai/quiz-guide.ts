import { studyText, type StudyLanguages } from '../shared/language.js';

// The final question still uses the ordinary quiz contract. Only its reading
// scaffolding belongs in guide, never in a second quiz or in the answer key.
export function guidedChoiceRule(study?: StudyLanguages) {
  return studyText(study, [
    '做题一律单选，不要求输入文字。先让读者读题再判断。直接用外语原题时，question 和原有选项保留原文，题干自足，保留数字、单位、否定词与范围。讲解与引导按本书讲解语言。改编题标明改编，不能冒充原题。',
    '在 quiz 对象内加入 guide。外语或条件较多的题提供 2–3 个短步骤，先辨清要求，再判断关键条件，必要时选第一步做法。简单题只拆一个真正易误读之处。每步 quote 是 question 中只出现一次的原文短语，互不重叠，不截断公式。prompt 只问这一处，options 给 2–3 种易混读法，answerLetter 与 answerText 一致，why 用白话说明该短语和读错的后果。不得照搬、暗示最终选项或给出最终计算结果。feedback 按最终选项顺序各写一句原因，答后才显示。foreign 表示题干与讲解语言不同。',
    'guide 字段示意（替换内容并按题目增减步骤）：{"foreign":true,"steps":[{"quote":"at most","prompt":"边界值算不算在内？","options":["包含上限","不含上限"],"answerLetter":"A","answerText":"包含上限","why":"at most 表示至多，恰好达到上限也符合要求。"}],"feedback":["指出本选项的具体依据","指出误读的条件","指出错用的方法"]}',
  ].join('\n'), [
    'Use single-choice practice only, never a written response. Keep the complete original stem and original choices in their source language, including units, negatives and bounds. Label adaptations. Teach the reading steps and give feedback in the teaching language.',
    'Inside the quiz add guide. For foreign-language or dense problems give 2–3 short steps: identify the requested result, interpret a decisive condition, then choose a first move if useful. For a simple problem focus on one real ambiguity. Each quote must occur exactly once in question, without overlap or cutting through math. Ask about just that phrase, give 2–3 plausible readings, match answerLetter to answerText and explain its meaning and consequences in why. Never repeat or give away final options or the result. Give one post-answer feedback sentence per final option in order. Set foreign when the stem and lesson languages differ.',
    'Example guide field (adapt the steps and feedback to the question): {"foreign":false,"steps":[{"quote":"at most","prompt":"Does the boundary count?","options":["Include it","Exclude it"],"answerLetter":"A","answerText":"Include it","why":"At most sets an upper limit. Equality is allowed."}],"feedback":["Why this fits","Which condition was missed","Which method was misapplied"]}',
  ].join('\n'));
}

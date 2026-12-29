import { studyText } from '../shared/language.js';
import { stageMatches } from './review-boundary.js';
import { paperRequest } from './review-paper.js';
import { buildReviewOutlinePrompt } from './review-plan.js';
import { parseOutlineResponse, type ParsedOutline } from './prompts.js';
import type { ReviewInventory, ReviewRequest } from './review-materials.js';
import type { AIProviderManager } from './provider.js';
import { uiText } from '../languages.js';

// Check the sources actually attached to methods, not chapter counts. Every
// chapter inherits the syllabus, even if no task uses it as evidence.
export function reviewGaps(input: ReviewRequest, inventory: ReviewInventory, plan: ParsedOutline) {
  const { entries, intent, required, limited, selection } = inventory;
  if (paperRequest(input) || limited || required.length || (selection.only && selection.requested.size)) return [];
  const gaps: string[] = [];
  const core = entries.filter(e => e.user && !e.alias && !selection.omitted.has(e.n)
    && !(e.isScope && !e.scope.teaching.length)
    && (e.role === '讲义' || e.role === '题目' || e.named || e.stageOnly)
    && !!(e.body.trim() || e.digest.meta.skeletonSummary?.trim()));
  const used = new Set(plan.chapters.flatMap(c => c.review?.methods.flatMap(m => m.sourceIds) ?? []));
  const missed = core.filter(e => !used.has('S'+e.n));
  // Don't expand a deliberately narrow plan just because it has a large reference library.
  const narrow = /只(?:复习|讲|学|看|研究|需要)|仅(?:复习|限|讲|看)|\b(?:only|solely|exclusively)\b/i
    .test([input.focusDirective,input.goal,input.title].join(' '));
  if (!narrow && !(intent.relative && !intent.across) && missed.length >= 3 && missed.length * 2 >= core.length) {
    gaps.push(studyText(input,'大量讲义或题集没有对应考法','Many course materials lack a corresponding task'));
  }
  if (intent.across && !narrow) {
    const stages = new Set(core.flatMap(e=>e.stages));
    for (const stage of stages) {
      if (!intent.entire && !stageMatches(stage,intent.stages)) continue;
      const group = core.filter(e=>e.stages.includes(stage));
      if (group.every(e=>!used.has('S'+e.n)))
        gaps.push(studyText(input,'未覆盖阶段资料 ','Missing materials for this period ') + group.map(e=>'S'+e.n).join(', '));
    }
  }
  if (intent.splitDepth && core.length > 1) {
    const brief = plan.chapters.filter(ch => /简略|简要|略讲|速览|快览|快速|精简|brief|quick review|skim/i.test(ch.summary));
    const detailed = plan.chapters.filter(ch => /详细|详讲|精讲|细讲|深入|从零|detail|in.depth/i.test(ch.summary));
    if (!brief.some(b=>detailed.some(d=>d!==b)))
      gaps.push(studyText(input,'分章没有落实读者指定的简略复习和详细讲解','Missing separate brief and detailed chapters as requested'));
  }
  if (gaps.length && missed.length) gaps.push(studyText(input,'待核对资料 ','Check sources ') +
    missed.slice(0,30).map(e=>'S'+e.n).join(', '));
  return gaps;
}

export async function generateReviewOutline(input: ReviewRequest, inventory: ReviewInventory,
  provider: Pick<AIProviderManager,'streamText'>, signal: AbortSignal) {
  const prompt = buildReviewOutlinePrompt(input,inventory);
  const first = await provider.streamText({...prompt,signal});
  signal.throwIfAborted();
  const plan = parseOutlineResponse(first.text, inventory, input);
  const gaps = reviewGaps(input,inventory,plan);
  if (!gaps.length) return {parsed:plan,result:first};
  const correction = studyText(input,
    '请依据同一批资料重新规划完整目录。上一版缺口如下，须优先落实读者的范围、顺序和各阶段详略。按实际考法检查漏掉的讲义和习题，合并同一方法，保留已有正确内容。不得靠堆资料编号或按文件拆章补数。不相关或重复材料不用硬挂。只输出完整目录 JSON。',
    'Revise the complete outline for the same materials. Apply the requested scope, order and depth. Check omitted lectures and problems for distinct tasks. Preserve correct coverage. Do not pad citations or create one chapter per document. Ignore irrelevant and duplicate sources. Return the complete JSON.');
  const result = await provider.streamText({...prompt,signal,messages:[...prompt.messages,
    {role:'assistant',content:first.text},
    {role:'user',content:[correction,...gaps].join('\n')}]});
  signal.throwIfAborted();
  const parsed = parseOutlineResponse(result.text,inventory,input);
  const remaining = reviewGaps(input,inventory,parsed);
  if (remaining.length) throw new Error(uiText(
    '重新规划后仍有遗漏，未保存不完整的目录。请检查范围或点名需要覆盖的资料，再试一次。',
    'The revised outline is still incomplete. Check the scope or name the required sources and retry. ') +
    remaining.join(' · '));
  return {parsed,result};
}

import { readQuizGuide, type ReadingPoint } from '../../../server/src/shared/quiz-guide';
import { hasReviewHeading } from '../../../server/src/shared/review-sections';

const heading = /^\*\*(?:读题要点|Key information)[：:]?\*\*[：:]?\s*/i;
const bullet = /^[-*+]\s+\*\*(问什么|已知|限制|Goal|Given|Limits)[：:]?\*\*[：:]?\s*(.+?)\s+—\s+[“"](.+)[”"]\s*[.。]?$/i;

// A lesson is stored as readable Markdown. Only enhance complete lists whose
// quotes match the current problem. Leave other prose, math and sources intact.
export function workedReadingBlocks(blocks: string[]): (string | ReadingPoint[])[] {
  const result: (string | ReadingPoint[])[] = [];
  let question = -1;
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]!;
    if (/^#{1,6}\s/.test(block) || hasReviewHeading(block, 'reasoning') || hasReviewHeading(block, 'answer')) question = -1;
    if (hasReviewHeading(block, 'question')) question = i;
    if (question >= 0 && heading.test(block)) {
      const body = block.replace(heading, '');
      const lines = (body || blocks[i + 1] || '').split('\n').filter(s => s.trim());
      const points = lines.map(line => {
        const match = bullet.exec(line.trim());
        if (!match) return;
        const [, label, text, quote] = match;
        const role = /^(问什么|Goal)$/i.test(label!) ? 'goal' : /^(已知|Given)$/i.test(label!) ? 'given' : 'constraint';
        return {role, text, quote};
      });
      const stem = blocks.slice(question, i).join('\n');
      const guide = readQuizGuide({points}, stem, []);
      question = -1;
      if (guide?.points?.length && guide.points.length === lines.length) {
        result.push(guide.points);
        if (!body) i++;
        continue;
      }
    }
    result.push(block);
  }
  return result;
}

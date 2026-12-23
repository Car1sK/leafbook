import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parsePdf } from '../src/ai/pdf-parser.js';
import { currentQuiz } from '../src/ai/quiz-blocks.js';
import type { Book } from '../src/types.js';

const folder = new URL('../../examples/bounds/', import.meta.url);
const readBook = (file: string): Book => JSON.parse(readFileSync(new URL(file, folder), 'utf8'));
const sample = readBook('study-book.en.json');
const original = readBook('study-book.json');

it('英文示例沿用两份 PDF 的原文、页码和题目位置', async () => {
  expect(sample.sources?.map(s => s.origin)).toEqual(['scope.pdf', 'practice.pdf']);
  for (const [i, source] of sample.sources!.entries()) {
    const pdf = new Uint8Array(readFileSync(new URL(source.origin!, folder)));
    const parsed = await parsePdf(pdf, source.title);
    expect(source.content).toEqual(original.sources![i]!.content);
    expect(source.content).toEqual(parsed.content);
    expect(source.charCount).toBe(parsed.content.length);
    expect(source.meta?.pageCount).toBe(parsed.pageCount);
  }
  expect(sample.chapters[0]!.outline?.review?.methods[0]!.questions).toEqual([
    { sourceId: sample.sources![1]!.id, label: 'Question 1', pageNum: 2 },
  ]);
});

it('英文示例的讲解、追问和分支可离线阅读，划词和引用能在对应原文定位', () => {
  expect(sample.explanationLanguage).toBe('en');
  expect(JSON.stringify(sample)).not.toMatch(/\p{Script=Han}/u);
  expect(sample.chapters).toHaveLength(2);
  expect(sample.chapters[0]!.nodes.equality!.turns).toHaveLength(2);
  for (const [i, chapter] of sample.chapters.entries()) {
    const baseline = original.chapters[i]!.nodes;
    expect(Object.keys(chapter.nodes).sort()).toEqual(Object.keys(baseline).sort());
    for (const node of Object.values(chapter.nodes)) {
      const previous = baseline[node.id]!;
      expect(node.childrenIds).toEqual(previous.childrenIds);
      if (node.parentId) expect(chapter.nodes[node.parentId]!.content.split(node.anchor!.quote)).toHaveLength(2);
      const originals = [previous, ...(previous.turns ?? [])];
      for (const [j, answer] of [node, ...(node.turns ?? [])].entries()) {
        expect(answer.status).toBe('ready');
        expect(answer.content.trim()).not.toBe('');
        expect(answer.citations?.map(c => c.tag)).toEqual(originals[j]!.citations?.map(c => c.tag));
        for (const cite of answer.citations ?? []) {
          const source = sample.sources![cite.sourceIndex - 1]!;
          expect(cite).toMatchObject({ sourceId: source.id, sourceTitle: source.title, sourceOrigin: source.origin });
          expect(cite.tag).toBe('S' + cite.sourceIndex + ':p' + cite.pageNum);
          expect(answer.content).toContain('[' + cite.tag + ']');
          const page = source.content!.split(/<!-- page:\d+ -->/)[cite.pageNum!]!;
          expect(page).toContain(cite.snippet);
          expect(page).toContain(cite.heading);
        }
      }
    }
  }
});

it('英文题卡按实际题文匹配核验记录，保留标答 A 和解析 B 的分歧', () => {
  const root = sample.chapters[0]!.nodes.bounds!;
  const check = root.quality!.quizzes![0]!;
  const row = currentQuiz(root, check.id);
  expect(row.key).toBe(check.key);
  expect(check.status).toBe('conflict');
  expect(check.reason).toMatch(/\bB\b.*\bA\b/);
  expect(row.raw).toMatchObject({ answerLetter: 'A', answerText: '2' });
  expect(row.item.options).toEqual(['2', '4', '9']);
  expect(row.item.explanation).toContain('answer is B');
  expect(row.conflict).toBeTruthy();
});

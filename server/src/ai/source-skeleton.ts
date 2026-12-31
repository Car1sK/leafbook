import { documentFormat } from '../shared/document-format.js';
import { studyText, type StudyLanguages } from '../shared/language.js';
import { emptySlideText } from '../shared/page-text.js';
import { numberedLine } from './exercise-markers.js';
import { outlineExcerpt, outlineSelector, teachingPoint } from './outline-selection.js';
import { authorityText } from './reference-anchors.js';
import { sourceLabel, withoutReferences } from './source-text.js';
import type { BookSource, BookSourceMeta, SourceDocFormat } from '../types.js';

type SkeletonSource = { content: string } & Pick<BookSource, 'title' | 'meta' | 'provenance'> & Partial<Pick<BookSource, 'kind' | 'origin'>>;

const exercise = /例题|例\s*\d|Example\s+\d|习题|思考题|样卷|期末试题|计算题|证明题|简答题|Problem\s+\d/i;

const selectForStorage = outlineSelector();

function docFormat(source: SkeletonSource): SourceDocFormat {
  if (source.meta?.docFormat) return source.meta.docFormat;
  if (source.meta?.slideCount || (source.kind === 'file' && documentFormat(source) === 'pptx')) return 'pptx';
  if (source.meta?.pageCount || source.content.startsWith('<!-- page:')) return 'pdf';
  if (/\.md(?:own)?$/i.test(source.origin ?? source.title) || /^#{1,6}\s/m.test(source.content)) return 'markdown';
  if (source.kind === 'url') return 'web';
  if (source.kind === 'local-file' && !/\.(?:txt|csv|tsv|log)$/i.test(source.origin ?? source.title)) return 'code';
  return 'text';
}

export function buildSourceSkeleton(source: SkeletonSource, study?: StudyLanguages): { summary: string; hasExercises: boolean } {
  const content = withoutReferences(source.content);
  const format = docFormat(source);
  const slides = format === 'pptx';
  const paged = slides || format === 'pdf';
  // A title such as "Try a different split" omits the actual conditions. Keep
  // the opening lines of short handout sections within the existing digest.
  const briefHandout = content.length <= 4500 && source.kind !== 'local-file' &&
    (format === 'pdf' || format === 'markdown' || format === 'text');
  let sectionRoom = 0;
  const sections: string[] = [];
  const examples: string[] = [];
  const exerciseCollection = exercise.test(source.title);
  const abstracts: string[] = [];
  const conclusions: string[] = [];
  let page = 1;
  let slideTitle = '';
  let slideBody = '';
  const slidePoints: string[] = [];
  let notes = '';
  let inNotes = false;
  let intro = '';
  let excerpt: string[] | undefined;
  let excerptSize = 0;
  let excerptLimit = 0;
  let firstOnPage = true;
  let hasPage = false;
  function finishSlide() {
    if (!slides || !hasPage) return;
    const body = slideBody === emptySlideText
      ? studyText(study, emptySlideText, '(Image or formula slide with no selectable text)')
      : slideBody;
    const summary = [slideTitle || body, notes && studyText(study, '讲师备注 ', 'Speaker notes — ') + notes].filter(Boolean).join(' · ');
    sections.push('p.' + page + ' ' + (summary || studyText(study, '本页未提取到文字', 'No text extracted from this slide')));
    for (const point of slidePoints) {
      if (!summary.includes(point)) sections.push('p.' + page + ' ' + point);
    }
    slidePoints.length = 0;
  }
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const marker = /^<!--\s*page:(\d+)\s*-->$/.exec(line);
    if (marker) {
      finishSlide();
      page = Number(marker[1]);
      hasPage = true;
      slideTitle = slideBody = notes = '';
      inNotes = false;
      firstOnPage = true;
      sectionRoom = 0;
      continue;
    }
    const heading = /^#{1,6}\s+(.+)/.exec(line)?.[1];
    if (examples.length < 4 && (numberedLine.test(line) || exercise.test(line) ||
      (exerciseCollection && /^\s*(?:#{1,6}\s+)?\d+[.、)）]/.test(line)))) {
      examples.push((paged ? 'p.' + page + ' ' : '') + line.slice(0, 160));
    }
    if (slides) {
      hasPage = true;
      if (/^>\s*\*\*讲师备注/.test(line)) {
        inNotes = true;
        continue;
      }
      const text = inNotes ? line.replace(/^>\s*/, '') : line;
      if (/^\|(?:\s*---\s*\|)+$/.test(text)) continue;
      if (inNotes) {
        if (notes.length < 120) notes = (notes + ' ' + text).trim().slice(0, 120);
      } else if (heading && !slideTitle) slideTitle = heading;
      else if (!slideTitle && slideBody.length < 120) slideBody = (slideBody + ' ' + text).trim().slice(0, 120);
      if (!heading && !inNotes && teachingPoint.test(text)) slidePoints.push(outlineExcerpt(text, 240));
      continue;
    }
    if (heading) {
      firstOnPage = false;
      sections.push((paged ? 'p.' + page + ' ' : '') + line);
      excerpt = /^(?:[\d.\s]+)?(?:abstract\b|摘要)/i.test(heading) ? abstracts
        : /^(?:[\d.\s]+)?(?:conclusions?\b|discussion\b|结论|讨论)/i.test(heading) ? conclusions : undefined;
      excerptLimit = excerpt === abstracts ? 450 : 350;
      excerptSize = excerpt?.join(' ').length ?? 0;
      sectionRoom = briefHandout && !excerpt ? 320 : 0;
    } else {
      if (paged && firstOnPage) {
        // A page without a marked heading still has a usable opening line.
        sections.push('p.' + page + ' ' + outlineExcerpt(line, 450));
        sectionRoom = briefHandout ? 450 - line.length : 0;
      } else if (briefHandout && !sections.length && intro.length < 450) {
        intro = (intro + ' ' + line).trim().slice(0, 450);
      } else if (source.kind !== 'local-file' && !excerpt && teachingPoint.test(line)) {
        sections.push((paged ? 'p.' + page + ' ' : '') + outlineExcerpt(line, 240));
      } else if (sectionRoom > 0) {
        const lead = line.slice(0, sectionRoom);
        sections[sections.length - 1] += '\n' + lead;
        sectionRoom -= lead.length + 1;
      } else if (!intro && !briefHandout) intro = line.slice(0, 450);
      if (excerpt && excerptSize < excerptLimit) {
        excerpt.push(line.slice(0, excerptLimit - excerptSize));
        excerptSize += line.length + 1;
      }
      firstOnPage = false;
    }
  }
  finishSlide();
  const summary = [
    source.title,
    abstracts.length ? studyText(study, '摘要 ', 'Abstract — ') + abstracts.join(' ') : slides ? '' : intro,
    ...sections,
    conclusions.length ? studyText(study, '结论与讨论 ', 'Conclusions and discussion — ') + conclusions.join(' ') : '',
    examples.length ? studyText(study, '例题 / 样卷线索\n', 'Examples and sample exam questions\n') + examples.join('\n') : '',
  ].filter(Boolean).join('\n');
  return { summary, hasExercises: exercise.test(source.title) || examples.length > 0 };
}

export function sourceMetaWithSkeleton(source: SkeletonSource, study?: StudyLanguages): BookSourceMeta {
  const skeleton = buildSourceSkeleton(source, study);
  const prefix = source.title && skeleton.summary.startsWith(source.title + '\n') ? (source.title + '\n').slice(0, 4500) : '';
  const skeletonSummary = prefix + selectForStorage(skeleton.summary.slice(prefix.length), 4500 - prefix.length);
  return { ...source.meta, docFormat: docFormat(source),
    hasExercises: skeleton.hasExercises, skeletonSummary };
}

export function outlineBudget(count = 0, normal = 20_000): number {
  return Math.min(48_000, Math.max(normal, count * 150));
}

type DigestSource = Omit<SkeletonSource, 'content'> & { content?: string };

export function buildOutlineCorpusDigest(sources: DigestSource[] = [], options: StudyLanguages & {
  totalBudgetChars?: number; prioritizeUser?: boolean;
  focusDirective?: string; goal?: string; title?: string;
} = {}): string {
  const budget = Math.max(0, options.totalBudgetChars ?? outlineBudget(sources.length));
  if (!sources.length || !budget) return '';
  const entries = sources.map((source, index) => {
    const meta = source.meta;
    const doc = { ...source, content: source.content ?? '' };
    const skeleton = meta?.skeletonSummary
      ? { summary: meta.skeletonSummary, hasExercises: meta.hasExercises }
      : buildSourceSkeleton(doc, options);
    const kind = docFormat(doc);
    const count = (kind === 'pptx' ? meta?.slideCount : undefined) ?? meta?.pageCount ?? '?';
    const format = kind === 'pptx' ? 'PPTX ' + count + studyText(options, ' 张', count === 1 ? ' slide' : ' slides')
      : kind === 'pdf' ? 'PDF ' + count + studyText(options, ' 页', count === 1 ? ' page' : ' pages')
      : kind === 'text' ? studyText(options, '文本', 'text') : kind;
    const automatic = !!source.provenance && source.provenance !== 'user';
    const authority = meta?.authorityLabel ? authorityText(meta.authorityLabel, options)
      : source.provenance === 'auto-primary' ? 'Public primary source' : 'Encyclopedia';
    const label = studyText(options, sourceLabel(source.provenance, meta?.authorityLabel).slice(0, 24),
      automatic ? 'Verified · ' + authority.slice(0, 24) : 'Provided by the reader');
    // Preserve both ends of long titles, especially numbered filenames with a common prefix.
    const name = source.title.length <= 48 ? source.title : source.title.slice(0, 30) + '…' + source.title.slice(-17);
    const heading = '[S' + (index + 1) + '] ' + name + studyText(options,
      '（' + format + '，' + label + (skeleton.hasExercises ? '，含例题' : '') + '）',
      ' (' + format + ', ' + label + (skeleton.hasExercises ? ', includes exercises' : '') + ')',
    );
    const body = skeleton.summary.startsWith(source.title + '\n') ? skeleton.summary.slice(source.title.length + 1) : skeleton.summary;
    return { index, heading, body, automatic, length: Math.min(4500, heading.length + 1 + body.length) };
  });
  if (options.prioritizeUser !== false) entries.sort((a, b) => Number(a.automatic) - Number(b.automatic));
  // Reserve a line for every source first. Distribute unused space from short files to longer ones.
  let remaining = Math.max(0, budget - 2 * (entries.length - 1));
  const sizes = new Map<number, number>();
  const reserve = Math.min(150, Math.floor(remaining / entries.length));
  for (const e of entries) {
    const initial = Math.min(e.length, reserve);
    sizes.set(e.index, initial);
    remaining -= initial;
  }
  const groups = options.prioritizeUser === false ? [entries] :
    [entries.filter(e => !e.automatic), entries.filter(e => e.automatic)];
  for (const group of groups) {
    const ordered = [...group].sort((a, b) => a.length - b.length);
    ordered.forEach((e, i) => {
      const size = sizes.get(e.index)!;
      const more = Math.min(e.length - size, Math.floor(remaining / (ordered.length - i)));
      sizes.set(e.index, size + more);
      remaining -= more;
    });
  }
  const select = outlineSelector(entries.map(e => e.body), [options.focusDirective, options.goal, options.title].join('\n'));
  return entries.map(e => {
    const size = sizes.get(e.index)!;
    if (size <= e.heading.length) return e.heading.slice(0, size);
    return (e.heading + '\n' + select(e.body, size - e.heading.length - 1)).trimEnd();
  }).filter(Boolean).join('\n\n').slice(0, budget);
}

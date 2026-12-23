import { t, useLanguage } from '../lib/language';
import { ChevronDown, ListChecks } from 'lucide-react';
import type { Book, Chapter } from '../types';
import '../styles/review-map.css';
import { hasReviewHeading } from '../../../server/src/shared/review-sections';

export function hasEvidenceGap(content: string) {
  return hasReviewHeading(content, 'gap');
}

export function gapNotice(content: string) {
  if (!hasEvidenceGap(content)) return;
  if (hasReviewHeading(content, 'question'))
    return {
      title: t('部分内容仍待核对', 'Some details need checking'),
      hint: t('已保留其余讲解。可按缺口旁的说明核对原题。', 'The rest of the explanation is intact. Follow the notes by each gap to check the original question.'),
    };
  return {
    title: t('本轮未定位到足够的原文', 'Not enough source material found'),
    hint: t('请在「原文与源码」核对资料和检索进度，再重试本章。', 'Check the files and indexing progress in Sources, then try this chapter again.'),
  };
}

export function ReviewMap({
  book,
  current,
  onOpen,
}: {
  book: Book;
  current?: string;
  onOpen: (chapter: Chapter) => void;
}) {
  useLanguage();
  const chapters = book.chapters.filter(ch => !ch.archived && ch.outline?.review);
  const number = (id: string) => {
    const index = book.sources?.findIndex(s => s.id === id) ?? -1;
    return index < 0 ? '' : 'S' + (index + 1);
  };
  const guides = chapters.map(ch => ch.outline!.review!);
  const conflicts = new Set(guides.flatMap(g => g.conflicts ?? []));
  const excluded = [...new Set(guides.flatMap(g => g.excluded))].filter(name => !conflicts.has(name));
  const scope = [...new Set(guides.flatMap(g => g.scopeSourceIds))].map(number).filter(Boolean);
  return (
    <div className="review-map">
      {!!conflicts.size && <div className="review-map__conflict">{t(`范围待确认 · ${[...conflicts].join('、')}`, `Confirm exam coverage · ${[...conflicts].join(', ')}`)}</div>}
      <details>
        <summary>
          <ListChecks size={14} />
          {t('考点对照', 'Exam topics')}
          <ChevronDown size={13} />
        </summary>
        <div className="review-map__items">
          <p>
            {scope.length
              ? t(`范围依据 · ${scope.join('、')}`, `Exam scope based on ${scope.join(', ')}`)
              : book.sources?.length
                ? t('按资料和复习目标归纳', 'Based on your sources and review goals')
                : t('按复习目标归纳', 'Based on your review goals')}
          </p>
          {!!excluded.length && <p>{t(`不考 · ${excluded.join('、')}`, `Outside the exam scope · ${excluded.join(', ')}`)}</p>}
          {chapters.map(c => {
            const methods = c.outline!.review!.methods;
            const node = c.rootNodeId ? c.nodes[c.rootNodeId] : undefined;
            const topics = [...new Set(methods.flatMap(m => (m.scope.length ? m.scope : [m.name])))];
            const assigned = [
              ...new Set(
                methods.flatMap(m =>
                  (m.questions ?? []).flatMap(q => {
                    const source = number(q.sourceId);
                    return source ? [source + ' · ' + q.label] : [];
                  }),
                ),
              ),
            ];
            const cited = [...new Set((node?.citations ?? []).map(ref => number(ref.sourceId)).filter(Boolean))];
            return (
              <button
                type="button"
                key={c.id}
                aria-current={c.id === current ? 'location' : undefined}
                onClick={() => onOpen(c)}
              >
                <span>
                  {c.index}. {topics.join(t('、', ', '))}
                </span>
                {!!assigned.length && <small>{t(`对应题目 · ${assigned.join('、')}`, `Questions · ${assigned.join(', ')}`)}</small>}
                {node?.status === 'ready' && !!cited.length && <small>{t(`已引用 · ${cited.join('、')}`, `Cited · ${cited.join(', ')}`)}</small>}
                {node && hasEvidenceGap(node.content) && <small className="review-map__conflict">{gapNotice(node.content)?.title}</small>}
              </button>
            );
          })}
        </div>
      </details>
    </div>
  );
}

import { ChevronDown, ListChecks } from 'lucide-react';
import type { Book, Chapter } from '../types';
import '../styles/review-map.css';

export function hasEvidenceGap(content: string) {
  return /^\*\*材料缺口[：:]?\*\*/m.test(content);
}

export function gapNotice(content: string) {
  if (!hasEvidenceGap(content)) return;
  if (/^\*\*题目[：:]?\*\*/m.test(content))
    return { title: '部分内容仍待核对', hint: '已保留其余讲解。可按缺口旁的说明核对原题。' };
  return { title: '本轮未定位到足够的原文', hint: '请在「原文与源码」核对资料和检索进度，再重试本章。' };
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
      {!!conflicts.size && <div className="review-map__conflict">范围待确认 · {[...conflicts].join('、')}</div>}
      <details>
        <summary>
          <ListChecks size={14} />
          考点对照
          <ChevronDown size={13} />
        </summary>
        <div className="review-map__items">
          <p>
            {scope.length
              ? '范围依据 · ' + scope.join('、')
              : book.sources?.length
                ? '按资料和复习目标归纳'
                : '按复习目标归纳'}
          </p>
          {!!excluded.length && <p>不考 · {excluded.join('、')}</p>}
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
                  {c.index}. {topics.join('、')}
                </span>
                {!!assigned.length && <small>对应题目 · {assigned.join('、')}</small>}
                {node?.status === 'ready' && !!cited.length && <small>已引用 · {cited.join('、')}</small>}
                {node && hasEvidenceGap(node.content) && <small className="review-map__conflict">{gapNotice(node.content)?.title}</small>}
              </button>
            );
          })}
        </div>
      </details>
    </div>
  );
}

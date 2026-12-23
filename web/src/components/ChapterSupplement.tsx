import { t, useLanguage } from '../lib/language';
import { useEffect, useRef, useState } from 'react';
import { Globe, Loader2 } from 'lucide-react';
import { api } from '../lib/api';
import type { Book, Chapter } from '../types';

type SupplementResult = Awaited<ReturnType<typeof api.supplementChapter>>;

interface Props {
  book: Book;
  chapter: Chapter;
  onApplied: (change: SupplementResult) => void;
  notify: (message: string) => void;
}

// Count only sources bound to or actually cited in this chapter. No network request on open.
function needsSources(book: Book, chapter: Chapter) {
  const ids = new Set(chapter.sourceRefs);
  for (const node of Object.values(chapter.nodes)) {
    for (const citation of node.citations ?? []) ids.add(citation.sourceId);
  }
  const bound = book.sources?.filter(s => ids.has(s.id)) ?? [];
  return bound.length < 2 && !bound.some(s => s.charCount >= 4500);
}

export function ChapterSupplement({ book, chapter, onApplied, notify }: Props) {
  useLanguage();
  const active = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [completed, setCompleted] = useState(false);
  useEffect(() => () => { active.current?.abort(); }, []);
  if (completed || (!busy && !needsSources(book, chapter))) return null;

  async function supplement() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    try {
      const res = await api.supplementChapter(book.id, chapter.id, controller.signal);
      if (controller.signal.aborted) return;
      if (res.sources.length) {
        onApplied(res);
        setCompleted(true);
        const count = res.sources.length;
        notify(t(
          `已为本章补充 ${count} 份资料，可在“原文与源码”中查看。${res.notice ?? ''}`,
          `Added ${count === 1 ? '1 source' : `${count} sources`} to this chapter. See Sources for details.${res.notice ? ' ' + res.notice : ''}`,
        ));
      } else notify(res.notice || t('暂未找到新的官方资料。', 'No new official sources found.'));
    } catch (error) {
      if (!controller.signal.aborted) notify(error instanceof Error ? error.message : t('查找资料失败。', 'Couldn’t search for sources.'));
    } finally {
      if (active.current === controller) { active.current = null; setBusy(false); }
    }
  }
  return (
    <button type="button" className="link-btn chapter-supplement" disabled={busy} onClick={() => void supplement()}
      title={t('用书名和章名向当前模型、已启用的补充搜索及公开学术库联网查询文档与论文，核实后最多补充 2 份资料。', 'Send the book and chapter titles to the current model, enabled search services and public academic databases to find documents and papers online. Add up to 2 verified sources.')}>
      {busy ? <><Loader2 className="spin" size={13} /> {t('正在核验原文…', 'Verifying sources…')}</> : <><Globe size={13} /> {t('为本章补充公开资料', 'Find public sources')}</>}
    </button>
  );
}

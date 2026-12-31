import { t, useLanguage } from '../lib/language';
import { useEffect, useMemo, useRef, useState } from 'react';
import { BookMarked, FileCode2, FileText, Globe, Plus, RefreshCw, Sparkles } from 'lucide-react';
import { api } from '../lib/api';
import { sourceKindLabel, sourceLineCount, sourceMatches, sourceProvenanceLabel, useSourceDocument, useSourceIndex } from '../lib/sourceFiles';
import { formatCitationPillLabel } from '../lib/remark-study';
import { AttachOriginal, hasOriginal, DocumentOriginal } from './DocumentOriginal';
import { withoutPagePlaceholders } from '../../../server/src/shared/page-text';
import { scanPageWarning, sourcePageCount, SourcePageStatus } from './SourcePageStatus';
import { documentFormat, uploadedDocumentFormat } from '../../../server/src/shared/document-format';
import type { Book, BookSource, NodeCitation } from '../types';

interface SourceInspectorPaneProps {
  book: Book;
  activeCitation: NodeCitation | null;
  onBookUpdated: (book: Book) => void;
  onOriginalAttached: (source: BookSource) => void;
  onOpenSourcesModal: () => void;
  onBackToTree: () => void;
  onSelectSource: () => void;
  onToast: (message: string) => void;
}

interface ParsedPageSection {
  pageNum: number;
  figure?: string;
  text: string;
}

function splitIntoPages(content: string, figures?: {page:number;text:string}[]): ParsedPageSection[] | null {
  if (!/<!--\s*page:\d+\s*-->/.test(content)) return null;
  const cleaned = content.replace(/<!--\s*ref-section:(?:start|end)\s*-->/g, '');
  const parts = cleaned.split(/<!--\s*page:(\d+)\s*-->/);
  const pages: ParsedPageSection[] = [];
  const images=new Map(figures?.map(f=>[f.page,f.text]));
  for (let i = 1; i < parts.length; i += 2) {
    const num = Number(parts[i]);
    const text = (parts[i + 1] ?? '').trim();
    const figure=images.get(num);
    if (Number.isFinite(num) && (text || figure)) {
      pages.push({ pageNum: num, text:figure?withoutPagePlaceholders(text):text, figure });
    }
  }
  return pages.length > 0 ? pages : null;
}

function displayKind(src: BookSource): string {
  const format = src.meta?.docFormat ?? uploadedDocumentFormat(src);
  if (format === 'pptx') return t('PPTX 课件', 'PPTX slides');
  if (format === 'pdf') return 'PDF';
  return sourceKindLabel(src.kind);
}

export function SourceInspectorPane({
  book,
  activeCitation,
  onBookUpdated,
  onOriginalAttached,
  onOpenSourcesModal,
  onBackToTree,
  onSelectSource,
  onToast,
}: SourceInspectorPaneProps) {
  useLanguage();
  const sources = book.sources ?? [];
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(
    activeCitation?.sourceId ?? sources[0]?.id ?? null,
  );
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const highlightRef = useRef<HTMLDivElement | null>(null);

  const [filter, setFilter] = useState('');
  const selectedId = activeCitation?.sourceId ?? selectedSourceId;
  const activeSource = sources.find(s => s.id === selectedId) ?? (activeCitation ? undefined : sources[0]);
  const [textSelection, setTextSelection] = useState<{ id:string; citation:NodeCitation | null }>();
  const format = activeSource && uploadedDocumentFormat(activeSource);
  const slides = activeSource && documentFormat(activeSource) === 'pptx';
  const slideCount = activeSource?.meta?.slideCount ?? activeSource?.meta?.pageCount;
  const original = activeSource && hasOriginal(activeSource) &&
    !(textSelection?.id === activeSource.id && textSelection.citation === activeCitation);
  const index = useSourceIndex(book);
  const status = activeSource && index?.get(activeSource.id);
  const loaded = useSourceDocument(book.id, original ? undefined : activeSource, activeCitation,
    status?.pageCheck?.figures ?? activeSource?.pageCheck?.figures);
  const doc = loaded.value;
  const pages = useMemo(() => doc && splitIntoPages(doc.content,doc.figures), [doc]);
  const codeLines = useMemo(() => doc && !pages ? doc.content.replace(/\r\n?/g, '\n').split('\n') : null, [doc, pages]);

  function select(id: string) {
    setTextSelection(undefined);
    setSelectedSourceId(id);
    setFilter('');
    onSelectSource();
  }

  const stale = !!(doc && activeCitation && (
    (doc.kind === 'local-file' && !activeCitation.sourceHash) ||
    (activeCitation.sourceHash !== doc.meta?.contentHash) ||
    (activeCitation.pageNum !== undefined && !pages?.some(p => p.pageNum === activeCitation.pageNum)) ||
    (activeCitation.lineStart !== undefined && !activeCitation.pageNum && (activeCitation.lineEnd ?? activeCitation.lineStart) > (codeLines?.length ?? 0))
  ));
  const citeMatchesCurrent = !!doc && !stale && activeCitation?.sourceId === doc.id;
  const lineStart = citeMatchesCurrent ? activeCitation?.lineStart : undefined;
  const lineEnd = citeMatchesCurrent ? activeCitation?.lineEnd ?? activeCitation?.lineStart : undefined;
  const targetPage = citeMatchesCurrent ? activeCitation?.pageNum : undefined;
  const [offset, setOffset] = useState<number>();
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const windowStart = offset ?? Math.max(0, (lineStart ?? 1) - 121);
  const windowEnd = Math.min(codeLines?.length ?? 0, windowStart + 400);
  const visibleLines = codeLines?.slice(windowStart, windowEnd);
  const pageStart = offset ?? Math.max(0, (pages?.findIndex(p => p.pageNum === targetPage) ?? 0) - 1);
  const visiblePages = pages?.slice(pageStart, pageStart + 12);
  const matches = sources.map((source, index) => ({source, index})).filter(
    ({source, index}) => sourceMatches(source, index, filter));

  useEffect(() => {
    setOffset(undefined);
    setFilter('');
  }, [activeCitation, activeSource?.id, doc]);

  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
    if (activeCitation && !stale && highlightRef.current && offset === undefined) {
      highlightRef.current.scrollIntoView({ behavior: 'instant', block: 'center' });
    }
  }, [activeCitation, doc, stale, offset]);

  const invalid = activeCitation && (stale || !activeSource || loaded.error) ? (
    <div className="citation-unavailable" role="status">
      <strong>{!activeSource ? t('原资料已移除', 'Source removed') : stale ? t('原文有变化，旧位置无法核实', 'Source changed. The original location can’t be verified.') : t('暂时无法定位原文', 'Can’t locate the cited passage.')}</strong>
      <div>{activeCitation.sourceTitle} · {formatCitationPillLabel(activeCitation.tag)}</div>
      {activeCitation.snippet && <blockquote>{activeCitation.snippet}</blockquote>}
    </div>
  ) : null;

  async function handleSyncLocalFile(src: BookSource) {
    setSyncingId(src.id);
    try {
      const res = await api.syncBookSource(book.id, src.id);
      onBookUpdated(res.book);
      onToast(res.changed ? t(`已同步「${src.title}」的最新磁盘改动。`, `Synced “${src.title}” from disk.`) : t(`「${src.title}」已是最新版本。`, `“${src.title}” is up to date.`));
    } catch (err) {
      onToast(err instanceof Error ? err.message : t('同步本地文件失败。', 'Couldn’t sync the local file.'));
    } finally {
      setSyncingId(null);
    }
  }

  if (sources.length === 0) {
    return (
      <div className="source-inspector source-inspector--empty">
        {invalid}
        <BookMarked size={28} className="source-inspector__empty-icon" />
        <h4>{t('暂未挂载参考资料或本地代码', 'No sources yet')}</h4>
        <p>{t('导入 PDF、课件、网页或勾选本地源码后，点击正文引文即可在这里直接对照原页。', 'Add PDFs, slides, web pages or local code. Click a citation in a lesson to see the original here.')}</p>
        <div className="source-inspector__empty-actions">
          <button type="button" className="btn btn--primary btn--sm" onClick={onOpenSourcesModal}>
            <Plus size={14} /> {t('添加资料 / 本地代码', 'Add sources or code')}
          </button>
          <button type="button" className="btn btn--ghost btn--sm" onClick={onBackToTree}>
            {t('返回知识树', 'Back to Knowledge tree')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="source-inspector">
      <div className="source-inspector__bar">
        {sources.length > 8 ? (
          <div className="source-picker">
            <input className="text-input" type="search" value={filter} aria-label={t('查找参考资料', 'Find a source')}
              placeholder={t('查找标题或编号', 'Search by title or ID')} onChange={e => setFilter(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && matches.length) select(matches[0]!.source.id); }} />
            <select className="text-input" aria-label={t('选择原文', 'Select source')} value={!filter && activeSource ? activeSource.id : ''}
              onChange={e => select(e.target.value)}>
              <option value="" disabled>{filter ? t(`找到 ${matches.length} 份，选择查看`, `${matches.length === 1 ? '1 match' : `${matches.length} matches`} · Select source`) : t('选择原文', 'Select source')}</option>
              {matches.map(({source, index}) => <option key={source.id} value={source.id}>S{index + 1} · {source.title}</option>)}
            </select>
          </div>
        ) : <div className="source-inspector__selector" role="tablist" aria-label={t('已挂载资料列表', 'Sources')}>
          {sources.map((src, idx) => (
            <button
              key={src.id}
              type="button"
              role="tab"
              aria-selected={activeSource?.id === src.id}
              className={`source-inspector__chip${activeSource?.id === src.id ? ' is-active' : ''}`}
              onClick={() => select(src.id)}
              title={src.origin || src.title}
            >
              <span className="source-inspector__badge">S{idx + 1}</span>
              <span>{src.title}</span>
            </button>
          ))}
        </div>}
        <button type="button" className="btn btn--ghost btn--xs" onClick={onOpenSourcesModal} title={t('管理或新增资料', 'Manage or add sources')}>
          <Plus size={12} /> {t('管理', 'Manage')}
        </button>
      </div>

      {invalid}
      {activeSource && (
        <>
          <div className="source-inspector__meta">
            <div className="source-inspector__meta-left">
              {activeSource.kind === 'local-file' ? (
                <FileCode2 size={13} />
              ) : activeSource.kind === 'url' ? (
                <Globe size={13} />
              ) : (
                <FileText size={13} />
              )}
              <span className="source-inspector__kind">{displayKind(activeSource)}</span>
              {activeSource.provenance === 'auto-primary' && (
                <span className="source-inspector__prov is-primary">
                  {sourceProvenanceLabel(activeSource)}
                </span>
              )}
              {activeSource.provenance === 'auto-secondary' && (
                <span className="source-inspector__prov is-secondary">
                  {sourceProvenanceLabel(activeSource)}
                </span>
              )}
              {!activeSource.pageCheck && (slides && slideCount ? (
                <span>· {sourcePageCount(slideCount, true)}</span>
              ) : activeSource.meta?.pageCount ? (
                <span>· {sourcePageCount(activeSource.meta.pageCount, false)}</span>
              ) : null)}
              {activeSource.meta?.lineCount && <span>· {sourceLineCount(activeSource.meta.lineCount)}</span>}
              {!activeSource.pageCheck && !activeSource.meta?.pageCount && !activeSource.meta?.slideCount && !activeSource.meta?.lineCount && (
                <span>· {t(`${activeSource.charCount.toLocaleString()} 字`, `${activeSource.charCount.toLocaleString('en')} ${activeSource.charCount === 1 ? 'character' : 'characters'}`)}</span>
              )}
              {activeSource.meta?.hasExercises && (
                <span className="source-inspector__prov is-primary">{t('含例题', 'Includes examples')}</span>
              )}
            </div>
            <div className="source-inspector__meta-right">
              {hasOriginal(activeSource) ? (
                <button type="button" className="link-btn" onClick={() => setTextSelection(
                  original ? { id:activeSource.id, citation:activeCitation } : undefined,
                )}>{original ? t('查看提取文字', 'View extracted text') : t(`查看 ${format?.toUpperCase()} 原件`, `View original ${slides ? 'PPTX' : 'PDF'}`)}</button>
              ) : format ? (
                <AttachOriginal bookId={book.id} source={activeSource} onAttached={onOriginalAttached} onToast={onToast} />
              ) : null}
              {activeSource.kind === 'local-file' && (
                <button
                  type="button"
                  className="btn btn--ghost btn--xs"
                  disabled={syncingId === activeSource.id}
                  onClick={() => void handleSyncLocalFile(activeSource)}
                  title={t('从本机磁盘重新读取最新修改', 'Reload changes from disk')}
                >
                  <RefreshCw size={11} className={syncingId === activeSource.id ? 'spin' : ''} /> {t('同步', 'Sync')}
                </button>
              )}
            </div>
          </div>

          <SourcePageStatus source={doc ?? activeSource} status={status} />

          {original && activeCitation?.pageNum !== undefined && activeSource.meta?.scanPages?.includes(activeCitation.pageNum) &&
            activeCitation.sourceHash === activeSource.meta.contentHash && (
            <div className="source-inspector__cite-banner">
              {formatCitationPillLabel(activeCitation.tag)} · {scanPageWarning()}
            </div>
          )}

          {citeMatchesCurrent && activeCitation && (
            <div className="source-inspector__cite-banner">
              <Sparkles size={13} />
              <span>
                {t('已定位至引用', 'Showing citation')} <strong>{formatCitationPillLabel(activeCitation.tag)}</strong>
                {activeCitation.heading ? ` · ${activeCitation.heading}` : ''}
              </span>
            </div>
          )}

          {original ? (
            <DocumentOriginal key={activeSource.id} bookId={book.id} source={activeSource}
              citation={activeCitation} onAttached={onOriginalAttached} onToast={onToast} />
          ) : (
          <div ref={bodyRef} className="source-inspector__body">
            {loaded.error && <p>{loaded.error} <button className="link-btn" type="button" onClick={loaded.retry}>{t('重新读取', 'Retry')}</button></p>}
            {!doc && !loaded.error && <p role="status">{t('正在读取原文…', 'Loading source…')}</p>}
            {pages ? (
              <div className="source-inspector__pages">
                {pageStart > 0 && <button className="link-btn" type="button" onClick={() => setOffset(Math.max(0, pageStart - 12))}>{t('查看前页', slides ? 'Previous slides' : 'Previous pages')}</button>}
                {visiblePages?.map((p) => {
                  const isHit = targetPage === p.pageNum;
                  return (
                    <div
                      key={p.pageNum}
                      ref={isHit ? highlightRef : undefined}
                      className={`source-inspector__page${isHit ? ' is-highlighted' : ''}`}
                    >
                      <div className="source-inspector__page-tag">
                        {t(activeSource.meta?.docFormat === 'pptx' ? `第 ${p.pageNum} 张` : `第 ${p.pageNum} 页`, slides ? `Slide ${p.pageNum}` : `Page ${p.pageNum}`)}
                        {doc?.meta?.scanPages?.includes(p.pageNum) && ' · ' + scanPageWarning()}
                      </div>
                      {p.text && <div className="source-inspector__page-text">{p.text}</div>}
                      {p.figure && (
                        <details className="source-inspector__figure" open={!p.text || isHit}>
                          <summary>{t('图表识别文字 · 请核对原图', 'Extracted figure text · Check the original')}</summary>
                          <pre>{p.figure}</pre>
                        </details>
                      )}
                    </div>
                  );
                })}
                {pageStart + 12 < pages.length && <button className="link-btn" type="button" onClick={() => setOffset(pageStart + 12)}>{t('查看后页', slides ? 'Next slides' : 'Next pages')}</button>}
              </div>
            ) : visibleLines ? (
              <div className="source-inspector__code">
                {windowStart > 0 && (
                  <button type="button" className="link-btn" onClick={() => setOffset(Math.max(0, windowStart - 400))}>{t('查看前文', 'Previous lines')}</button>
                )}
                {visibleLines.map((line, i) => {
                  const lineNum = windowStart + 1 + i;
                  const isHit =
                    lineStart !== undefined &&
                    lineEnd !== undefined &&
                    lineNum >= lineStart &&
                    lineNum <= lineEnd;
                  const isFirstHit = lineStart !== undefined && lineNum === lineStart;
                  return (
                    <div
                      key={lineNum}
                      ref={isFirstHit ? highlightRef : undefined}
                      className={`source-inspector__line${isHit ? ' is-highlighted' : ''}`}
                    >
                      <span className="source-inspector__ln">{lineNum}</span>
                      <span className="source-inspector__lt">{line || ' '}</span>
                    </div>
                  );
                })}
                {windowEnd < (codeLines?.length ?? 0) && (
                  <button type="button" className="link-btn" onClick={() => setOffset(windowEnd)}>{t('查看后文', 'Next lines')}</button>
                )}
              </div>
            ) : null}
          </div>
          )}
        </>
      )}
    </div>
  );
}

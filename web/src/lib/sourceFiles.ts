import { t, useLanguage } from './language';
import { useEffect, useRef, useState } from 'react';
import { DOCUMENT_UPLOAD_MB, MAX_SOURCES_PER_BOOK, TEXT_UPLOAD_MB } from '../../../server/src/source-limits';
import { originalFormats } from '../../../server/src/shared/document-format';
import { imageFormats, mediaTypes, studyFormats, type UploadFormat } from '../../../server/src/shared/upload-format';
import { api, ApiError, type UploadMonitor, type UploadProgress } from './api';
import type { Book, BookSource, SourceDocument, SourceDraft } from '../types';
import type { SourceIndexStatus } from '../../../server/src/types';

export { MAX_SOURCES_PER_BOOK, MAX_AUTO_SOURCES_PER_BOOK } from '../../../server/src/source-limits';

const formats = [...originalFormats, ...studyFormats, ...imageFormats];
const textExtensions = ['md', 'markdown', 'txt', 'gd', 'py', 'ts', 'tsx', 'js', 'jsx', 'json', 'html', 'css',
  'sql', 'c', 'cpp', 'rs', 'go', 'java', 'yaml', 'yml', 'toml', 'tex'];
const byExtension = new Map<string, UploadFormat>([
  ...formats.map(format => [format, format] as const),
  ['jpg', 'jpeg'],
  ...textExtensions.map(ext => [ext, 'text'] as const),
]);
export const sourceFileAccept = [
  ...Array.from(byExtension.keys(), ext => '.' + ext),
  ...Object.values(mediaTypes),
].join(',');

export function uploadFormat(file: File): UploadFormat {
  const ext = /\.([^.]+)$/.exec(file.name)?.[1]?.toLowerCase() ?? '';
  if (ext === 'ppt') throw new Error(t('请另存为 PPTX 或 PDF 后再上传。', 'Save the presentation as a PPTX or PDF, then upload it.'));
  if (ext === 'doc') throw new Error(t('请另存为 DOCX 或 PDF 后再上传。', 'Save the document as a DOCX or PDF, then upload it.'));
  if (ext === 'xls') throw new Error(t('请另存为 XLSX 或 CSV 后再上传。', 'Save the spreadsheet as an XLSX or CSV, then upload it.'));
  // Browsers may label spreadsheets as generic text and Office files as ZIP archives.
  const format = byExtension.get(ext) ?? formats.find(f => mediaTypes[f] === file.type)
    ?? (file.type.startsWith('text/') ? 'text' : undefined);
  if (!format) throw new Error(t('不支持此格式，请转成 PDF 或 UTF-8 文本后再上传。', 'Unsupported format. Convert the file to PDF or UTF-8 text first.'));
  if (!file.size) throw new Error(t('文件为空。', 'The file is empty.'));
  const limit = format === 'text' || format === 'csv' || format === 'tsv' ? TEXT_UPLOAD_MB : DOCUMENT_UPLOAD_MB;
  if (file.size > limit * 1024 * 1024) throw new Error(t(`文件超过 ${limit} MiB，请减小文件后再导入。`, `This file exceeds ${limit} MiB. Reduce its size and try again.`));
  return format;
}

export function sourceKindLabel(kind: BookSource['kind']) {
  if (kind === 'local-file') return t('本地源码', 'Local code');
  if (kind === 'url') return t('网页', 'Web page');
  if (kind === 'file') return t('文档', 'Document');
  return t('文本', 'Text');
}

// Only localize the labels assigned by source discovery. Preserve custom labels.
export function sourceAuthorityLabel(label: string) {
  switch (label) {
    case '公开一手': return t(label, 'Primary source');
    case '百科参考': return t(label, 'Encyclopedia');
    case '开源教材': return t(label, 'Open textbook');
    case '开放论文': return t(label, 'Open-access paper');
    case '名校公开课': return t(label, 'Open course');
    case '官方文档': return t(label, 'Official documentation');
    case '公开文档': return t(label, 'Public document');
    default: return label;
  }
}

export function sourceProvenanceLabel(source: BookSource) {
  const label = source.meta?.authorityLabel || (source.provenance === 'auto-primary' ? '公开一手' : '百科参考');
  return t(`自动核实 · ${label}`, `Auto-verified · ${sourceAuthorityLabel(label)}`);
}

export function sourceLineCount(count: number) {
  return t(`${count} 行`, count === 1 ? '1 line' : `${count} lines`);
}

export function unassignedSources(book: Book) {
  const assigned = new Set(book.chapters.flatMap(ch => ch.sourceRefs ?? []));
  if (!assigned.size && book.learningMode !== 'review') return [];
  return (book.sources ?? []).filter(s => (s.provenance ?? 'user') === 'user' && !assigned.has(s.id));
}

export function sourceMatches(source: BookSource, index: number, filter: string) {
  const q = filter.trim().toLowerCase();
  return /^s\d+$/.test(q) ? q === 's' + (index + 1)
    : source.title.toLowerCase().includes(q) || (source.origin ?? '').toLowerCase().includes(q);
}

// One status request for all files in the panel, not one per card. Never
// download document bodies on a timer. Stop as soon as the background work ends.
export function useSourceIndex(book: Book, open = true) {
  const [current, setCurrent] = useState<{key:string; rows:Map<string,SourceIndexStatus>}>();
  const id = book.id;
  const key = open && book.sources?.length ? JSON.stringify([id,book.sources.map(s =>
    [s.id,s.meta?.contentHash,s.originalPdfBytes,s.originalPptxBytes,s.charCount])]) : '';
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function refresh() {
      if (controller.signal.aborted) return;
      if (document.hidden) {
        timer = setTimeout(refresh, 3000);
        return;
      }
      try {
        const {sources} = await api.getSourceIndex(id,controller.signal);
        if (controller.signal.aborted) return;
        setCurrent({key,rows:new Map(sources.map(item=>[item.id,item]))});
        if (sources.some(s=>s.semantic==='building' || s.figures==='reading')) timer = setTimeout(refresh,2000);
      } catch {
        // Reading from a previously loaded book still works during a restart.
        if (!controller.signal.aborted) setCurrent(undefined);
      }
    }
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  },[key,id]);
  return current?.key===key ? current.rows : undefined;
}

export function useSourceDocument(bookId: string, source?: BookSource, requestId?: object | null, figures?: string) {
  useLanguage();
  const [loaded, setLoaded] = useState<{ key: string; value?: SourceDocument; error?: string | null }>();
  const [retry, setRetry] = useState(0);
  const id = source?.id;
  const key = JSON.stringify([bookId, id, source?.meta?.contentHash, retry]);
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    setLoaded(old=>old?.key===key ? old : undefined);
    api.getBookSource(bookId, id, controller.signal)
      .then(({ source: value }) => {
        if (!controller.signal.aborted) setLoaded({key, value});
      }).catch(err => {
        if (!controller.signal.aborted) setLoaded({key, error: err instanceof Error ? err.message : null});
      });
    return () => controller.abort();
  }, [bookId, id, key, requestId, figures]);
  const result = loaded?.key === key ? loaded : undefined;
  return {
    ...result,
    error: result?.error === null ? t('无法读取原文。', 'Couldn’t load the source.') : result?.error,
    retry: () => setRetry(n => n + 1),
  };
}

type BatchStep = { current: number; total: number; reading?: UploadProgress };

export function importProgress(step: BatchStep) {
  const { current, total, reading } = step;
  if (!reading?.total) return t(`正在导入 ${current} / ${total}`, `Importing ${current} of ${total}`);
  const file = total > 1 ? t(`第 ${current}/${total} 份 · `, `File ${current}/${total} · `) : '';
  return file + t(`解析 ${reading.completed}/${reading.total}`, `Reading ${reading.completed}/${reading.total}`);
}

export function useSourceBatch() {
  useLanguage();
  const [step, setStep] = useState<BatchStep | 'stopping'>();
  const progress = step === 'stopping' ? t('完成当前文件后停止', 'Stopping after this file…')
    : step ? importProgress(step) : '';
  const run = useRef<AbortController | null>(null);
  useEffect(() => () => run.current?.abort(), []);
  function stop() {
    if (run.current) {
      run.current.abort();
      setStep('stopping');
    }
  }
  async function process<T>(items: T[], remaining: number, name: (t: T) => string, add: (item: T, monitor: UploadMonitor) => Promise<void>) {
    if (run.current || !items.length) return '';
    if (items.length > remaining) return t(
      `本书还可添加 ${remaining} 份资料。这次选了 ${items.length} 份，请减少后重试。`,
      `You selected ${items.length}. This book has room for ${remaining} more. Select fewer sources and try again.`,
    );
    const current = new AbortController();
    run.current = current;
    const errors: string[] = [];
    let completed = 0;
    try {
      for (const item of items) {
        if (current.signal.aborted) break;
        const position = { current: completed + 1, total: items.length };
        setStep(position);
        try {
          await add(item, {
            signal: current.signal,
            update: reading => setStep(reading?.total ? { ...position, reading } : position),
          });
        } catch (error) {
          const file = name(item);
          const reason = error instanceof Error ? error.message : t('导入失败。', 'Import failed.');
          errors.push(t(`「${file}」${reason}`, `“${file}” · ${reason}`));
        }
        completed++;
      }
    } finally {
      run.current = null;
      setStep(undefined);
    }
    if (current.signal.aborted && completed < items.length) {
      const left = items.length - completed;
      errors.push(t(`已停止，剩余 ${left} 份未导入。`, `Stopped with ${left === 1 ? '1 file' : `${left} files`} left to import.`));
    }
    return errors.join('\n');
  }
  return { progress, process, stop, stopping: step === 'stopping' };
}

const SESSION_KEY = 'study-book:source-draft';
function remember(id?: string) {
  try {
    if (id) sessionStorage.setItem(SESSION_KEY, id);
    else sessionStorage.removeItem(SESSION_KEY);
  } catch { /* The current page still owns the active draft. */ }
}

// Persist only an opaque ID in this tab. Require an explicit choice before using
// pending material again, so unrelated new books never send a previous selection.
export function useSourceDraft(setError: (message: string | null) => void) {
  const [sources, setSources] = useState<BookSource[]>([]);
  const [previous, setPrevious] = useState<{id: string; files: BookSource[]}>();
  const [removing, setRemoving] = useState(false);
  const id = useRef<string | undefined>(undefined);
  const batch = useSourceBatch();
  useEffect(() => {
    let active = true;
    let saved: string | null = null;
    try { saved = sessionStorage.getItem(SESSION_KEY); } catch { return; }
    if (!saved) return;
    api.getSourceDraft(saved).then(({sources: files}) => {
      if (active && !id.current && files.length) setPrevious({id: saved!, files});
    }).catch(() => { /* A previously committed or expired draft is not resumable. */ });
    return () => { active = false; };
  }, []);
  function resume() {
    if (!previous) return;
    id.current = previous.id;
    setSources(previous.files);
    setPrevious(undefined);
    setError(null);
  }
  function clear() {
    if (id.current) remember();
    id.current = undefined;
    setPrevious(undefined);
    setSources([]);
  }
  async function handleDraftChange(err: unknown) {
    if (!(err instanceof ApiError) || !id.current) return;
    if (err.code === 'draft_expired') {
      clear();
    } else if (err.code === 'draft_changed') {
      const current = id.current;
      try {
        const result = await api.getSourceDraft(current);
        if (current === id.current) setSources(result.sources);
      } catch (readError) {
        if (readError instanceof ApiError && readError.code === 'draft_expired') clear();
      }
    }
  }
  async function upload(files: File[]) {
    setError(null);
    setPrevious(undefined);
    const problem = await batch.process(files, MAX_SOURCES_PER_BOOK - sources.length, f => f.name, async (file, monitor) => {
      const result = await api.stageFile(file, uploadFormat(file), id.current, monitor).catch(async err => {
        if (err instanceof ApiError && err.code === 'draft_expired') {
          batch.stop();
          await handleDraftChange(err);
        }
        throw err;
      });
      id.current = result.draftId;
      remember(result.draftId);
      setSources(current => [...current, result.source]);
    });
    if (problem) setError(problem);
  }
  async function remove(sourceId: string) {
    if (!id.current || removing) return;
    setRemoving(true);
    try {
      await api.removeStagedSource(id.current, sourceId);
      setSources(current => current.filter(s => s.id !== sourceId));
      setError(null);
    } catch (err) {
      await handleDraftChange(err);
      setError(err instanceof Error ? err.message : t('移除失败，请重试。', 'Couldn’t remove the source. Try again.'));
    } finally { setRemoving(false); }
  }
  const sourceDraft: SourceDraft | undefined = id.current && sources.length
    ? { id: id.current, sourceIds: sources.map(s => s.id) } : undefined;
  return { sources, sourceDraft, upload, remove, clear, resume, handleDraftChange, pending: previous?.files.length,
    progress: batch.progress, stop: batch.stop, stopping: batch.stopping, busy: removing || !!batch.progress };
}

import { t, uiLanguage, useLanguage } from '../lib/language';
import { useEffect, useRef, useState } from 'react';
import {
  CheckSquare,
  ChevronDown,
  ChevronRight,
  FileCode2,
  FileText,
  FolderOpen,
  Globe,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Square,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { AttachOriginal, hasOriginal, DocumentOriginal } from './DocumentOriginal';
import { pageWarnings, scanPageWarning, sourcePageCount, SourcePageStatus } from './SourcePageStatus';
import { SourceUploadProgress } from './SourceUploadProgress';
import { DOCUMENT_UPLOAD_MB, TEXT_UPLOAD_MB } from '../../../server/src/source-limits';
import { uploadedDocumentFormat } from '../../../server/src/shared/document-format';
import { MAX_AUTO_SOURCES_PER_BOOK, MAX_SOURCES_PER_BOOK, sourceFileAccept, sourceKindLabel, sourceLineCount, sourceMatches, sourceProvenanceLabel, unassignedSources, uploadFormat, useSourceBatch, useSourceDocument, useSourceIndex } from '../lib/sourceFiles';
import { useEscapeStack } from '../lib/useEscapeStack';
import type { Book, BookSource, LocalFilePreviewItem } from '../types';

interface SourcesModalProps {
  book: Book;
  open: boolean;
  onUpdated: (book: Book) => void;
  onOriginalAttached: (source: BookSource) => void;
  onAdded: (result: { source: BookSource; updatedAt: string }) => void;
  onToast: (message: string) => void;
  onClose: () => void;
}

type AddMode = 'text' | 'file' | 'local' | 'url';

function formatCharCount(n: number): string {
  if (uiLanguage() === 'en') return n === 1 ? '1 character' : `${n.toLocaleString('en')} characters`;
  if (n >= 10000) return `${(n / 10000).toFixed(1)} 万字`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k 字`;
  return `${n} 字`;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function previewReason(reason: string | undefined) {
  if (!reason || uiLanguage() !== 'en') return reason;
  switch (reason) {
    case '出于安全保护，不能读取凭据目录、密钥或数据库文件。': return 'Credential folders, keys and databases are protected.';
    case '为保护本地文件，请直接选择原文件或目录，不能通过链接读取。': return 'Select the original file or folder directly. Links are blocked.';
    case '单个本地文本或代码文件请控制在 5 MB 以内。': return 'Local text and code files must be 5 MB or smaller.';
    case '请勾选具体的普通文件。': return 'Select a regular file.';
    case '文件为空。': return 'Empty file.';
    case '文件已变化，请重新选择。': return 'File changed. Select it again.';
    case '检测到二进制内容，仅支持纯文本与代码文件。': return 'Binary file. Only plain text and source code are supported.';
    case '读取文件内容失败。': return 'Couldn’t read this file.';
  }
  const type = /^暂不支持该文件类型（(.*)），仅支持纯文本与源代码文件。$/.exec(reason)?.[1];
  return type ? `Unsupported file type (${type === '无扩展名' ? 'no extension' : type}). Choose plain text or source code.` : reason;
}

function provenanceBadge(src: BookSource): { label: string; className: string } | null {
  if (src.provenance === 'auto-primary') {
    return {
      label: sourceProvenanceLabel(src),
      className: 'source-item__prov is-primary',
    };
  }
  if (src.provenance === 'auto-secondary') {
    return {
      label: sourceProvenanceLabel(src),
      className: 'source-item__prov is-secondary',
    };
  }
  return null;
}

export function SourcesModal({ book, open, onUpdated, onAdded, onOriginalAttached, onToast, onClose }: SourcesModalProps) {
  useLanguage();
  const [mode, setMode] = useState<AddMode>('text');
  const [title, setTitle] = useState('');
  const [textContent, setTextContent] = useState('');
  const [urlInput, setUrlInput] = useState('');
  const [urlTitle, setUrlTitle] = useState('');
  const [localPathInput, setLocalPathInput] = useState('');
  const [localPreviewItems, setLocalPreviewItems] = useState<LocalFilePreviewItem[]>([]);
  const [localPreviewTruncated, setLocalPreviewTruncated] = useState(false);
  const [selectedLocalPaths, setSelectedLocalPaths] = useState<Set<string>>(() => new Set());
  const [previewBusy, setPreviewBusy] = useState(false);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | Parameters<typeof t> | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const batch = useSourceBatch();
  const [onlyUnassigned, setOnlyUnassigned] = useState(false);
  const [filter, setFilter] = useState('');
  const sources = book.sources ?? [];
  const progress = useSourceIndex(book,open);
  const expanded = open ? sources.find(s => s.id === expandedId) : undefined;
  const [showText, setShowText] = useState(false);
  const preview = useSourceDocument(book.id, expanded && hasOriginal(expanded) && !showText ? undefined : expanded,
    undefined, expanded && (progress?.get(expanded.id)?.pageCheck?.figures ?? expanded.pageCheck?.figures));
  const remaining = MAX_SOURCES_PER_BOOK - sources.filter(s => !s.provenance || s.provenance === 'user').length;
  const unassigned = new Set(open ? unassignedSources(book).map(s => s.id) : []);
  const matches = sources.map((source, index) => ({source, index})).filter(({source, index}) =>
    (sources.length <= 8 || sourceMatches(source, index, filter)) &&
    (!onlyUnassigned || !unassigned.size || unassigned.has(source.id)));
  const close = () => { if (!busy) onClose(); };

  const dialogRef = useEscapeStack(open, close, 30);

  useEffect(() => {
    if (!open) return;
    setFilter('');
    setOnlyUnassigned(false);
    setError(null);
  }, [open]);

  if (!open) return null;

  async function handleAddText(e: React.FormEvent) {
    e.preventDefault();
    const cleanTitle = title.trim();
    const cleanContent = textContent.trim();
    if (!cleanTitle || cleanContent.length < 10) {
      setError(['请填写资料标题，并粘贴至少 10 个字的参考正文。', 'Enter a title and paste at least 10 characters of source text.']);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.addBookSource(book.id, {
        kind: 'text',
        title: cleanTitle,
        content: cleanContent,
      });
      onAdded(res);
      setTitle('');
      setTextContent('');
      onToast(t(`已挂载参考资料「${res.source.title}」。`, `Added “${res.source.title}” to Sources.`));
    } catch (err) {
      setError(err instanceof Error ? err.message : ['添加参考资料失败。', 'Couldn’t add the source.']);
    } finally {
      setBusy(false);
    }
  }

  async function handleFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (!files.length || busy) return;
    setBusy(true);
    setFilter('');
    setOnlyUnassigned(false);
    setError(null);
    let imported = 0;
    let warnings = 0;
    try {
      const problem = await batch.process(files, remaining, f => f.name, async (file, monitor) => {
        const result = await api.uploadBookFile(book.id, file, uploadFormat(file), monitor);
        onAdded(result);
        if (pageWarnings(result.source).length) warnings++;
        imported++;
      });
      if (imported) onToast(t(
        `已导入 ${imported} 份资料。${warnings ? `请核对其中 ${warnings} 份的提示页码。` : ''}`,
        `Imported ${imported === 1 ? '1 source' : `${imported} sources`}.${warnings ? ` Check the flagged pages in ${warnings === 1 ? '1 source' : `${warnings} sources`}.` : ''}`,
      ));
      if (problem) setError(problem);
    } finally { setBusy(false); }
  }

  async function handlePreviewLocalPath(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = localPathInput.trim();
    if (!cleaned) return;
    setPreviewBusy(true);
    setError(null);
    try {
      const res = await api.previewLocalPath(cleaned);
      setLocalPreviewItems(res.items);
      setLocalPreviewTruncated(res.truncated);
      // Auto-select ONLY if user provided a single readable file directly; never auto-select a whole directory!
      if (!res.isDirectory && res.items[0]?.readable) {
        setSelectedLocalPaths(new Set([res.items[0].path]));
      } else {
        setSelectedLocalPaths(new Set());
      }
      if (res.items.length === 0) {
        setError(['该目录下未发现可读的文本或源码文件。', 'No readable text or code files found in this folder.']);
      }
    } catch (err) {
      setLocalPreviewItems([]);
      setSelectedLocalPaths(new Set());
      setError(err instanceof Error ? err.message : ['预览本地路径失败。', 'Couldn’t preview this path.']);
    } finally {
      setPreviewBusy(false);
    }
  }

  function toggleLocalPath(path: string) {
    setSelectedLocalPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  async function handleMountSelectedLocalFiles() {
    const paths = Array.from(selectedLocalPaths);
    if (!paths.length || busy) return;
    setBusy(true);
    setError(null);
    setFilter('');
    let mounted = 0;
    try {
      const problem = await batch.process(paths, remaining, path => path, async filePath => {
        const result = await api.addBookSource(book.id, {kind: 'local-file', filePath});
        onAdded(result);
        mounted++;
        setSelectedLocalPaths(prev => { const next = new Set(prev); next.delete(filePath); return next; });
      });
      if (mounted) onToast(t(`已关联 ${mounted} 个本地文件。`, `Linked ${mounted === 1 ? '1 local file' : `${mounted} local files`}.`));
      if (problem) setError(problem);
    } finally { setBusy(false); }
  }

  async function handleSyncSource(sourceId: string, sourceTitle: string) {
    setSyncingId(sourceId);
    setError(null);
    try {
      const res = await api.syncBookSource(book.id, sourceId);
      onUpdated(res.book);
      onToast(res.changed ? t(`已同步「${sourceTitle}」的最新磁盘改动。`, `Synced “${sourceTitle}” from disk.`) : t(`「${sourceTitle}」内容未变化。`, `No changes to “${sourceTitle}”.`));
    } catch (err) {
      setError(err instanceof Error ? err.message : ['同步本地文件失败。', 'Couldn’t sync the local file.']);
    } finally {
      setSyncingId(null);
    }
  }

  async function handleFetchUrl(e: React.FormEvent) {
    e.preventDefault();
    const cleanUrl = urlInput.trim();
    if (!cleanUrl) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.addBookSource(book.id, {
        kind: 'url',
        url: cleanUrl,
        ...(urlTitle.trim() ? { title: urlTitle.trim() } : {}),
      });
      onAdded(res);
      setUrlInput('');
      setUrlTitle('');
      const count = formatCharCount(res.source.charCount);
      const warnings = pageWarnings(res.source).length;
      onToast(t(
        `已抓取「${res.source.title}」（${count}）。${warnings ? '请核对提示页码。' : ''}`,
        `Fetched “${res.source.title}” (${count}).${warnings ? ' Check the flagged pages.' : ''}`,
      ));
    } catch (err) {
      setError(err instanceof Error ? err.message : ['抓取网页失败。', 'Couldn’t fetch the page.']);
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteSource(sourceId: string, sourceTitle: string) {
    try {
      const res = await api.deleteBookSource(book.id, sourceId);
      onUpdated(res.book);
      if (expandedId === sourceId) setExpandedId(null);
      onToast(t(`已移除「${sourceTitle}」。`, `Removed “${sourceTitle}”.`));
    } catch (err) {
      setError(err instanceof Error ? err.message : ['移除资料失败。', 'Couldn’t remove the source.']);
    }
  }

  return (
    <div className="modal-backdrop" ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={t('书本参考资料管理', 'Manage book sources')} onClick={close}>
      <div className="modal-card sources-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-card__head">
          <div>
            <h2>{t('参考资料与本地源码', 'Sources')}</h2>
            <p className="sources-modal__sub">
              {t('讲解会优先使用你添加的资料。点击正文引文可核对原页或提取的文字。', 'Lessons prioritize the sources you add. Click a citation to check the original page or extracted text.')}
            </p>
          </div>
          <button type="button" className="icon-btn" onClick={close} disabled={busy} aria-label={t('关闭', 'Close')}>
            <X size={18} />
          </button>
        </div>

        <div className="modal-card__body">
          <div className="sources-add-panel">
            <div className="segmented" style={{ marginBottom: 14 }}>
              <button type="button" className={mode === 'text' ? 'is-active' : ''} onClick={() => { setMode('text'); setError(null); }}>
                {t('粘贴文本', 'Paste text')}
              </button>
              <button type="button" className={mode === 'file' ? 'is-active' : ''} onClick={() => { setMode('file'); setError(null); }}>
                {t('上传文件', 'Upload files')}
              </button>
              <button type="button" className={mode === 'local' ? 'is-active' : ''} onClick={() => { setMode('local'); setError(null); }}>
                {t('关联本地代码', 'Link code')}
              </button>
              <button type="button" className={mode === 'url' ? 'is-active' : ''} onClick={() => { setMode('url'); setError(null); }}>
                {t('抓取网页', 'Web page')}
              </button>
            </div>

            {mode === 'text' && (
              <form className="sources-form" onSubmit={(e) => void handleAddText(e)}>
                <input
                  className="text-input"
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={t('资料名称（例如：Godot 4.3 信号官方文档）', 'Source title, e.g. Godot 4.3 signals guide')}
                  disabled={busy}
                  required
                />
                <textarea
                  className="text-area"
                  rows={4}
                  value={textContent}
                  onChange={(e) => setTextContent(e.target.value)}
                  placeholder={t('粘贴官方文档片段、API 约定、课堂讲义或代码范例…', 'Paste documentation, API specs, lecture notes or code examples…')}
                  disabled={busy}
                  required
                />
                <div className="sources-form__foot">
                  <span className="sources-hint">{t('资料保存在本机。生成目录会发送摘要，讲解时按相关性发送片段（较短资料可能在预算内整份随请求发给在线模型）。', 'Sources are saved locally. The online model receives summaries for outlines and relevant excerpts for lessons. Short sources may be sent in full if they fit the request.')}</span>
                  <button type="submit" className="primary-btn" disabled={busy || !title.trim() || textContent.trim().length < 10}>
                    {busy ? <Loader2 size={14} className="spin" /> : null}
                    {t('挂载这份资料', 'Add source')}
                  </button>
                </div>
              </form>
            )}

            {mode === 'file' && (
              <div className="sources-upload-box">
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept={sourceFileAccept}
                  style={{ display: 'none' }}
                  onChange={(e) => void handleFileSelected(e)}
                />
                {batch.progress ? <SourceUploadProgress {...batch} /> : <button
                  type="button"
                  className="secondary-btn"
                  style={{ padding: '10px 18px' }}
                  disabled={busy}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Upload size={15} />
                  {t('选择文件（可多选）', 'Choose files')}
                </button>}
                <p className="sources-hint" style={{ marginTop: 8 }}>
                  {t(`PDF（含扫描件）、PPTX、DOCX、EPUB、XLSX 和照片（PNG、JPEG）每份最多 ${DOCUMENT_UPLOAD_MB} MiB。CSV、TSV、Markdown、文本和源码每份最多 ${TEXT_UPLOAD_MB} MiB。`,
                    `PDFs (including scans), PPTX, DOCX, EPUB, XLSX and photos (PNG, JPEG) up to ${DOCUMENT_UPLOAD_MB} MiB each. CSV, TSV, Markdown, text and code up to ${TEXT_UPLOAD_MB} MiB each.`)}
                </p>
                <p className="sources-hint" style={{ marginTop: 4 }}>
                  {t('照片存为单页 PDF，Word、电子书和表格只保留文字和行号。原件留在本机，在线模型会收到摘要或相关片段，短资料可能发送全文。',
                    'Photos become single-page PDFs. Only text and line numbers are saved for Word files, ebooks and spreadsheets. Originals stay on this device. Online models receive summaries or excerpts and may receive short sources in full.')}
                </p>
                {sources.some(s => uploadedDocumentFormat(s) && !hasOriginal(s)) && (
                  <p className="sources-hint" style={{ marginTop: 4 }}>
                    {t('展开下方的旧资料即可补选原件，原有引文会保留。', 'Expand an older source below to attach the original file and keep existing citations.')}
                  </p>
                )}
              </div>
            )}

            {mode === 'local' && (
              <div className="sources-form">
                <form className="local-path-row" onSubmit={(e) => void handlePreviewLocalPath(e)}>
                  <input
                    className="text-input"
                    type="text"
                    value={localPathInput}
                    onChange={(e) => setLocalPathInput(e.target.value)}
                    placeholder={t('输入本地文件路径或项目目录（例如 ~/Projects/my-app 或 D:\\Projects\\my-app\\src）', 'File or project folder, e.g. ~/Projects/my-app or D:\\Projects\\my-app\\src')}
                    disabled={previewBusy || busy}
                  />
                  <button type="submit" className="secondary-btn" disabled={busy || previewBusy || !localPathInput.trim()}>
                    {previewBusy ? <Loader2 size={14} className="spin" /> : <FolderOpen size={14} />}
                    {t('预览可选文件', 'Preview files')}
                  </button>
                </form>
                <div className="local-privacy-note">
                  <ShieldAlert size={13} />
                  <span>{t('只读取你勾选的文件，自动跳过 .env、密钥和数据库文件，可随时同步最新改动。长文件按相关片段发送，较短文件在预算内可能整份随请求发给在线模型，生成目录也会发送摘要。', 'Only selected files are read. LeafBook skips .env files, keys and databases. Sync changes anytime. The online model receives summaries for outlines and relevant excerpts from long files. Short files may be sent in full if they fit the request.')}</span>
                </div>

                {localPreviewItems.length > 0 && (
                  <div className="local-files-picker">
                    <div className="local-files-picker__list">
                      {localPreviewItems.map((item) => {
                        const checked = selectedLocalPaths.has(item.path);
                        const reason = previewReason(item.reason);
                        return (
                          <button
                            key={item.path}
                            type="button"
                            disabled={busy || !item.readable}
                            className={`local-file-row${checked ? ' is-checked' : ''}${!item.readable ? ' is-disabled' : ''}`}
                            onClick={() => item.readable && toggleLocalPath(item.path)}
                            title={reason || item.path}
                          >
                            <span className="local-file-row__check">
                              {checked ? <CheckSquare size={14} /> : <Square size={14} />}
                            </span>
                            <FileCode2 size={13} className="local-file-row__icon" />
                            <span className="local-file-row__name">{item.relativePath}</span>
                            <span className="local-file-row__meta">
                              {item.readable
                                ? `${sourceLineCount(item.lineCount ?? 0)} · ${formatBytes(item.sizeBytes)}`
                                : reason}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                    <div className="local-files-picker__foot">
                      <span className="sources-hint">
                        {t(`已勾选 ${selectedLocalPaths.size} 个文件`, `${selectedLocalPaths.size} ${selectedLocalPaths.size === 1 ? 'file' : 'files'} selected`)}
                        {localPreviewTruncated ? t('（目录文件较多，仅展示前 120 项，可缩小子目录路径）', ' (Showing the first 120 items. Choose a subfolder to narrow the list.)') : ''}
                      </span>
                      <button
                        type="button"
                        className="primary-btn"
                        disabled={busy || selectedLocalPaths.size === 0}
                        onClick={() => void handleMountSelectedLocalFiles()}
                      >
                        {busy ? <Loader2 size={14} className="spin" /> : null}
                        {t(`挂载所选文件（${selectedLocalPaths.size}）`, `Link files (${selectedLocalPaths.size})`)}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {mode === 'url' && (
              <form className="sources-form" onSubmit={(e) => void handleFetchUrl(e)}>
                <input
                  className="text-input"
                  type="url"
                  value={urlInput}
                  onChange={(e) => setUrlInput(e.target.value)}
                  placeholder="https://docs.godotengine.org/..."
                  disabled={busy}
                  required
                />
                <input
                  className="text-input"
                  type="text"
                  value={urlTitle}
                  onChange={(e) => setUrlTitle(e.target.value)}
                  placeholder={t('自定义名称（选填，留空则自动读取网页标题）', 'Custom title (optional, defaults to the page title)')}
                  disabled={busy}
                />
                <div className="sources-form__foot">
                  <span className="sources-hint">{t('支持公开网页与在线 PDF；需要登录的页面请直接复制粘贴文本。', 'Use a public web page or PDF. For pages that require sign-in, paste the text instead.')}</span>
                  <button type="submit" className="primary-btn" disabled={busy || !urlInput.trim()}>
                    {busy ? <Loader2 size={14} className="spin" /> : <Globe size={14} />}
                    {busy ? t('正在抓取…', 'Fetching…') : t('抓取并挂载', 'Fetch and add')}
                  </button>
                </div>
              </form>
            )}

            {mode !== 'file' && batch.progress && <SourceUploadProgress {...batch} />}
            {error && <div className="inline-banner is-error" style={{ marginTop: 10 }}>{typeof error === 'string' ? error : t(...error)}</div>}
          </div>

          <div className="sources-list-head">
            <span>{t('已挂载资料', 'Added sources')}</span>
            <span>
              {(() => {
                const autoCount = sources.filter(
                  (s) => s.provenance === 'auto-primary' || s.provenance === 'auto-secondary',
                ).length;
                const userCount = sources.length - autoCount;
                return autoCount > 0
                  ? t(`上传 ${userCount} / ${MAX_SOURCES_PER_BOOK} · 自动 ${autoCount} / ${MAX_AUTO_SOURCES_PER_BOOK}`, `Yours ${userCount} / ${MAX_SOURCES_PER_BOOK} · Auto ${autoCount} / ${MAX_AUTO_SOURCES_PER_BOOK}`)
                  : t(`${userCount} / ${MAX_SOURCES_PER_BOOK} 份`, `${userCount} / ${MAX_SOURCES_PER_BOOK} sources`);
              })()}
            </span>
          </div>
          {sources.some((s) => s.provenance === 'auto-primary' || s.provenance === 'auto-secondary') && (
            <p className="sources-hint" style={{ margin: '-4px 0 10px' }}>
              {t('讲解时优先采用你上传的资料；自动匹配的公开资料单独计数。', 'Lessons prioritize your sources. Automatically matched public sources count separately.')}
            </p>
          )}

          {sources.length > 8 && (
            <input className="text-input source-filter" type="search" placeholder={t('按标题、文件名或编号筛选', 'Filter by title, file name or ID')} aria-label={t('筛选已挂载资料', 'Filter sources')}
              value={filter} onChange={e => setFilter(e.target.value)} />
          )}
          {unassigned.size > 0 && (
            <label className="source-unassigned">
              <input type="checkbox" checked={onlyUnassigned} onChange={e => setOnlyUnassigned(e.target.checked)} />
              {t(`只看未分配到章节的资料（${unassigned.size}）`, `Unassigned to chapters (${unassigned.size})`)}
            </label>
          )}
          {sources.length > 0 && matches.length === 0 && <p className="sources-hint">{t('未找到匹配的资料。', 'No matching sources.')}</p>}
          {sources.length === 0 ? (
            <div className="sources-empty">
              <FileText size={18} style={{ color: 'var(--text-muted)' }} />
              <span>
                {book.referenceAnchors && book.referenceAnchors.length > 0
                  ? t(`当前仅按「${book.referenceAnchors[0]!.name}」编排目录；上传原件后，正文会附带可点击的原文引文。`, `“${book.referenceAnchors[0]!.name}” guides the outline only. Upload the original to add clickable citations to lessons.`)
                  : t('还没有添加参考资料，当前基于模型通用知识讲解。', 'No sources yet. Lessons currently use the model’s general knowledge.')}
              </span>
            </div>
          ) : (
            <div className="sources-list">
              {matches.map(({source: src, index: idx}) => {
                const isOpen = expandedId === src.id;
                const prov = provenanceBadge(src);
                const format = uploadedDocumentFormat(src);
                const isPptx = format === 'pptx' || src.meta?.docFormat === 'pptx';
                const unitCount = isPptx ? (src.meta?.slideCount ?? src.meta?.pageCount) : src.meta?.pageCount;
                const metaText = unitCount
                  ? `${sourcePageCount(unitCount, isPptx)} · ${formatCharCount(src.charCount)}`
                  : src.meta?.lineCount
                    ? sourceLineCount(src.meta.lineCount)
                    : formatCharCount(src.charCount);
                const displayKind = isPptx ? 'PPTX' : src.meta?.docFormat === 'pdf' || format === 'pdf' ? 'PDF' : sourceKindLabel(src.kind);
                return (
                  <div key={src.id} className="source-item">
                    <div className="source-item__row">
                      <button
                        type="button"
                        className="source-item__toggle"
                        onClick={() => { setShowText(false); setExpandedId(isOpen ? null : src.id); }}
                      >
                        {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                        <span className="source-item__tag">S{idx + 1}</span>
                        <span className="source-item__kind">{displayKind}</span>
                        {prov && <span className={prov.className}>{prov.label}</span>}
                        {src.meta?.hasExercises && <span className="source-item__prov is-primary">{t('含例题', 'Includes examples')}</span>}
                        <span className="source-item__title">{src.title}</span>
                      </button>
                      <div className="source-item__meta">
                        {!src.pageCheck && <span>{metaText}</span>}
                        {src.kind === 'local-file' && (
                          <button
                            type="button"
                            className="icon-btn"
                            style={{ width: 26, height: 26 }}
                            title={t('从本机磁盘同步最新改动', 'Sync latest changes from disk')}
                            disabled={busy || !!syncingId}
                            onClick={() => void handleSyncSource(src.id, src.title)}
                          >
                            <RefreshCw size={12} className={syncingId === src.id ? 'spin' : ''} />
                          </button>
                        )}
                        <button
                          type="button"
                          className="icon-btn"
                          style={{ width: 26, height: 26 }}
                          disabled={busy || !!syncingId}
                          title={t('移除这份资料', 'Remove source')}
                          aria-label={t(`移除 ${src.title}`, `Remove ${src.title}`)}
                          onClick={() => void handleDeleteSource(src.id, src.title)}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                    {src.origin && <div className="source-item__origin">{src.origin}</div>}
                    <SourcePageStatus source={src} status={progress?.get(src.id)} />
                    {isOpen && format && !hasOriginal(src) && (
                      <AttachOriginal bookId={book.id} source={src} onAttached={onOriginalAttached} onToast={onToast} />
                    )}
                    {isOpen && hasOriginal(src) && (
                      <button type="button" className="link-btn" onClick={() => setShowText(!showText)}>
                        {showText ? t(`查看 ${displayKind} 原件`, `View original ${displayKind}`) : t('查看提取文字', 'View extracted text')}
                      </button>
                    )}
                    {isOpen && (hasOriginal(src) && !showText ? (
                      <DocumentOriginal bookId={book.id} source={src} onAttached={onOriginalAttached} onToast={onToast} />
                    ) : (
                      <pre className="source-item__preview">
                        {preview.error ? <>{preview.error} <button type="button" className="link-btn" onClick={preview.retry}>{t('重试', 'Retry')}</button></>
                          : preview.value ? preview.value.content.slice(0, 1600).replace(/<!--\s*page:(\d+)\s*-->/g, (marker, page) =>
                            t('第 ' + page + ' 页', 'Page ' + page) + (preview.value?.meta?.scanPages?.includes(Number(page)) ? '\n' + scanPageWarning() : '')
                          ) + (preview.value.content.length > 1600 ? t('\n\n…（仅显示前 1600 字）', '\n\n… (First 1,600 characters only)') : '')
                          : t('正在读取原文…', 'Loading source…')}
                      </pre>
                    ))}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

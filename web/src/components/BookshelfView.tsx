import { useRef, useState } from 'react';
import { Companion } from './Companion';
import {
  BookMarked,
  BookOpen,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Compass,
  Download,
  ExternalLink,
  FileText,
  Flame,
  Globe,
  Loader2,
  Plus,
  RefreshCw,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { CHATGPT_LIMIT_MESSAGE, hasModelConfig, needsLocalModel } from '../../../server/src/shared/model-connection';
import { MAX_SOURCES_PER_BOOK, sourceMatches, useSourceDraft } from '../lib/sourceFiles';
import { RestoreBookButton } from './RestoreBookButton';
import type {
  Book,
  BookReferenceAnchor,
  BookSourceKind,
  BookSourceMeta,
  BookSourceProvenance,
  BookSummary,
  DiagnosticQuestion,
  DiscoverSourcesResponse,
  LearningMode,
  PublicSettingsResponse,
} from '../types';

interface DraftSource {
  title: string;
  kind: BookSourceKind;
  provenance?: BookSourceProvenance;
  origin?: string;
  content: string;
  meta?: BookSourceMeta;
}

function formatShortChars(n: number): string {
  if (n >= 10000) return `${(n / 10000).toFixed(1)} 万字`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k 字`;
  return `${n} 字`;
}

function anchorKindLabel(kind: BookReferenceAnchor['kind']): string {
  if (kind === 'course') return '公开课';
  if (kind === 'docs') return '官方文档';
  if (kind === 'paper') return '论文';
  if (kind === 'standard') return '标准';
  return '教材';
}

interface ReviewBannerInfo {
  dueToday: number;
  deferredCount: number;
  completedToday: number;
  totalCards: number;
}

interface BookshelfViewProps {
  settingsOpen?: boolean;
  companionReady?: boolean;
  books: BookSummary[];
  loading: boolean;
  settings: PublicSettingsResponse | null;
  reviewInfo?: ReviewBannerInfo | null;
  onOpenBook: (bookId: string) => void;
  onBookCreated: (book: Book) => void;
  onBookDeleted: (bookId: string) => void;
  onOpenSettings: () => void;
  onOpenReview: () => void;
}

function isAiReady(settings: PublicSettingsResponse | null): boolean {
  if (!settings || needsLocalModel(settings)) return false;
  if (settings.providerMode === 'chatgpt') {
    return settings.chatgpt.session.status === 'connected' && settings.chatgpt.session.sharing;
  }
  return !settings.apiKey.needsActivation && hasModelConfig(settings.apiKey);
}

function formatUpdatedAt(iso: string): string {
  try {
    const d = new Date(iso);
    return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  } catch {
    return '';
  }
}

export function BookshelfView({
  companionReady=true,
  settingsOpen,
  books,
  loading,
  settings,
  reviewInfo,
  onOpenBook,
  onBookCreated,
  onBookDeleted,
  onOpenSettings,
  onOpenReview,
}: BookshelfViewProps) {
  const [title, setTitle] = useState('');
  const [background, setBackground] = useState('');
  const [goal, setGoal] = useState('');
  const [focusDirective, setFocusDirective] = useState('');
  const [wantsCompanion, setCompanion] = useState(()=>window.location.hash==='#/companion');
  const companion = wantsCompanion && companionReady;
  const [learningMode, setLearningMode] = useState<LearningMode>('deep');
  const [showExtra, setShowExtra] = useState(false);
  const [fileFilter, setFileFilter] = useState('');
  const [manualMode, setManualMode] = useState(false);
  const [manualChaptersText, setManualChaptersText] = useState('');
  const [diagQuestions, setDiagQuestions] = useState<DiagnosticQuestion[]>([]);
  const [diagAnswers, setDiagAnswers] = useState<Record<string, number>>({});
  const [diagLoading, setDiagLoading] = useState(false);
  const [autoDiscover, setAutoDiscover] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [discoveredForTitle, setDiscoveredForTitle] = useState('');
  const [discoveryResult, setDiscoveryResult] = useState<DiscoverSourcesResponse | null>(null);
  const [confirmedAnchors, setConfirmedAnchors] = useState<BookReferenceAnchor[]>([]);
  const [selectedCandidateIds, setSelectedCandidateIds] = useState<Set<string>>(() => new Set());
  const [preferredReference, setPreferredReference] = useState('');
  const [discoveryError, setDiscoveryError] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [openingExample, setOpeningExample] = useState(false);
  const [exampleError, setExampleError] = useState('');
  const example = books.find(book => book.isExample);
  const uploads = useSourceDraft(setError);

  async function openExample() {
    if (openingExample) return;
    setOpeningExample(true);
    setExampleError('');
    try {
      onBookCreated((await api.openExample()).book);
    } catch (err) {
      setExampleError(err instanceof Error ? err.message : '示例书未能打开，请重试。');
    } finally {
      setOpeningExample(false);
    }
  }
  const draftSources = uploads.sources;
  const parsingFile = uploads.busy;
  const abortRef = useRef<AbortController | null>(null);
  const discoverAbortRef = useRef<AbortController | null>(null);
  const discoverSeqRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const ready = isAiReady(settings);
  const connectHelp = settings && needsLocalModel(settings)
    ? '请在设置中启用本机 Ollama。已保存的书本仍可离线阅读。'
    : settings?.apiKey.needsActivation
      ? '已保存的模型服务尚未启用，请在设置中核对后点「保存并启用」。'
      : settings?.chatgpt.available
        ? '请先在设置中登录 ChatGPT，或配置 API Key / 本机 Ollama。'
        : '请先在设置中配置 API Key 或本机 Ollama。';
  const hasFreshDiscovery = Boolean(discoveryResult && discoveredForTitle && discoveredForTitle === title.trim());

  function resetDiscoveryState() {
    discoverAbortRef.current?.abort();
    discoverAbortRef.current = null;
    discoverSeqRef.current += 1;
    setDiscovering(false);
    setDiscoveredForTitle('');
    setDiscoveryResult(null);
    setConfirmedAnchors([]);
    setSelectedCandidateIds(new Set());
    setDiscoveryError(null);
  }

  function handleTitleChange(nextTitle: string) {
    setTitle(nextTitle);
    if (discoveredForTitle && nextTitle.trim() !== discoveredForTitle) {
      resetDiscoveryState();
    }
  }

  async function runDiscovery(targetTitle: string, prefRef?: string): Promise<DiscoverSourcesResponse | null> {
    const clean = targetTitle.trim();
    if (!clean) return null;
    discoverAbortRef.current?.abort();
    const controller = new AbortController();
    discoverAbortRef.current = controller;
    const seq = ++discoverSeqRef.current;

    setDiscovering(true);
    setDiscoveryError(null);
    try {
      const res = await api.discoverSources(
        {
          title: clean,
          preferredReference: prefRef?.trim() || undefined,
        },
        controller.signal,
      );
      if (discoverSeqRef.current !== seq) return null;
      setDiscoveredForTitle(clean);
      setDiscoveryResult(res);
      setConfirmedAnchors(res.referenceAnchors);
      const preselected = new Set<string>(
        res.candidates.filter((c) => c.recommended).slice(0, 3).map((c) => c.id),
      );
      setSelectedCandidateIds(preselected);
      return res;
    } catch (err) {
      if (controller.signal.aborted || discoverSeqRef.current !== seq) return null;
      setDiscoveryError(err instanceof Error ? err.message : '匹配公开资料失败，可以直接生成目录。');
      return null;
    } finally {
      if (discoverSeqRef.current === seq) {
        discoverAbortRef.current = null;
        setDiscovering(false);
      }
    }
  }

  function toggleCandidate(id: string) {
    setSelectedCandidateIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function handleRemoveAnchor(idx: number) {
    setConfirmedAnchors((prev) => prev.filter((_, i) => i !== idx));
  }

  function handleSelectLearningMode(nextMode: LearningMode) {
    if (generating || parsingFile) return;
    if(companion){
      setCompanion(false);
      if(window.location.hash==='#/companion')window.history.replaceState(null,'','#/');
    }
    if (nextMode === learningMode) return;
    setLearningMode(nextMode);
    if (nextMode === 'review') {
      setAutoDiscover(false);
      resetDiscoveryState();
      setDiagQuestions([]);
      setDiagAnswers({});
    } else if (learningMode === 'review') {
      setAutoDiscover(false);
      resetDiscoveryState();
    }
  }

  function applyFocusPreset(preset: string) {
    setFocusDirective((prev) => {
      const trimmed = prev.trim();
      if (!trimmed) return preset;
      if (trimmed.includes(preset)) return trimmed;
      return `${trimmed}；${preset}`.slice(0, 600);
    });
  }

  function handleAttachFile(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (!files.length || parsingFile || generating) return;
    setFileFilter('');
    void uploads.upload(files);
  }

  async function handleRunQuickDiagnostic() {
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setError('请先输入想学的主题，再做摸底。');
      return;
    }
    if (!ready) {
      setError('当前尚未连接可用的 AI 模型，请先配置连接。');
      return;
    }
    setDiagLoading(true);
    setError(null);
    // Run authoritative source discovery in parallel while the user answers the 30s diagnostic
    if (autoDiscover && discoveredForTitle !== cleanTitle && !discovering) {
      void runDiscovery(cleanTitle, preferredReference.trim() || undefined);
    }
    try {
      const res = await api.generateDiagnosticQuestions({
        title: cleanTitle,
        background: background.trim() || undefined,
        goal: goal.trim() || undefined,
      });
      setDiagQuestions(res.questions);
      setDiagAnswers({});
    } catch (err) {
      setError(err instanceof Error ? err.message : '生成摸底题失败，请重试。');
    } finally {
      setDiagLoading(false);
    }
  }

  async function executeGenerateOutline(opts?: { skipDiscovery?: boolean }) {
    if (parsingFile || generating) return;
    const cleanTitle = title.trim();
    if (!cleanTitle) return;
    if (!ready) {
      setError(connectHelp);
      return;
    }

    discoverAbortRef.current?.abort();
    discoverAbortRef.current = null;
    setDiscovering(false);

    const controller = new AbortController();
    abortRef.current = controller;
    setGenerating(true);
    setError(null);
    try {
      const answeredDiag = diagQuestions
        .filter((q) => diagAnswers[q.id] !== undefined)
        .map((q) => {
          const idx = diagAnswers[q.id]!;
          return { questionId: q.id, selectedIndex: idx, selectedText: q.options[idx] ?? '', topicTag: q.topicTag };
        });
      const diagSummary =
        answeredDiag.length > 0
          ? answeredDiag.map((a) => `${a.topicTag}：${a.selectedText}`).join('；')
          : undefined;

      const autoDrafts: DraftSource[] =
        !opts?.skipDiscovery && hasFreshDiscovery && discoveryResult
          ? discoveryResult.candidates
              .filter((c) => selectedCandidateIds.has(c.id))
              .slice(0, 5)
              .map((c) => ({
                title: c.title,
                kind: 'url' as const,
                provenance: c.provenance,
                origin: c.url,
                content: c.content,
                meta: {
                  authorityLabel: c.authorityLabel,
                  ...(c.pageCount ? { pageCount: c.pageCount } : {}),
                },
              }))
          : [];
      const selectionConfirmed = !opts?.skipDiscovery && hasFreshDiscovery;
      const anchorsToSend = selectionConfirmed ? confirmedAnchors : undefined;

      const res = await api.generateOutline(
        {
          title: cleanTitle,
          background: background.trim() || undefined,
          goal: goal.trim() || undefined,
          focusDirective: focusDirective.trim() || undefined,
          learningMode,
          ...(diagSummary ? { diagnosticSummary: diagSummary } : {}),
          ...(answeredDiag.length > 0
            ? {
                diagnostic: {
                  questions: diagQuestions,
                  answers: answeredDiag.map(({ questionId, selectedIndex, selectedText }) => ({
                    questionId,
                    selectedIndex,
                    selectedText,
                  })),
                  summary: diagSummary!,
                  completedAt: new Date().toISOString(),
                },
              }
            : {}),
          ...(anchorsToSend ? { referenceAnchors: anchorsToSend } : {}),
          ...(preferredReference.trim() && (!selectionConfirmed || confirmedAnchors.length) ? { preferredReference: preferredReference.trim() } : {}),
          ...(autoDrafts.length ? { sources: autoDrafts } : {}),
          sourceDraft: uploads.sourceDraft,
        },
        controller.signal,
      );
      setTitle('');
      setBackground('');
      setGoal('');
      setFocusDirective('');
      setPreferredReference('');
      uploads.clear();
      setDiagQuestions([]);
      setDiagAnswers({});
      resetDiscoveryState();
      onBookCreated(res.book);
    } catch (err) {
      if (controller.signal.aborted) {
        setError('已取消目录生成。');
      } else {
        await uploads.handleDraftChange(err);
        setError(err instanceof Error ? err.message : '生成目录失败，请重试。');
      }
    } finally {
      abortRef.current = null;
      setGenerating(false);
    }
  }

  async function handleGenerateOutline(e: React.FormEvent) {
    e.preventDefault();
    if (parsingFile || generating) return;
    const cleanTitle = title.trim();
    if (!cleanTitle) return;
    setError(null);

    if (manualMode) {
      const lines = manualChaptersText
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      if (lines.length === 0) {
        setError('请至少输入一行章节标题，每行一章。');
        return;
      }
      setGenerating(true);
      try {
        const res = await api.createManualBook({
          title: cleanTitle,
          background: background.trim() || undefined,
          goal: goal.trim() || undefined,
          focusDirective: focusDirective.trim() || undefined,
          overview: goal.trim() || `围绕「${cleanTitle}」自主规划的知识书本。`,
          learningMode,
          sourceDraft: uploads.sourceDraft,
          chapters: lines.map((line) => ({ title: line, summary: '点击进入本章生成详细讲解。' })),
        });
        setTitle('');
        setBackground('');
        setGoal('');
        setFocusDirective('');
        uploads.clear();
        setManualChaptersText('');
        resetDiscoveryState();
        onBookCreated(res.book);
      } catch (err) {
        await uploads.handleDraftChange(err);
        setError(err instanceof Error ? err.message : '建书失败。');
      } finally {
        setGenerating(false);
      }
      return;
    }

    if (!ready) {
      setError(connectHelp);
      return;
    }

    // Public matching runs only after an explicit choice on this book.
    if (autoDiscover && !hasFreshDiscovery) {
      await runDiscovery(cleanTitle, preferredReference.trim() || undefined);
      return;
    }

    await executeGenerateOutline({ skipDiscovery: false });
  }

  async function handleDeleteBook(bookId: string) {
    try {
      await api.deleteBook(bookId);
      setConfirmDeleteId(null);
      onBookDeleted(bookId);
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除书本失败。');
    }
  }

  const modeTitle =
    learningMode === 'review'
      ? '这次考试要复习什么？'
      : learningMode === 'fast'
        ? '建一本主题速查手册'
        : '想系统学点什么？';
  const modeSub =
    learningMode === 'review'
      ? '从零基础学做题，先读懂题目和原理，再看卷面怎么写。不加入长期复习。'
      : learningMode === 'fast'
        ? '直给核心结论、对比表与可运行示例，省去铺垫，方便随时查阅。'
        : '按章节推进主线，在接缝随时开分支、划词挂旁支追问，不把对话聊跑偏。';
  const topicPlaceholder =
    learningMode === 'review'
      ? '例如：统计学期末，按考纲复习，用样卷示范解法…'
      : '例如：信息论入门、Transformer 架构原理、现代宏观经济学…';

  const directivePresets = [
    { label: '仅限上传材料', value: '仅限上传材料范围' },
    { label: '推导与原例题', value: '保留公式推导与原例题检测' },
    { label: '论文横向对比', value: '多篇论文方法与结论横向对比' },
  ];

  const renderSourceChips = () =>
    draftSources.length > 0 ? (
      <div className="draft-sources-chips">
        {draftSources.length > 8 && (
          <input type="search" className="text-input source-filter" aria-label="筛选待导入资料"
            value={fileFilter} placeholder="按标题或编号筛选" onChange={e => setFileFilter(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') e.preventDefault(); }} />
        )}
        {draftSources.map((src, idx) => {
          if (draftSources.length > 8 && !sourceMatches(src, idx, fileFilter)) return null;
          const isPptx = src.meta?.docFormat === 'pptx';
          const count = isPptx ? (src.meta?.slideCount ?? src.meta?.pageCount) : src.meta?.pageCount;
          return (
            <span key={src.id} className="draft-source-chip" title={src.origin || src.title}>
              <FileText size={12} />
              <span className="draft-source-label">{(learningMode === 'review' || draftSources.length > 8) && `S${idx + 1} · `}{src.title}</span>
              {count && (
                <span className="draft-source-chip__meta">
                  {isPptx ? `${count}张` : `${count}页`}
                </span>
              )}
              {src.meta?.hasExercises && (
                <span className="draft-source-chip__badge">含例题</span>
              )}
              <button
                type="button"
                aria-label={`移除 ${src.title}`}
                disabled={generating || parsingFile}
                onClick={() => void uploads.remove(src.id)}
              >
                <X size={11} />
              </button>
            </span>
          );
        })}
      </div>
    ) : null;

  const renderDirectiveBlock = () => (
    <div className="directive-block">
      <div className="directive-block__head">
        <label className="field-label" htmlFor="book-focus-directive">
          <SlidersHorizontal size={12} className="directive-block__icon" />
          限定范围与要求
        </label>
        <div className="directive-preset-row">
          {directivePresets.map((preset) => (
            <button
              key={preset.label}
              type="button"
              className="directive-preset-chip"
              disabled={generating || parsingFile}
              onClick={() => applyFocusPreset(preset.value)}
            >
              + {preset.label}
            </button>
          ))}
        </div>
      </div>
      <input
        id="book-focus-directive"
        className="text-input"
        type="text"
        maxLength={600}
        value={focusDirective}
        onChange={(e) => setFocusDirective(e.target.value)}
        placeholder="选填：指定侧重点、排除内容或考纲要求（例：只讲核心推导，不扩写历史背景）"
        disabled={generating || parsingFile}
      />
    </div>
  );

  const renderUploadBlock = (compactHint: string, buttonText: string) => (
    <div className="shelf-upload-block">
      <div className="shelf-upload-bar">
        <button
          type="button"
          className="secondary-btn shelf-upload-btn"
          disabled={generating || parsingFile}
          onClick={() => fileInputRef.current?.click()}
        >
          {parsingFile ? <Loader2 size={13} className="spin" /> : <Upload size={13} />}
          {uploads.progress || buttonText}
        </button>
        {uploads.progress && <button type="button" className="link-btn" onClick={uploads.stop}>停止导入</button>}
        <span className="sources-hint" role="status">
          {draftSources.length ? `已导入 ${draftSources.length} / ${MAX_SOURCES_PER_BOOK} 份` : compactHint}
        </span>
        {draftSources.length > 1 && !parsingFile && (
          <button type="button" className="link-btn" disabled={generating} onClick={() => {
            if (window.confirm(`取消选择这 ${draftSources.length} 份资料？本机原文件会保留。`)) {
              uploads.clear();
              setFileFilter('');
              setError(null);
            }
          }}>清空选择</button>
        )}
        {uploads.pending && !parsingFile && (
          <button type="button" className="link-btn" disabled={generating || parsingFile} onClick={uploads.resume}>
            继续使用上次上传的 {uploads.pending} 份资料
          </button>
        )}
      </div>
      {renderSourceChips()}
    </div>
  );

  return (
    <div className="bookshelf-scroll">
      <div className="bookshelf-container">
        {/* Today's Warm-up Review Strip (FSRS capped, zero avalanche) */}
        {reviewInfo && reviewInfo.totalCards > 0 && (
          <section className="bookshelf-warmup" aria-label="今日复习">
            <div className="bookshelf-warmup__left">
              <Flame size={16} className="bookshelf-warmup__icon" />
              <div>
                <strong>
                  {reviewInfo.dueToday > 0
                    ? `今日复习：${reviewInfo.dueToday} 题待巩固`
                    : `今日复习已完成（共 ${reviewInfo.completedToday} 题）`}
                </strong>
                <span>
                  {reviewInfo.deferredCount > 0
                    ? `其余 ${reviewInfo.deferredCount} 张已自动顺延，每天只复习少量题目`
                    : `复习库共有 ${reviewInfo.totalCards} 张卡片`}
                </span>
              </div>
            </div>
            <div className="bookshelf-warmup__actions">
              <a
                className="secondary-btn"
                style={{ textDecoration: 'none', padding: '5px 10px', fontSize: 12.5 }}
                href={api.exportAnkiTsvUrl()}
                download
                title="导出为 Anki TSV 卡片"
              >
                <Download size={12} /> 导出 Anki
              </a>
              <button
                type="button"
                className={reviewInfo.dueToday > 0 ? 'primary-btn' : 'secondary-btn'}
                style={{ padding: '6px 13px', fontSize: 12.5 }}
                onClick={onOpenReview}
              >
                {reviewInfo.dueToday > 0 ? '开始今日复习' : '查看复习卡组'}
              </button>
            </div>
          </section>
        )}

        {/* Create New Book Panel */}
        <section className="create-panel" aria-label={companion?'边做边学':'新建学习书本'}>
          <div className="create-panel__head">
            <div className="create-panel__heading">
              <h1>{companion?'边做边学':modeTitle}</h1>
              <p className="create-panel__sub">{companion?'从项目对话里找出值得弄懂的一步，帮你判断方案、定位问题或验收结果。':modeSub}</p>
            </div>
            <div className="mode-pill-group mode-pill-group--shelf" role="group" aria-label="默认学习档位">
              <button
                type="button"
                className={!companion && learningMode === 'deep' ? 'is-active' : ''}
                onClick={() => handleSelectLearningMode('deep')}
                title="深学：按章节分步讲透，支持随堂小测与长期复习"
              >
                深学
              </button>
              <button
                type="button"
                className={!companion && learningMode === 'review' ? 'is-active' : ''}
                onClick={() => handleSelectLearningMode('review')}
                title="复习：紧扣上传的考纲、讲义与样卷备考，不加入长期复习"
              >
                复习
              </button>
              <button
                type="button"
                className={!companion && learningMode === 'fast' ? 'is-active' : ''}
                onClick={() => handleSelectLearningMode('fast')}
                title="速查：直给核心结论、对比表与代码示例，适合快速查阅"
              >
                速查
              </button>
              {companionReady && <button type="button" className={companion?'is-active':''} aria-pressed={companion}
                disabled={generating || parsingFile || discovering || diagLoading}
                onClick={()=>{ setCompanion(true);window.history.replaceState(null,'','#/companion'); }}
                title="从与 AI 的真实对话中学习怎样做判断">
                伴学
              </button>}
            </div>
          </div>

          {companion ? <Companion connected={ready} settingsOpen={settingsOpen} onSettings={onOpenSettings}/> : <>
          <form onSubmit={(e) => void handleGenerateOutline(e)}>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".pdf,.pptx,.ppt,.md,.markdown,.txt,.gd,.py,.ts,.tsx,.js,.jsx,.json,.html,.css,.sql,.c,.cpp,.rs,.go,.java"
              style={{ display: 'none' }}
              onChange={(e) => void handleAttachFile(e)}
            />

            <div className="create-main-row">
              <input
                className="text-input"
                type="text"
                value={title}
                onChange={(e) => handleTitleChange(e.target.value)}
                placeholder={topicPlaceholder}
                disabled={generating || parsingFile}
                required
              />
              {generating ? (
                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => abortRef.current?.abort()}
                >
                  <Loader2 size={15} className="spin" /> 取消生成
                </button>
              ) : discovering ? (
                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => void executeGenerateOutline({ skipDiscovery: true })}
                >
                  <Loader2 size={15} className="spin" /> 跳过找资料，直接生成
                </button>
              ) : (
                <button type="submit" disabled={parsingFile} className="primary-btn create-submit-btn">
                  {manualMode ? <Plus size={16} /> : <Sparkles size={15} />}
                  {manualMode ? '创建书本' : hasFreshDiscovery ? '确认并生成目录' : '生成书本目录'}
                </button>
              )}
            </div>

            {!manualMode && learningMode !== 'review' && (
              <div className="create-panel__foot">
                <div className="create-panel__foot-left">
                  <button
                    type="button"
                    className={`link-btn${showExtra ? ' is-open' : ''}`}
                    onClick={() => setShowExtra((v) => !v)}
                  >
                    {showExtra ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                    补充背景、要求或资料
                    {draftSources.length > 0 ? `（${draftSources.length}）` : ''}
                  </button>
                  <button
                    type="button"
                    className="link-btn"
                    disabled={diagLoading || generating}
                    onClick={() => void handleRunQuickDiagnostic()}
                  >
                    {diagLoading ? <Loader2 size={13} className="spin" /> : <Compass size={13} />}
                    {diagQuestions.length > 0 ? '重出摸底题' : '先做 3 题摸底'}
                  </button>
                  <label
                    className="discover-opt-toggle"
                    title="默认关闭。勾选后会在建书前联网查找公开教材、文档和论文，确认后再挂载进本书。"
                  >
                    <input
                      type="checkbox"
                      checked={autoDiscover}
                      disabled={generating || parsingFile}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setAutoDiscover(checked);
                        if (!checked) resetDiscoveryState();
                      }}
                    />
                    <span>自动匹配公开资料</span>
                  </label>
                </div>
                <button
                  type="button"
                  className="link-btn create-manual-switch"
                  onClick={() => setManualMode(true)}
                >
                  手动输目录
                </button>
              </div>
            )}

            {!manualMode && autoDiscover && (
              <p className="shelf-discover-empty-note">
                开启后，会将书名发往当前模型、维基百科、OpenAlex、arXiv（及已启用的补充搜索）查找公开资料，不会上传你的本地文件。
              </p>
            )}

            {!manualMode && learningMode === 'review' && (
              <>
                <div className="review-setup-strip">
                  {renderUploadBlock(
                    `支持 PDF、PPTX、Markdown 等，每本最多 ${MAX_SOURCES_PER_BOOK} 份`,
                    '上传考纲 / 样卷 / 讲义 / 论文',
                  )}
                  {renderDirectiveBlock()}
                </div>
                <div className="create-panel__foot create-panel__foot--quiet">
                  <label
                    className="discover-opt-toggle"
                    title="复习模式默认只用你上传的材料。勾选后会用书名向当前模型与公开库联网查找资料。"
                  >
                    <input
                      type="checkbox"
                      checked={autoDiscover}
                      disabled={generating || parsingFile}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setAutoDiscover(checked);
                        if (!checked) resetDiscoveryState();
                      }}
                    />
                    <span>同时联网补充公开资料</span>
                  </label>
                  <button
                    type="button"
                    className="link-btn create-manual-switch"
                    onClick={() => setManualMode(true)}
                  >
                    手动输目录
                  </button>
                </div>
              </>
            )}

            {diagQuestions.length > 0 && !manualMode && (
              <div className="shelf-diagnostic-box">
                <div className="shelf-diagnostic-box__head">
                  <span>
                    <Compass size={13} /> 快速摸底（勾选后生成目录将跳过你已掌握的基础）
                  </span>
                  <button
                    type="button"
                    className="link-btn"
                    style={{ fontSize: 12 }}
                    onClick={() => {
                      setDiagQuestions([]);
                      setDiagAnswers({});
                    }}
                  >
                    跳过
                  </button>
                </div>
                <div className="diagnostic-modal__questions">
                  {diagQuestions.map((q, idx) => (
                    <div key={q.id} className="diagnostic-q">
                      <div className="diagnostic-q__head">
                        <span className="diagnostic-q__tag">{q.topicTag}</span>
                        <span className="diagnostic-q__num">
                          {idx + 1} / {diagQuestions.length}
                        </span>
                      </div>
                      <div className="diagnostic-q__title">{q.question}</div>
                      <div className="diagnostic-q__opts">
                        {q.options.map((opt, optIdx) => (
                          <button
                            key={optIdx}
                            type="button"
                            className={`diagnostic-opt${diagAnswers[q.id] === optIdx ? ' is-active' : ''}`}
                            onClick={() => setDiagAnswers((prev) => ({ ...prev, [q.id]: optIdx }))}
                          >
                            {opt}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {!manualMode && discovering && (
              <div className="shelf-discover-status" role="status" aria-live="polite">
                <div className="shelf-discover-status__left">
                  <Loader2 size={14} className="spin" />
                  <span>正在查找参考教材，并核实可公开访问的文档与讲义…</span>
                </div>
                <button
                  type="button"
                  className="link-btn"
                  style={{ fontSize: 12 }}
                  onClick={() => void executeGenerateOutline({ skipDiscovery: true })}
                >
                  跳过等待，直接生成
                </button>
              </div>
            )}

            {!manualMode && discoveryError && !discovering && (
              <div className="shelf-discover-status is-warn">
                <div className="shelf-discover-status__left">
                  <span>{discoveryError}</span>
                </div>
                <button
                  type="button"
                  className="primary-btn"
                  style={{ padding: '5px 12px', fontSize: 12 }}
                  onClick={() => void executeGenerateOutline({ skipDiscovery: true })}
                >
                  直接生成目录
                </button>
              </div>
            )}

            {!manualMode && hasFreshDiscovery && discoveryResult && !discovering && (
              <div className="shelf-discover-card" aria-label="参照体系与公开资料确认">
                <div className="shelf-discover-card__head">
                  <span className="shelf-discover-card__title">
                    <BookMarked size={14} /> 确认参考资料
                  </span>
                  <button
                    type="button"
                    className="link-btn"
                    style={{ fontSize: 12 }}
                    onClick={resetDiscoveryState}
                  >
                    收起
                  </button>
                </div>

                <div className="shelf-discover-section">
                  <div className="shelf-discover-section__label">
                    <span>目录参考教材</span>
                    <span className="shelf-discover-section__hint">仅用于对齐章节顺序与术语，未上传原件不会虚构页码</span>
                  </div>
                  {confirmedAnchors.length > 0 ? (
                    <>
                      <div className="discover-anchors-list">
                        {confirmedAnchors.map((anchor, idx) => (
                          <span key={`${anchor.name}-${idx}`} className="discover-anchor-chip" title={anchor.role}>
                            <span className="discover-anchor-chip__kind">{anchorKindLabel(anchor.kind)}</span>
                            <strong>{anchor.name}</strong>
                            <span className="discover-anchor-chip__role">· {anchor.role}</span>
                            <button
                              type="button"
                              aria-label={`移除参照 ${anchor.name}`}
                              onClick={() => handleRemoveAnchor(idx)}
                            >
                              <X size={11} />
                            </button>
                          </span>
                        ))}
                      </div>
                      {discoveryResult.referenceNote && (
                        <p className="shelf-discover-empty-note">{discoveryResult.referenceNote}</p>
                      )}
                    </>
                  ) : (
                    <p className="shelf-discover-empty-note">
                      {discoveryResult.referenceNote || '该主题暂无公认经典教材，将按清晰递进逻辑为你编排目录。'}
                    </p>
                  )}

                  <div className="discover-pref-row">
                    <input
                      className="text-input"
                      type="text"
                      value={preferredReference}
                      onChange={(e) => setPreferredReference(e.target.value)}
                      placeholder="指定想参照的教材、课程或文档（如：MIT 18.06 讲义、Godot 4.3 官方文档）"
                      disabled={generating || discovering}
                    />
                    <button
                      type="button"
                      className="secondary-btn"
                      style={{ padding: '6px 12px', fontSize: 12.5, whiteSpace: 'nowrap' }}
                      disabled={generating || discovering || !title.trim()}
                      onClick={() => void runDiscovery(title, preferredReference)}
                    >
                      <RefreshCw size={12} /> 按此重匹配
                    </button>
                  </div>
                </div>

                <div className="shelf-discover-section">
                  <div className="shelf-discover-section__label">
                    <span>
                      已核实可公开获取的资料
                      {discoveryResult.candidates.length > 0
                        ? `（已选 ${selectedCandidateIds.size} / ${discoveryResult.candidates.length}）`
                        : ''}
                    </span>
                    {discoveryResult.candidates.length > 0 && selectedCandidateIds.size > 0 && (
                      <button
                        type="button"
                        className="link-btn"
                        style={{ fontSize: 12 }}
                        onClick={() => setSelectedCandidateIds(new Set())}
                      >
                        全部跳过资料
                      </button>
                    )}
                  </div>

                  {discoveryResult.candidates.length > 0 ? (
                    <div className="discover-candidates">
                      {discoveryResult.candidates.map((cand) => {
                        const checked = selectedCandidateIds.has(cand.id);
                        return (
                          <div
                            key={cand.id}
                            className={`discover-cand-row${checked ? ' is-checked' : ''}`}
                          >
                            <button
                              type="button"
                              className="discover-cand-row__main"
                              onClick={() => toggleCandidate(cand.id)}
                            >
                              <span className="discover-cand-row__check">
                                {checked ? <CheckSquare size={14} /> : <Square size={14} />}
                              </span>
                              <div className="discover-cand-row__body">
                                <div className="discover-cand-row__top">
                                  <span
                                    className={`discover-cand-badge${cand.provenance === 'auto-primary' ? ' is-primary' : ' is-secondary'}`}
                                  >
                                    {cand.authorityLabel}
                                  </span>
                                  <span className="discover-cand-row__title">{cand.title}</span>
                                  <span className="discover-cand-row__meta">
                                    {cand.pageCount ? `${cand.pageCount} 页` : formatShortChars(cand.charCount)} · {cand.domain}
                                  </span>
                                </div>
                                {cand.excerpt && (
                                  <div className="discover-cand-row__excerpt">{cand.excerpt}</div>
                                )}
                              </div>
                            </button>
                            <a
                              className="icon-btn discover-cand-row__link"
                              href={cand.url}
                              target="_blank"
                              rel="noreferrer"
                              title={`在新标签页查看来源：${cand.url}`}
                              aria-label={`查看 ${cand.title} 原网页`}
                            >
                              <ExternalLink size={12} />
                            </a>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="shelf-discover-empty-note">
                      <Globe size={12} style={{ verticalAlign: '-2px', marginRight: 5 }} />
                      {discoveryResult.notice || '暂未抓到可公开访问的网页，将按上方参照体系为你编排目录；进书后随时可以上传 PDF 或粘贴链接。'}
                    </p>
                  )}
                </div>

                {discoveryResult.candidates.length > 0 && discoveryResult.notice && (
                  <p className="shelf-discover-empty-note">{discoveryResult.notice}</p>
                )}
                <div className="shelf-discover-card__foot">
                  <span className="sources-hint">
                    {draftSources.length > 0
                      ? `已同时保留你上传的 ${draftSources.length} 份资料（优先采用）`
                      : '勾选的资料会挂载进本书，正文引文可点击核对原文'}
                  </span>
                  <div className="shelf-discover-card__actions">
                    <button
                      type="button"
                      className="secondary-btn"
                      style={{ padding: '7px 12px', fontSize: 12.5 }}
                      disabled={generating || parsingFile}
                      onClick={() => void executeGenerateOutline({ skipDiscovery: true })}
                    >
                      跳过公开资料建书
                    </button>
                    <button
                      type="button"
                      className="primary-btn"
                      style={{ padding: '7px 15px', fontSize: 13 }}
                      disabled={generating || parsingFile}
                      onClick={() => void executeGenerateOutline({ skipDiscovery: false })}
                    >
                      <Sparkles size={13} /> 确认并生成目录
                    </button>
                  </div>
                </div>
              </div>
            )}

            {showExtra && learningMode !== 'review' && !manualMode && (
              <div className="create-extra-grid">
                {renderDirectiveBlock()}
                <div>
                  <label className="field-label" htmlFor="book-bg">我目前的基础</label>
                  <input
                    id="book-bg"
                    className="text-input"
                    type="text"
                    value={background}
                    onChange={(e) => setBackground(e.target.value)}
                    placeholder="例如：会写 Python，对线性代数有基本印象"
                    disabled={generating || parsingFile}
                  />
                </div>
                <div>
                  <label className="field-label" htmlFor="book-goal">想重点搞懂的方向</label>
                  <input
                    id="book-goal"
                    className="text-input"
                    type="text"
                    value={goal}
                    onChange={(e) => setGoal(e.target.value)}
                    placeholder="例如：重直觉和推导，少讲纯工程调包"
                    disabled={generating || parsingFile}
                  />
                </div>
                <div className="shelf-source-attach">
                  {renderUploadBlock(
                    '支持 .pdf / .pptx / .md / 源码，进书后也可继续补充',
                    '上传参考资料（可多选）',
                  )}
                </div>
              </div>
            )}

            {manualMode && (
              <div className="manual-toc-block">
                <div className="manual-toc-block__head">
                  <label className="field-label" htmlFor="manual-chapters" style={{ marginBottom: 0 }}>
                    手动输入章节目录（每行一章）
                  </label>
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() => setManualMode(false)}
                  >
                    切回 AI 生成目录
                  </button>
                </div>
                <textarea
                  id="manual-chapters"
                  className="text-area"
                  rows={4}
                  value={manualChaptersText}
                  onChange={(e) => setManualChaptersText(e.target.value)}
                  placeholder={'不确定性与意外程度\n香农熵与信息量\n无损压缩的极限\n相对熵与交叉熵'}
                />
                {renderUploadBlock(
                  '支持 .pdf / .pptx / .md，进书后也可随时再补资料',
                  '上传参考资料（选填）',
                )}
              </div>
            )}
          </form>

          {!ready && !manualMode && (
            <div className="inline-banner">
              <span>{example && !settings?.apiKey.needsActivation ? '示例书可直接离线阅读；需要生成新内容时再配置模型连接。' : connectHelp}</span>
              <button type="button" className="secondary-btn" onClick={onOpenSettings}>
                <Settings size={14} /> 配置连接
              </button>
            </div>
          )}

          {error && (
            <div className="inline-banner is-error">
              <span>{error}</span>
              {error === CHATGPT_LIMIT_MESSAGE && settings?.chatgpt.usageUrl && (
                <a className="secondary-btn" href={settings.chatgpt.usageUrl} target="_blank" rel="noopener noreferrer">
                  <ExternalLink size={14} /> 管理套餐额度
                </a>
              )}
              {!ready && (
                <button type="button" className="secondary-btn" onClick={onOpenSettings}>
                  打开连接设置
                </button>
              )}
            </div>
          )}
          </>}
        </section>

        {/* Bookshelf Grid */}
        <section aria-label="我的书架">
          <div className="shelf-header" style={{ flexWrap: 'wrap', gap: 8 }}>
            <h2>我的书架</h2>
            <span className="shelf-count" style={{ marginRight: 'auto' }}>共 {books.length} 本</span>
            {!loading && !example && (
              <button type="button" className="secondary-btn" onClick={() => void openExample()} disabled={openingExample}>
                <BookOpen size={14} /> {openingExample ? '正在打开…' : '打开示例书'}
              </button>
            )}
            <RestoreBookButton onRestored={onBookCreated} />
          </div>

          {exampleError && <div className="inline-banner is-error" role="alert">{exampleError}</div>}
          {loading ? (
            <div className="empty-shelf">正在读取本机书架…</div>
          ) : books.length === 0 ? (
            <div className="empty-shelf">
              <BookOpen size={24} style={{ color: 'var(--text-muted)' }} />
              <div style={{ marginTop: 8, fontWeight: 600 }}>书架还是空的</div>
              <p>在上方输入主题，生成目录后就会保存在本机；也可以先打开示例书体验主线分支、旁支追问与原页溯源。</p>
            </div>
          ) : (
            <div className="books-grid">
              {books.map((book) => (
                <div
                  key={book.id}
                  className="book-card"
                  role="button"
                  tabIndex={0}
                  onClick={() => onOpenBook(book.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onOpenBook(book.id);
                    }
                  }}
                >
                  <div className="book-card__head">
                    <div className="book-card__title-wrap">
                      <h3 className="book-card__title">{book.isExample ? book.title.replace(/（示例）$/, '') : book.title}</h3>
                      {(book.isExample || book.learningMode === 'review') && (
                        <span className="book-card__mode-tag">{book.isExample ? '离线示例' : '复习'}</span>
                      )}
                    </div>
                    {confirmDeleteId === book.id ? (
                      <div style={{ display: 'flex', gap: 4 }} onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          className="danger-btn"
                          style={{ padding: '3px 8px', fontSize: 12 }}
                          onClick={() => void handleDeleteBook(book.id)}
                        >
                          确认删
                        </button>
                        <button
                          type="button"
                          className="secondary-btn"
                          style={{ padding: '3px 8px', fontSize: 12 }}
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          取消
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="icon-btn"
                        title="删除这本书"
                        aria-label={`删除 ${book.title}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setConfirmDeleteId(book.id);
                        }}
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                  <p className="book-card__overview">{book.overview || '点击进入查看章节目录与知识树。'}</p>
                  <div className="book-card__foot">
                    <span className="book-card__stats">
                      <span>已生成 {book.generatedChapterCount} / {book.chapterCount} 章</span>
                      <span>{book.totalNodes} 节点</span>
                      {(book.sourceCount ?? 0) > 0 && <span>{book.sourceCount} 份资料</span>}
                      {(book.masteredNodeCount ?? book.masteredLeafCount ?? 0) > 0 && (
                        <span>已吃透 {book.masteredNodeCount ?? book.masteredLeafCount} 处</span>
                      )}
                    </span>
                    <time dateTime={book.updatedAt}>{formatUpdatedAt(book.updatedAt)}</time>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

import { useEffect, useRef, useState } from 'react';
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
import { api, type ReviewCounts } from '../lib/api';
import { defaultExplanationLanguage, studyText, t, uiLanguage, useLanguage, type StudyLanguages } from '../lib/language';
import { StudyLanguageFields } from './LanguageControls';
import { CHATGPT_LIMIT_MESSAGE, CHATGPT_LIMIT_EN, isPlanLimit, hasModelConfig, needsLocalModel } from '../../../server/src/shared/model-connection';
import { MAX_SOURCES_PER_BOOK, sourceMatches, useSourceDraft } from '../lib/sourceFiles';
import { RestoreBookButton } from './RestoreBookButton';
import { SourcePageStatus } from './SourcePageStatus';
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
  if (uiLanguage() === 'en') {
    if (n >= 1000) return `${(n / 1000).toFixed(1)}k chars`;
    return n === 1 ? '1 char' : `${n} chars`;
  }
  if (n >= 10000) return `${(n / 10000).toFixed(1)} 万字`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k 字`;
  return `${n} 字`;
}

function anchorKindLabel(kind: BookReferenceAnchor['kind']): string {
  if (kind === 'course') return t('公开课', 'Open course');
  if (kind === 'docs') return t('官方文档', 'Official docs');
  if (kind === 'paper') return t('论文', 'Paper');
  if (kind === 'standard') return t('标准', 'Standard');
  return t('教材', 'Textbook');
}

interface BookshelfViewProps {
  settingsOpen?: boolean;
  companionReady?: boolean;
  books: BookSummary[];
  loading: boolean;
  settings: PublicSettingsResponse | null;
  reviewInfo?: ReviewCounts | null;
  onOpenBook: (bookId: string) => void;
  beginBookCreation: () => (book: Book) => void;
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
    if (uiLanguage() === 'en') {
      return d.toLocaleString('en', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    }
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
  beginBookCreation,
  onBookDeleted,
  onOpenSettings,
  onOpenReview,
}: BookshelfViewProps) {
  useLanguage();
  const [languages, setLanguages] = useState<StudyLanguages>({});
  const [title, setTitle] = useState('');
  const [background, setBackground] = useState('');
  const [goal, setGoal] = useState('');
  const [focusDirective, setFocusDirective] = useState('');
  const [wantsCompanion, setCompanion] = useState(()=>window.location.hash==='#/companion');
  const companion = wantsCompanion && companionReady;
  const [learningMode, setLearningMode] = useState<LearningMode>('deep');
  const study: StudyLanguages = {
    explanationLanguage: languages.explanationLanguage ?? defaultExplanationLanguage(),
    ...(learningMode === 'review' && languages.examAnswerLanguage?.trim()
      ? { examAnswerLanguage: languages.examAnswerLanguage.trim() } : {}),
  };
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
  const [issue, setError] = useState<string | { text: () => string } | null>(null);
  const error = typeof issue === 'string' ? issue : issue?.text();
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [openingExample, setOpeningExample] = useState(false);
  const [exampleError, setExampleError] = useState<string | null>(null);
  const example = books.find(book => book.isExample && (book.exampleLanguage ?? 'zh-CN') === uiLanguage());
  const uploads = useSourceDraft(setError);

  async function openExample() {
    if (openingExample) return;
    const onBookCreated = beginBookCreation();
    setOpeningExample(true);
    setExampleError(null);
    try {
      onBookCreated((await api.openExample()).book);
    } catch (err) {
      setExampleError(err instanceof Error ? err.message : '');
    } finally {
      setOpeningExample(false);
    }
  }
  const draftSources = uploads.sources;
  const parsingFile = uploads.busy;
  const abortRef = useRef<AbortController | null>(null);
  const diagnosticRef = useRef<AbortController | null>(null);
  const discoverAbortRef = useRef<AbortController | null>(null);
  const discoverSeqRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => () => {
    diagnosticRef.current?.abort();
    discoverAbortRef.current?.abort();
  }, []);

  function resetDiagnostic() {
    diagnosticRef.current?.abort();
    diagnosticRef.current = null;
    setDiagLoading(false);
    setDiagQuestions([]);
    setDiagAnswers({});
  }

  const ready = isAiReady(settings);
  const connectHelp = () => settings && needsLocalModel(settings)
    ? t('请在设置中启用本机 Ollama。已保存的书本仍可离线阅读。', 'Enable local Ollama in Settings. You can still read saved books offline.')
    : settings?.apiKey.needsActivation
      ? t('已保存的模型服务尚未启用，请在设置中核对后点「保存并启用」。', 'Your saved model is inactive. Check the connection in Settings and select “Save and enable”.')
      : settings?.chatgpt.available
        ? t('请先在设置中登录 ChatGPT，或配置 API Key / 本机 Ollama。', 'In Settings, sign in to ChatGPT or set up an API key or local Ollama.')
        : t('请先在设置中配置 API Key 或本机 Ollama。', 'Set up an API key or local Ollama in Settings.');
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
    if (!title && nextTitle && !languages.explanationLanguage) setLanguages({ ...languages, explanationLanguage: study.explanationLanguage });
    setTitle(nextTitle);
    if (nextTitle.trim() !== title.trim()) {
      resetDiagnostic();
      resetDiscoveryState();
      setPreferredReference('');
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
          explanationLanguage: study.explanationLanguage,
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
      setDiscoveryError(err instanceof Error ? err.message : '');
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
      resetDiagnostic();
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
      const separator = /[.!?]$/.test(trimmed) ? ' ' : '. ';
      return studyText(study, `${trimmed}；${preset}`, `${trimmed}${separator}${preset}`).slice(0, 600);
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
      setError({ text: () => t('请先输入想学的主题，再做摸底。', 'Enter a topic before taking the quiz.') });
      return;
    }
    if (!ready) {
      setError({ text: () => t('当前尚未连接可用的 AI 模型，请先配置连接。', 'Connect an AI model in Settings first.') });
      return;
    }
    diagnosticRef.current?.abort();
    const controller = new AbortController();
    diagnosticRef.current = controller;
    setDiagLoading(true);
    setError(null);
    // Run authoritative source discovery in parallel while the user answers the 30s diagnostic
    if (autoDiscover && discoveredForTitle !== cleanTitle && !discovering) {
      void runDiscovery(cleanTitle, preferredReference.trim() || undefined);
    }
    try {
      const res = await api.generateDiagnosticQuestions({
        explanationLanguage: study.explanationLanguage,
        title: cleanTitle,
        background: background.trim() || undefined,
        goal: goal.trim() || undefined,
      }, controller.signal);
      if (controller.signal.aborted) return;
      setDiagQuestions(res.questions);
      setDiagAnswers({});
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : { text: () => t('生成摸底题失败，请重试。', 'Could not generate the quiz. Try again.') });
    } finally {
      if (diagnosticRef.current === controller) {
        diagnosticRef.current = null;
        setDiagLoading(false);
      }
    }
  }

  async function executeGenerateOutline(opts?: { skipDiscovery?: boolean }) {
    if (parsingFile || generating) return;
    const cleanTitle = title.trim();
    if (!cleanTitle) return;
    if (!ready) {
      setError({ text: connectHelp });
      return;
    }

    const onBookCreated = beginBookCreation();
    if (discovering) resetDiscoveryState();
    if (diagLoading) resetDiagnostic();

    const controller = new AbortController();
    abortRef.current = controller;
    setGenerating(true);
    setError(null);
    try {
      const answeredDiag = (learningMode === 'review' || diagLoading ? [] : diagQuestions)
        .filter((q) => diagAnswers[q.id] !== undefined)
        .map((q) => {
          const idx = diagAnswers[q.id]!;
          return { questionId: q.id, selectedIndex: idx, selectedText: q.options[idx] ?? '', topicTag: q.topicTag };
        });
      const diagSummary =
        answeredDiag.length > 0
          ? answeredDiag.map((a) => studyText(study, `${a.topicTag}：${a.selectedText}`, `${a.topicTag}: ${a.selectedText}`))
              .join(studyText(study, '；', '\n'))
          : undefined;

      const selectionConfirmed = autoDiscover && !opts?.skipDiscovery && hasFreshDiscovery;
      const autoDrafts: DraftSource[] =
        selectionConfirmed && discoveryResult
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
      const anchorsToSend = selectionConfirmed ? confirmedAnchors : undefined;

      const res = await api.generateOutline(
        {
          ...study,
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
          ...(selectionConfirmed && preferredReference.trim() && confirmedAnchors.length ? { preferredReference: preferredReference.trim() } : {}),
          ...(autoDrafts.length ? { sources: autoDrafts } : {}),
          sourceDraft: uploads.sourceDraft,
        },
        controller.signal,
      );
      setTitle('');
      setLanguages({});
      setBackground('');
      setGoal('');
      setFocusDirective('');
      setPreferredReference('');
      uploads.clear();
      resetDiagnostic();
      resetDiscoveryState();
      onBookCreated(res.book);
    } catch (err) {
      if (controller.signal.aborted) {
        setError({ text: () => t('已取消目录生成。', 'Outline generation canceled.') });
      } else {
        await uploads.handleDraftChange(err);
        setError(err instanceof Error ? err.message : { text: () => t('生成目录失败，请重试。', 'Could not generate the outline. Try again.') });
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
        setError({ text: () => t('请至少输入一行章节标题，每行一章。', 'Enter at least one chapter title, one per line.') });
        return;
      }
      const onBookCreated = beginBookCreation();
      setGenerating(true);
      try {
        const res = await api.createManualBook({
          ...study,
          title: cleanTitle,
          background: background.trim() || undefined,
          goal: goal.trim() || undefined,
          focusDirective: focusDirective.trim() || undefined,
          overview: goal.trim() || studyText(study, `围绕「${cleanTitle}」自主规划的知识书本。`, `A custom study guide to ${cleanTitle}.`),
          learningMode,
          sourceDraft: uploads.sourceDraft,
          chapters: lines.map((line) => ({
            title: line,
            summary: studyText(study, '点击进入本章生成详细讲解。', 'Open this chapter to generate a detailed lesson.'),
          })),
        });
        setTitle('');
        setLanguages({});
        setBackground('');
        setGoal('');
        setFocusDirective('');
        uploads.clear();
        setManualChaptersText('');
        setPreferredReference('');
        resetDiagnostic();
        resetDiscoveryState();
        onBookCreated(res.book);
      } catch (err) {
        await uploads.handleDraftChange(err);
        setError(err instanceof Error ? err.message : { text: () => t('建书失败。', 'Could not create the book.') });
      } finally {
        setGenerating(false);
      }
      return;
    }

    if (!ready) {
      setError({ text: connectHelp });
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
      setError(err instanceof Error ? err.message : { text: () => t('删除书本失败。', 'Could not delete the book.') });
    }
  }

  const modeTitle =
    learningMode === 'review'
      ? t('这次考试要复习什么？', 'What’s on your exam?')
      : learningMode === 'fast'
        ? t('建一本主题速查手册', 'Create a quick reference guide')
        : t('想系统学点什么？', 'What would you like to learn?');
  const modeSub =
    learningMode === 'review'
      ? t('从零基础学做题，先读懂题目和原理，再看卷面怎么写。不加入长期复习。', 'Understand the question and the ideas behind it, then learn how to write your answer. Exam questions stay out of long-term review.')
      : learningMode === 'fast'
        ? t('直给核心结论、对比表与可运行示例，省去铺垫，方便随时查阅。', 'Get key takeaways, comparison tables and runnable examples for quick reference.')
        : t('按章节推进主线，在接缝随时开分支、划词挂旁支追问，不把对话聊跑偏。', 'Follow the main path chapter by chapter. Branch off between sections or highlight text to ask a side question without losing your place.');
  const topicPlaceholder =
    learningMode === 'review'
      ? t('例如：统计学期末，按考纲复习，用样卷示范解法…', 'e.g. Statistics final exam')
      : t('例如：信息论入门、Transformer 架构原理、现代宏观经济学…', 'e.g. How transformers work');

  const directivePresets = [
    {
      label: t('仅限上传材料', 'Uploads only'),
      value: studyText(study, '仅限上传材料范围', 'Use only the uploaded materials'),
    },
    {
      label: t('推导与原例题', 'Derivations and examples'),
      value: studyText(study, '保留公式推导与原例题检测', 'Keep formula derivations and use the original examples to test my understanding'),
    },
    {
      label: t('论文横向对比', 'Compare papers'),
      value: studyText(study, '多篇论文方法与结论横向对比', 'Compare the methods and findings across papers'),
    },
  ];

  const renderSourceChips = () =>
    draftSources.length > 0 ? (
      <div className="draft-sources-chips">
        {draftSources.length > 8 && (
          <input type="search" className="text-input source-filter" aria-label={t('筛选待导入资料', 'Filter sources to import')}
            value={fileFilter} placeholder={t('按标题或编号筛选', 'Filter by title or number')} onChange={e => setFileFilter(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') e.preventDefault(); }} />
        )}
        {draftSources.map((src, idx) => {
          if (draftSources.length > 8 && !sourceMatches(src, idx, fileFilter)) return null;
          const chip = (
            <span className="draft-source-chip" title={src.origin || src.title}>
              <FileText size={12} />
              <span className="draft-source-label">{(learningMode === 'review' || draftSources.length > 8) && `S${idx + 1} · `}{src.title}</span>
              {src.meta?.hasExercises && (
                <span className="draft-source-chip__badge">{t('含例题', 'Examples')}</span>
              )}
              <button
                type="button"
                aria-label={t(`移除 ${src.title}`, `Remove ${src.title}`)}
                disabled={generating || parsingFile}
                onClick={() => void uploads.remove(src.id)}
              >
                <X size={11} />
              </button>
            </span>
          );
          return <div key={src.id} className="draft-source-entry">
            {chip}
            <SourcePageStatus source={src} />
          </div>;
        })}
      </div>
    ) : null;

  const renderDirectiveBlock = () => (
    <div className="directive-block">
      <div className="directive-block__head">
        <label className="field-label" htmlFor="book-focus-directive">
          <SlidersHorizontal size={12} className="directive-block__icon" />
          {t('限定范围与要求', 'Scope and requirements')}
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
        placeholder={t('选填：指定侧重点、排除内容或考纲要求（例：只讲核心推导，不扩写历史背景）', 'Topics to include or skip')}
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
        {uploads.progress && <button type="button" className="link-btn" onClick={uploads.stop}>{t('停止导入', 'Stop import')}</button>}
        <span className="sources-hint" role="status">
          {draftSources.length ? t(`已导入 ${draftSources.length} / ${MAX_SOURCES_PER_BOOK} 份`, `${draftSources.length} / ${MAX_SOURCES_PER_BOOK} sources imported`) : compactHint}
        </span>
        {draftSources.length > 1 && !parsingFile && (
          <button type="button" className="link-btn" disabled={generating} onClick={() => {
            if (window.confirm(t(`取消选择这 ${draftSources.length} 份资料？本机原文件会保留。`, `Deselect all ${draftSources.length} sources? The original files will stay on this device.`))) {
              uploads.clear();
              setFileFilter('');
              setError(null);
            }
          }}>{t('清空选择', 'Clear selection')}</button>
        )}
        {uploads.pending && !parsingFile && (
          <button type="button" className="link-btn" disabled={generating || parsingFile} onClick={uploads.resume}>
            {t(`继续使用上次上传的 ${uploads.pending} 份资料`,
              uploads.pending === 1 ? 'Reuse the last upload' : `Reuse ${uploads.pending} previous uploads`)}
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
          <section className="bookshelf-warmup" aria-label={t('今日复习', 'Daily review')}>
            <div className="bookshelf-warmup__left">
              <Flame size={16} className="bookshelf-warmup__icon" />
              <div>
                <strong>
                  {reviewInfo.dueToday > 0
                    ? t(`今日复习：${reviewInfo.dueToday} 题待巩固`,
                        reviewInfo.dueToday === 1 ? '1 card due today' : `${reviewInfo.dueToday} cards due today`)
                    : t(`今日复习已完成（共 ${reviewInfo.completedToday} 题）`,
                        reviewInfo.completedToday === 1 ? 'Daily review complete (1 card)' : `Daily review complete (${reviewInfo.completedToday} cards)`)}
                </strong>
                <span>
                  {reviewInfo.deferredCount > 0
                    ? t(`其余 ${reviewInfo.deferredCount} 张已自动顺延，每天只复习少量题目`,
                        reviewInfo.deferredCount === 1 ? '1 card was deferred to keep today’s review short.' : `${reviewInfo.deferredCount} cards were deferred to keep today’s review short.`)
                    : t(`复习库共有 ${reviewInfo.totalCards} 张卡片`,
                        reviewInfo.totalCards === 1 ? '1 card in your deck' : `${reviewInfo.totalCards} cards in your deck`)}
                </span>
              </div>
            </div>
            <div className="bookshelf-warmup__actions">
              <a
                className="secondary-btn"
                style={{ textDecoration: 'none', padding: '5px 10px', fontSize: 12.5 }}
                href={api.exportAnkiTsvUrl()}
                download
                title={t('导出为 Anki TSV 卡片', 'Export Anki cards as TSV')}
              >
                <Download size={12} /> {t('导出 Anki', 'Export to Anki')}
              </a>
              <button
                type="button"
                className={reviewInfo.dueToday > 0 ? 'primary-btn' : 'secondary-btn'}
                style={{ padding: '6px 13px', fontSize: 12.5 }}
                onClick={onOpenReview}
              >
                {reviewInfo.dueToday > 0 ? t('开始今日复习', 'Start review') : t('查看复习卡组', 'View deck')}
              </button>
            </div>
          </section>
        )}

        {/* Create New Book Panel */}
        <section className="create-panel" aria-label={companion ? t('边做边学', 'Learn by doing') : t('新建学习书本', 'Create a book')}>
          <div className="create-panel__head">
            <div className="create-panel__heading">
              <h1>{companion ? t('边做边学', 'Learn by doing') : modeTitle}</h1>
              <p className="create-panel__sub">{companion
                ? t('「发现」帮你找出 AI 理解偏差，「拓展」帮你想出还能交给 AI 的事。', 'Discover where the AI missed your intent. Explore what else it can do for you.')
                : modeSub}</p>
            </div>
            <div className="mode-pill-group mode-pill-group--shelf" role="group" aria-label={t('默认学习档位', 'Default study mode')}>
              <button
                type="button"
                className={!companion && learningMode === 'deep' ? 'is-active' : ''}
                onClick={() => handleSelectLearningMode('deep')}
                title={t('深学：按章节分步讲透，支持随堂小测与长期复习', 'Deep study covers each chapter step by step, with quizzes and long-term review.')}
              >
                {t('深学', 'Deep study')}
              </button>
              <button
                type="button"
                className={!companion && learningMode === 'review' ? 'is-active' : ''}
                onClick={() => handleSelectLearningMode('review')}
                title={t('复习：紧扣上传的考纲、讲义与样卷备考，不加入长期复习', 'Exam review uses your syllabus, notes and practice exams. Questions stay out of long-term review.')}
              >
                {t('复习', 'Exam review')}
              </button>
              <button
                type="button"
                className={!companion && learningMode === 'fast' ? 'is-active' : ''}
                onClick={() => handleSelectLearningMode('fast')}
                title={t('速查：直给核心结论、对比表与代码示例，适合快速查阅', 'Quick lookup gives you key takeaways, comparison tables and code examples.')}
              >
                {t('速查', 'Quick lookup')}
              </button>
              {companionReady && <button type="button" className={companion?'is-active':''} aria-pressed={companion}
                disabled={generating || parsingFile || discovering || diagLoading}
                onClick={()=>{ setCompanion(true);window.history.replaceState(null,'','#/companion'); }}
                title={t('发现 AI 的理解偏差，拓展可以交给 AI 的工作', 'Spot mismatches and explore new ways to work with AI.')}>
                {t('伴学', 'Learn by doing')}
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
              {generating && manualMode ? (
                <button type="button" className="secondary-btn" disabled>
                  <Loader2 size={15} className="spin" /> {t('正在创建…', 'Creating…')}
                </button>
              ) : generating ? (
                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => abortRef.current?.abort()}
                >
                  <Loader2 size={15} className="spin" /> {t('取消生成', 'Cancel generation')}
                </button>
              ) : discovering ? (
                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => void executeGenerateOutline({ skipDiscovery: true })}
                >
                  <Loader2 size={15} className="spin" /> {t('跳过找资料，直接生成', 'Skip and generate')}
                </button>
              ) : (
                <button type="submit" disabled={parsingFile} className="primary-btn create-submit-btn">
                  {manualMode ? <Plus size={16} /> : <Sparkles size={15} />}
                  {manualMode ? t('创建书本', 'Create book') : hasFreshDiscovery ? t('确认并生成目录', 'Confirm and generate') : t('生成书本目录', 'Generate outline')}
                </button>
              )}
            </div>

            <StudyLanguageFields value={languages} onChange={setLanguages} review={learningMode === 'review'}
              disabled={generating || diagLoading || discovering} />

            {!manualMode && learningMode !== 'review' && (
              <div className="create-panel__foot">
                <div className="create-panel__foot-left">
                  <button
                    type="button"
                    className={`link-btn${showExtra ? ' is-open' : ''}`}
                    onClick={() => setShowExtra((v) => !v)}
                  >
                    {showExtra ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                    {draftSources.length > 0
                      ? t(`补充背景、要求或资料（${draftSources.length}）`, `Details and sources (${draftSources.length})`)
                      : t('补充背景、要求或资料', 'Add details or sources')}
                  </button>
                  <button
                    type="button"
                    className="link-btn"
                    disabled={diagLoading || generating}
                    onClick={() => void handleRunQuickDiagnostic()}
                  >
                    {diagLoading ? <Loader2 size={13} className="spin" /> : <Compass size={13} />}
                    {diagQuestions.length > 0 ? t('重出摸底题', 'New quiz') : t('先做 3 题摸底', 'Take a 3-question quiz')}
                  </button>
                  <label
                    className="discover-opt-toggle"
                    title={t('默认关闭。勾选后会在建书前联网查找公开教材、文档和论文，确认后再挂载进本书。', 'Off by default. Search online for public textbooks, documents and papers before creating your book. Only confirmed sources are added.')}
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
                    <span>{t('自动匹配公开资料', 'Auto-match public sources')}</span>
                  </label>
                </div>
                <button
                  type="button"
                  className="link-btn create-manual-switch"
                  disabled={generating}
                  onClick={() => setManualMode(true)}
                >
                  {t('手动输目录', 'Enter outline manually')}
                </button>
              </div>
            )}

            {!manualMode && autoDiscover && (
              <p className="shelf-discover-empty-note">
                {t('开启后，会将书名发往当前模型、维基百科、OpenAlex、arXiv（及已启用的补充搜索）查找公开资料，不会上传你的本地文件。', 'This sends the book title to your model, Wikipedia, OpenAlex, arXiv and any additional search service you enabled. The search won’t upload local files.')}
              </p>
            )}

            {!manualMode && learningMode === 'review' && (
              <>
                <div className="review-setup-strip">
                  {renderUploadBlock(
                    t(`支持 PDF、PPTX、Markdown 等，每本最多 ${MAX_SOURCES_PER_BOOK} 份`, `Syllabi, practice exams, notes or papers in PDF, PPTX, Markdown and more. Up to ${MAX_SOURCES_PER_BOOK} files per book.`),
                    t('上传考纲 / 样卷 / 讲义 / 论文', 'Upload exam materials'),
                  )}
                  {renderDirectiveBlock()}
                </div>
                <div className="create-panel__foot create-panel__foot--quiet">
                  <label
                    className="discover-opt-toggle"
                    title={t('复习模式默认只用你上传的材料。勾选后会用书名向当前模型与公开库联网查找资料。', 'Exam review uses only your uploads by default. Enable this to send the book title to the current model and public databases to find more sources.')}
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
                    <span>{t('同时联网补充公开资料', 'Also search for public sources')}</span>
                  </label>
                  <button
                    type="button"
                    className="link-btn create-manual-switch"
                    disabled={generating}
                    onClick={() => setManualMode(true)}
                  >
                    {t('手动输目录', 'Enter outline manually')}
                  </button>
                </div>
              </>
            )}

            {diagQuestions.length > 0 && learningMode !== 'review' && !manualMode && (
              <div className="shelf-diagnostic-box">
                <div className="shelf-diagnostic-box__head">
                  <span>
                    <Compass size={13} /> {t('快速摸底（勾选后生成目录将跳过你已掌握的基础）', 'Answer these questions to skip familiar basics in your outline.')}
                  </span>
                  <button
                    type="button"
                    className="link-btn"
                    style={{ fontSize: 12 }}
                    onClick={resetDiagnostic}
                  >
                    {t('跳过', 'Skip')}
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
                  <span>{t('正在查找参考教材，并核实可公开访问的文档与讲义…', 'Finding textbooks and checking public access to documents and course notes…')}</span>
                </div>
                <button
                  type="button"
                  className="link-btn"
                  style={{ fontSize: 12 }}
                  onClick={() => void executeGenerateOutline({ skipDiscovery: true })}
                >
                  {t('跳过等待，直接生成', 'Skip and generate')}
                </button>
              </div>
            )}

            {!manualMode && discoveryError !== null && !discovering && (
              <div className="shelf-discover-status is-warn">
                <div className="shelf-discover-status__left">
                  <span>{discoveryError || t('匹配公开资料失败，可以直接生成目录。', 'Could not find public sources. You can still generate the outline.')}</span>
                </div>
                <button
                  type="button"
                  className="primary-btn"
                  style={{ padding: '5px 12px', fontSize: 12 }}
                  onClick={() => void executeGenerateOutline({ skipDiscovery: true })}
                >
                  {t('直接生成目录', 'Generate outline now')}
                </button>
              </div>
            )}

            {!manualMode && hasFreshDiscovery && discoveryResult && !discovering && (
              <div className="shelf-discover-card" aria-label={t('参照体系与公开资料确认', 'Review references and public sources')}>
                <div className="shelf-discover-card__head">
                  <span className="shelf-discover-card__title">
                    <BookMarked size={14} /> {t('确认参考资料', 'Review sources')}
                  </span>
                  <button
                    type="button"
                    className="link-btn"
                    style={{ fontSize: 12 }}
                    onClick={resetDiscoveryState}
                  >
                    {t('收起', 'Collapse')}
                  </button>
                </div>

                <div className="shelf-discover-section">
                  <div className="shelf-discover-section__label">
                    <span>{t('目录参考教材', 'Outline references')}</span>
                    <span className="shelf-discover-section__hint">{t('仅用于对齐章节顺序与术语，未上传原件不会虚构页码', 'These guide chapter order and terminology. Page numbers require an uploaded original.')}</span>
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
                              aria-label={t(`移除参照 ${anchor.name}`, `Remove reference “${anchor.name}”`)}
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
                      {discoveryResult.referenceNote || t('该主题暂无公认经典教材，将按清晰递进逻辑为你编排目录。', 'No standard textbook was found for this topic. The outline will progress from basic to advanced concepts.')}
                    </p>
                  )}

                  <div className="discover-pref-row">
                    <input
                      className="text-input"
                      type="text"
                      value={preferredReference}
                      onChange={(e) => setPreferredReference(e.target.value)}
                      placeholder={t('指定想参照的教材、课程或文档（如：MIT 18.06 讲义、Godot 4.3 官方文档）', 'Preferred book, course or document, e.g. MIT 18.06 notes or Godot 4.3 docs')}
                      disabled={generating || discovering}
                    />
                    <button
                      type="button"
                      className="secondary-btn"
                      style={{ padding: '6px 12px', fontSize: 12.5, whiteSpace: 'nowrap' }}
                      disabled={generating || discovering || !title.trim()}
                      onClick={() => void runDiscovery(title, preferredReference)}
                    >
                      <RefreshCw size={12} /> {t('按此重匹配', 'Search again')}
                    </button>
                  </div>
                </div>

                <div className="shelf-discover-section">
                  <div className="shelf-discover-section__label">
                    <span>
                      {discoveryResult.candidates.length > 0
                        ? t(`已核实可公开获取的资料（已选 ${selectedCandidateIds.size} / ${discoveryResult.candidates.length}）`,
                            `Verified public sources (${selectedCandidateIds.size} of ${discoveryResult.candidates.length} selected)`)
                        : t('已核实可公开获取的资料', 'Verified public sources')}
                    </span>
                    {discoveryResult.candidates.length > 0 && selectedCandidateIds.size > 0 && (
                      <button
                        type="button"
                        className="link-btn"
                        style={{ fontSize: 12 }}
                        onClick={() => setSelectedCandidateIds(new Set())}
                      >
                        {t('全部跳过资料', 'Deselect all')}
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
                                    {cand.pageCount ? t(`${cand.pageCount} 页`, cand.pageCount === 1 ? '1 page' : `${cand.pageCount} pages`) : formatShortChars(cand.charCount)} · {cand.domain}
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
                              title={t(`在新标签页查看来源：${cand.url}`, `Open ${cand.url} in a new tab`)}
                              aria-label={t(`查看 ${cand.title} 原网页`, `View the original page for “${cand.title}”`)}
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
                      {discoveryResult.notice || t('暂未抓到可公开访问的网页，将按上方参照体系为你编排目录；进书后随时可以上传 PDF 或粘贴链接。', 'No public pages were found. The outline will use the references above. You can upload a PDF or paste a link after opening the book.')}
                    </p>
                  )}
                </div>

                {discoveryResult.candidates.length > 0 && discoveryResult.notice && (
                  <p className="shelf-discover-empty-note">{discoveryResult.notice}</p>
                )}
                <div className="shelf-discover-card__foot">
                  <span className="sources-hint">
                    {draftSources.length > 0
                      ? t(`已同时保留你上传的 ${draftSources.length} 份资料（优先采用）`,
                          draftSources.length === 1 ? 'Your uploaded source takes priority.' : `Your ${draftSources.length} uploaded sources take priority.`)
                      : t('勾选的资料会挂载进本书，正文引文可点击核对原文', 'Selected sources will be added to the book. Click a citation to check the original.')}
                  </span>
                  <div className="shelf-discover-card__actions">
                    <button
                      type="button"
                      className="secondary-btn"
                      style={{ padding: '7px 12px', fontSize: 12.5 }}
                      disabled={generating || parsingFile}
                      onClick={() => void executeGenerateOutline({ skipDiscovery: true })}
                    >
                      {t('跳过公开资料建书', 'Skip public sources')}
                    </button>
                    <button
                      type="button"
                      className="primary-btn"
                      style={{ padding: '7px 15px', fontSize: 13 }}
                      disabled={generating || parsingFile}
                      onClick={() => void executeGenerateOutline({ skipDiscovery: false })}
                    >
                      <Sparkles size={13} /> {t('确认并生成目录', 'Confirm and generate')}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {showExtra && learningMode !== 'review' && !manualMode && (
              <div className="create-extra-grid">
                {renderDirectiveBlock()}
                <div>
                  <label className="field-label" htmlFor="book-bg">{t('我目前的基础', 'What I already know')}</label>
                  <input
                    id="book-bg"
                    className="text-input"
                    type="text"
                    value={background}
                    onChange={(e) => setBackground(e.target.value)}
                    placeholder={t('例如：会写 Python，对线性代数有基本印象', 'E.g. I know Python and some linear algebra')}
                    disabled={generating || parsingFile}
                  />
                </div>
                <div>
                  <label className="field-label" htmlFor="book-goal">{t('想重点搞懂的方向', 'What I want to learn')}</label>
                  <input
                    id="book-goal"
                    className="text-input"
                    type="text"
                    value={goal}
                    onChange={(e) => setGoal(e.target.value)}
                    placeholder={t('例如：重直觉和推导，少讲纯工程调包', 'E.g. Focus on intuition and derivations, with less on using libraries')}
                    disabled={generating || parsingFile}
                  />
                </div>
                <div className="shelf-source-attach">
                  {renderUploadBlock(
                    t('支持 .pdf / .pptx / .md / 源码，进书后也可继续补充', 'PDF, PPTX, Markdown or source code. You can add more later.'),
                    t('上传参考资料（可多选）', 'Upload sources'),
                  )}
                </div>
              </div>
            )}

            {manualMode && (
              <div className="manual-toc-block">
                <div className="manual-toc-block__head">
                  <label className="field-label" htmlFor="manual-chapters" style={{ marginBottom: 0 }}>
                    {t('手动输入章节目录（每行一章）', 'Chapter titles, one per line')}
                  </label>
                  <button
                    type="button"
                    className="link-btn"
                    disabled={generating}
                    onClick={() => setManualMode(false)}
                  >
                    {t('切回 AI 生成目录', 'Generate with AI')}
                  </button>
                </div>
                <textarea
                  id="manual-chapters"
                  className="text-area"
                  rows={4}
                  value={manualChaptersText}
                  onChange={(e) => setManualChaptersText(e.target.value)}
                  placeholder={t('不确定性与意外程度\n香农熵与信息量\n无损压缩的极限\n相对熵与交叉熵', 'Uncertainty and surprise\nShannon entropy and information content\nLimits of lossless compression\nRelative entropy and cross-entropy')}
                />
                {renderUploadBlock(
                  t('支持 .pdf / .pptx / .md，进书后也可随时再补资料', 'PDF, PPTX or Markdown. You can add more later.'),
                  t('上传参考资料（选填）', 'Upload sources (optional)'),
                )}
              </div>
            )}
          </form>

          {!ready && !manualMode && (
            <div className="inline-banner">
              <span>{example && !settings?.apiKey.needsActivation ? t('示例书可直接离线阅读；需要生成新内容时再配置模型连接。', 'Read the sample book offline. Connect a model when you’re ready to generate new content.') : connectHelp()}</span>
              <button type="button" className="secondary-btn" onClick={onOpenSettings}>
                <Settings size={14} /> {t('配置连接', 'Connect a model')}
              </button>
            </div>
          )}

          {error && (
            <div className="inline-banner is-error">
              <span>{isPlanLimit(error)
                ? t(CHATGPT_LIMIT_MESSAGE, CHATGPT_LIMIT_EN)
                : error}</span>
              {isPlanLimit(error) && settings?.chatgpt.usageUrl && (
                <a className="secondary-btn" href={settings.chatgpt.usageUrl} target="_blank" rel="noopener noreferrer">
                  <ExternalLink size={14} /> {t('管理套餐额度', 'Manage usage')}
                </a>
              )}
              {!ready && (
                <button type="button" className="secondary-btn" onClick={onOpenSettings}>
                  {t('打开连接设置', 'Connection settings')}
                </button>
              )}
            </div>
          )}
          </>}
        </section>

        {/* Bookshelf Grid */}
        <section aria-label={t('我的书架', 'Bookshelf')}>
          <div className="shelf-header" style={{ flexWrap: 'wrap', gap: 8 }}>
            <h2>{t('我的书架', 'Bookshelf')}</h2>
            <span className="shelf-count" style={{ marginRight: 'auto' }}>{t(`共 ${books.length} 本`, books.length === 1 ? '1 book' : `${books.length} books`)}</span>
            {!loading && !example && (
              <button type="button" className="secondary-btn" onClick={() => void openExample()} disabled={openingExample}>
                <BookOpen size={14} /> {openingExample ? t('正在打开…', 'Opening…') : t('打开示例书', 'Open sample book')}
              </button>
            )}
            <RestoreBookButton beginRestore={beginBookCreation} />
          </div>

          {exampleError !== null && <div className="inline-banner is-error" role="alert">
            {exampleError || t('示例书未能打开，请重试。', 'Could not open the sample book. Try again.')}
          </div>}
          {loading ? (
            <div className="empty-shelf">{t('正在读取本机书架…', 'Loading your bookshelf…')}</div>
          ) : books.length === 0 ? (
            <div className="empty-shelf">
              <BookOpen size={24} style={{ color: 'var(--text-muted)' }} />
              <div style={{ marginTop: 8, fontWeight: 600 }}>{t('书架还是空的', 'Your bookshelf is empty')}</div>
              <p>{t('在上方输入主题，生成目录后就会保存在本机；也可以先打开示例书体验主线分支、旁支追问与原页溯源。', 'Enter a topic above and generate an outline to save a book on this device. Or open the sample book to explore the main path, ask side questions and check original pages.')}</p>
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
                    if (e.target !== e.currentTarget) return;
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onOpenBook(book.id);
                    }
                  }}
                >
                  <div className="book-card__head">
                    <div className="book-card__title-wrap">
                      <h3 className="book-card__title">{book.isExample ? book.title.replace(/（示例）$| \(Sample\)$/, '') : book.title}</h3>
                      {(book.isExample || book.learningMode === 'review') && (
                        <span className="book-card__mode-tag">{book.isExample ? t('离线示例', 'Offline sample') : t('复习', 'Exam review')}</span>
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
                          {t('确认删', 'Delete')}
                        </button>
                        <button
                          type="button"
                          className="secondary-btn"
                          style={{ padding: '3px 8px', fontSize: 12 }}
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          {t('取消', 'Cancel')}
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="icon-btn"
                        title={t('删除这本书', 'Delete this book')}
                        aria-label={t(`删除 ${book.title}`, `Delete “${book.title}”`)}
                        onClick={(e) => {
                          e.stopPropagation();
                          setConfirmDeleteId(book.id);
                        }}
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                  <p className="book-card__overview">{book.overview || t('点击进入查看章节目录与知识树。', 'Open the book to view its outline and knowledge tree.')}</p>
                  <div className="book-card__foot">
                    <span className="book-card__stats">
                      <span>{t(`已生成 ${book.generatedChapterCount} / ${book.chapterCount} 章`,
                        book.chapterCount === 1
                          ? `${book.generatedChapterCount} / 1 chapter generated`
                          : `${book.generatedChapterCount} / ${book.chapterCount} chapters generated`)}</span>
                      <span>{t(`${book.totalNodes} 节点`, book.totalNodes === 1 ? '1 node' : `${book.totalNodes} nodes`)}</span>
                      {(book.sourceCount ?? 0) > 0 && <span>{t(`${book.sourceCount} 份资料`, book.sourceCount === 1 ? '1 source' : `${book.sourceCount} sources`)}</span>}
                      {(book.masteredNodeCount ?? book.masteredLeafCount ?? 0) > 0 && (
                        <span>{t(`已吃透 ${book.masteredNodeCount ?? book.masteredLeafCount} 处`, `${book.masteredNodeCount ?? book.masteredLeafCount} mastered`)}</span>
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

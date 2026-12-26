/// <reference types="vite/client" />
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { BookMarked, Flame, PanelLeft, Search, Settings } from 'lucide-react';
import { BookshelfView } from './components/BookshelfView';
import { GlobalSearchModal } from './components/GlobalSearchModal';
import { UpdateNotice, useAppUpdates } from './components/Updates';
import { SettingsDrawer } from './components/SettingsDrawer';
import { api, ApiError, type ReviewCounts } from './lib/api';
import { InterfaceLanguage } from './components/LanguageControls';
import { t, useLanguage } from './lib/language';
import { isPlanLimit, hasModelConfig, needsLocalModel } from '../../server/src/shared/model-connection';
import {
  THEME_OPTIONS,
  type Book,
  type BookSummary,
  type LayoutMode,
  type NodeSearchHit,
  type PublicSettingsResponse,
  type ThemeId,
} from './types';

// Keep the graph, Markdown and math engines out of the bookshelf's first load.
const BookWorkspace = lazy(() => import('./components/BookWorkspace')
  .then(m => ({ default: m.BookWorkspace }), () => ({ default: LoadFailed })));
const ReviewSessionModal = lazy(() => import('./components/ReviewSessionModal')
  .then(m => ({ default: m.ReviewSessionModal }), () => ({ default: LoadFailed })));

function LoadFailed() {
  useLanguage();
  return (
    <div className="toast" role="alert">
      {t('页面加载失败。请确认 LeafBook 正在运行，再刷新页面。', 'Could not load this view. Check that LeafBook is running, then reload the page.')}
    </div>
  );
}

function readInitialTheme(): ThemeId {
  try {
    const saved = localStorage.getItem('study-book:theme');
    if (saved === 'folio' || saved === 'obsidian' || saved === 'swiss') return saved;
  } catch {
    // ignore
  }
  return 'folio';
}

function readBookIdFromHash(): string | null {
  const match = window.location.hash.match(/^#\/book\/([a-zA-Z0-9_-]{4,80})$/);
  return match?.[1] ?? null;
}

// Stay inside the reading area, clear of the fixed composer and leaf toolbar.
// Prefer the bottom gap unless an inline form or selection is already there.
function positionReaderToast(toast: HTMLElement) {
  const reader = document.querySelector('.leaf-panel__body, .reader-scroll');
  if (!reader?.clientHeight) {
    toast.style.removeProperty('--reader-toast-x');
    toast.style.removeProperty('--reader-toast-y');
    toast.style.removeProperty('--reader-width');
    return;
  }
  const area = reader.getBoundingClientRect();
  toast.style.setProperty('--reader-toast-x', `${area.left + area.width / 2}px`);
  toast.style.setProperty('--reader-width', `${area.width}px`);
  const { height, left, right } = toast.getBoundingClientRect();
  const controls = [...reader.querySelectorAll('button, input, textarea, summary, .fork-inline-composer, .feynman-form, .lesson-check, .check-actions')];
  const selection = document.querySelector('.ask-popover');
  if (selection) controls.push(selection);
  const boxes = controls.map(el => el.getBoundingClientRect())
    .filter(box => box.height && box.right > left && box.left < right && box.bottom > area.top && box.top < area.bottom)
    .sort((a, b) => b.top - a.top);
  let top = area.bottom - height - 10;
  for (const box of boxes) {
    if (box.bottom > top && box.top < top + height) top = box.top - height - 10;
  }
  toast.style.setProperty('--reader-toast-y', `${Math.max(area.top + 6, top)}px`);
}

function getConnectionStatus(settings: PublicSettingsResponse | null): { connected: boolean; label: string; detail: string } {
  if (!settings) return { connected: true, label: '', detail: t('AI 连接设置', 'Connection settings') };
  if (needsLocalModel(settings)) {
    return { connected: false, label: t('未配置', 'Set up AI'), detail: t('点击配置本机 Ollama，已保存的内容可离线阅读', 'Set up local Ollama. Saved lessons are available offline.') };
  }
  if (settings.providerMode === 'chatgpt') {
    const { session, selectedModel } = settings.chatgpt;
    if (session.status === 'connected' && session.sharing) {
      return { connected: true, label: '', detail: t(`已连接 ChatGPT · ${selectedModel || '就绪'}`, `Connected to ChatGPT · ${selectedModel || 'Ready'}`) };
    }
    if (session.status === 'connected' && !session.sharing) {
      return { connected: false, label: t('未开启共享', 'Sharing off'), detail: t('已登录 ChatGPT，但未开启额度共享', 'Signed in to ChatGPT. Usage sharing is off.') };
    }
    return { connected: false, label: t('未登录', 'Sign in'), detail: t('点击登录 ChatGPT、配置 API Key 或启用本机 Ollama', 'Sign in to ChatGPT, add an API key or use local Ollama.') };
  }
  if (settings.apiKey.needsActivation) {
    return { connected: false, label: t('未启用', 'Inactive'), detail: t('请核对并启用已保存的模型服务', 'Check and enable your saved model.') };
  }
  if (hasModelConfig(settings.apiKey)) {
    return { connected: true, label: '', detail: `${t('已启用 ', '')}${settings.apiKey.localOllama ? t('本机 Ollama', 'Local Ollama') : 'API'} · ${settings.apiKey.model}` };
  }
  return { connected: false, label: t('未配置', 'Set up AI'), detail: t('点击配置 API Key、本机 Ollama 或 ChatGPT 登录', 'Set up an API key, local Ollama or ChatGPT.') };
}

export function App() {
  useLanguage();
  const [theme, setTheme] = useState<ThemeId>(readInitialTheme);
  const [settings, setSettings] = useState<PublicSettingsResponse | null>(null);
  const [books, setBooks] = useState<BookSummary[]>([]);
  const [booksLoading, setBooksLoading] = useState(true);
  const [activeBook, setActiveBook] = useState<Book | null>(null);
  const navigation = useRef(0);
  const updateOpenBook = useCallback((book: Book) => {
    setActiveBook(current => current?.id === book.id ? book : current);
  }, []);
  const [layoutMode, setLayoutMode] = useState<LayoutMode>(() => (window.innerWidth < 960 ? 'read' : 'split'));
  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth >= 1280);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewInfo, setReviewInfo] = useState<ReviewCounts | null>(null);
  const [jumpTarget, setJumpTarget] = useState<{ chapterId: string; nodeId?: string; nonce: number } | null>(null);
  const [headerTitle, setHeaderTitle] = useState('');
  const [notice, setNotice] = useState<{ message: string; code?: string } | null>(null);
  const toast = notice?.message;
  const toastRef = useRef<HTMLDivElement>(null);
  const conn = getConnectionStatus(settings);
  const updates = useAppUpdates();
  const usageLink = isPlanLimit(toast, notice?.code) && settings?.chatgpt.usageUrl;
  const showSettingsAction = toast && !conn.connected && notice?.code === 'model_required';
  const toastDuration = usageLink ? 10000 : showSettingsAction ? 8000 : 3800;

  const reviewRequest = useRef(0);
  const loadReviewSummary = useCallback(async () => {
    const request = ++reviewRequest.current;
    try {
      const res = await api.getReviewCounts();
      if (request !== reviewRequest.current) return;
      setReviewInfo(res);
    } catch {
      // ignore non-critical warmup badge fetch errors
    }
  }, []);

  const showToast = useCallback((message: string, code?: string) => setNotice({ message, code }), []);
  const openSettings = () => {
    if (showSettingsAction) setNotice(null);
    setSettingsOpen(true);
  };

  useLayoutEffect(() => {
    const el = toastRef.current;
    if (!el || !activeBook) return;
    const observer = new ResizeObserver(() => positionReaderToast(el));
    observer.observe(el);
    document.querySelectorAll('.reader-scroll, .leaf-panel__body').forEach(reader => observer.observe(reader));
    positionReaderToast(el);
    return () => observer.disconnect();
  }, [notice, activeBook?.id, layoutMode]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), toastDuration);
    return () => window.clearTimeout(timer);
  }, [notice, toastDuration]);

  useEffect(() => {
    const root = document.documentElement;
    if (root.dataset.theme !== theme) {
      root.classList.add('is-switching-theme');
      root.dataset.theme = theme;
      // Force synchronous style flush so every card/button/text switches atomically in 1 frame
      void root.offsetHeight;
      window.requestAnimationFrame(() => {
        root.classList.remove('is-switching-theme');
      });
    }
    try {
      localStorage.setItem('study-book:theme', theme);
    } catch {
      // ignore
    }
  }, [theme]);

  useEffect(() => {
    const onResize = () => {
      if (window.innerWidth < 1280) setSidebarOpen(false);
      if (window.innerWidth < 960 && layoutMode === 'split') setLayoutMode('read');
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [layoutMode]);

  const shelfRequest = useRef(0);
  const loadBooks = useCallback(async () => {
    const request = ++shelfRequest.current;
    setBooksLoading(true);
    try {
      const res = await api.listBooks();
      if (request === shelfRequest.current) setBooks(res.books);
    } catch (error) {
      if (request !== shelfRequest.current) return;
      showToast(error instanceof Error ? error.message : t('读取书架失败。', 'Could not load the bookshelf.'), error instanceof ApiError ? error.code : undefined);
    } finally {
      if (request === shelfRequest.current) setBooksLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadBooks();
    void loadReviewSummary();
    void api
      .getSettings()
      .then((res) => {
        setSettings(res);
        if (res.theme === 'folio' || res.theme === 'obsidian' || res.theme === 'swiss') {
          setTheme(res.theme);
        }
      })
      .catch(() => undefined);

    const initialBookId = readBookIdFromHash();
    if (initialBookId) {
      const request = ++navigation.current;
      void api
        .getBook(initialBookId)
        .then((res) => { if (request === navigation.current) setActiveBook(res.book); })
        .catch(() => {
          if (request !== navigation.current) return;
          window.history.replaceState(null, '', '#/');
        });
    }
  }, [loadBooks, loadReviewSummary]);

  // Global Ctrl+K / Cmd+K shortcut for sub-millisecond SQLite FTS5 search across all books
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleThemeChange = useCallback((nextTheme: ThemeId) => {
    setTheme(nextTheme);
    void api
      .updateProvider({ theme: nextTheme })
      .then((res) => setSettings(res))
      .catch(() => undefined);
  }, []);

  async function handleOpenBook(bookId: string, target?: { chapterId: string; nodeId?: string }) {
    const request = ++navigation.current;
    try {
      const res = await api.getBook(bookId);
      if (request !== navigation.current) return;
      setActiveBook(res.book);
      setSidebarOpen(window.innerWidth >= 1280);
      setJumpTarget(target ? { ...target, nonce: Date.now() } : null);
      window.history.replaceState(null, '', `#/book/${encodeURIComponent(bookId)}`);
    } catch (error) {
      if (request === navigation.current) showToast(error instanceof Error ? error.message : t('打开书本失败。', 'Could not open the book.'));
    }
  }

  function handleJumpToLocation(loc: { bookId: string; chapterId: string; nodeId?: string }) {
    if (activeBook?.id === loc.bookId) {
      navigation.current++;
      setJumpTarget({ chapterId: loc.chapterId, nodeId: loc.nodeId, nonce: Date.now() });
    } else {
      void handleOpenBook(loc.bookId, { chapterId: loc.chapterId, nodeId: loc.nodeId });
    }
  }

  function handleSearchHit(hit: NodeSearchHit) {
    handleJumpToLocation({ bookId: hit.bookId, chapterId: hit.chapterId, nodeId: hit.nodeId });
  }

  function beginBookCreation() {
    const request = ++navigation.current;
    return (book: Book) => {
      void loadBooks();
      void loadReviewSummary();
      if (request !== navigation.current) {
        showToast(t(`《${book.title}》已在书架上。`, `“${book.title}” is on the bookshelf.`));
        return;
      }
      setActiveBook(book);
      setSidebarOpen(window.innerWidth >= 1280);
      setJumpTarget(null);
      window.history.replaceState(null, '', `#/book/${encodeURIComponent(book.id)}`);
    };
  }

  function handleBackToShelf() {
    navigation.current++;
    setActiveBook(null);
    setHeaderTitle('');
    setJumpTarget(null);
    window.history.replaceState(null, '', '#/');
    void loadBooks();
    void loadReviewSummary();
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar__left">
          {activeBook ? (
            <>
              <button
                type="button"
                className="icon-btn"
                title={sidebarOpen ? t('收起目录', 'Hide contents') : t('展开目录', 'Show contents')}
                aria-label={sidebarOpen ? t('收起目录', 'Hide contents') : t('展开目录', 'Show contents')}
                onClick={() => setSidebarOpen((v) => !v)}
              >
                <PanelLeft size={17} />
              </button>
              <span className="topbar__chapter-title" title={headerTitle}>
                {headerTitle || activeBook.title}
              </span>
            </>
          ) : (
            <button type="button" className="topbar__brand" title={t('刷新书架', 'Reload bookshelf')} onClick={() => void loadBooks()}>
              <BookMarked size={17} style={{ color: 'var(--accent)' }} />
              <span>LeafBook</span>
            </button>
          )}
        </div>

        <div className="topbar__right">
          <button
            type="button"
            className="topbar__search-btn"
            onClick={() => setSearchOpen(true)}
            title={t('全局全文搜索 (Ctrl+K)', 'Search all books (Ctrl+K)')}
            aria-label={t('全局全文搜索', 'Search all books')}
          >
            <Search size={13} />
            <span>{t('搜索', 'Search')}</span>
            <kbd>Ctrl K</kbd>
          </button>

          {reviewInfo && reviewInfo.dueToday > 0 && (
            <button
              type="button"
              className="topbar__review-btn"
              onClick={() => setReviewOpen(true)}
              title={t(`今日待复习 ${reviewInfo.dueToday} 题`, `${reviewInfo.dueToday} due today`)}
            >
              <Flame size={13} />
              <span>{t('复习', 'Review')} {reviewInfo.dueToday}</span>
            </button>
          )}

          {activeBook && (
            <nav className="mode-tabs" aria-label={t('视图切换', 'Reading layout')}>
              <button
                type="button"
                className={`mode-tab split-only-btn${layoutMode === 'split' ? ' is-active' : ''}`}
                onClick={() => setLayoutMode('split')}
              >
                {t('分栏', 'Split')}
              </button>
              <button
                type="button"
                className={`mode-tab${layoutMode === 'read' ? ' is-active' : ''}`}
                onClick={() => setLayoutMode('read')}
              >
                {t('阅读', 'Read')}
              </button>
              <button
                type="button"
                className={`mode-tab${layoutMode === 'mindmap' ? ' is-active' : ''}`}
                onClick={() => setLayoutMode('mindmap')}
              >
                {t('导图', 'Map')}
              </button>
            </nav>
          )}

          {/* Minimal 3-Dot Theme Switcher (Default: folio · 暖白) */}
          <div className="theme-dots" role="group" aria-label={t('切换外观主题', 'Change theme')}>
            {THEME_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`theme-dot-btn${theme === opt.id ? ' is-active' : ''}`}
                title={`${opt.name}${t('：', ': ')}${opt.desc}`}
                aria-label={`${t('切换至', 'Switch to ')}${opt.name}`}
                aria-pressed={theme === opt.id}
                onClick={() => handleThemeChange(opt.id)}
              >
                <span
                  className="theme-dot-swatch"
                  style={{ background: opt.swatchBg, borderColor: opt.swatchAccent }}
                />
              </button>
            ))}
          </div>

          <span className="topbar__divider" aria-hidden="true" />

          <InterfaceLanguage compact />
          <UpdateNotice updates={updates} onOpen={openSettings} />

          {/* Quiet AI Settings & Connection Indicator (icon + status badge when healthy; expands warning text when unconfigured) */}
          <button
            type="button"
            className={`conn-btn${conn.connected ? '' : ' is-warn'}`}
            onClick={openSettings}
            title={conn.detail}
            aria-label={conn.detail}
          >
            <span className="conn-icon-wrap">
              <Settings size={15} />
              <span className="conn-dot" />
            </span>
            {!conn.connected && <span>{conn.label}</span>}
          </button>
        </div>
      </header>

      {activeBook ? (
        <Suspense fallback={<div role="status">{t('正在打开书本…', 'Opening book…')}</div>}>
          <BookWorkspace
            key={activeBook.id}
            book={activeBook}
            needsConnection={Boolean(settings && !conn.connected)}
            settingsOpen={settingsOpen}
            hasOtherConcepts={books.some(b => b.id !== activeBook.id && b.learningMode !== 'review' && (b.masteredNodeCount ?? b.masteredLeafCount ?? 0) > 0)}
            theme={theme}
            layoutMode={layoutMode}
            sidebarOpen={sidebarOpen}
            jumpTarget={jumpTarget}
            onBookChange={updateOpenBook}
            onLayoutModeChange={setLayoutMode}
            onBackToShelf={handleBackToShelf}
            onOpenSettings={openSettings}
            onReviewUpdated={() => void loadReviewSummary()}
            onToast={showToast}
            onHeaderTitleChange={setHeaderTitle}
          />
        </Suspense>
      ) : (
        <BookshelfView
          companionReady={updates.supported===true}
          settingsOpen={settingsOpen}
          books={books}
          loading={booksLoading}
          settings={settings}
          reviewInfo={reviewInfo}
          onOpenBook={(id) => void handleOpenBook(id)}
          beginBookCreation={beginBookCreation}
          onBookDeleted={(id) => {
            ++shelfRequest.current;
            setBooksLoading(false);
            setBooks(prev => prev.filter(b => b.id !== id));
            void loadReviewSummary();
          }}
          onOpenSettings={openSettings}
          onOpenReview={() => setReviewOpen(true)}
        />
      )}

      <GlobalSearchModal
        open={searchOpen}
        currentBookId={activeBook?.id}
        onJumpToHit={handleSearchHit}
        onClose={() => setSearchOpen(false)}
      />

      {reviewOpen && (
        <Suspense fallback={<div className="toast" role="status">{t('正在打开复习…', 'Opening review…')}</div>}>
          <ReviewSessionModal
            open
            onJumpToNode={handleJumpToLocation}
            onSessionChange={() => void loadReviewSummary()}
            onClose={() => setReviewOpen(false)}
          />
        </Suspense>
      )}

      <SettingsDrawer
        updates={updates}
        open={settingsOpen}
        settings={settings}
        theme={theme}
        onThemeChange={handleThemeChange}
        onSettingsChange={setSettings}
        onClose={() => setSettingsOpen(false)}
      />

      {toast && (
        <div ref={toastRef} className={activeBook ? 'toast toast--reader' : 'toast'} role="status" aria-live="polite">
          {usageLink ? (
            <span>
              {t('ChatGPT 共享额度已用完。', 'ChatGPT usage limit reached. ')}
              <a href={usageLink} target="_blank" rel="noopener noreferrer" style={{ color: 'inherit', whiteSpace: 'nowrap' }}>{t('管理套餐额度', 'Manage limits')}</a>
            </span>
          ) : <span>{toast}</span>}
          {showSettingsAction && (
            <button type="button" className="toast-settings" onClick={openSettings}>{t('打开设置', 'Open settings')}</button>
          )}
        </div>
      )}
    </div>
  );
}

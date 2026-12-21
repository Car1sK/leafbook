/// <reference types="vite/client" />
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { BookMarked, Flame, PanelLeft, Search, Settings } from 'lucide-react';
import { BookshelfView } from './components/BookshelfView';
import { BookWorkspace } from './components/BookWorkspace';
import { GlobalSearchModal } from './components/GlobalSearchModal';
import { ReviewSessionModal } from './components/ReviewSessionModal';
import { UpdateNotice, useAppUpdates } from './components/Updates';
import { SettingsDrawer } from './components/SettingsDrawer';
import { api } from './lib/api';
import { CHATGPT_LIMIT_MESSAGE, hasModelConfig, needsLocalModel } from '../../server/src/shared/model-connection';
import {
  THEME_OPTIONS,
  type Book,
  type BookSummary,
  type LayoutMode,
  type NodeSearchHit,
  type PublicSettingsResponse,
  type ThemeId,
} from './types';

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
  if (!settings) return { connected: true, label: '', detail: 'AI 连接设置' };
  if (needsLocalModel(settings)) {
    return { connected: false, label: '未配置', detail: '点击配置本机 Ollama，已保存的内容可离线阅读' };
  }
  if (settings.providerMode === 'chatgpt') {
    const { session, selectedModel } = settings.chatgpt;
    if (session.status === 'connected' && session.sharing) {
      return { connected: true, label: '', detail: `已连接 ChatGPT · ${selectedModel || '就绪'}` };
    }
    if (session.status === 'connected' && !session.sharing) {
      return { connected: false, label: '未开启共享', detail: '已登录 ChatGPT，但未开启额度共享' };
    }
    return { connected: false, label: '未登录', detail: '点击登录 ChatGPT、配置 API Key 或启用本机 Ollama' };
  }
  if (settings.apiKey.needsActivation) {
    return { connected: false, label: '未启用', detail: '请核对并启用已保存的模型服务' };
  }
  if (hasModelConfig(settings.apiKey)) {
    return { connected: true, label: '', detail: `已启用 ${settings.apiKey.localOllama ? '本机 Ollama' : 'API'} · ${settings.apiKey.model}` };
  }
  return { connected: false, label: '未配置', detail: '点击配置 API Key、本机 Ollama 或 ChatGPT 登录' };
}

export function App() {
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
  const [reviewInfo, setReviewInfo] = useState<{
    dueToday: number;
    deferredCount: number;
    completedToday: number;
    totalCards: number;
  } | null>(null);
  const [jumpTarget, setJumpTarget] = useState<{ chapterId: string; nodeId?: string; nonce: number } | null>(null);
  const [headerTitle, setHeaderTitle] = useState('');
  const [notice, setNotice] = useState<{ message: string } | null>(null);
  const toast = notice?.message;
  const toastRef = useRef<HTMLDivElement>(null);
  const conn = getConnectionStatus(settings);
  const updates = useAppUpdates();
  const usageLink = toast?.includes(CHATGPT_LIMIT_MESSAGE) && settings?.chatgpt.usageUrl;
  const showSettingsAction = toast && !conn.connected && /连接模型|密钥|API Key|账号登录|模型服务|配置模型/.test(toast);
  const toastDuration = usageLink ? 10000 : showSettingsAction ? 8000 : 3800;

  const reviewRequest = useRef(0);
  const loadReviewSummary = useCallback(async () => {
    const request = ++reviewRequest.current;
    try {
      const res = await api.getDueReviews();
      if (request !== reviewRequest.current) return;
      setReviewInfo({
        dueToday: res.cards.length,
        deferredCount: res.deferredCount,
        completedToday: res.completedToday,
        totalCards: res.totalCards,
      });
    } catch {
      // ignore non-critical warmup badge fetch errors
    }
  }, []);

  const showToast = useCallback((message: string) => setNotice({ message }), []);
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

  const loadBooks = useCallback(async () => {
    setBooksLoading(true);
    try {
      const res = await api.listBooks();
      setBooks(res.books);
    } catch (error) {
      showToast(error instanceof Error ? error.message : '读取书架失败。');
    } finally {
      setBooksLoading(false);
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
      if (request === navigation.current) showToast(error instanceof Error ? error.message : '打开书本失败。');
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

  function handleBookCreated(book: Book) {
    navigation.current++;
    setActiveBook(book);
    setSidebarOpen(window.innerWidth >= 1280);
    setJumpTarget(null);
    window.history.replaceState(null, '', `#/book/${encodeURIComponent(book.id)}`);
    void loadBooks();
    void loadReviewSummary();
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
                title={sidebarOpen ? '收起目录' : '展开目录'}
                aria-label={sidebarOpen ? '收起目录' : '展开目录'}
                onClick={() => setSidebarOpen((v) => !v)}
              >
                <PanelLeft size={17} />
              </button>
              <span className="topbar__chapter-title" title={headerTitle}>
                {headerTitle || activeBook.title}
              </span>
            </>
          ) : (
            <button type="button" className="topbar__brand" title="刷新书架" onClick={() => void loadBooks()}>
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
            title="全局全文搜索 (Ctrl+K)"
            aria-label="全局全文搜索"
          >
            <Search size={13} />
            <span>搜索</span>
            <kbd>Ctrl K</kbd>
          </button>

          {reviewInfo && reviewInfo.dueToday > 0 && (
            <button
              type="button"
              className="topbar__review-btn"
              onClick={() => setReviewOpen(true)}
              title={`今日待复习 ${reviewInfo.dueToday} 题`}
            >
              <Flame size={13} />
              <span>复习 {reviewInfo.dueToday}</span>
            </button>
          )}

          {activeBook && (
            <nav className="mode-tabs" aria-label="视图切换">
              <button
                type="button"
                className={`mode-tab split-only-btn${layoutMode === 'split' ? ' is-active' : ''}`}
                onClick={() => setLayoutMode('split')}
              >
                分栏
              </button>
              <button
                type="button"
                className={`mode-tab${layoutMode === 'read' ? ' is-active' : ''}`}
                onClick={() => setLayoutMode('read')}
              >
                阅读
              </button>
              <button
                type="button"
                className={`mode-tab${layoutMode === 'mindmap' ? ' is-active' : ''}`}
                onClick={() => setLayoutMode('mindmap')}
              >
                导图
              </button>
            </nav>
          )}

          {/* Minimal 3-Dot Theme Switcher (Default: folio · 暖白) */}
          <div className="theme-dots" role="group" aria-label="切换外观主题">
            {THEME_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`theme-dot-btn${theme === opt.id ? ' is-active' : ''}`}
                title={`${opt.name}：${opt.desc}`}
                aria-label={`切换至${opt.name}`}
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
      ) : (
        <BookshelfView
          companionReady={updates.supported===true}
          settingsOpen={settingsOpen}
          books={books}
          loading={booksLoading}
          settings={settings}
          reviewInfo={reviewInfo}
          onOpenBook={(id) => void handleOpenBook(id)}
          onBookCreated={handleBookCreated}
          onBookDeleted={(id) => {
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

      <ReviewSessionModal
        open={reviewOpen}
        onJumpToNode={handleJumpToLocation}
        onSessionChange={() => void loadReviewSummary()}
        onClose={() => setReviewOpen(false)}
      />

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
              {toast.replace(CHATGPT_LIMIT_MESSAGE, 'ChatGPT 共享额度已用完。')}
              <a href={usageLink} target="_blank" rel="noopener noreferrer" style={{ color: 'inherit', whiteSpace: 'nowrap' }}>管理套餐额度</a>
            </span>
          ) : <span>{toast}</span>}
          {showSettingsAction && (
            <button type="button" className="toast-settings" onClick={openSettings}>打开设置</button>
          )}
        </div>
      )}
    </div>
  );
}

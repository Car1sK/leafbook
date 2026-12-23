import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Check, Loader2, Plus, RefreshCw, SlidersHorizontal, Sparkles, X } from 'lucide-react';
import { api } from '../lib/api';
import { t, studyText, useLanguage } from '../lib/language';
import { unassignedSources } from '../lib/sourceFiles';
import type { Book, Chapter } from '../types';

interface SidebarFocusDirectiveProps {
  book: Book;
  onBookUpdated: (book: Book) => void;
  onToast: (message: string) => void;
}

export function SidebarFocusDirective({
  book,
  onBookUpdated,
  onToast,
}: SidebarFocusDirectiveProps) {
  useLanguage();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(book.focusDirective ?? '');
  const [saving, setSaving] = useState(false);
  const [adapting, setAdapting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setDraft(book.focusDirective ?? '');
    setEditing(false);
  }, [book.id, book.focusDirective]);

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
    }
  }, [editing]);

  async function handleSave(replanOutline: boolean) {
    const cleaned = draft.trim();
    setSaving(true);
    try {
      const saved = await api.setFocusDirective(book.id, cleaned);
      let latest = saved.book;
      onBookUpdated(latest);

      if (replanOutline) {
        setAdapting(true);
        const adapted = await api.adaptOutline(book.id, {
          userNote: cleaned
            ? studyText(book, `请严格按新的限定要求调整尚未生成的章节目录：${cleaned}`, `Apply these requirements to chapters that have not yet been generated: ${cleaned}`)
            : studyText(book, '请结合当前已挂载材料重新整理尚未生成的章节目录。', 'Reorganize the remaining chapters using the current sources.'),
        });
        latest = adapted.book;
        onBookUpdated(latest);
        onToast(adapted.summary || t('已保存限定要求并重排未生成章节（已有笔记完整保留）。', 'Updated the outline. Existing notes are unchanged.'));
      } else {
        onToast(cleaned ? t('已更新本书限定要求，后续生成立即生效。', 'New lessons will use these requirements.') : t('已清除本书限定要求。', 'Requirements cleared.'));
      }
      setEditing(false);
    } catch (err) {
      onToast(err instanceof Error ? err.message : t('保存限定要求失败，请稍后重试。', 'Could not save the requirements. Try again.'));
    } finally {
      setSaving(false);
      setAdapting(false);
    }
  }

  if (!editing) {
    const hasDirective = Boolean(book.focusDirective?.trim());
    return (
      <div className="sidebar__directive">
        <button
          type="button"
          className={`sidebar__directive-btn${hasDirective ? ' has-value' : ''}`}
          onClick={() => setEditing(true)}
          title={hasDirective ? `${t('限定要求：', 'Requirements: ')}${book.focusDirective}` : t('设置限定要求（聚焦范围、排除内容或考纲口径）', 'Set the scope, exclusions or syllabus requirements')}
        >
          <SlidersHorizontal size={12} />
          <span className="sidebar__directive-text">
            {hasDirective ? `${t('要求', 'Scope')} · ${book.focusDirective}` : t('添加限定要求…', 'Add requirements…')}
          </span>
        </button>
      </div>
    );
  }

  return (
    <div className="sidebar__directive-editor">
      <div className="sidebar__directive-head">
        <span>{t('限定要求', 'Requirements')}</span>
        <button
          type="button"
          className="icon-btn"
          style={{ width: 20, height: 20 }}
          onClick={() => {
            setDraft(book.focusDirective ?? '');
            setEditing(false);
          }}
          aria-label={t('取消编辑限定要求', 'Cancel editing requirements')}
          disabled={saving || adapting}
        >
          <X size={12} />
        </button>
      </div>
      <input
        ref={inputRef}
        type="text"
        className="text-input sidebar__directive-input"
        value={draft}
        maxLength={600}
        disabled={saving || adapting}
        placeholder={t('例：只讲核心推导和例题，不扩写历史背景', 'e.g. Just the derivation and examples')}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            void handleSave(false);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            setDraft(book.focusDirective ?? '');
            setEditing(false);
          }
        }}
      />
      <div className="sidebar__directive-actions">
        <button
          type="button"
          className="primary-btn sidebar__directive-save"
          disabled={saving || adapting}
          onClick={() => void handleSave(false)}
        >
          {saving && !adapting ? <Loader2 size={12} className="spin" /> : <Check size={12} />}
          {t('保存', 'Save')}
        </button>
        <button
          type="button"
          className="secondary-btn sidebar__directive-replan"
          disabled={saving || adapting}
          onClick={() => void handleSave(true)}
          title={t('保存并重排尚未生成的章节目录，已有笔记完整保留', 'Save and reorganize the remaining chapters without changing your notes')}
        >
          {adapting ? <Loader2 size={12} className="spin" /> : <RefreshCw size={11} />}
          {t('保存并重排目录', 'Save & replan')}
        </button>
      </div>
    </div>
  );
}

interface SidebarUncoveredNoticeProps {
  book: Book;
  onBookUpdated: (book: Book) => void;
  onToast: (message: string) => void;
}

export function SidebarUncoveredNotice({
  book,
  onBookUpdated,
  onToast,
}: SidebarUncoveredNoticeProps) {
  useLanguage();
  const [dismissedBookId, setDismissedBookId] = useState<string | null>(null);
  const [adapting, setAdapting] = useState(false);

  const uncoveredTitles = useMemo(() => unassignedSources(book).map(s => s.title), [book.chapters, book.sources, book.learningMode]);

  if (uncoveredTitles.length === 0 || dismissedBookId === book.id) {
    return null;
  }

  async function handleIncludeUncovered() {
    setAdapting(true);
    try {
      const res = await api.adaptOutline(book.id, {
        userNote: studyText(book, '请按资料清单中尚未分配的用户资料编号，将它们纳入合理章节。必要时新增章节，保留已有笔记及其资料关联。', 'Assign unassigned sources to relevant chapters by ID. Add chapters if necessary. Preserve existing notes and their sources.'),
      });
      onBookUpdated(res.book);
      const left = unassignedSources(res.book).length;
      onToast(left ? t(`目录已调整，还有 ${left} 份资料未分配到章节。`, `Outline updated. Unassigned sources: ${left}.`) : t('所有上传资料都已分配到章节。', 'All uploaded sources have been assigned.'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : t('补充目录失败，请重试。', 'Could not update the outline. Try again.'));
    } finally {
      setAdapting(false);
    }
  }

  return (
    <div className="sidebar__uncovered" role="status">
      <div className="sidebar__uncovered-head">
        <AlertCircle size={13} />
        <span>{t(`有 ${uncoveredTitles.length} 份资料未分配到章节`, `Unassigned sources: ${uncoveredTitles.length}`)}</span>
        <button
          type="button"
          className="icon-btn"
          style={{ width: 18, height: 18 }}
          aria-label={t('忽略提示', 'Dismiss')}
          onClick={() => setDismissedBookId(book.id)}
        >
          <X size={11} />
        </button>
      </div>
      <div className="sidebar__uncovered-list" title={uncoveredTitles.slice(0, 8).join('、')}>
        {uncoveredTitles.slice(0, 5).join('、')}
      </div>
      <button
        type="button"
        className="link-btn sidebar__uncovered-btn"
        disabled={adapting}
        onClick={() => void handleIncludeUncovered()}
      >
        {adapting ? <Loader2 size={11} className="spin" /> : null}
        {adapting ? t('正在调整目录…', 'Updating…') : t('补入章节目录', 'Add to outline')}
      </button>
    </div>
  );
}

interface QuickAddChapterItemProps {
  bookId: string;
  onChapterAdded: (book: Book, chapter: Chapter) => void;
  onToast: (message: string) => void;
}

/**
 * Matches the exact width, padding, border-radius, and visual scale of `.toc-item`
 * and sits directly at the bottom of the chapter list column.
 */
export function QuickAddChapterItem({
  bookId,
  onChapterAdded,
  onToast,
}: QuickAddChapterItemProps) {
  useLanguage();
  const [open, setOpen] = useState(false);
  const [direction, setDirection] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setOpen(false);
    setDirection('');
    setSubmitting(false);
  }, [bookId]);

  useEffect(() => {
    if (open) {
      inputRef.current?.focus();
    }
  }, [open]);

  function handleCancel() {
    abortRef.current?.abort();
    abortRef.current = null;
    setSubmitting(false);
    setOpen(false);
    setDirection('');
  }

  async function submitDirection() {
    const clean = direction.trim();
    if (!clean || submitting) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setSubmitting(true);
    try {
      const res = await api.addChapter(bookId, clean, controller.signal);
      setDirection('');
      setOpen(false);
      onChapterAdded(res.book, res.chapter);
      onToast(t(`已规划第 ${res.chapter.index} 章《${res.chapter.title}》，点击即可开始讲解。`, `Open chapter ${res.chapter.index}, “${res.chapter.title}”, to start studying.`));
    } catch (err) {
      if (controller.signal.aborted) {
      onToast(t('已取消新章规划。', 'Chapter planning canceled.'));
      } else {
        onToast(err instanceof Error ? err.message : t('规划新章节失败，请检查 AI 连接后重试。', 'Could not plan the new chapter. Check your connection and try again.'));
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      setSubmitting(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    await submitDirection();
  }

  if (!open) {
    return (
      <li>
        <button
          type="button"
          className="toc-item toc-item--add"
          onClick={() => setOpen(true)}
          title={t('说明想补充的主题，在目录末尾新增一章', 'Add a chapter on a topic you choose')}
          aria-label={t('新增章节', 'Add chapter')}
        >
          <span className="toc-num toc-num--add">
            <Plus size={14} />
          </span>
          <div className="toc-body">
            <div className="toc-title">{t('新增章节', 'Add chapter')}</div>
          </div>
        </button>
      </li>
    );
  }

  return (
    <li className="toc-add-form-wrap">
      <form className="toc-add-form" onSubmit={(e) => void handleSubmit(e)}>
        <div className="toc-add-form__label">{t('想补充什么方向？', 'What should this chapter cover?')}</div>
        <textarea
          ref={inputRef}
          rows={2}
          className="text-area toc-add-form__textarea"
          value={direction}
          maxLength={500}
          disabled={submitting}
          placeholder={t('例如：补一章实战排错，配两道典型例题…', 'e.g. Troubleshooting with two worked examples…')}
          onChange={(e) => setDirection(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void submitDirection();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              handleCancel();
            }
          }}
        />
        <div className="toc-add-form__actions">
          <button
            type="submit"
            className="primary-btn toc-add-form__submit"
            disabled={submitting || !direction.trim()}
          >
            {submitting ? <Loader2 size={12} className="spin" /> : <Sparkles size={12} />}
            {submitting ? t('规划中…', 'Planning…') : t('生成新章', 'Add chapter')}
          </button>
          <button
            type="button"
            className="secondary-btn toc-add-form__cancel"
            onClick={handleCancel}
          >
            {t('取消', 'Cancel')}
          </button>
        </div>
      </form>
    </li>
  );
}

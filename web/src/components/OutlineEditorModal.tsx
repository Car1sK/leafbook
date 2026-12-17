import { useState } from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2, X } from 'lucide-react';
import { deletionVersion, outlineSnapshot } from '../../../server/src/outline-snapshot';
import { api } from '../lib/api';
import { confirmDeletion } from '../lib/confirm-deletion';
import { useEscapeStack } from '../lib/useEscapeStack';
import type { Book } from '../types';

interface OutlineEditorModalProps {
  book: Book;
  open: boolean;
  onSaved: (book: Book) => void;
  onClose: () => void;
}

interface EditableChapter {
  id?: string;
  title: string;
  summary: string;
  keyConcepts: string[];
}

export function OutlineEditorModal(props: OutlineEditorModalProps) {
  return props.open ? <OutlineForm key={props.book.id} {...props} /> : null;
}

function OutlineForm({ book, onSaved, onClose }: OutlineEditorModalProps) {
  const [baseOutline] = useState(() => outlineSnapshot(book));
  const [title, setTitle] = useState(book.title);
  const [overview, setOverview] = useState(book.overview);
  const [chapters, setChapters] = useState<EditableChapter[]>(() =>
    book.chapters.map(({ id, title, summary, keyConcepts }) => ({ id, title, summary, keyConcepts })),
  );
  const [removed, setRemoved] = useState<Array<{ id: string; snapshot: string }>>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEscapeStack(true, onClose, 30);

  function moveChapter(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= chapters.length) return;
    const next = [...chapters];
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item!);
    setChapters(next);
  }

  function removeChapter(index: number) {
    if (chapters.length <= 1) return;
    const id = chapters[index]?.id;
    if (id) {
      const chapter = book.chapters.find(ch => ch.id === id);
      if (!chapter) {
        setError('目录已变化，请刷新后重新编辑。');
        return;
      }
      const snapshot = confirmDeletion(chapter);
      if (!snapshot) return;
      setRemoved([...removed, { id, snapshot }]);
    }
    setChapters(chapters.filter((_, idx) => idx !== index));
  }

  function addChapter() {
    setChapters([...chapters, { title: '', summary: '', keyConcepts: [] }]);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) {
      setError('书名不能为空。');
      return;
    }
    const blank = chapters.findIndex(ch => !ch.title.trim());
    if (blank >= 0) {
      setError(`第 ${blank + 1} 章标题不能为空。`);
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const res = await api.updateOutline(book.id, {
        baseOutline,
        deleteChapters: await Promise.all(removed.map(async ({ id, snapshot }) => ({
          id, confirmed: true as const, version: await deletionVersion(snapshot),
        }))),
        title: title.trim(),
        overview: overview.trim(),
        chapters: chapters.map(ch => ({
          ...ch, title: ch.title.trim(), summary: ch.summary.trim() || '点击进入生成本章讲解。',
        })),
      });
      onSaved(res.book);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存目录失败。');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <form
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-label="编辑书本目录"
        onSubmit={(e) => void handleSave(e)}
      >
        <div className="modal-card__head">
          <h2>编辑书本目录</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
            <X size={16} />
          </button>
        </div>

        <div className="modal-card__body">
          <div>
            <label className="field-label" htmlFor="edit-book-title">书名</label>
            <input
              id="edit-book-title"
              className="text-input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
            />
          </div>
          <div>
            <label className="field-label" htmlFor="edit-book-overview">全书简介</label>
            <textarea
              id="edit-book-overview"
              className="text-area"
              rows={2}
              value={overview}
              onChange={(e) => setOverview(e.target.value)}
            />
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 4 }}>
            <span className="field-label" style={{ margin: 0 }}>章节列表（改名或调序不会影响已生成的讲解和追问）</span>
            <button type="button" className="secondary-btn" onClick={addChapter} style={{ padding: '4px 10px', fontSize: 12.5 }}>
              <Plus size={13} /> 新增一章
            </button>
          </div>

          {chapters.map((ch, idx) => (
            <div className="outline-row" key={ch.id ?? `new-${idx}`}>
              <div className="outline-row__head">
                <span className="outline-row__idx">{String(idx + 1).padStart(2, '0')}</span>
                <input
                  className="text-input"
                  style={{ padding: '6px 10px', fontSize: 13.5 }}
                  value={ch.title}
                  onChange={(e) => {
                    const next = [...chapters];
                    next[idx] = { ...ch, title: e.target.value };
                    setChapters(next);
                  }}
                  placeholder="输入章节标题"
                  required
                />
                <button type="button" className="icon-btn" onClick={() => moveChapter(idx, -1)} disabled={idx === 0} title="上移">
                  <ArrowUp size={14} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => moveChapter(idx, 1)}
                  disabled={idx === chapters.length - 1}
                  title="下移"
                >
                  <ArrowDown size={14} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => removeChapter(idx)}
                  disabled={chapters.length <= 1}
                  title={ch.id ? '删除整章及全部讲解与追问' : '移除新增章节'}
                >
                  <Trash2 size={14} />
                </button>
              </div>
              <input
                className="text-input"
                style={{ padding: '6px 10px', fontSize: 12.5 }}
                value={ch.summary}
                onChange={(e) => {
                  const next = [...chapters];
                  next[idx] = { ...ch, summary: e.target.value };
                  setChapters(next);
                }}
                placeholder="一句话概括本章核心内容"
              />
            </div>
          ))}

          {error && <div className="note-box is-error">{error}</div>}
        </div>

        <div className="modal-card__foot">
          <button type="button" className="secondary-btn" onClick={onClose}>
            取消
          </button>
          <button type="submit" className="primary-btn" disabled={saving}>
            {saving ? '保存中…' : '保存目录'}
          </button>
        </div>
      </form>
    </div>
  );
}

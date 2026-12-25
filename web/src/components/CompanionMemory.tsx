import { useEffect, useRef, useState } from 'react';
import { Brain, Check, ChevronDown, Pencil, Search, X } from 'lucide-react';
import { memoryLimit, type MemoryPreview } from '../../../server/src/shared/companion';
import { companionApi } from '../lib/companion';
import { t, useLanguage } from '../lib/language';

type Props = {
  startOpen: boolean;
  previous?: string[];
  busy: boolean;
  onChange: (memory?: string[]) => void;
  onPending: (pending: boolean) => void;
};

export function CompanionMemory({ startOpen, previous, busy, onChange, onPending }: Props) {
  useLanguage();
  const [open, setOpen] = useState(startOpen);
  const [notes, setNotes] = useState<MemoryPreview>();
  const [selected, setSelected] = useState<number[]>([]);
  const [editing, edit] = useState<number>();
  const [query, search] = useState('');
  const [paste, setPaste] = useState(false);
  const [text, setText] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const job = useRef<AbortController | null>(null);
  const disabled = busy || loading;

  function update(data: MemoryPreview, ids: number[]) {
    setNotes(data);
    const checked = ids.filter((i) => !!data.items[i]?.trim());
    setSelected(checked);
    const values = checked.map((i) => data.items[i]!.trim());
    onChange(values.length ? values : undefined);
  }
  function show(data: MemoryPreview, keep: string[] = []) {
    // Retain only the notes the reader checked when switching between pasted and local lists.
    const picked = Array.from(new Set(keep.map((text) => text.trim()).filter(Boolean)));
    const items = picked.length
      ? [...picked, ...data.items.filter((item) => !picked.includes(item))]
      : data.items;
    update(
      { ...data, items },
      picked.map((_, i) => i),
    );
    edit(undefined);
    setError('');
    setPaste(false);
    setText('');
    search('');
    setOpen(true);
  }
  async function read(source: 'codex' | 'text') {
    if (job.current || busy) return;
    const controller = new AbortController();
    job.current = controller;
    setLoading(true);
    onPending(true);
    setError('');
    setOpen(true);
    try {
      const result = await companionApi.memory(
        source === 'codex' ? { source } : { source, text },
        controller.signal,
      );
      if (!controller.signal.aborted) {
        show(
          result,
          selected.map((i) => notes!.items[i]!),
        );
        if (!result.items.length) setPaste(true);
      }
    } catch (e) {
      if (!controller.signal.aborted) {
        setError(e instanceof Error ? e.message : t('请粘贴一段记忆。', 'Paste some notes instead.'));
        setPaste(true);
      }
    } finally {
      if (job.current === controller) {
        job.current = null;
        setLoading(false);
        onPending(false);
      }
    }
  }

  useEffect(() => {
    // The memory-only panel is mounted only by the reader's explicit click.
    let active = true;
    if (startOpen)
      queueMicrotask(() => {
        if (active) void read('codex');
      });
    return () => {
      active = false;
      job.current?.abort();
      job.current = null;
    };
  }, []);

  const key = query.trim().toLocaleLowerCase();
  const visible =
    notes?.items
      .map((text, index) => ({ text, index }))
      .filter(
        ({ text, index }) =>
          editing === index || (!!text.trim() && (!key || text.toLocaleLowerCase().includes(key))),
      ) ?? [];
  const hidden = selected.filter((i) => !open || paste || !visible.some((v) => v.index === i));
  const count = selected.length;
  function toggle(i: number) {
    if (!notes) return;
    if (editing === i) edit(undefined);
    update(notes, selected.includes(i) ? selected.filter((k) => k !== i) : [...selected, i]);
  }

  return (
    <section className="companion-memory" aria-label={t('Agent 记忆', 'Agent memory')}>
      <div className="companion-tools">
        <button
          type="button"
          className="link-btn"
          aria-expanded={open}
          disabled={disabled}
          onClick={() => {
            if (!open && !notes && !paste) void read('codex');
            else setOpen(!open);
          }}
          title={t('仅在本机读取 Codex 记忆摘要', 'Read the Codex summary locally')}
        >
          <Brain size={15} />
          {open ? t('收起记忆', 'Hide notes') : t('选择记忆', 'Choose notes')}
          <ChevronDown size={13} />
        </button>
        {count > 0 ? (
          <>
            <small>{t(`已选 ${count} / ${memoryLimit}`, `${count} of ${memoryLimit} selected`)}</small>
            <button
              type="button"
              className="link-btn"
              disabled={disabled}
              onClick={() => {
                if (notes) update(notes, []);
                edit(undefined);
              }}
            >
              {t('清空选择', 'Clear selection')}
            </button>
          </>
        ) : previous?.length ? (
          <button
            type="button"
            className="link-btn"
            disabled={disabled}
            onClick={() => show(notes ?? { items: [], truncated: false, redactions: 0 }, previous)}
          >
            {t('沿用上次选择', 'Reuse last selection')}
          </button>
        ) : null}
        {!open && !count && (
          <button
            type="button"
            className="link-btn"
            disabled={disabled}
            onClick={() => {
              setPaste(true);
              setOpen(true);
            }}
          >
            {t('粘贴记忆', 'Paste notes')}
          </button>
        )}
        {loading && (
          <button type="button" className="link-btn" onClick={() => job.current?.abort()}>
            <X size={13} />
            {t('停止读取', 'Stop loading')}
          </button>
        )}
      </div>
      {open && (
        <div className="companion-memo-body">
          <div className="companion-row">
            {!paste && !!notes?.items.length && (
              <label className="companion-filter">
                <Search size={14} />
                <input
                  type="search"
                  className="text-input"
                  disabled={disabled}
                  aria-label={t('搜索记忆', 'Search notes')}
                  placeholder={t('搜项目、关键词…', 'Search projects or topics…')}
                  value={query}
                  onChange={(e) => search(e.target.value)}
                />
              </label>
            )}
            {loading ? (
              <small role="status">{t('在本机读取记忆摘要…', 'Reading local notes…')}</small>
            ) : (
              <div className="companion-tools">
                <button
                  type="button"
                  className="link-btn"
                  disabled={disabled}
                  onClick={() => void read('codex')}
                >
                  {notes && !paste
                    ? t('重读本机记忆', 'Reload local notes')
                    : t('读取本机 Codex 记忆', 'Read local Codex notes')}
                </button>
                <button
                  type="button"
                  className="link-btn"
                  disabled={disabled}
                  onClick={() => {
                    setPaste(!paste);
                    setError('');
                  }}
                >
                  {paste ? t('取消粘贴', 'Cancel paste') : t('粘贴记忆', 'Paste notes')}
                </button>
              </div>
            )}
          </div>
          {!!error && (
            <small role="alert" className="companion-error">
              {error}
            </small>
          )}
          {paste && (
            <>
              <textarea
                className="text-input"
                disabled={disabled}
                maxLength={100000}
                rows={3}
                aria-label={t('粘贴记忆', 'Paste memory')}
                value={text}
                placeholder={t(
                  '粘贴其他 Agent 的记忆，一条一行。',
                  'Paste notes from another agent, one per line.',
                )}
                onChange={(e) => setText(e.target.value)}
              />
              <button
                type="button"
                className="secondary-btn"
                disabled={disabled || !text.trim()}
                onClick={() => void read('text')}
              >
                {t('预览粘贴的记忆', 'Preview pasted notes')}
              </button>
            </>
          )}
          {!loading && notes && (
            <>
              <small>
                {notes.items.length
                  ? t(
                      '仅发送勾选项，点击铅笔可改写。',
                      'Only checked notes are sent. Use the pencil to edit them.',
                    )
                  : t('没有可用记忆，请粘贴相关内容。', 'No usable notes. Paste some instead.')}
                {notes.redactions ? t(' 已遮盖部分敏感内容。', ' Some sensitive details were masked.') : ''}
                {notes.truncated ? t(' 只显示部分内容。', ' Some content was shortened.') : ''}
              </small>
              {!paste && (
                <div className="companion-memory-list">
                  {visible.map(({ text: item, index: i }) => {
                    const checked = selected.includes(i);
                    return (
                      <div key={i} className="companion-note">
                        <label className="companion-option">
                          <input
                            type="checkbox"
                            aria-label={t(`选择记忆 ${i + 1}`, `Select note ${i + 1}`)}
                            checked={checked}
                            disabled={disabled || !item.trim() || (!checked && count >= memoryLimit)}
                            onChange={() => toggle(i)}
                          />
                          {editing === i ? (
                            t(`记忆 ${i + 1}`, `Note ${i + 1}`)
                          ) : (
                            <span>{item || t('空白记忆', 'Blank note')}</span>
                          )}
                        </label>
                        {(checked || editing === i) && (
                          <button
                            className="link-btn"
                            type="button"
                            disabled={disabled}
                            aria-label={
                              editing === i
                                ? t('完成编辑', 'Finish editing')
                                : t(`编辑记忆 ${i + 1}`, `Edit note ${i + 1}`)
                            }
                            onClick={() => edit(editing === i ? undefined : i)}
                          >
                            {editing === i ? <Check size={15} /> : <Pencil size={14} />}
                          </button>
                        )}
                        {editing === i && (
                          <textarea
                            autoFocus
                            aria-label={t(`记忆 ${i + 1} 内容`, `Note ${i + 1} text`)}
                            className="text-input"
                            rows={2}
                            value={item}
                            disabled={disabled}
                            maxLength={480}
                            onBlur={() => {
                              if (!item.trim()) edit(undefined);
                            }}
                            onChange={(e) =>
                              update(
                                {
                                  ...notes,
                                  items: notes.items.map((s, j) =>
                                    i === j ? e.target.value.replace(/[\r\n]+/g, ' ') : s,
                                  ),
                                },
                                checked ? selected : [...selected, i],
                              )
                            }
                          />
                        )}
                      </div>
                    );
                  })}
                  {!visible.length && key && (
                    <small role="status">
                      {t('没有匹配的记忆，换个词试试。', 'No matches. Try another keyword.')}
                    </small>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}
      {hidden.length > 0 && notes && (
        <div className="companion-chosen">
          {hidden.map((i) => (
            <button
              key={i}
              type="button"
              className="link-btn"
              disabled={disabled}
              title={t('取消选择', 'Deselect')}
              aria-label={t(`取消选择记忆 ${i + 1}`, `Deselect note ${i + 1}`)}
              onClick={() => toggle(i)}
            >
              <span>{notes.items[i]}</span>
              <X size={12} />
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

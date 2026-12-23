import { t, useLanguage } from '../lib/language';
import { useEffect, useRef, useState } from 'react';
import { BookOpen, X } from 'lucide-react';
import { api, type ConceptSelection } from '../lib/api';

type Props = {
  bookId: string;
  value?: ConceptSelection;
  onChange: (selection?: ConceptSelection) => void;
};

export function ConceptPicker(props: Props) {
  useLanguage();
  const [open, setOpen] = useState(false);
  const chosen = props.value?.labels;
  return (
    <div className="concept-picker">
      <button
        type="button"
        className="link-btn"
        aria-haspopup="dialog"
        title={chosen?.join(t('、', ', '))}
        onClick={() => setOpen(true)}
      >
        <BookOpen size={13} /> {chosen ? t(`已选 ${chosen.length} 个概念`, `${chosen.length} ${chosen.length === 1 ? 'concept' : 'concepts'} selected`) : t('引用其他书', 'Use another book')}
      </button>
      {chosen && (
        <button type="button" className="icon-btn" aria-label={t('清除所选概念', 'Clear selected concepts')} onClick={() => props.onChange()}>
          <X size={13} />
        </button>
      )}
      {open && <ConceptDialog {...props} close={() => setOpen(false)} />}
    </div>
  );
}

function ConceptDialog({ bookId, value, onChange, close }: Props & { close: () => void }) {
  const language = useLanguage();
  const ref = useRef<HTMLDialogElement>(null);
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof api.conceptPreview>>>();
  const [error, setError] = useState<string | Parameters<typeof t> | null>(null);
  const [sourceId, setSourceId] = useState('');
  const [labels, setLabels] = useState<string[]>([]);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    const controller = new AbortController();
    void api
      .conceptPreview(bookId, controller.signal)
      .then(data => {
        if (controller.signal.aborted) return;
        setPreview(data);
        const old = data.ticket === value?.ticket ? data.books.find(b => b.id === value.sourceId) : undefined;
        setSourceId(old?.id ?? data.books[0]?.id ?? '');
        setLabels(old ? value!.labels.filter(label => old.concepts.includes(label)) : []);
      })
      .catch(err => {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : ['无法读取可选概念。', 'Couldn’t load the available concepts.']);
      });
    return () => {
      controller.abort();
      dialog.close();
    };
  }, [bookId, value]);
  const source = preview?.books.find(b => b.id === sourceId);
  return (
    <dialog ref={ref} className="modal-card concept-dialog" aria-labelledby="concept-heading" onCancel={close}>
      <div className="modal-card__head">
        <h2 id="concept-heading">{t('为这次提问选概念', 'Choose concepts for this question')}</h2>
        <button type="button" className="icon-btn" aria-label={t('关闭', 'Close')} onClick={close}>
          <X size={16} />
        </button>
      </div>
      <div className="modal-card__body">
        {error ? (
          <span role="alert">{typeof error === 'string' ? error : t(...error)}</span>
        ) : !preview ? (
          t('正在读取…', 'Loading…')
        ) : !source ? (
          t('暂无可选概念。只有在其他深学或速查书中标为「已懂」的章节，才会显示在这里。', 'No concepts available yet. Mark chapters as understood in other Deep study or Quick lookup books to see them here.')
        ) : (
          <>
            <label className="field-label" htmlFor="concept-source">
              {t('从哪本书选', 'Choose a book')}
            </label>
            <select
              id="concept-source"
              className="text-input"
              value={sourceId}
              onChange={e => {
                setSourceId(e.target.value);
                setLabels([]);
              }}
            >
              {preview.books.map(b => (
                <option key={b.id} value={b.id}>
                  {b.title}
                </option>
              ))}
            </select>
            <div className="concept-options" role="group" aria-label={t('可选概念', 'Available concepts')}>
              {source.concepts.map(label => (
                <label key={label}>
                  <input
                    type="checkbox"
                    checked={labels.includes(label)}
                    disabled={labels.length >= 4 && !labels.includes(label)}
                    onChange={e =>
                      setLabels(e.target.checked ? [...labels, label] : labels.filter(v => v !== label))
                    }
                  />
                  {label}
                </label>
              ))}
            </div>
            <div className="field-hint">
              {language === 'en' ? (
                <>Only the selected concept names (up to 4) go to <strong>{preview.to}</strong> with this question. The book’s title, notes and missed questions stay private.</>
              ) : (
                <>仅将勾选的概念名（最多 4 个）随本次提问发给 <strong>{preview.to}</strong>，不会发送那本书的标题、笔记或错题。</>
              )}
            </div>
          </>
        )}
      </div>
      <div className="modal-card__foot">
        <button type="button" className="secondary-btn" onClick={close}>
          {t('取消', 'Cancel')}
        </button>
        <button
          type="button"
          className="primary-btn"
          disabled={!labels.length || !preview || !source}
          onClick={() => {
            if (preview && source) {
              onChange({ ticket: preview.ticket, sourceId, labels });
              close();
            }
          }}
        >
          {t('仅这次使用', 'Use once')}
        </button>
      </div>
    </dialog>
  );
}

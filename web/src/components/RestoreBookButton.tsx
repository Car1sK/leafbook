import { useRef, useState } from 'react';
import { Loader2, Upload } from 'lucide-react';
import { api } from '../lib/api';
import { t, useLanguage } from '../lib/language';
import type { Book } from '../types';

export function RestoreBookButton({ beginRestore }: { beginRestore: () => (book: Book) => void }) {
  useLanguage();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function restore(file: File) {
    const onRestored = beginRestore();
    setBusy(true);
    setError(null);
    try {
      const { book } = await api.restoreBookBackup(file);
      onRestored(book);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <input ref={input} hidden type="file" accept=".json,application/json" onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (file) void restore(file);
      }} />
      <button type="button" className="secondary-btn" disabled={busy} onClick={() => input.current?.click()}
        title={t('选择单书 JSON 备份，恢复为新书。原书不受影响，本地源码只保留备份中的内容。', 'Restore a single-book JSON backup as a new book. The original stays intact. Only source code in the backup is restored.')}>
        {busy ? <><Loader2 size={13} className="spin" /> {t('正在恢复…', 'Restoring…')}</> : <><Upload size={13} /> {t('恢复备份', 'Restore backup')}</>}
      </button>
      {error !== null && <div role="alert" className="inline-banner is-error" style={{ flexBasis: '100%' }}>
        {error || t('恢复失败，请检查备份文件。', 'Could not restore the book. Check your backup file.')}
      </div>}
    </>
  );
}

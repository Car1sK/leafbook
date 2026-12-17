import { useRef, useState } from 'react';
import { Loader2, Upload } from 'lucide-react';
import { api } from '../lib/api';
import type { Book } from '../types';

export function RestoreBookButton({ onRestored }: { onRestored: (book: Book) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function restore(file: File) {
    setBusy(true);
    setError('');
    try {
      const { book } = await api.restoreBookBackup(file);
      onRestored(book);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '恢复失败，请检查备份文件。');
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
        title="选择单书 JSON 备份，恢复为新书。原书不受影响，本地源码只保留备份中的内容。">
        {busy ? <><Loader2 size={13} className="spin" /> 正在恢复…</> : <><Upload size={13} /> 恢复备份</>}
      </button>
      {error && <div role="alert" className="inline-banner is-error" style={{ flexBasis: '100%' }}>{error}</div>}
    </>
  );
}

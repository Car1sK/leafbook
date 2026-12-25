import { useEffect, useState } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import type { CompanionProject, TranscriptPreview } from '../../../server/src/shared/companion';
import { companionApi } from '../lib/companion';
import { t, useLanguage } from '../lib/language';

export function FollowLink({
  projectId,
  multiple,
  link,
  open,
  following,
  setFollowing,
  busy,
  checking,
  reload,
  cancel,
}: {
  projectId: string;
  multiple: boolean;
  busy: boolean;
  checking: boolean;
  reload: () => void;
  cancel: () => void;
  link: CompanionProject['links'][number];
  open: (data: TranscriptPreview) => void;
  following: boolean;
  setFollowing: (next: boolean) => void;
}) {
  useLanguage();
  const [pending, setPending] = useState<TranscriptPreview>();
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!following) {
      setPending(undefined);
      return;
    }
    if (pending) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number | undefined;
    async function check() {
      try {
        if (document.visibilityState !== 'visible') return;
        const data = await companionApi.preview(
          { source: 'codex', threadId: link.threadId, projectId, after: link.lastMessage },
          signal,
        );
        if (signal.aborted) return;
        setError(false);
        if (data.messages.length && data.messages.at(-1)!.id !== link.lastMessage) setPending(data);
      } catch {
        if (!signal.aborted) {
          setFollowing(false);
          setError(true);
        }
      } finally {
        if (!signal.aborted) timer = window.setTimeout(check, 60_000);
      }
    }
    void check();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [projectId, link, following, pending]);
  return (
    <div className="companion-tools companion-watch">
      <button
        type="button"
        title={t(
          `当前 Codex 会话 · ${link.threadId.slice(-8)}`,
          `Current Codex chat · ${link.threadId.slice(-8)}`,
        )}
        disabled={busy && !checking}
        className={pending ? 'primary-btn' : 'secondary-btn'}
        onClick={() => (checking ? cancel() : pending ? open(pending) : reload())}
      >
        {checking ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}
        {checking
          ? t('停止读取', 'Cancel')
          : pending
            ? t('预览新增对话', 'Preview new messages')
            : t('读取新消息', 'Load updates')}
        {multiple && !checking && <span aria-hidden="true">· {link.threadId.slice(-8)}</span>}
      </button>
      {error && (
        <small role="status">
          {t('读取失败，已停止跟随。', 'Couldn’t read the chat. Following is off.')}
        </small>
      )}
    </div>
  );
}

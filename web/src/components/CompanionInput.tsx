import { useEffect, useRef, useState } from 'react';
import { FileText, Loader2, RefreshCw, Unlink, Upload } from 'lucide-react';
import type {
  CompanionProject,
  CompanionResult,
  CompanionTarget,
  TranscriptPreview,
} from '../../../server/src/shared/companion';
import { maxExcerpt } from '../../../server/src/shared/companion';
import { companionApi, speaker } from '../lib/companion';

type Props = {
  project?: CompanionProject;
  incoming?: TranscriptPreview;
  target?: CompanionTarget;
  onSettings: () => void;
  onAnalysis: (value: CompanionResult) => void;
  onUnlink: (project: CompanionProject) => void;
  onTargetChange: () => void;
  onWorking: (busy: boolean) => void;
};
const idPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function recent(data: TranscriptPreview, lastMessage?: string) {
  const seen = data.messages.findIndex((m) => m.id === lastMessage);
  let left = maxExcerpt;
  const next = new Set<string>();
  for (let i = data.messages.length - 1; i > seen && next.size < 8; i--) {
    const m = data.messages[i]!;
    if (m.text.length > left && next.size) break;
    next.add(m.id);
    left -= m.text.length;
  }
  return next;
}

export function CompanionInput({
  project,
  incoming,
  target,
  onAnalysis,
  onSettings,
  onTargetChange,
  onUnlink,
  onWorking,
}: Props) {
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [source, setSource] = useState<'text' | 'codex'>(project?.links.length ? 'codex' : 'text');
  const [thread, setThread] = useState(project?.links[0]?.threadId ?? '');
  const [focus, setFocus] = useState('');
  const [remember, setRemember] = useState(true);
  const [preview, setPreview] = useState<TranscriptPreview | undefined>(incoming);
  const [selected, setSelected] = useState<Set<string>>(() =>
    incoming ? recent(incoming, project?.links[0]?.lastMessage) : new Set(),
  );
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const task = useRef<AbortController | null>(null);
  const threadId = thread.trim().toLowerCase();
  const link = project?.links.find((v) => v.threadId === threadId);
  const isCodex = source === 'codex';
  const picked =
    preview?.messages
      .filter((m) => selected.has(m.id) && m.text.trim())
      .map((m) => ({ ...m, text: m.text.trim() })) ?? [];
  const length = picked.reduce((sum, m) => sum + m.text.length, 0);

  useEffect(() => () => task.current?.abort(), []);
  async function run(action: (signal: AbortSignal) => Promise<void>) {
    if (task.current) return;
    const controller = new AbortController();
    task.current = controller;
    setBusy(true);
    onWorking(true);
    setError('');
    try {
      await action(controller.signal);
    } catch (e) {
      if (!controller.signal.aborted) {
        const message = e instanceof Error ? e.message : '读取失败，请重试。';
        setError(message);
        if (message.includes('连接已改变')) onTargetChange();
      }
    } finally {
      task.current = null;
      setBusy(false);
      onWorking(false);
    }
  }

  useEffect(() => {
    if (!preview) return;
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [!!preview]);
  const listRef = useRef<HTMLDivElement>(null);

  async function load(signal: AbortSignal) {
    const data = await companionApi.preview(
      isCodex
        ? { source: 'codex', threadId, projectId: link ? project?.id : undefined, after: link?.lastMessage }
        : { source: 'text', text },
      signal,
    );
    if (!data.messages.length) throw Error('这里还没有可读取的对话，请等待本轮完成或换一段文字。');
    setPreview(data);
    setSelected(recent(data, link?.lastMessage));
  }
  async function upload(file: File, signal: AbortSignal) {
    if (file.size > 600_000) throw Error('文件过大，请粘贴相关对话片段。');
    const content = await file.text();
    if (signal.aborted) return;
    if (!content.trim() || content.length > 100_000 || content.includes('\0') || content.includes('\uFFFD'))
      throw Error('请选择不超过 10 万字的 UTF-8 文本或 Markdown 文件。');
    setText(content);
  }
  function toggle(id: string) {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  }
  async function analyze(signal: AbortSignal) {
    if (!target || !picked.length) return;
    const result = await companionApi.analyze(
      {
        title: (!project && title.trim()) || undefined,
        projectId: project?.id,
        ticket: target.ticket,
        messages: picked,
        ...(isCodex && (remember || link)
          ? { threadId, after: link?.lastMessage, through: preview?.messages.at(-1)?.id }
          : {}),
        focus: focus.trim() || undefined,
      },
      signal,
    );
    onAnalysis(result);
  }

  return (
    <div className="companion-input">
      {!project && (
        <input
          className="text-input"
          aria-label="项目名称"
          placeholder="项目名称（可选）"
          maxLength={80}
          disabled={busy}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      )}
      {!preview ? (
        <>
          <div className="companion-row">
            <div className="segmented" role="group" aria-label="对话来源">
              {(['text', 'codex'] as const).map((key) => (
                <button
                  type="button"
                  key={key}
                  className={source === key ? 'is-active' : ''}
                  aria-pressed={source === key}
                  onClick={() => {
                    setSource(key);
                    setError('');
                  }}
                  disabled={busy}
                >
                  {key === 'text' ? '粘贴对话' : 'Codex 会话'}
                </button>
              ))}
            </div>
            {!isCodex && (
              <>
                <input
                  ref={input}
                  type="file"
                  hidden
                  accept=".md,.txt,.markdown,text/plain,text/markdown"
                  onChange={(e) => {
                    const file = e.currentTarget.files?.[0];
                    e.currentTarget.value = '';
                    if (file) void run((signal) => upload(file, signal));
                  }}
                />
                <button className="link-btn" type="button" disabled={busy} onClick={() => input.current?.click()}>
                  <Upload size={13} />
                  导入文本
                </button>
              </>
            )}
          </div>
          {isCodex ? (
            <>
              {!!project?.links.length && (
                <div className="companion-row">
                  <select
                    className="text-input"
                    aria-label="已关联的会话"
                    value={link?.threadId ?? ''}
                    disabled={busy}
                    onChange={(e) => setThread(e.target.value)}
                  >
                    <option value="">其他会话</option>
                    {project.links.map((v, i) => (
                      <option key={v.threadId} value={v.threadId}>
                        会话 {i + 1} · {v.threadId.slice(0, 8)}…{v.threadId.slice(-5)}
                      </option>
                    ))}
                  </select>
                  {link && (
                    <button
                      className="link-btn"
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void run(async (signal) => {
                          const response = await companionApi.unlink(project.id, link.threadId, signal);
                          setThread('');
                          onUnlink(response.project);
                        })
                      }
                    >
                      <Unlink size={12} />
                      解除关联
                    </button>
                  )}
                </div>
              )}
              {!link && (
                <input
                  className="text-input"
                  aria-label="Codex 会话 ID"
                  placeholder="粘贴本机 Codex 会话 ID"
                  value={thread}
                  maxLength={60}
                  onChange={(e) => {
                    setError('');
                    setThread(e.target.value);
                  }}
                  disabled={busy}
                />
              )}
              <small>只读本机已保存的最近 30 轮对话，跳过工具日志和未完成的轮次。读取失败可改用粘贴。</small>
            </>
          ) : (
            <textarea
              aria-label="对话内容"
              className="text-input companion-transcript"
              placeholder={
                '把你和 AI 的对话粘贴到这里。例如\n我：导入课件后打开很慢，该怎么办？\nAI：可以在导入时缓存所有页面。'
              }
              maxLength={100000}
              disabled={busy}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setError('');
              }}
            />
          )}
          <div className="companion-row">
            <small>预览只在本机进行，确认之后才会发送。</small>
            <button
              type="button"
              className="primary-btn"
              disabled={busy || (isCodex ? !idPattern.test(threadId) : !text.trim())}
              onClick={() => void run(load)}
            >
              {busy ? (
                <Loader2 size={14} className="spin" />
              ) : link ? (
                <RefreshCw size={14} />
              ) : (
                <FileText size={14} />
              )}
              {link ? '读取新增对话' : isCodex ? '读取并预览' : '预览对话'}
            </button>
          </div>
          {isCodex && threadId && !idPattern.test(threadId) && (
            <small role="status">请输入完整会话编号，包含连字符共 36 位。</small>
          )}
        </>
      ) : (
        <>
          <div className="companion-row">
            <strong>选择要分析的内容</strong>
            <button
              type="button"
              className="link-btn"
              disabled={busy}
              onClick={() => {
                setPreview(undefined);
                setError('');
              }}
            >
              重新选择来源
            </button>
          </div>
          <small>
            {preview.redactions ? '已自动遮盖 ' + preview.redactions + ' 处可能的敏感信息。' : ''}
            请检查剩余内容，勾选后可直接编辑。
            {preview.truncated ? '只显示最近的片段。' : ''}
            {link && !selected.size ? '当前没有选中新段落，可手动勾选。' : ''}
            {link && !preview.messages.some((m) => m.id === link.lastMessage)
              ? '上次位置已不在最近记录中，请核对这次要发送的段落。'
              : ''}
          </small>
          <div className="companion-parts" ref={listRef}>
            {preview.messages.map((m, i) => (
              <div key={m.id} className={'companion-part' + (selected.has(m.id) ? ' is-picked' : '')}>
                <label>
                  <input
                    type="checkbox"
                    checked={selected.has(m.id)}
                    aria-label={'选择第 ' + (i + 1) + ' 段'}
                    onChange={() => toggle(m.id)}
                    disabled={busy}
                  />
                  {speaker[m.role]} · {i + 1}
                </label>
                {selected.has(m.id) ? (
                  <textarea
                    aria-label={'第 ' + (i + 1) + ' 段内容'}
                    rows={Math.min(7, Math.ceil(m.text.length / 60) + 1)}
                    value={m.text}
                    disabled={busy}
                    onChange={(e) =>
                      setPreview({
                        ...preview,
                        messages: preview.messages.map((v) => (v.id === m.id ? { ...v, text: e.target.value } : v)),
                      })
                    }
                  />
                ) : (
                  <button type="button" className="companion-snippet" disabled={busy} onClick={() => toggle(m.id)}>
                    {m.text}
                  </button>
                )}
              </div>
            ))}
          </div>
          <input
            className="text-input"
            aria-label="想弄懂的问题"
            disabled={busy}
            maxLength={500}
            value={focus}
            onChange={(e) => setFocus(e.target.value)}
            placeholder="想弄懂哪个决定或问题？留空让 AI 找一个值得学的地方"
          />
          {isCodex && !link && (
            <label className="companion-option">
              <input
                type="checkbox"
                checked={remember}
                disabled={busy}
                onChange={(e) => setRemember(e.target.checked)}
              />
              在这个项目记住会话 ID，方便下次读取新增内容
            </label>
          )}
          <div className="companion-row">
            <small className={length > maxExcerpt ? 'companion-error' : ''}>
              {picked.length} 段 · {length.toLocaleString()} / {maxExcerpt.toLocaleString()} 字
              {target ? ' · 发送给 ' + target.label : ' · 先连接模型才能分析'}
            </small>
            {!target ? (
              <button className="secondary-btn" type="button" onClick={onSettings}>
                打开连接设置
              </button>
            ) : (
              <button
                className="primary-btn"
                type="button"
                disabled={busy || !picked.length || length > maxExcerpt}
                onClick={() => void run(analyze)}
              >
                {busy && <Loader2 size={14} className="spin" />}
                {busy ? '正在分析…' : '开始分析'}
              </button>
            )}
          </div>
          <small>仅发送选中的文字和你的问题。本机保存讲解及其引用的原话，不保存整段对话。</small>
        </>
      )}
      {busy && (
        <button type="button" className="link-btn" onClick={() => task.current?.abort()}>
          停止
        </button>
      )}
      {error && (
        <span className="companion-error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}

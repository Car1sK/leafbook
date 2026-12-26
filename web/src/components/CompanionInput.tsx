import { type ReactNode, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Brain,
  ChevronRight,
  FileText,
  History,
  Loader2,
  MessagesSquare,
  Upload,
  X,
} from 'lucide-react';
import type {
  CompanionEntry,
  CompanionProject,
  CompanionResult,
  CompanionTarget,
  RecentCodexThread,
  TranscriptPreview,
} from '../../../server/src/shared/companion';
import { maxExcerpt } from '../../../server/src/shared/companion';
import { companionApi, connectionChanged, speaker, type CompanionContextOptions } from '../lib/companion';
import { t, useLanguage, type Language } from '../lib/language';
import { CompanionContext } from './CompanionContext';

export type ImportStart = { kind: 'memory' } | { kind: 'chat'; threadId: string; preview: TranscriptPreview };
type Props = {
  project?: CompanionProject;
  history?: CompanionEntry[];
  languageControl?: ReactNode;
  explanationLanguage: Language;
  disabled: boolean;
  incoming?: ImportStart;
  previous?: string[];
  target?: CompanionTarget;
  onSettings: () => void;
  onAnalysis: (value: CompanionResult, memory?: string[], linkedThreadId?: string) => void;
  onTargetChange: () => void;
  onWorking: (busy: boolean) => void;
};

const threadPattern =
  /^(?:(?:codex:\/\/threads\/|codex resume\s+))?([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/i;

function recent(data: TranscriptPreview, lastMessage?: string, oneTurn = false) {
  const seen = data.messages.findIndex((m) => m.id === lastMessage);
  let left = maxExcerpt;
  const next = new Set<string>();
  for (let i = data.messages.length - 1; i > seen && next.size < 8; i--) {
    const m = data.messages[i]!;
    if (m.text.length > left && next.size) break;
    next.add(m.id);
    left -= m.text.length;
    if (oneTurn && m.role !== 'assistant') break;
  }
  return next;
}

export function CompanionInput({
  project,
  history = [],
  languageControl,
  explanationLanguage,
  disabled,
  incoming,
  previous,
  target,
  onAnalysis,
  onSettings,
  onTargetChange,
  onWorking,
}: Props) {
  const locale = useLanguage();
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [threadId, setThreadId] = useState(incoming?.kind === 'chat' ? incoming.threadId : '');
  const [threads, setThreads] = useState<RecentCodexThread[]>();
  const [focus, setFocus] = useState('');
  const [options, setOptions] = useState<CompanionContextOptions>({});
  const [contextBusy, setContextBusy] = useState(false);
  // Existing links allow updates, but removing one requires a fresh opt-in for that chat.
  const [linkChoices, setLinkChoices] = useState<Record<string, boolean>>(() =>
    Object.fromEntries((project?.links ?? []).map((l) => [l.threadId, false])),
  );
  const remember = linkChoices[threadId] ?? true;
  const [preview, setPreview] = useState<TranscriptPreview | undefined>(
    incoming?.kind === 'chat' ? incoming.preview : undefined,
  );
  const [onlyMemory, setOnlyMemory] = useState(incoming?.kind === 'memory');
  const link = project?.links.find((l) => l.threadId === threadId);
  const [selected, setSelected] = useState<Set<string>>(() =>
    preview ? recent(preview, link?.lastMessage) : new Set(),
  );
  const [error, setError] = useState('');
  const [working, setWorking] = useState<'preview' | 'recent' | 'analyze'>();
  const [expand, setExpand] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const task = useRef<AbortController | null>(null);
  const feedback = useRef<HTMLSpanElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const busy = !!working || disabled || contextBusy;
  const picked =
    preview?.messages
      .filter((m) => selected.has(m.id) && m.text.trim())
      .map((m) => ({ ...m, text: m.text.trim() })) ?? [];
  const length = picked.reduce((sum, m) => sum + m.text.length, 0);
  const count = length.toLocaleString(locale),
    limit = maxExcerpt.toLocaleString(locale);
  const canSend = onlyMemory ? !!options.memory?.length : !!picked.length && length <= maxExcerpt;
  const typedId = threadPattern.exec(text.trim())?.[1]?.toLowerCase();
  const inputting = !preview && !onlyMemory;
  useEffect(() => () => task.current?.abort(), []);
  useEffect(() => {
    if (error) feedback.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }, [error]);
  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
    const host = panel.current?.closest('.bookshelf-scroll');
    if (host && panel.current && panel.current.getBoundingClientRect().top < host.getBoundingClientRect().top)
      panel.current.scrollIntoView({ block: 'start', behavior: 'instant' });
  }, [inputting]);

  async function run(step: NonNullable<typeof working>, action: (signal: AbortSignal) => Promise<void>) {
    if (task.current || busy) return;
    const controller = new AbortController();
    task.current = controller;
    setWorking(step);
    onWorking(true);
    setError('');
    try {
      await action(controller.signal);
    } catch (e) {
      if (!controller.signal.aborted) {
        setError(
          e instanceof Error
            ? e.message
            : t('读取失败，请重试。', 'Couldn’t read the chat. Please try again.'),
        );
        if (connectionChanged(e)) onTargetChange();
      }
    } finally {
      task.current = null;
      setWorking(undefined);
      onWorking(false);
    }
  }

  async function load(signal: AbortSignal, content: string, id?: string) {
    const linked = project?.links.find((l) => l.threadId === id);
    const data = await companionApi.preview(
      id
        ? {
            source: 'codex',
            threadId: id,
            projectId: linked ? project?.id : undefined,
            after: linked?.lastMessage,
          }
        : { source: 'text', text: content },
      signal,
    );
    if (signal.aborted) return;
    if (!data.messages.length)
      throw Error(
        t(
          '还没有可读取的内容。可以换一段对话，或等这轮回答完成。',
          'Nothing to read yet. Try another chat or wait for the current response.',
        ),
      );
    setThreadId(id ?? '');
    setPreview(data);
    setSelected(recent(data, linked?.lastMessage));
    if (!id) setThreads(undefined);
  }
  async function upload(file: File, signal: AbortSignal) {
    if (file.size > 600000)
      throw Error(
        t('文件过大，请粘贴相关对话片段。', 'File too large. Paste the relevant messages instead.'),
      );
    const content = await file.text();
    if (signal.aborted) return;
    if (!content.trim() || content.length > 100000 || content.includes('\0') || content.includes('\uFFFD'))
      throw Error(
        t(
          '请选择不超过 10 万字的 UTF-8 文本或 Markdown 文件。',
          'Choose a UTF-8 text or Markdown file with up to 100,000 characters.',
        ),
      );
    setText(content);
    await load(signal, content);
  }
  function toggle(id: string) {
    const next = new Set(selected);
    if (!next.delete(id)) next.add(id);
    setSelected(next);
  }
  function reset() {
    setPreview(undefined);
    setSelected(new Set());
    setOnlyMemory(false);
    setThreadId('');
    setExpand(false);
    setOptions({});
    setContextBusy(false);
    setFocus('');
    setError('');
  }
  async function analyze(signal: AbortSignal) {
    if (!target || !canSend || contextBusy) return;
    const linkedThreadId = !onlyMemory && threadId && (remember || link) ? threadId : undefined;
    const result = await companionApi.analyze(
      {
        title: (!project && title.trim()) || undefined,
        projectId: project?.id,
        explanationLanguage,
        ticket: target.ticket,
        messages: picked,
        ...options,
        expandOnly: onlyMemory || expand || undefined,
        ...(linkedThreadId
          ? { threadId: linkedThreadId, after: link?.lastMessage, through: preview?.messages.at(-1)?.id }
          : {}),
        focus: focus.trim() || undefined,
      },
      signal,
    );
    if (signal.aborted) return;
    if (!result.entry || ((expand || onlyMemory || result.skipped) && !result.entry.insight)) {
      setError(
        result.skipped === 'duplicate'
          ? t(
              '这个做法已经分享过。已保留选择，可以补充背景再试。',
              'This idea was already shared. Add some context and try again.',
            )
          : t(
              '暂时没找到新方向。已保留选择，可以补充背景再试。',
              'No new direction yet. Add some context and try again.',
            ),
      );
      return;
    }
    onAnalysis(result, options.memory, linkedThreadId);
  }

  return (
    <div className="companion-input" ref={panel}>
      {inputting ? (
        <div className="companion-import">
          <textarea
            className="text-input companion-transcript"
            aria-label={t('对话内容', 'Chat text')}
            placeholder={t(
              '粘贴你和 AI 的对话，或输入本机 Codex 会话 ID',
              'Paste a chat or a local Codex chat ID',
            )}
            value={text}
            maxLength={100000}
            disabled={busy}
            onChange={(e) => {
              setText(e.target.value);
              setError('');
              setThreads(undefined);
            }}
            onPaste={(e) => {
              const content = e.clipboardData.getData('text/plain');
              if (
                text.trim() ||
                !content.trim() ||
                content.length > 100000 ||
                !content.includes('\n') ||
                threadPattern.test(content.trim())
              )
                return;
              e.preventDefault();
              setText(content);
              void run('preview', (s) => load(s, content));
            }}
            onKeyDown={(e) => {
              if (
                e.key === 'Enter' &&
                !e.nativeEvent.isComposing &&
                (e.ctrlKey || e.metaKey) &&
                text.trim()
              ) {
                e.preventDefault();
                void run('preview', (s) => load(s, text, typedId));
              }
            }}
          />
          <div className="companion-row companion-source-row">
            <div className="companion-tools">
              <button
                type="button"
                className="link-btn"
                aria-expanded={!!threads}
                disabled={busy}
                title={t('只列本机 Codex 最近的会话标题', 'List local Codex chat titles only')}
                onClick={() => {
                  if (threads) {
                    setThreads(undefined);
                    return;
                  }
                  void run('recent', async (signal) => {
                    const r = await companionApi.recent(signal);
                    if (!signal.aborted) setThreads(r.threads);
                  });
                }}
              >
                {working === 'recent' ? <Loader2 size={15} className="spin" /> : <History size={15} />}
                {t('最近会话', 'Recent chats')}
              </button>
              <input
                ref={input}
                type="file"
                hidden
                accept=".md,.txt,.markdown,text/plain,text/markdown"
                onChange={(e) => {
                  const file = e.currentTarget.files?.[0];
                  e.currentTarget.value = '';
                  if (file) void run('preview', (s) => upload(file, s));
                }}
              />
              <button
                className="link-btn"
                type="button"
                disabled={busy}
                onClick={() => input.current?.click()}
              >
                <Upload size={14} />
                {t('导入文件', 'Import file')}
              </button>
              <button
                className="link-btn"
                type="button"
                disabled={busy}
                title={t(
                  '读取本机 Codex 记忆摘要，或粘贴自己的记忆',
                  'Read local Codex notes or paste your own',
                )}
                onClick={() => {
                  setThreads(undefined);
                  setOnlyMemory(true);
                  setError('');
                }}
              >
                <Brain size={15} />
                {t('用记忆拓展', 'Explore from memory')}
              </button>
            </div>
            <button
              className="primary-btn"
              type="button"
              disabled={busy || !text.trim()}
              onClick={() => void run('preview', (s) => load(s, text, typedId))}
            >
              {working === 'preview' ? <Loader2 size={14} className="spin" /> : <FileText size={14} />}
              {typedId ? t('读取并预览', 'Load preview') : t('预览对话', 'Preview chat')}
            </button>
          </div>
          {threads && (
            <div className="companion-recent">
              <div className="companion-row">
                <strong>{t('最近的 Codex 会话', 'Recent Codex chats')}</strong>
                <button
                  className="link-btn"
                  aria-label={t('关闭最近会话', 'Close recent chats')}
                  type="button"
                  onClick={() => setThreads(undefined)}
                >
                  <X size={15} />
                </button>
              </div>
              {threads.length ? (
                <div className="companion-recent-list">
                  {threads.map((thread) => {
                    const date = new Date(thread.updatedAt * 1000).toLocaleString(locale, {
                      month: 'short',
                      day: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    });
                    return (
                      <button
                        type="button"
                        key={thread.threadId}
                        disabled={busy}
                        onClick={() => void run('preview', (s) => load(s, '', thread.threadId))}
                      >
                        <MessagesSquare size={15} />
                        <span>
                          {thread.title ||
                            t(`会话 · ${thread.threadId.slice(-8)}`, `Chat · ${thread.threadId.slice(-8)}`)}
                        </span>
                        <small>{date}</small>
                        <ChevronRight size={14} />
                      </button>
                    );
                  })}
                </div>
              ) : (
                <small role="status">
                  {t(
                    '没有可选的近期会话。可以粘贴编号或对话。',
                    'No recent chats here. Paste a chat or its ID above.',
                  )}
                </small>
              )}
            </div>
          )}
          {!!project?.links.length && (
            <div className="companion-tools companion-linked">
              {project.links.map((link) => (
                <button
                  className="link-btn"
                  type="button"
                  key={link.threadId}
                  disabled={busy}
                  onClick={() => void run('preview', (s) => load(s, '', link.threadId))}
                >
                  <MessagesSquare size={14} />
                  {t('读取新消息', 'Load updates')} · {link.threadId.slice(-8)}
                </button>
              ))}
            </div>
          )}
          <small>
            {t('预览留在本机，确认后才发送给模型。', 'Preview stays on this device until you confirm.')}
          </small>
        </div>
      ) : (
        <>
          <div className="companion-row companion-preview-head">
            <button type="button" className="link-btn" disabled={!!working || disabled} onClick={reset}>
              <ArrowLeft size={14} />
              {project ? t('更换来源', 'Change source') : t('返回导入', 'Back to import')}
            </button>
            {threadId && (
              <small className="companion-active-chat">
                {threads?.find((t) => t.threadId === threadId)?.title || 'Codex · ' + threadId.slice(-8)}
              </small>
            )}
            {preview && (
              <div className="companion-tools">
                <button
                  type="button"
                  className="link-btn"
                  disabled={busy}
                  onClick={() => setSelected(recent(preview, link?.lastMessage, true))}
                >
                  {t('最近一轮', 'Last turn')}
                </button>
                <button
                  type="button"
                  className="link-btn"
                  disabled={busy}
                  onClick={() => setSelected(new Set(preview.messages.map((m) => m.id)))}
                >
                  {t('全选', 'Select all')}
                </button>
                <button
                  type="button"
                  className="link-btn"
                  disabled={busy}
                  onClick={() => setSelected(new Set())}
                >
                  {t('清空', 'Clear')}
                </button>
              </div>
            )}
          </div>
          {preview && (
            <>
              {(preview.redactions > 0 ||
                preview.truncated ||
                (link && preview.messages.at(-1)?.id === link.lastMessage) ||
                (link && !preview.messages.some((m) => m.id === link.lastMessage))) && (
                <small role="status">
                  {preview.redactions
                    ? t(
                        `已遮盖 ${preview.redactions} 处可能的敏感信息。请再检查一遍。`,
                        `Masked ${preview.redactions} potentially sensitive items. Please check the rest. `,
                      )
                    : ''}
                  {preview.truncated ? t('只显示最近的片段。', 'Only the latest excerpts are shown. ') : ''}
                  {link && preview.messages.at(-1)?.id === link.lastMessage
                    ? t(
                        '没有新消息。可以重新勾选上一段。',
                        'No new messages. You can select the previous message again. ',
                      )
                    : ''}
                  {link && !preview.messages.some((m) => m.id === link.lastMessage)
                    ? t(
                        '上次位置已不在最近记录中，请核对范围。',
                        'The last message is no longer in recent history. Check your selection.',
                      )
                    : ''}
                </small>
              )}
              <div className="companion-parts" ref={listRef}>
                {preview.messages.map((m, i) => (
                  <div key={m.id} className={'companion-part' + (selected.has(m.id) ? ' is-picked' : '')}>
                    <label>
                      <input
                        type="checkbox"
                        checked={selected.has(m.id)}
                        aria-label={t(`选择第 ${i + 1} 段`, `Select message ${i + 1}`)}
                        onChange={() => toggle(m.id)}
                        disabled={busy}
                      />
                      {speaker[m.role]} · {i + 1}
                    </label>
                    {selected.has(m.id) ? (
                      <textarea
                        aria-label={t(`第 ${i + 1} 段内容`, `Message ${i + 1} text`)}
                        rows={Math.min(5, Math.ceil(m.text.length / 60) + 1)}
                        value={m.text}
                        disabled={busy}
                        onChange={(e) =>
                          setPreview({
                            ...preview,
                            messages: preview.messages.map((v) =>
                              v.id === m.id ? { ...v, text: e.target.value } : v,
                            ),
                          })
                        }
                      />
                    ) : (
                      <button
                        type="button"
                        className="companion-snippet"
                        disabled={busy}
                        onClick={() => toggle(m.id)}
                      >
                        {m.text}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
          <CompanionContext
            value={options}
            change={setOptions}
            busy={busy}
            history={history}
            onlyMemory={onlyMemory}
            previous={previous}
            onPending={setContextBusy}
          >
            <div className="companion-tools companion-choice">
              {!project && (
                <label className="companion-name">
                  {t('项目名称', 'Project name')}
                  <input
                    className="text-input"
                    aria-label={t('项目名称', 'Project name')}
                    placeholder={t('自动命名', 'Automatic')}
                    maxLength={80}
                    disabled={busy}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                </label>
              )}
              {languageControl}
              {!onlyMemory && (
                <label className="companion-option">
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={expand}
                    onChange={(e) => setExpand(e.target.checked)}
                  />
                  {t('只生成拓展', 'Explore only')}
                </label>
              )}
            </div>
          </CompanionContext>
          <textarea
            rows={1}
            className="text-input"
            aria-label={t('想弄懂的问题', 'What you want to understand')}
            disabled={busy}
            maxLength={500}
            value={focus}
            onChange={(e) => setFocus(e.target.value)}
            placeholder={
              onlyMemory
                ? t('想围绕哪件事？可以留空', 'Optional. What are you working on?')
                : t('补充目标或限制（可选）', 'Add a goal or constraint (optional)')
            }
          />
          {threadId && !link && (
            <label className="companion-option">
              <input
                type="checkbox"
                checked={remember}
                disabled={busy}
                onChange={(e) => setLinkChoices({ ...linkChoices, [threadId]: e.target.checked })}
              />
              {t('关联会话，方便下次接着读', 'Link chat for next time')}
            </label>
          )}
          <div className="companion-row companion-send">
            <div className="companion-scope">
              <span className={length > maxExcerpt ? 'companion-error' : ''}>
                {!onlyMemory &&
                  t(
                    `${picked.length} 段 · ${count} / ${limit} 字`,
                    `${picked.length} ${picked.length === 1 ? 'message' : 'messages'} · ${count} / ${limit} characters`,
                  )}
                {!!options.memory?.length &&
                  t(
                    `${onlyMemory ? '' : ' · '}${options.memory.length} 条记忆`,
                    `${onlyMemory ? '' : ' · '}${options.memory.length} ${options.memory.length === 1 ? 'note' : 'notes'}`,
                  )}
                {onlyMemory && !options.memory?.length ? t('先选一条记忆', 'Select a note first') : ''}
                {options.referenceId && t(' · 1 份资料', ' · 1 source')}
                {expand && !onlyMemory && t(' · 只生成拓展', ' · Explore only')}
                {options.avoid && t(' · 方法清单', ' · Previous methods')}
              </span>
              {target && (
                <small>
                  {t(
                    `仅把所选内容和补充要求发送给 ${target.label}。`,
                    `Only your selection and request go to ${target.label}.`,
                  )}
                </small>
              )}
            </div>
            {!target ? (
              <button className="secondary-btn" type="button" onClick={onSettings}>
                {t('打开连接设置', 'Connection settings')}
              </button>
            ) : (
              <button
                className="primary-btn"
                type="button"
                disabled={busy || !canSend}
                onClick={() => void run('analyze', analyze)}
              >
                {working === 'analyze' && <Loader2 size={14} className="spin" />}
                {working === 'analyze'
                  ? t('正在分析…', 'Analyzing…')
                  : onlyMemory || expand
                    ? t('开始拓展', 'Explore now')
                    : t('开始分析', 'Analyze')}
              </button>
            )}
          </div>
        </>
      )}
      {working && (
        <button type="button" className="link-btn" onClick={() => task.current?.abort()}>
          {t('停止', 'Stop')}
        </button>
      )}
      {error && (
        <span className="companion-error" ref={feedback} role="alert">
          {error}
        </span>
      )}
    </div>
  );
}

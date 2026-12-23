import { useEffect, useRef, useState } from 'react';
import { FileText, Loader2, RefreshCw, Unlink, Upload } from 'lucide-react';
import type {
  CompanionEntry,
  CompanionIdea,
  CompanionProject,
  CompanionResult,
  CompanionTarget,
  TranscriptPreview,
} from '../../../server/src/shared/companion';
import { maxExcerpt } from '../../../server/src/shared/companion';
import { CompanionContext } from './CompanionContext';
import { companionApi, connectionChanged, speaker, type CompanionContextOptions } from '../lib/companion';
import { defaultExplanationLanguage, languageOf, t, useLanguage, type Language } from '../lib/language';

type Props = {
  project?: CompanionProject;
  history?: CompanionEntry[];
  fromPoint?: CompanionIdea;
  expandOnly?: boolean;
  explanationLanguage?: Language;
  disabled?: boolean;
  incoming?: TranscriptPreview & { fromEntry?: boolean };
  target?: CompanionTarget;
  onSettings: () => void;
  onAnalysis: (value: CompanionResult, memory?: string) => void;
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
  history = [],
  fromPoint,
  expandOnly = false,
  explanationLanguage = project ? languageOf(project) : defaultExplanationLanguage(),
  disabled = false,
  incoming,
  target,
  onAnalysis,
  onSettings,
  onTargetChange,
  onUnlink,
  onWorking,
}: Props) {
  const locale = useLanguage();
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [source, setSource] = useState<'text' | 'codex'>(
    incoming?.fromEntry ? 'text' : project?.links.length ? 'codex' : 'text',
  );
  const [thread, setThread] = useState(project?.links[0]?.threadId ?? '');
  const [editedFocus, setFocus] = useState<string>();
  const focus =
    editedFocus ??
    (expandOnly && fromPoint
      ? t(
          `上次的方法是「${fromPoint.method}」。${fromPoint.application} 请另找一个新方法。`,
          `Previous method – ${fromPoint.method}. ${fromPoint.application} Find a different approach.`,
        )
      : '');
  const [options, setOptions] = useState<CompanionContextOptions>({});
  const [error, setError] = useState('');
  const feedback = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (error) feedback.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }, [error]);
  const [contextBusy, setContextBusy] = useState(false);
  const [remember, setRemember] = useState(true);
  const [preview, setPreview] = useState<TranscriptPreview | undefined>(incoming);
  const [selected, setSelected] = useState<Set<string>>(() =>
    incoming ? recent(incoming, project?.links[0]?.lastMessage) : new Set(),
  );
  const [working, setWorking] = useState(false);
  const busy = working || disabled;
  const input = useRef<HTMLInputElement>(null);
  const task = useRef<AbortController | null>(null);
  const threadId = thread.trim().toLowerCase();
  const isCodex = source === 'codex';
  const link = isCodex ? project?.links.find((v) => v.threadId === threadId) : undefined;
  const picked =
    preview?.messages
      .filter((m) => selected.has(m.id) && m.text.trim())
      .map((m) => ({ ...m, text: m.text.trim() })) ?? [];
  const length = picked.reduce((sum, m) => sum + m.text.length, 0);
  const onlyMemory = preview?.messages.length === 0 && expandOnly;
  useEffect(() => {
    if (!expandOnly && preview && !preview.messages.length) {
      setPreview(undefined);
      setOptions({});
      setContextBusy(false);
    }
  }, [expandOnly, preview]);
  const canSend = onlyMemory ? !!options.memory?.length : !!picked.length && length <= maxExcerpt;
  const count = length.toLocaleString(locale);
  const limit = maxExcerpt.toLocaleString(locale);

  useEffect(() => () => task.current?.abort(), []);
  async function run(action: (signal: AbortSignal) => Promise<void>) {
    if (task.current || disabled) return;
    const controller = new AbortController();
    task.current = controller;
    setWorking(true);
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
      setWorking(false);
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
    if (!data.messages.length)
      throw Error(
        t(
          '这里还没有可读取的对话，请等待本轮完成或换一段文字。',
          'No messages to read yet. Wait for the current reply to finish or try another excerpt.',
        ),
      );
    setPreview(data);
    setSelected(recent(data, link?.lastMessage));
  }
  async function upload(file: File, signal: AbortSignal) {
    if (file.size > 600_000)
      throw Error(
        t('文件过大，请粘贴相关对话片段。', 'File too large. Paste the relevant messages instead.'),
      );
    const content = await file.text();
    if (signal.aborted) return;
    if (!content.trim() || content.length > 100_000 || content.includes('\0') || content.includes('\uFFFD'))
      throw Error(
        t(
          '请选择不超过 10 万字的 UTF-8 文本或 Markdown 文件。',
          'Choose a UTF-8 text or Markdown file with up to 100,000 characters.',
        ),
      );
    setText(content);
  }
  function toggle(id: string) {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  }
  async function analyze(signal: AbortSignal) {
    if (!target || !canSend || contextBusy) return;
    const result = await companionApi.analyze(
      {
        title: (!project && title.trim()) || undefined,
        projectId: project?.id,
        explanationLanguage,
        ticket: target.ticket,
        messages: picked,
        ...options,
        expandOnly: expandOnly || undefined,
        ...(!onlyMemory && isCodex && (remember || link)
          ? { threadId, after: link?.lastMessage, through: preview?.messages.at(-1)?.id }
          : {}),
        focus: focus.trim() || undefined,
      },
      signal,
    );
    if (!result.entry || ((expandOnly || result.skipped) && !result.entry.insight)) {
      setError(
        result.skipped === 'duplicate'
          ? t(
              '这个做法已经分享过。所选内容仍在，可以补充背景再试。',
              'You’ve seen this idea before. Your selection is still here for another try.',
            )
          : t(
              '暂时没找到新方向。所选内容仍在，可以补充背景再试。',
              'No new direction yet. Add some context and try again.',
            ),
      );
      return;
    }
    const idea = result.related?.insight ?? result.entry.insight;
    const index = idea && 'memoryIndex' in idea && idea.memoryIndex;
    onAnalysis(result, index ? options.memory?.[index - 1] : undefined);
  }

  return (
    <div className="companion-input">
      {!project && (
        <label className="companion-row companion-name">
          {t('项目名称', 'Project name')}
          <input
            className="text-input"
            aria-label={t('项目名称', 'Project name')}
            placeholder={t('项目名称（可选）', 'Project name (optional)')}
            maxLength={80}
            disabled={busy}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
      )}
      {!preview ? (
        <>
          <div className="companion-row">
            <div className="segmented" role="group" aria-label={t('对话来源', 'Chat source')}>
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
                  {key === 'text' ? t('粘贴对话', 'Paste chat') : t('Codex 会话', 'Codex chat')}
                </button>
              ))}
            </div>
            {expandOnly && (
              <button
                type="button"
                className="link-btn"
                disabled={busy}
                onClick={() => {
                  setError('');
                  setPreview({ messages: [], truncated: false, redactions: 0 });
                }}
              >
                {t('仅用 Agent 记忆拓展', 'Explore from memory alone')}
              </button>
            )}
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
                <button
                  className="link-btn"
                  type="button"
                  disabled={busy}
                  onClick={() => input.current?.click()}
                >
                  <Upload size={13} />
                  {t('导入文本', 'Import text')}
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
                    aria-label={t('已关联的会话', 'Linked chats')}
                    value={link?.threadId ?? ''}
                    disabled={busy}
                    onChange={(e) => setThread(e.target.value)}
                  >
                    <option value="">{t('其他会话', 'Another chat')}</option>
                    {project.links.map((v, i) => (
                      <option key={v.threadId} value={v.threadId}>
                        {t(`会话 ${i + 1}`, `Chat ${i + 1}`)} · {v.threadId.slice(0, 8)}…
                        {v.threadId.slice(-5)}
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
                      {t('解除关联', 'Unlink')}
                    </button>
                  )}
                </div>
              )}
              {!link && (
                <input
                  className="text-input"
                  aria-label={t('Codex 会话 ID', 'Codex chat ID')}
                  placeholder={t('粘贴本机 Codex 会话 ID', 'Paste a Codex chat ID from this device')}
                  value={thread}
                  maxLength={60}
                  onChange={(e) => {
                    setError('');
                    setThread(e.target.value);
                  }}
                  disabled={busy}
                />
              )}
              <small>
                {t(
                  '只读本机已保存的最近 30 轮对话，跳过工具日志和未完成的轮次。读取失败可改用粘贴。',
                  'Reads the last 30 turns saved on this device. Tool logs and unfinished turns are skipped. If this fails, paste the chat.',
                )}
              </small>
            </>
          ) : (
            <textarea
              aria-label={t('对话内容', 'Chat text')}
              className="text-input companion-transcript"
              placeholder={
                expandOnly
                  ? t(
                      '写下手头在做的事，或粘贴一段工作对话。不用先想好要学什么。',
                      'Describe what you’re working on or paste a chat. No question needed.',
                    )
                  : t(
                      '把你和 AI 的对话粘贴到这里。例如\n我：导入课件后打开很慢，该怎么办？\nAI：可以在导入时缓存所有页面。',
                      'Paste your chat with the AI here. For example\nUser: My slides open slowly after import. What can I do?\nAI: You could cache all the slides during import.',
                    )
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
            <small>
              {t(
                '预览只在本机进行，确认之后才会发送。',
                'The preview stays on this device until you confirm.',
              )}
            </small>
            <button
              type="button"
              className="primary-btn"
              disabled={busy || (isCodex ? !idPattern.test(threadId) : !text.trim())}
              onClick={() => void run(load)}
            >
              {working ? (
                <Loader2 size={14} className="spin" />
              ) : link ? (
                <RefreshCw size={14} />
              ) : (
                <FileText size={14} />
              )}
              {link
                ? t('读取新增对话', 'Load new messages')
                : isCodex
                  ? t('读取并预览', 'Load preview')
                  : t('预览对话', 'Preview chat')}
            </button>
          </div>
          {isCodex && threadId && !idPattern.test(threadId) && (
            <small role="status">
              {t(
                '请输入完整会话编号，包含连字符共 36 位。',
                'Enter the full 36-character chat ID, including hyphens.',
              )}
            </small>
          )}
        </>
      ) : (
        <>
          <div className="companion-row">
            <strong>
              {onlyMemory
                ? t('从做过的事里找新方向', 'Find a new direction in previous work')
                : t('选择要分析的内容', 'Choose what to analyze')}
            </strong>
            <button
              type="button"
              className="link-btn"
              disabled={busy}
              onClick={() => {
                setPreview(undefined);
                setOptions({});
                if (fromPoint) setFocus('');
                setContextBusy(false);
                setError('');
              }}
            >
              {t('重新选择来源', 'Change source')}
            </button>
          </div>
          {!onlyMemory && (
            <>
              <small>
                {preview.redactions
                  ? t(
                      `已自动遮盖 ${preview.redactions} 处可能的敏感信息。`,
                      `Potentially sensitive information was masked in ${preview.redactions.toLocaleString(locale)} ${preview.redactions === 1 ? 'place' : 'places'}. `,
                    )
                  : ''}
                {t(
                  '请检查剩余内容，勾选后可直接编辑。',
                  'Check the remaining text. Select a message to edit it.',
                )}
                {preview.truncated ? t('只显示最近的片段。', ' Only recent messages are shown.') : ''}
                {link && !selected.size
                  ? t(
                      '当前没有选中新段落，可手动勾选。',
                      ' No new messages selected. You can select them manually.',
                    )
                  : ''}
                {link && !preview.messages.some((m) => m.id === link.lastMessage)
                  ? t(
                      '上次位置已不在最近记录中，请核对这次要发送的段落。',
                      ' Your last position is no longer in the recent history. Check which messages you’re sending.',
                    )
                  : ''}
              </small>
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
                        rows={Math.min(7, Math.ceil(m.text.length / 60) + 1)}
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
          <textarea
            rows={focus.length > 60 ? 3 : 1}
            className="text-input"
            aria-label={t('想弄懂的问题', 'What you want to understand')}
            disabled={busy}
            maxLength={500}
            value={focus}
            onChange={(e) => setFocus(e.target.value)}
            placeholder={t(
              '可选，补充你真正想要的结果或必须保留的条件',
              'Optional. What do you want to achieve or keep?',
            )}
          />

          <CompanionContext
            value={options}
            change={setOptions}
            busy={busy || contextBusy}
            history={history}
            onlyMemory={onlyMemory}
            onPending={setContextBusy}
          />
          {!onlyMemory && isCodex && !link && (
            <label className="companion-option">
              <input
                type="checkbox"
                checked={remember}
                disabled={busy}
                onChange={(e) => setRemember(e.target.checked)}
              />
              {t(
                '在这个项目记住会话 ID，方便下次读取新增内容',
                'Save this chat ID in the project to load new messages next time',
              )}
            </label>
          )}
          <div className="companion-row">
            <small className={length > maxExcerpt ? 'companion-error' : ''}>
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
              {options.referenceId && t(' · 1 份资料', ' · 1 source')}
              {options.avoid && t(' · 方法清单', ' · Previous methods')}
              {target
                ? t(` · 发送给 ${target.label}`, ` · Send to ${target.label}`)
                : t(' · 先连接模型才能分析', ' · Connect a model to analyze')}
            </small>
            {!target ? (
              <button className="secondary-btn" type="button" onClick={onSettings}>
                {t('打开连接设置', 'Connection settings')}
              </button>
            ) : (
              <button
                className="primary-btn"
                type="button"
                disabled={busy || contextBusy || !canSend}
                onClick={() => void run(analyze)}
              >
                {working && <Loader2 size={14} className="spin" />}
                {working
                  ? t('正在分析…', 'Analyzing…')
                  : expandOnly
                    ? t('开始拓展', 'Explore now')
                    : t('开始分析', 'Analyze')}
              </button>
            )}
          </div>
          <small>
            {t(
              '仅发送所选内容和补充要求。本机保存结果和引用的对话原句，不另存整段对话或记忆摘要。',
              'Only your selections and request are sent. This device saves results and quoted lines, not the full chat or memory summary.',
            )}
          </small>
        </>
      )}
      {working && (
        <button type="button" className="link-btn" onClick={() => task.current?.abort()}>
          {t('停止', 'Stop')}
        </button>
      )}
      {error && (
        <span ref={feedback} className="companion-error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}

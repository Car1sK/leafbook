import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, ChevronRight, Loader2, Plus, Trash2 } from 'lucide-react';
import type {
  CompanionEntry,
  CompanionProject,
  CompanionResult,
  CompanionState,
  CompanionTarget,
  TranscriptPreview,
} from '../../../server/src/shared/companion';
import { companionApi, connectionChanged, pointType } from '../lib/companion';
import { defaultExplanationLanguage, languageOf, studyText, t, useLanguage, type Language } from '../lib/language';
import { CompanionInput } from './CompanionInput';
import '../styles/companion.css';

type Props = { connected: boolean; onSettings: () => void; settingsOpen?: boolean };
type ProjectData = { project: CompanionProject; entries: CompanionEntry[] };
const followUpPrompts = [
  ['这是什么？', 'What does this mean?'],
  ['用例子讲明白', 'Show me an example'],
  ['怎样验收？', 'How can I check it?'],
] as const;

function merge<T extends { id: string }>(item: T, items: T[]) {
  return [item, ...items.filter((v) => v.id !== item.id)];
}

function FollowLink({
  projectId,
  link,
  open,
  following,
  setFollowing,
}: {
  projectId: string;
  link: CompanionProject['links'][number];
  open: (data: TranscriptPreview) => void;
  following: boolean;
  setFollowing: (next: boolean) => void;
}) {
  useLanguage();
  const [pending, setPending] = useState<TranscriptPreview>();
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!following || pending) return;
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
    <div className="companion-row companion-watch">
      <label className="companion-option">
        <input
          type="checkbox"
          aria-label={t('跟随会话', 'Follow chat')}
          checked={following}
          onChange={(e) => {
            setFollowing(e.target.checked);
            setPending(undefined);
            setError(false);
          }}
        />
        {t(`跟随会话 · ${link.threadId.slice(0, 8)}`, `Follow chat · ${link.threadId.slice(0, 8)}`)}
      </label>
      {error ? (
        <small role="status">{t('读取失败，已停止跟随。', 'Couldn’t read the chat. Following is off.')}</small>
      ) : pending ? (
        <button type="button" className="link-btn" onClick={() => open(pending)}>
          {t('预览新增对话', 'Preview new messages')}
        </button>
      ) : (
        <small>{t('仅在此页可见时检查，不自动发送给模型。', 'Checks only while this page is visible. Nothing is sent automatically.')}</small>
      )}
    </div>
  );
}

export function Companion({ connected, onSettings, settingsOpen }: Props) {
  useLanguage();
  const [projects, setProjects] = useState<CompanionProject[]>([]);
  const [current, setCurrent] = useState<ProjectData>();
  const [draftLanguage, setDraftLanguage] = useState<Language>();
  const [watched, watch] = useState<string>();
  const [view, setView] = useState<'import' | 'point' | 'quiet'>('import');
  const [incoming, setIncoming] = useState<TranscriptPreview>();
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [showReuse, setShowReuse] = useState(false);
  const [target, setTarget] = useState<CompanionTarget>();
  const [refresh, setRefresh] = useState(0);
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(true);
  const request = useRef<AbortController | null>(null);
  const project = current?.project;
  const explanationLanguage = project ? languageOf(project) : draftLanguage ?? defaultExplanationLanguage();
  const entry = current?.entries.find((e) => e.id === selected);
  const point = entry?.insight;
  const [askBusy, setAskBusy] = useState(false);
  function clear() {
    setShowReuse(false);
    setError('');
    setQuestion('');
    setIncoming(undefined);
  }
  function choose(id: string) {
    clear();
    setSelected(id);
    setView('point');
  }
  function open(data?: ProjectData) {
    clear();
    watch(undefined);
    if (!data) setDraftLanguage(undefined);
    setCurrent(data);
    setSelected(data?.entries[0]?.id ?? '');
    setView(data?.entries.length ? 'point' : 'import');
  }
  function remember(data: CompanionProject) {
    watch(undefined);
    setProjects((list) => merge(data, list));
    setCurrent((prev) => prev && { ...prev, project: data });
  }
  function added({ project, entry, reused }: CompanionResult) {
    const entries = current?.entries ?? [];
    clear();
    setCurrent({ project, entries: entry.insight ? merge(entry, entries) : entries });
    setProjects((list) => merge(project, list));
    setSelected(entry.id);
    setView(entry.insight ? 'point' : 'quiet');
    setShowReuse(reused);
  }

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void companionApi
      .projects(signal)
      .then(async ({ projects }) => {
        if (signal.aborted) return;
        setProjects(projects);
        if (projects[0]) {
          const data = await companionApi.details(projects[0].id, signal);
          if (!signal.aborted) open(data);
        }
      })
      .catch(() => {
        if (!signal.aborted) setError(t('无法读取伴学记录，请刷新后重试。', 'Couldn’t load your history. Refresh and try again.'));
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });
    return () => {
      controller.abort();
      request.current?.abort();
    };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    if (settingsOpen) return;
    setTarget(undefined);
    if (connected)
      void companionApi
        .target(controller.signal)
        .then((value) => {
          if (!controller.signal.aborted) setTarget(value);
        })
        .catch(() => {
          /* The visible settings action can restore the connection. */
        });
    return () => controller.abort();
  }, [connected, settingsOpen, refresh]);
  const updateTarget = () => setRefresh((k) => k + 1);
  async function perform(fn: (signal: AbortSignal) => Promise<void>) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    try {
      await fn(controller.signal);
    } catch (e) {
      if (!controller.signal.aborted) {
        setError(e instanceof Error ? e.message : t('操作未完成，请重试。', 'That didn’t work. Please try again.'));
        if (connectionChanged(e)) updateTarget();
      }
    } finally {
      setBusy(false);
      setAskBusy(false);
      request.current = null;
    }
  }
  function changeLanguage(next: Language) {
    if (!project) return setDraftLanguage(next);
    void perform(async (signal) => {
      const { project: saved } = await companionApi.setLanguage(project.id, next, signal);
      setProjects((list) => list.map((p) => (p.id === saved.id ? saved : p)));
      setCurrent((prev) => prev && { ...prev, project: saved });
      setShowReuse(false);
    });
  }
  function updateEntry(saved: CompanionEntry) {
    setCurrent((prev) => prev && { ...prev, entries: prev.entries.map((e) => (e.id === saved.id ? saved : e)) });
  }
  function mark(state: CompanionState) {
    if (!project || !entry) return;
    void perform(async (signal) =>
      updateEntry((await companionApi.state(project.id, entry.id, state, signal)).entry),
    );
  }
  function ask() {
    if (!project || !entry || !target || !question.trim()) return;
    setAskBusy(true);
    void perform(async (signal) => {
      const result = await companionApi.ask(project.id, entry.id, target.ticket, question.trim(), signal, explanationLanguage);
      updateEntry(result.entry);
      setQuestion('');
    });
  }
  function remove() {
    if (!project) return;
    const prompt = t(
      `删除「${project.title}」的全部伴学记录和关联？原始对话与书本会保留。`,
      `Delete all learning history and chat links for “${project.title}”? Your original chats and books will be kept.`,
    );
    if (!window.confirm(prompt)) return;
    void perform(async (signal) => {
      await companionApi.remove(project.id, signal);
      setProjects((list) => list.filter((p) => p.id !== project.id));
      open();
    });
  }

  if (loading)
    return (
      <p className="companion-loading" role="status">
        {t('正在打开伴学…', 'Opening Learn by doing…')}
      </p>
    );
  return (
    <div className="companion">
      {!!projects.length && (
        <div className="companion-row companion-project">
          <select
            className="text-input"
            aria-label={t('伴学项目', 'Learning project')}
            disabled={busy}
            value={project?.id ?? ''}
            onChange={(e) => {
              const id = e.target.value;
              if (!id) open();
              else void perform(async (signal) => open(await companionApi.details(id, signal)));
            }}
          >
            <option value="">{t('新项目', 'New project')}</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
          {project && (
            <div className="companion-row">
              {view !== 'import' && (
                <button
                  type="button"
                  disabled={busy}
                  className="secondary-btn"
                  onClick={() => {
                    clear();
                    setView('import');
                  }}
                >
                  <Plus size={14} />
                  {t('继续导入', 'Import more')}
                </button>
              )}
              <button type="button" disabled={busy} className="link-btn" onClick={() => open()}>
                {t('新项目', 'New project')}
              </button>
              <button
                type="button"
                disabled={busy}
                className="link-btn companion-delete"
                aria-label={t('删除伴学项目', 'Delete learning project')}
                title={t('删除伴学项目', 'Delete learning project')}
                onClick={remove}
              >
                <Trash2 size={13} />
                {t('删除项目', 'Delete project')}
              </button>
            </div>
          )}
        </div>
      )}
      <label className="companion-row">
        {t('讲解语言', 'Explanation language')}
        <select
          className="text-input"
          aria-label={t('讲解语言', 'Explanation language')}
          value={explanationLanguage}
          disabled={busy}
          onChange={(e) => changeLanguage(e.target.value as Language)}
        >
          <option value="zh-CN">{t('简体中文', 'Simplified Chinese')}</option>
          <option value="en">{t('英语', 'English')}</option>
        </select>
      </label>
      {view !== 'import' && !busy && project?.links[0] && (
        <FollowLink
          key={project.id + project.links[0].threadId}
          projectId={project.id}
          link={project.links[0]}
          following={watched === project.links[0].threadId}
          setFollowing={(value) => watch(value ? project.links[0]?.threadId : undefined)}
          open={(data) => {
            clear();
            setIncoming(data);
            setView('import');
          }}
        />
      )}
      {error && (
        <span role="alert" className="companion-error">
          {error}
        </span>
      )}
      {showReuse && (
        <small role="status">
          {t('已找到相同片段的分析，本次没有重复请求模型。', 'Showing the saved analysis for this excerpt. Nothing was sent again.')}
        </small>
      )}
      {view === 'import' ? (
        <>
          {current?.entries.length ? (
            <button type="button" disabled={busy} className="link-btn" onClick={() => choose(current.entries[0]!.id)}>
              <ArrowLeft size={13} />
              {t('返回讲解', 'Back to explanation')}
            </button>
          ) : null}
          <CompanionInput
            incoming={incoming}
            key={project?.id ?? 'new'}
            project={project}
            explanationLanguage={explanationLanguage}
            disabled={busy}
            target={target}
            onAnalysis={added}
            onUnlink={remember}
            onSettings={onSettings}
            onTargetChange={updateTarget}
            onWorking={setBusy}
          />
        </>
      ) : (
        <div className={'companion-reading' + (current?.entries.length ? ' with-history' : '')}>
          <div>
            {view === 'quiet' && (
              <div className="companion-quiet" role="status">
                <Check size={18} />
                <div>
                  <strong>{t('可以继续手头的工作', 'You can keep going')}</strong>
                  <p>{t(
                    '这段对话里暂时没有值得停下来学的地方。遇到新的选择或难点时再导入。',
                    'Nothing in this chat needs a closer look yet. Import more when you face a decision or get stuck.',
                  )}</p>
                </div>
              </div>
            )}
            {view === 'point' && point && entry && (
              <article className="companion-point">
                <span className="companion-kicker">{pointType[point.kind]}</span>
                <h2>{point.title}</h2>
                <blockquote>
                  <span>
                    {{
                      user: t('我的原话', 'You wrote'),
                      assistant: t('AI的原话', 'The AI wrote'),
                      text: t('对话片段的原话', 'Original excerpt'),
                    }[point.role]}
                  </span>
                  {point.quote}
                </blockquote>
                <p>{point.explanation}</p>
                <h3>{t('怎么判断', 'How to decide')}</h3>
                <p>{point.criterion}</p>
                <h3>{t('下一步怎么验证', 'What to check next')}</h3>
                <p>{point.verify}</p>
                <div className="companion-actions">
                  <button
                    type="button"
                    disabled={busy}
                    className={entry.state === 'learned' ? 'secondary-btn' : 'primary-btn'}
                    onClick={() => mark(entry.state === 'learned' ? 'open' : 'learned')}
                  >
                    {entry.state === 'learned' ? (
                      <>
                        <Check size={14} />
                        {t('已理解 · 撤销', 'Got it · Undo')}
                      </>
                    ) : (
                      t('我理解了', 'Got it')
                    )}
                  </button>
                  <button
                    type="button"
                    className="link-btn"
                    disabled={busy}
                    onClick={() => mark(entry.state === 'dismissed' ? 'open' : 'dismissed')}
                  >
                    {entry.state === 'dismissed' ? t('恢复这条', 'Restore') : t('暂时略过', 'Skip for now')}
                  </button>
                </div>
                {entry.discussion.map((v, i) => (
                  <section className="companion-followup" key={i}>
                    <h3>{v.question}</h3>
                    <p>{v.answer}</p>
                  </section>
                ))}
                <form
                  className="companion-ask"
                  onSubmit={(e) => {
                    e.preventDefault();
                    ask();
                  }}
                >
                  <div className="companion-actions">
                    {followUpPrompts.map(([zh, en]) => (
                      <button
                        type="button"
                        key={zh}
                        disabled={busy}
                        className="link-btn"
                        onClick={() => setQuestion(studyText(project, zh, en))}
                      >
                        {t(zh, en)}
                      </button>
                    ))}
                  </div>
                  <div className="companion-row">
                    <input
                      className="text-input"
                      value={question}
                      maxLength={500}
                      placeholder={t('还有哪一步没看懂？', 'Which step is still unclear?')}
                      aria-label={t('伴学追问', 'Follow-up question')}
                      onChange={(e) => setQuestion(e.target.value)}
                      disabled={busy}
                    />
                    {askBusy ? (
                      <button type="button" className="secondary-btn" onClick={() => request.current?.abort()}>
                        <Loader2 size={14} className="spin" />
                        {t('停止', 'Stop')}
                      </button>
                    ) : target ? (
                      <button type="submit" disabled={busy || !question.trim()} className="primary-btn">
                        {t('追问', 'Ask')}
                      </button>
                    ) : (
                      <button type="button" className="secondary-btn" onClick={onSettings}>
                        {t('连接模型', 'Connect a model')}
                      </button>
                    )}
                  </div>
                  {target && <small>{t(
                    `仅把当前讲解、引用原话和这次问题发送给 ${target.label}。`,
                    `Only this explanation, the original quote and your question will be sent to ${target.label}.`,
                  )}</small>}
                </form>
              </article>
            )}
          </div>
          {!!current?.entries.length && (
            <nav aria-label={t('项目学习记录', 'Project history')} className="companion-history">
              <h3>{t('项目学习记录', 'Project history')}</h3>
              {current.entries.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-current={item.id === selected}
                  onClick={() => choose(item.id)}
                  disabled={busy}
                >
                  {item.state === 'learned' ? <Check size={14} /> : <ChevronRight size={14} />}
                  <span>
                    {item.insight?.title}
                    {item.state === 'dismissed' ? t(' · 已略过', ' · Skipped') : ''}
                  </span>
                </button>
              ))}
            </nav>
          )}
        </div>
      )}
    </div>
  );
}

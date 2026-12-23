import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronRight,
  Compass,
  Loader2,
  Plus,
  ScanSearch,
  Shuffle,
  Trash2,
} from 'lucide-react';
import type {
  CompanionEntry,
  CompanionIdea,
  CompanionProject,
  CompanionResult,
  CompanionState,
  CompanionTarget,
  TranscriptPreview,
} from '../../../server/src/shared/companion';
import { companionApi, connectionChanged, pointType } from '../lib/companion';
import {
  defaultExplanationLanguage,
  languageOf,
  studyText,
  t,
  useLanguage,
  type Language,
} from '../lib/language';
import { Reference } from './CompanionSources';
import { CompanionArticle } from './CompanionArticle';
import { CompanionInput } from './CompanionInput';
import '../styles/companion.css';

type Props = { connected: boolean; onSettings: () => void; settingsOpen?: boolean };
type Mode = CompanionIdea['kind'];
const modeFor = (entry?: CompanionEntry): Mode =>
  entry?.insight?.kind === 'expansion' ? 'expansion' : 'discovery';
type ProjectData = { project: CompanionProject; entries: CompanionEntry[] };
const followUpPrompts = [
  ['换个通俗的说法', 'Put it in plain language'],
  ['用例子讲明白', 'Show me an example'],
  ['结合我的情况改写指令', 'Adapt the prompt to my situation'],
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
        <small role="status">
          {t('读取失败，已停止跟随。', 'Couldn’t read the chat. Following is off.')}
        </small>
      ) : pending ? (
        <button type="button" className="link-btn" onClick={() => open(pending)}>
          {t('预览新增对话', 'Preview new messages')}
        </button>
      ) : (
        <small>
          {t(
            '仅在此页可见时检查，不自动发送给模型。',
            'Checks only while this page is visible. Nothing is sent automatically.',
          )}
        </small>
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
  const [incoming, setIncoming] = useState<TranscriptPreview & { fromEntry?: boolean }>();
  const toolbar = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<Mode>('discovery');
  const [skipped, setSkipped] = useState<CompanionResult['skipped']>();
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
  const explanationLanguage = project ? languageOf(project) : (draftLanguage ?? defaultExplanationLanguage());
  const entry = current?.entries.find((e) => e.id === selected);
  const point = entry?.insight;
  const history = current?.entries.filter((item) => modeFor(item) === mode) ?? [];
  const reading = view === 'point' && !!entry && modeFor(entry) === mode;
  const showHistory = history.some((item) => item.id !== selected);
  useLayoutEffect(() => {
    const bar = toolbar.current;
    const container = bar?.closest('.bookshelf-scroll');
    if (bar && container && bar.getBoundingClientRect().top < container.getBoundingClientRect().top) {
      bar.scrollIntoView({ block: 'start', behavior: 'instant' });
    }
  }, [selected, mode, view, project?.id]);
  // A note can be checked while reading the result. It never enters the saved record.
  const [selectedNote, setSelectedNote] = useState<{ id: string; text: string }>();
  const [askBusy, setAskBusy] = useState(false);
  function clear() {
    setShowReuse(false);
    setError('');
    setQuestion('');
    setIncoming(undefined);
    setSkipped(undefined);
  }
  function choose(id: string) {
    setMode(modeFor(current?.entries.find((item) => item.id === id)));
    clear();
    setSelected(id);
    setView('point');
  }
  function switchMode(next: Mode) {
    if (next === mode) return;
    if (view === 'import') {
      setMode(next);
      return;
    }
    if (entry?.pair && modeFor(entry) !== next) return choose(entry.pair);
    clear();
    setMode(next);
  }
  function expand() {
    clear();
    setMode('expansion');
    setView('import');
    if (!point) return;
    const messages = point.quote
      ? [{ id: 'excerpt-1', role: point.role, text: point.quote }]
      : 'application' in point
        ? [{ id: 'excerpt-1', role: 'assistant' as const, text: point.application }]
        : [];
    if ('assistantQuote' in point && point.assistantQuote)
      messages.push({ id: 'excerpt-2', role: 'assistant', text: point.assistantQuote });
    setIncoming({ messages, truncated: false, redactions: 0, fromEntry: true });
  }
  function open(data?: ProjectData) {
    setSelectedNote(undefined);
    setMode(modeFor(data?.entries[0]));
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
  function added({ project, entry, related, reused, skipped }: CompanionResult, memory?: string) {
    const noteId = related?.id ?? entry?.id;
    setSelectedNote(noteId && memory ? { id: noteId, text: memory } : undefined);
    const existing = current?.entries ?? [];
    const entries = related ? merge(related, existing) : existing;
    clear();
    setSkipped(skipped);
    if (entry?.insight) setMode(modeFor(entry));
    setCurrent({ project, entries: entry?.insight ? merge(entry, entries) : entries });
    setProjects((list) => merge(project, list));
    setSelected(entry?.id ?? '');
    setView(entry?.insight ? 'point' : 'quiet');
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
        if (!signal.aborted)
          setError(
            t('无法读取伴学记录，请刷新后重试。', 'Couldn’t load your history. Refresh and try again.'),
          );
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
        setError(
          e instanceof Error ? e.message : t('操作未完成，请重试。', 'That didn’t work. Please try again.'),
        );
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
    setCurrent(
      (prev) => prev && { ...prev, entries: prev.entries.map((e) => (e.id === saved.id ? saved : e)) },
    );
  }
  function mark(state: CompanionState) {
    if (!project || !entry) return;
    void perform(async (signal) =>
      updateEntry((await companionApi.state(project.id, entry.id, state, signal)).entry),
    );
  }
  function ask(referenceId?: string) {
    const text = referenceId
      ? studyText(project, '公开资料能核实哪些说法？', 'Which claims does this source support?')
      : question.trim();
    if (!project || !entry || !target || !text) return;
    setAskBusy(true);
    void perform(async (signal) => {
      const result = await companionApi.ask(
        project.id,
        entry.id,
        target.ticket,
        text,
        signal,
        explanationLanguage,
        referenceId,
      );
      updateEntry(result.entry);
      if (!referenceId) setQuestion('');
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
      <div className="companion-row companion-toolbar" ref={toolbar}>
        <div className="companion-modes" role="group" aria-label={t('伴学方式', 'Companion mode')}>
          {(['discovery', 'expansion'] as const).map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={mode === k}
              disabled={busy}
              onClick={() => switchMode(k)}
            >
              {k === 'discovery' ? <ScanSearch size={16} /> : <Compass size={16} />}
              {pointType[k]}
            </button>
          ))}
        </div>
        <label className="companion-row companion-language">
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
      </div>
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
          {t(
            '已找到相同片段的分析，本次没有重复请求模型。',
            'Showing the saved analysis for this excerpt. Nothing was sent again.',
          )}
        </small>
      )}
      {skipped && view === 'point' && (
        <small role="status">
          {skipped === 'duplicate'
            ? t(
                '这个拓展方向已分享过，保留本次发现。',
                'You’ve seen this idea before. Your new discovery is saved.',
              )
            : t(
                '另一条建议的原话或出处无法核对，已保留能核对的部分。',
                'One suggestion could not be verified. The other has been saved.',
              )}
        </small>
      )}
      {view === 'import' ? (
        <>
          {current?.entries.length ? (
            <button
              type="button"
              disabled={busy}
              className="link-btn"
              onClick={() => choose(entry?.id ?? current.entries[0]!.id)}
            >
              <ArrowLeft size={13} />
              {t('返回讲解', 'Back to explanation')}
            </button>
          ) : null}
          {!incoming && mode === 'expansion' && (
            <p className="companion-intro">
              {t(
                '不用先想好学什么，可以从你做过的事里找新方法。',
                'Start with your work. No need to choose what to learn first.',
              )}
            </p>
          )}
          <CompanionInput
            incoming={incoming}
            expandOnly={mode === 'expansion'}
            history={current?.entries}
            fromPoint={
              incoming?.fromEntry && entry?.insight && 'method' in entry.insight ? entry.insight : undefined
            }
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
        <div className={'companion-reading' + (showHistory ? ' with-history' : '')}>
          <div>
            {!reading && (
              <div className="companion-quiet" role="status">
                <Check size={18} />
                <div>
                  <strong>
                    {mode === 'discovery'
                      ? entry
                        ? t('这条拓展没有配套的发现', 'No discovery is paired with this idea')
                        : t('这次没有发现需要纠正的地方', 'No mismatch to flag this time')
                      : entry
                        ? t('这条发现还没有配套的拓展', 'No idea is paired with this discovery')
                        : t('这次还没有合适的新方向', 'No new direction for this excerpt yet')}
                  </strong>
                  <p>
                    {mode === 'discovery'
                      ? t(
                          '可以继续导入对话，对照你的要求和 AI 的方案。',
                          'Import a chat to compare your request with the AI’s plan.',
                        )
                      : t(
                          '可以补充正在做的事，或选几条相关的 Agent 记忆。',
                          'Add more context or choose a few relevant agent notes.',
                        )}
                  </p>
                  {mode === 'expansion' && (
                    <button type="button" className="secondary-btn" onClick={() => expand()} disabled={busy}>
                      {t('补充背景再拓展', 'Explore with more context')}
                    </button>
                  )}
                </div>
              </div>
            )}
            {reading && point && entry && (
              <article className="companion-point" key={entry.id}>
                <CompanionArticle
                  point={point}
                  busy={busy}
                  target={target?.label}
                  verified={entry.discussion.some((v) => v.source)}
                  memory={selectedNote?.id === entry.id ? selectedNote.text : undefined}
                  onVerify={ask}
                />
                <div className="companion-actions">
                  {mode === 'expansion' ? (
                    <button type="button" className="secondary-btn" disabled={busy} onClick={() => expand()}>
                      <Shuffle size={14} />
                      {t('换个方向', 'Try another direction')}
                    </button>
                  ) : entry.pair ? (
                    <button
                      type="button"
                      className="secondary-btn"
                      onClick={() => choose(entry.pair!)}
                      disabled={busy}
                    >
                      <Compass size={14} />
                      {t('看这次拓展', 'See the related idea')}
                    </button>
                  ) : (
                    <button type="button" className="secondary-btn" onClick={() => expand()} disabled={busy}>
                      <Compass size={14} />
                      {t('从这段话拓展', 'Explore this excerpt')}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    className="link-btn companion-mark"
                    title={t(
                      '在项目记录里标为已知道，随时可以撤销。',
                      'Mark this idea as familiar in the project history. You can undo this.',
                    )}
                    onClick={() => mark(entry.state === 'learned' ? 'open' : 'learned')}
                  >
                    {entry.state === 'learned' ? (
                      <>
                        <Check size={14} />
                        {t('已知道 · 撤销', 'Already knew this · Undo')}
                      </>
                    ) : (
                      t('我已知道', 'I know this')
                    )}
                  </button>
                  <button
                    type="button"
                    className="link-btn companion-mark"
                    title={t(
                      '标记为已略过，仍可从项目记录打开。',
                      'Mark as skipped. You can still open it in the project history.',
                    )}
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
                    {v.source && <Reference source={v.source} />}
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
                      <button
                        type="button"
                        className="secondary-btn"
                        onClick={() => request.current?.abort()}
                      >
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
                  {target && (
                    <small>
                      {t(
                        `仅把当前讲解、引用原话和这次问题发送给 ${target.label}。`,
                        `Only this explanation, the original quote and your question will be sent to ${target.label}.`,
                      )}
                    </small>
                  )}
                </form>
              </article>
            )}
          </div>
          {showHistory && (
            <nav aria-label={t('项目学习记录', 'Project history')} className="companion-history">
              <h3>
                {mode === 'expansion' ? t('以往拓展', 'Past ideas') : t('以往发现', 'Past discoveries')}
              </h3>
              {history.map((item) => (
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

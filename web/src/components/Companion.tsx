import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Brain,
  Check,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Settings2,
  Compass,
  Loader2,
  Plus,
  ScanSearch,
  Shuffle,
  Trash2,
} from 'lucide-react';
import type {
  CompanionEntry,
  CompanionProject,
  CompanionResult,
  CompanionState,
  CompanionTarget,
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
import { FollowLink } from './CompanionLink';
import {
  modeFor,
  selectEntry,
  resume,
  rememberPosition,
  lastProject,
  forgetPosition,
  type Mode,
  type ReadingPosition,
} from '../lib/companion-history';
import { CompanionInput, type ImportStart } from './CompanionInput';
import '../styles/companion.css';

type Props = { connected: boolean; onSettings: () => void; settingsOpen?: boolean };
type ProjectData = { project: CompanionProject; entries: CompanionEntry[] };
const followUpPrompts = [
  ['换个通俗的说法', 'Put it in plain language'],
  ['用例子讲明白', 'Show me an example'],
  ['结合我的情况改写指令', 'Adapt the prompt to my situation'],
] as const;

function historyOfExpansion(
  entries: CompanionEntry[] | undefined,
  entry: CompanionEntry,
  position: ReadingPosition,
) {
  const related = entries?.filter(
    (e) => e.id === entry.pair || (e.insight?.kind === 'expansion' && e.insight.basedOn === entry.id),
  );
  return related?.find((e) => e.id === position.expansion) ?? related?.[0];
}

function merge<T extends { id: string }>(item: T, items: T[]) {
  return [item, ...items.filter((v) => v.id !== item.id)];
}

export function Companion({ connected, onSettings, settingsOpen }: Props) {
  useLanguage();
  const [projects, setProjects] = useState<CompanionProject[]>([]);
  const [current, setCurrent] = useState<ProjectData>();
  const [draftLanguage, setDraftLanguage] = useState<Language>();
  const [watched, watch] = useState<string>();
  const [view, setView] = useState<'import' | 'point' | 'quiet'>('import');
  const [incoming, setIncoming] = useState<ImportStart>();
  const [position, setPosition] = useState<ReadingPosition>({ current: '' });
  const [linkId, setLinkId] = useState<string>();
  const [showOptions, setShowOptions] = useState(false);
  const [busy, setBusy] = useState(false);
  const [action, setAction] = useState<'continue' | 'expand' | 'ask' | 'verify'>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [target, setTarget] = useState<CompanionTarget>();
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const request = useRef<AbortController | null>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const project = current?.project;
  const link = project?.links.find((l) => l.threadId === linkId) ?? project?.links[0];
  const explanationLanguage = project ? languageOf(project) : (draftLanguage ?? defaultExplanationLanguage());
  const entry = current?.entries.find((e) => e.id === position.current);
  const point = entry?.insight;
  const mode = modeFor(entry);
  const history = current?.entries.filter((item) => modeFor(item) === mode) ?? [];
  const index = history.findIndex((item) => item.id === entry?.id);
  const [questions, setQuestions] = useState<Record<string, string>>({});
  const question = questions[position.current] ?? '';
  const setQuestion = (text: string) => setQuestions((prev) => ({ ...prev, [position.current]: text }));
  const [previous, setPrevious] = useState<string[]>();
  const [selectedNote, setSelectedNote] = useState<{ id: string; text: string }>();
  const scroll = useRef(new Map<string, number>());
  const capturePosition = () => {
    const bar = toolbar.current;
    const container = bar?.closest('.bookshelf-scroll');
    if (!bar || !container || view !== 'point' || !entry) return;
    scroll.current.set(
      entry.id,
      Math.max(0, container.getBoundingClientRect().top - bar.getBoundingClientRect().top),
    );
  };
  useLayoutEffect(() => {
    const bar = toolbar.current;
    const container = bar?.closest('.bookshelf-scroll');
    if (!bar || !container) return;
    const offset = bar.getBoundingClientRect().top - container.getBoundingClientRect().top;
    const saved = view === 'point' ? scroll.current.get(position.current) : undefined;
    if (saved || offset < 0) container.scrollTop += offset + (saved ?? 0);
  }, [position.current, view, project?.id]);
  useEffect(() => {
    if (project) rememberPosition(project.id, position);
  }, [project?.id, position]);

  function clear() {
    setError('');
    setNotice('');
    setIncoming(undefined);
    setShowOptions(false);
  }
  function choose(id: string) {
    const next = current?.entries.find((item) => item.id === id);
    if (!current || !next) return;
    capturePosition();
    clear();
    setPosition(selectEntry(current.entries, next, position));
    setView('point');
  }
  function start(input?: ImportStart) {
    capturePosition();
    clear();
    setIncoming(input);
    setView('import');
  }
  function switchMode(next: Mode) {
    if (next === mode) return;
    const nextId = position[next];
    if (!nextId) return;
    capturePosition();
    clear();
    setPosition({ ...position, current: nextId });
    setView('point');
  }
  function open(data?: ProjectData) {
    clear();
    watch(undefined);
    setLinkId(undefined);
    setSelectedNote(undefined);
    setPrevious(undefined);
    setQuestions({});
    scroll.current.clear();
    if (!data) setDraftLanguage(undefined);
    setCurrent(data);
    setPosition(data ? resume(data.project.id, data.entries) : { current: '' });
    setView(data?.entries.length ? 'point' : 'import');
  }
  function added({ project, entry, related, reused, skipped }: CompanionResult, memory?: string[]) {
    const existing = current?.entries ?? [];
    function put(item: CompanionEntry, entries: CompanionEntry[]) {
      if (reused && entries.some((e) => e.id === item.id))
        return entries.map((e) => (e.id === item.id ? item : e));
      return merge(item, entries);
    }
    const paired = related ? put(related, existing) : existing;
    const entries = entry?.insight ? put(entry, paired) : paired;
    clear();
    if (memory?.length) {
      const cited = related ?? entry;
      const item = cited?.insight;
      const note =
        item && 'memoryIndex' in item && item.memoryIndex ? memory[item.memoryIndex - 1] : undefined;
      setSelectedNote(cited && note ? { id: cited.id, text: note } : undefined);
      setPrevious(memory);
    }
    setCurrent({ project, entries });
    setProjects((list) => merge(project, list));
    setPosition(entry?.insight ? selectEntry(entries, entry, position) : position);
    setView(entry?.insight ? 'point' : 'quiet');
    if (reused)
      setNotice(t('已打开相同内容的记录，没有重复发送。', 'Opened a saved result. Nothing was sent again.'));
    else if (skipped === 'duplicate')
      setNotice(
        t(
          '这个拓展方向已经分享过，已保留本次发现。',
          'This idea was already shared. The discovery is saved.',
        ),
      );
    else if (skipped)
      setNotice(
        t(
          '另一条建议暂时无法核实，已保留能核对的部分。',
          'One suggestion could not be verified. The other has been saved.',
        ),
      );
  }
  function loadMore(threadId: string) {
    const linked = project?.links.find((v) => v.threadId === threadId);
    if (!project || !linked) return;
    setAction('continue');
    setNotice('');
    void perform(async (signal) => {
      const preview = await companionApi.preview(
        { source: 'codex', threadId, projectId: project.id, after: linked.lastMessage },
        signal,
      );
      if (signal.aborted) return;
      if (!preview.messages.length || preview.messages.at(-1)!.id === linked.lastMessage) {
        setNotice(t('这段会话还没有新的完整回复。', 'No new completed replies in this chat yet.'));
        return;
      }
      setLinkId(threadId);
      start({ kind: 'chat', threadId, preview });
    });
  }
  function unlink() {
    if (!project || !link) return;
    void perform(async (signal) => {
      const { project: saved } = await companionApi.unlink(project.id, link.threadId, signal);
      watch(undefined);
      setLinkId(undefined);
      setProjects((list) => merge(saved, list));
      setCurrent((prev) => prev && { ...prev, project: saved });
      setNotice(t('已解除关联，原有记录会保留。', 'Chat unlinked. Your history is kept.'));
    });
  }
  function expand() {
    if (!project || !entry || !target) return;
    setAction('expand');
    setNotice('');
    void perform(async (signal) => {
      const result = await companionApi.explore(
        project.id,
        entry.id,
        target.ticket,
        explanationLanguage,
        signal,
      );
      if (signal.aborted) return;
      if (!result.entry?.insight) {
        setNotice(
          result.skipped === 'duplicate'
            ? t(
                '这个方向已经分享过，当前内容已保留。',
                'You’ve seen this approach before. Your current result is unchanged.',
              )
            : t('暂无新的做法，仍保留当前内容。', 'No new approach yet. Your current result is unchanged.'),
        );
        return;
      }
      capturePosition();
      added(result);
    });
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
          const last = lastProject();
          const chosen = projects.find((p) => p.id === last) ?? projects[0];
          const data = await companionApi.details(chosen.id, signal);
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
      setAction(undefined);
      request.current = null;
    }
  }
  function changeLanguage(next: Language) {
    if (!project) return setDraftLanguage(next);
    void perform(async (signal) => {
      const { project: saved } = await companionApi.setLanguage(project.id, next, signal);
      setProjects((list) => list.map((p) => (p.id === saved.id ? saved : p)));
      setCurrent((prev) => prev && { ...prev, project: saved });
      setNotice('');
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
    setNotice('');
    setAction(referenceId ? 'verify' : 'ask');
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
      if (signal.aborted) return;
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
      forgetPosition(project.id);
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
  const alternate =
    point?.kind === 'discovery' && entry ? historyOfExpansion(current?.entries, entry, position) : undefined;
  const feedback = error
    ? <span className="companion-error" role="alert">{error}</span>
    : notice && <small role="status">{notice}</small>;
  const settings = (
    <label className="companion-row companion-language">
      {t('讲解语言', 'Explanations')}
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
  );
  return (
    <div className="companion" ref={toolbar}>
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
              else
                void perform(async (signal) => {
                  const data = await companionApi.details(id, signal);
                  if (!signal.aborted) open(data);
                });
            }}
          >
            <option value="">{project ? t('新建项目', 'New project') : t('新项目', 'New project')}</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
          {project && (
            <div className="companion-tools companion-project-tools">
              <div className="companion-tools companion-project-actions">
                {view !== 'import' ? (
                  <>
                    {link && (
                      <FollowLink
                        key={project.id + link.threadId + link.lastMessage}
                        projectId={project.id}
                        multiple={project.links.length > 1}
                        link={link}
                        busy={busy}
                        checking={action === 'continue'}
                        following={watched === link.threadId}
                        reload={() => loadMore(link.threadId)}
                        cancel={() => request.current?.abort()}
                        setFollowing={(value) => watch(value ? link.threadId : undefined)}
                      />
                    )}
                    <button
                      type="button"
                      className={link ? 'link-btn' : 'secondary-btn'}
                      disabled={busy}
                      onClick={() => start()}
                    >
                      <Plus size={14} />
                      {t('导入对话', 'Import chat')}
                    </button>
                    <button
                      type="button"
                      className="link-btn"
                      disabled={busy}
                      onClick={() => start({ kind: 'memory' })}
                      title={t('从本机 Codex 加载可选摘要', 'Load local Codex notes for selection')}
                    >
                      <Brain size={15} />
                      {t('用记忆拓展', 'Explore from memory')}
                    </button>
                  </>
                ) : current?.entries.length ? (
                  <button
                    className="link-btn"
                    type="button"
                    disabled={busy}
                    onClick={() => choose(entry?.id ?? current.entries[0]!.id)}
                  >
                    <ArrowLeft size={14} />
                    {t('返回讲解', 'Back to results')}
                  </button>
                ) : null}
              </div>
              <button
                className="link-btn companion-settings-btn"
                type="button"
                aria-label={t('项目设置', 'Project settings')}
                aria-expanded={showOptions}
                title={t('项目设置', 'Project settings')}
                disabled={busy}
                onClick={() => setShowOptions(!showOptions)}
              >
                <Settings2 size={16} />
                {t('设置', 'Settings')}
              </button>
            </div>
          )}
        </div>
      )}
      {project && showOptions && (
        <div className="companion-row companion-project-settings">
          {settings}
          {link && (
            <div className="companion-tools">
              <select
                aria-label={t('已关联的会话', 'Linked chat')}
                className="text-input"
                value={link.threadId}
                disabled={busy}
                onChange={(e) => {
                  watch(undefined);
                  setLinkId(e.target.value);
                  setNotice('');
                }}
              >
                {project.links.map((l) => (
                  <option key={l.threadId} value={l.threadId}>
                    {t('会话', 'Chat')} · {l.threadId.slice(-8)}
                  </option>
                ))}
              </select>
              <label
                className="companion-option"
                title={t(
                  '只在此页面检查新消息，不会自动提交模型。',
                  'Checks while visible. Never sends automatically.',
                )}
              >
                <input
                  type="checkbox"
                  aria-label={t('跟随会话', 'Follow chat')}
                  checked={watched === link.threadId}
                  disabled={busy}
                  onChange={(e) => watch(e.target.checked ? link.threadId : undefined)}
                />
                {t('跟随会话，仅提醒', 'Follow chat · Notify only')}
              </label>
              <button type="button" className="link-btn" disabled={busy} onClick={unlink}>
                {t('解除关联', 'Unlink')}
              </button>
            </div>
          )}
          <button
            className="link-btn companion-delete"
            type="button"
            disabled={busy}
            aria-label={t('删除伴学项目', 'Delete learning project')}
            onClick={remove}
          >
            <Trash2 size={13} />
            {t('删除项目', 'Delete project')}
          </button>
        </div>
      )}
      {view === 'point' && entry && (
        <div className="companion-row companion-toolbar">
          <div className="companion-modes" role="group" aria-label={t('伴学记录', 'Results')}>
            {(['discovery', 'expansion'] as const).map((k) =>
              position[k] ? (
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
              ) : null,
            )}
          </div>
          {history.length > 1 && (
            <div className="companion-history">
              <button
                type="button"
                aria-label={t('上一条', 'Previous result')}
                disabled={busy || index >= history.length - 1}
                onClick={() => choose(history[index + 1]!.id)}
              >
                <ChevronLeft size={15} />
              </button>
              <label className="companion-jump">
                <span aria-hidden="true">
                  {history.length - index} / {history.length}
                  <ChevronDown size={13} />
                </span>
                <select
                  className="text-input"
                  disabled={busy}
                  value={position.current}
                  aria-label={
                    mode === 'expansion'
                      ? t('拓展记录', 'Previous ideas')
                      : t('发现记录', 'Previous discoveries')
                  }
                  onChange={(e) => choose(e.target.value)}
                >
                  {history.map((item, i) => (
                    <option value={item.id} key={item.id}>
                      {history.length - i} · {item.insight?.title}
                      {item.state === 'dismissed'
                        ? t(' · 已略过', ' · Skipped')
                        : item.state === 'learned'
                          ? t(' · 已知道', ' · Familiar')
                          : ''}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                aria-label={t('下一条', 'Next result')}
                disabled={busy || index <= 0}
                onClick={() => choose(history[index - 1]!.id)}
              >
                <ChevronRight size={15} />
              </button>
            </div>
          )}
          {feedback}
        </div>
      )}
      {!(view === 'point' && entry) && feedback}
      {view === 'import' ? (
        <>
          <CompanionInput
            languageControl={!project ? settings : null}
            key={(project?.id ?? 'new') + (incoming?.kind === 'chat' ? '/' + incoming.threadId : '')}
            incoming={incoming}
            previous={previous}
            history={current?.entries}
            project={project}
            explanationLanguage={explanationLanguage}
            disabled={busy}
            target={target}
            onAnalysis={(result, notes, linkedThreadId) => {
              if (linkedThreadId) {
                setLinkId(linkedThreadId);
                watch((selected) => (selected === linkedThreadId ? selected : undefined));
              }
              added(result, notes);
            }}
            onSettings={onSettings}
            onTargetChange={updateTarget}
            onWorking={setBusy}
          />
        </>
      ) : view === 'quiet' ? (
        <div className="companion-quiet" role="status">
          <Check size={18} />
          <div>
            <strong>{t('这次没有发现需要纠正的地方', 'No mismatch to flag this time')}</strong>
            <p>
              {t('可以继续导入对话，或从记忆里找新做法。', 'Import another chat or explore from memory.')}
            </p>
            {current?.entries.length ? (
              <button
                className="link-btn"
                type="button"
                disabled={busy}
                onClick={() => choose(entry?.id ?? current.entries[0]!.id)}
              >
                {t('返回讲解', 'Back to results')}
              </button>
            ) : null}
          </div>
        </div>
      ) : (
        point &&
        entry && (
          <article className="companion-point" key={entry.id}>
            <CompanionArticle
              point={point}
              busy={busy}
              target={target?.label}
              verified={entry.discussion.some((v) => v.source)}
              memory={selectedNote?.id === entry.id ? selectedNote.text : undefined}
              onVerify={ask}
              cancelVerification={action === 'verify' ? () => request.current?.abort() : undefined}
            />
            <div className="companion-actions">
              {alternate ? (
                <button
                  type="button"
                  className="secondary-btn"
                  disabled={busy}
                  onClick={() => choose(alternate.id)}
                >
                  <Compass size={14} />
                  {t('看这次拓展', 'See the related idea')}
                </button>
              ) : action === 'expand' ? (
                <button className="secondary-btn" type="button" onClick={() => request.current?.abort()}>
                  <Loader2 size={14} className="spin" />
                  {t('停止拓展', 'Stop exploring')}
                </button>
              ) : (
                <button
                  type="button"
                  className="secondary-btn"
                  disabled={busy}
                  onClick={target ? expand : onSettings}
                >
                  {mode === 'expansion' ? <Shuffle size={14} /> : <Compass size={14} />}
                  {!target
                    ? t('连接模型', 'Connect a model')
                    : mode === 'expansion'
                      ? t('换个方向', 'Try another direction')
                      : t('从这段话拓展', 'Explore this excerpt')}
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
            {!alternate && target && (
              <small className="companion-extend-info">
                {t(
                  `拓展时只向 ${target.label} 发送这条的引文、方法和用途。`,
                  `Exploring sends only this excerpt, method and use to ${target.label}.`,
                )}
              </small>
            )}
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
                {action === 'ask' ? (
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
        )
      )}
    </div>
  );
}

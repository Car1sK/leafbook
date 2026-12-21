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
import { companionApi, pointType, speaker } from '../lib/companion';
import { CompanionInput } from './CompanionInput';
import '../styles/companion.css';

type Props = { connected: boolean; onSettings: () => void; settingsOpen?: boolean };
type ProjectData = { project: CompanionProject; entries: CompanionEntry[] };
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
          aria-label="跟随会话"
          checked={following}
          onChange={(e) => {
            setFollowing(e.target.checked);
            setPending(undefined);
            setError(false);
          }}
        />
        跟随会话 · {link.threadId.slice(0, 8)}
      </label>
      {error ? (
        <small role="status">读取失败，已停止跟随。</small>
      ) : pending ? (
        <button type="button" className="link-btn" onClick={() => open(pending)}>
          预览新增对话
        </button>
      ) : (
        <small>仅在此页可见时检查，不自动发送给模型。</small>
      )}
    </div>
  );
}

export function Companion({ connected, onSettings, settingsOpen }: Props) {
  const [projects, setProjects] = useState<CompanionProject[]>([]);
  const [current, setCurrent] = useState<ProjectData>();
  const [watched, watch] = useState<string>();
  const [view, setView] = useState<'import' | 'point' | 'quiet'>('import');
  const [incoming, setIncoming] = useState<TranscriptPreview>();
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [target, setTarget] = useState<CompanionTarget>();
  const [refresh, setRefresh] = useState(0);
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(true);
  const request = useRef<AbortController | null>(null);
  const project = current?.project;
  const entry = current?.entries.find((e) => e.id === selected);
  const point = entry?.insight;
  const [askBusy, setAskBusy] = useState(false);
  function clear() {
    setNotice('');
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
    if (reused) setNotice('已找到相同片段的分析，本次没有重复请求模型。');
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
        if (!signal.aborted) setError('无法读取伴学记录，请刷新后重试。');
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
        const msg = e instanceof Error ? e.message : '操作未完成，请重试。';
        setError(msg);
        if (msg.includes('连接已改变')) updateTarget();
      }
    } finally {
      setBusy(false);
      setAskBusy(false);
      request.current = null;
    }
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
      updateEntry((await companionApi.ask(project.id, entry.id, target.ticket, question.trim(), signal)).entry);
      setQuestion('');
    });
  }
  function remove() {
    if (!project || !window.confirm('删除「' + project.title + '」的全部伴学记录和关联？原始对话与书本会保留。'))
      return;
    void perform(async (signal) => {
      await companionApi.remove(project.id, signal);
      setProjects((list) => list.filter((p) => p.id !== project.id));
      open();
    });
  }

  if (loading)
    return (
      <p className="companion-loading" role="status">
        正在打开伴学…
      </p>
    );
  return (
    <div className="companion">
      {!!projects.length && (
        <div className="companion-row companion-project">
          <select
            className="text-input"
            aria-label="伴学项目"
            disabled={busy}
            value={project?.id ?? ''}
            onChange={(e) => {
              const id = e.target.value;
              if (!id) open();
              else void perform(async (signal) => open(await companionApi.details(id, signal)));
            }}
          >
            <option value="">新项目</option>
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
                  继续导入
                </button>
              )}
              <button type="button" disabled={busy} className="link-btn" onClick={() => open()}>
                新项目
              </button>
              <button
                type="button"
                disabled={busy}
                className="link-btn companion-delete"
                aria-label="删除伴学项目"
                title="删除伴学项目"
                onClick={remove}
              >
                <Trash2 size={13} />
                删除项目
              </button>
            </div>
          )}
        </div>
      )}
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
      {notice && <small role="status">{notice}</small>}
      {view === 'import' ? (
        <>
          {current?.entries.length ? (
            <button type="button" disabled={busy} className="link-btn" onClick={() => choose(current.entries[0]!.id)}>
              <ArrowLeft size={13} />
              返回讲解
            </button>
          ) : null}
          <CompanionInput
            incoming={incoming}
            key={project?.id ?? 'new'}
            project={project}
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
                  <strong>可以继续手头的工作</strong>
                  <p>这段对话里暂时没有值得停下来学的地方。遇到新的选择或难点时再导入。</p>
                </div>
              </div>
            )}
            {view === 'point' && point && entry && (
              <article className="companion-point">
                <span className="companion-kicker">{pointType[point.kind]}</span>
                <h2>{point.title}</h2>
                <blockquote>
                  <span>{speaker[point.role]}的原话</span>
                  {point.quote}
                </blockquote>
                <p>{point.explanation}</p>
                <h3>怎么判断</h3>
                <p>{point.criterion}</p>
                <h3>下一步怎么验证</h3>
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
                        已理解 · 撤销
                      </>
                    ) : (
                      '我理解了'
                    )}
                  </button>
                  <button
                    type="button"
                    className="link-btn"
                    disabled={busy}
                    onClick={() => mark(entry.state === 'dismissed' ? 'open' : 'dismissed')}
                  >
                    {entry.state === 'dismissed' ? '恢复这条' : '暂时略过'}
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
                    {['这是什么？', '用例子讲明白', '怎样验收？'].map((q) => (
                      <button
                        type="button"
                        key={q}
                        disabled={busy}
                        className="link-btn"
                        onClick={() => setQuestion(q)}
                      >
                        {q}
                      </button>
                    ))}
                  </div>
                  <div className="companion-row">
                    <input
                      className="text-input"
                      value={question}
                      maxLength={500}
                      placeholder="还有哪一步没看懂？"
                      aria-label="伴学追问"
                      onChange={(e) => setQuestion(e.target.value)}
                      disabled={busy}
                    />
                    {askBusy ? (
                      <button type="button" className="secondary-btn" onClick={() => request.current?.abort()}>
                        <Loader2 size={14} className="spin" />
                        停止
                      </button>
                    ) : target ? (
                      <button type="submit" disabled={busy || !question.trim()} className="primary-btn">
                        追问
                      </button>
                    ) : (
                      <button type="button" className="secondary-btn" onClick={onSettings}>
                        连接模型
                      </button>
                    )}
                  </div>
                  {target && <small>仅把当前讲解、引用原话和这次问题发送给 {target.label}。</small>}
                </form>
              </article>
            )}
          </div>
          {!!current?.entries.length && (
            <nav aria-label="项目学习记录" className="companion-history">
              <h3>项目学习记录</h3>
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
                    {item.state === 'dismissed' ? ' · 已略过' : ''}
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

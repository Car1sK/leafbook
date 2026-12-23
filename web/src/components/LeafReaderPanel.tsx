import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronRight,
  Circle,
  Compass,
  FolderInput,
  Loader2,
  MessageSquareText,
  Pencil,
  RotateCcw,
  Square,
  Trash2,
} from 'lucide-react';
import {
  findOwningTrunkId,
  flattenClusterLeaves,
  getAncestorPathIds,
  getDirectLeaves,
  getTrunkDisplayCode,
} from '../lib/tree';
import { t, useLanguage } from '../lib/language';
import { useEscapeStack } from '../lib/useEscapeStack';
import type { AnchorQuote, BranchStyle, Chapter, KnowledgeNode, MasteryStatus, NodeCitation } from '../types';
import { VersionPicker, type PickVersion } from './Discussion';
import { MarkdownArticle } from './MarkdownArticle';
import type { QuizPersistenceContext } from './StudyBlocks';

interface LeafReaderPanelProps {
  chapter: Chapter;
  bodyScrollRef: React.Ref<HTMLDivElement>;
  leafNode: KnowledgeNode;
  isStreaming: boolean;
  quizContext?: QuizPersistenceContext;
  onClose: () => void;
  onSelectLeaf: (leafId: string) => void;
  onJumpToTrunk: (trunkId: string, quote?: string) => void;
  question: string;
  questionPending: boolean;
  onQuestionChange: (text: string) => void;
  onSubmitQuestion: (question: string, branch?: BranchStyle) => void;
  onPick: PickVersion;
  discussion: React.ReactNode;
  onStopStream: (nodeId: string) => void;
  onRetryLeaf: (nodeId: string, action?: 'retry' | 'resume' | 'regenerate') => void;
  onRenameLeaf: (nodeId: string, title: string) => void;
  onDeleteLeaf: (nodeId: string) => void;
  onPromoteLeaf?: (nodeId: string) => void;
  onMoveLeaf?: (nodeId: string) => void;
  onToggleLeafStyle?: (nodeId: string, nextStyle: BranchStyle) => void;
  onToggleMastery: (nodeId: string, next: MasteryStatus) => Promise<void>;
  onRunFeynman: (nodeId: string, explanation: string) => Promise<boolean>;
  onTermClick: (parentNodeId: string, anchor: AnchorQuote, rect: DOMRect) => void;
  onHighlightClick: (nodes: KnowledgeNode[], rect: DOMRect) => void;
  onTextSelect: (parentNodeId: string, anchor: AnchorQuote, rect: DOMRect) => void;
  onCitationClick?: (citation: NodeCitation) => void;
}

export function LeafReaderPanel({
  chapter,
  bodyScrollRef,
  leafNode,
  isStreaming,
  quizContext,
  onClose,
  onSelectLeaf,
  onJumpToTrunk,
  question,
  questionPending,
  onQuestionChange,
  onSubmitQuestion,
  onPick,
  discussion,
  onStopStream,
  onRetryLeaf,
  onRenameLeaf,
  onDeleteLeaf,
  onPromoteLeaf,
  onMoveLeaf,
  onToggleLeafStyle,
  onToggleMastery,
  onRunFeynman,
  onTermClick,
  onHighlightClick,
  onTextSelect,
  onCitationClick,
}: LeafReaderPanelProps) {
  useLanguage();
  const [editingTitle, setEditingTitle] = useState(false);
  const [draftTitle, setDraftTitle] = useState(leafNode.title);
  const [feynmanOpen, setFeynmanOpen] = useState(false);
  const [feynmanInput, setFeynmanInput] = useState('');
  const [feynmanBusy, setFeynmanBusy] = useState(false);
  const [masteryBusy, setMasteryBusy] = useState(false);

  const isMastered = leafNode.mastery === 'mastered';
  const isDivergent = leafNode.branchStyle === 'divergent';

  useEffect(() => {
    setDraftTitle(leafNode.title);
  }, [leafNode.title]);

  // Lowest Escape priority (0) so any open popover, modal, or drawer closes first
  useEscapeStack(!editingTitle, onClose, 0);

  const owningTrunkId = useMemo(() => findOwningTrunkId(chapter, leafNode.id), [chapter, leafNode.id]);
  const owningTrunkCode = useMemo(
    () => getTrunkDisplayCode(chapter, owningTrunkId),
    [chapter, owningTrunkId],
  );

  // Twig path strictly from the owning trunk node down to this leaf
  const twigPath = useMemo(() => {
    const full = getAncestorPathIds(chapter, leafNode.id);
    const startIdx = owningTrunkId ? full.indexOf(owningTrunkId) : 0;
    return full
      .slice(Math.max(0, startIdx))
      .map((id) => chapter.nodes[id])
      .filter((n): n is KnowledgeNode => Boolean(n));
  }, [chapter, leafNode.id, owningTrunkId]);

  const tabs = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const area = tabs.current;
    const active = area?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!area || !active) return;
    const bounds = area.getBoundingClientRect();
    const item = active.getBoundingClientRect();
    if (item.left < bounds.left) area.scrollLeft += item.left - bounds.left;
    else if (item.right > bounds.right - 20) area.scrollLeft += item.right - bounds.right + 20;
  }, [leafNode.id]);

  const clusterLeaves = useMemo(
    () => (owningTrunkId ? flattenClusterLeaves(chapter, owningTrunkId) : []),
    [chapter, owningTrunkId],
  );

  const prevDirectLeavesRef = useRef<KnowledgeNode[]>([]);
  const directChildLeaves = useMemo(() => {
    const fresh = getDirectLeaves(chapter, leafNode.id);
    const prev = prevDirectLeavesRef.current;
    if (prev.length === fresh.length && prev.every((n, i) => n === fresh[i])) {
      return prev;
    }
    prevDirectLeavesRef.current = fresh;
    return fresh;
  }, [chapter, leafNode.id]);

  function submitQuestion(branch?: BranchStyle) {
    const q = question.trim();
    if (!q || questionPending || isStreaming || (!branch && !leafNode.content.trim())) return;
    onSubmitQuestion(q, branch);
  }

  function commitRename(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = draftTitle.trim();
    setEditingTitle(false);
    if (cleaned && cleaned !== leafNode.title) {
      onRenameLeaf(leafNode.id, cleaned);
    } else {
      setDraftTitle(leafNode.title);
    }
  }

  async function handleToggleMasteryClick() {
    if (masteryBusy) return;
    setMasteryBusy(true);
    try {
      await onToggleMastery(leafNode.id, isMastered ? 'digesting' : 'mastered');
    } finally {
      setMasteryBusy(false);
    }
  }

  async function handleSubmitFeynman(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = feynmanInput.trim();
    if (cleaned.length < 2 || feynmanBusy) return;
    setFeynmanBusy(true);
    try {
      if (!await onRunFeynman(leafNode.id, cleaned)) return;
      setFeynmanOpen(false);
      setFeynmanInput('');
    } finally {
      setFeynmanBusy(false);
    }
  }

  return (
    <div
      className="leaf-panel"
      role="region"
      aria-label={t(`概念叶阅读：${leafNode.title}`, `Side question · ${leafNode.title}`)}
    >
      {/* Top Bar: Back to Chapter + Mastery Toggle + Quiet Actions */}
      <div className="leaf-panel__top">
        <div className="leaf-panel__top-inner">
          <button type="button" className="leaf-back-btn" onClick={onClose}>
            <ArrowLeft size={14} />
            <span>{t('返回章节', 'Back to chapter')}</span>
          </button>

          <div className="leaf-panel__actions">
            <VersionPicker nodeId={leafNode.id} answer={leafNode} onPick={onPick} disabled={isStreaming}/>
            {isStreaming ? (
              <button
                type="button"
                className="secondary-btn"
                style={{ padding: '4px 9px', fontSize: 12 }}
                onClick={() => onStopStream(leafNode.id)}
              >
                <Square size={10} /> {t('停止', 'Stop')}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className={`leaf-mastery-btn${isMastered ? ' is-mastered' : ''}`}
                  disabled={masteryBusy}
                  title={isMastered ? t('点击切回待消化', 'Mark as still learning') : t('手动标记为已掌握', 'Mark as mastered')}
                  onClick={() => void handleToggleMasteryClick()}
                >
                  {isMastered ? <Check size={12} /> : <Circle size={11} />}
                  <span>{isMastered ? t('已掌握', 'Mastered') : t('待消化', 'Learning')}</span>
                </button>
                {onPromoteLeaf && (
                  <button
                    type="button"
                    className="leaf-action-chip"
                    title={t('把这条旁支升为主线平行分支（下级概念叶一并保留）', 'Add this side question to the main path as a parallel branch, keeping all its follow-ups.')}
                    onClick={() => onPromoteLeaf(leafNode.id)}
                  >
                    <ArrowUpRight size={12} />
                    <span>{t('收入主线', 'Add to main path')}</span>
                  </button>
                )}
                {onMoveLeaf && (
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ width: 28, height: 28 }}
                    title={t('移动到本章其他小节或枝干下', 'Move to another section or branch in this chapter')}
                    onClick={() => onMoveLeaf(leafNode.id)}
                  >
                    <FolderInput size={13} />
                  </button>
                )}
                {onToggleLeafStyle && (
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ width: 28, height: 28 }}
                    title={isDivergent
                      ? t('当前：开放联想（点击切换为紧扣本节）', 'Exploring beyond this chapter. Switch to this section.')
                      : t('当前：紧扣本节（点击切换为开放联想）', 'Focused on this section. Explore beyond the chapter.')}
                    onClick={() => onToggleLeafStyle(leafNode.id, isDivergent ? 'child' : 'divergent')}
                  >
                    <Compass size={13} />
                  </button>
                )}
                <button
                  type="button"
                  className="icon-btn"
                  style={{ width: 28, height: 28 }}
                  title={t('重命名此概念叶', 'Rename this side question')}
                  onClick={() => setEditingTitle(true)}
                >
                  <Pencil size={13} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  style={{ width: 28, height: 28 }}
                  title={t('重新生成此解答', 'Regenerate this answer')}
                  onClick={() => onRetryLeaf(leafNode.id, 'regenerate')}
                >
                  <RotateCcw size={13} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  style={{ width: 28, height: 28 }}
                  title={t('删除此概念叶及其全部下级分支', 'Delete this side question and all its branches')}
                  onClick={() => onDeleteLeaf(leafNode.id)}
                >
                  <Trash2 size={13} />
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Twig Trail + Same-Cluster Sibling Switcher */}
      <div className="leaf-panel__meta">
        <div className="leaf-panel__meta-inner">
          <nav className="leaf-twig-trail" aria-label={t('概念枝脉路径', 'Path to this side question')}>
            {twigPath.map((node, idx) => {
              const isTrunk = idx === 0;
              const isCurrent = idx === twigPath.length - 1;
              const label = isTrunk ? t(`${owningTrunkCode} 节`, `Section ${owningTrunkCode}`) : node.title;
              return (
                <span key={node.id} className="leaf-twig-trail__item" title={node.title}>
                  {idx > 0 && <ChevronRight size={12} className="leaf-twig-trail__sep" />}
                  {isCurrent ? (
                    <span className="leaf-twig-trail__current">{label}</span>
                  ) : (
                    <button
                      type="button"
                      className="leaf-twig-trail__link"
                      onClick={() => {
                        if (isTrunk && owningTrunkId) {
                          onJumpToTrunk(owningTrunkId, twigPath[1]?.anchor?.quote);
                        } else {
                          onSelectLeaf(node.id);
                        }
                      }}
                    >
                      {label}
                    </button>
                  )}
                </span>
              );
            })}
          </nav>

          {clusterLeaves.length > 1 && (
            <div ref={tabs} className="leaf-cluster-tabs" role="tablist" aria-label={t('本节同簇概念叶', 'Side questions in this section')}>
              {clusterLeaves.map(({ node }) => (
                <button
                  key={node.id}
                  type="button"
                  role="tab"
                  title={node.title}
                  aria-selected={node.id === leafNode.id}
                  className={`leaf-cluster-tab${node.id === leafNode.id ? ' is-active' : ''}${node.mastery === 'mastered' ? ' is-mastered' : ''}${node.branchStyle === 'divergent' ? ' is-divergent' : ''}`}
                  onClick={() => onSelectLeaf(node.id)}
                >
                  {node.mastery === 'mastered' ? (
                    <Check size={10} className="leaf-cluster-tab__check" />
                  ) : node.branchStyle === 'divergent' ? (
                    <Compass size={10} className="leaf-cluster-tab__diverge" />
                  ) : null}
                  <span className="leaf-cluster-tab__text">{node.title}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {isStreaming && (
        <div className="streaming-bar__track">
          <div className="streaming-bar__fill" />
        </div>
      )}

      {/* Concept Leaf Content (centered editorial reading measure matching chapter prose) */}
      <div key={`${chapter.id}/${leafNode.id}`} className="leaf-panel__body" ref={bodyScrollRef}>
        <div className="leaf-panel__inner">
          {isDivergent && (
            <div className="leaf-style-badge">
              <Compass size={11} /> {t('开放联想 · 跳出本章', 'Beyond this chapter')}
            </div>
          )}

          {editingTitle ? (
            <form onSubmit={commitRename} style={{ marginBottom: 14 }}>
              <input
                className="text-input"
                aria-label={t('重命名此概念叶', 'Rename this side question')}
                value={draftTitle}
                onChange={(e) => setDraftTitle(e.target.value)}
                onBlur={commitRename}
                autoFocus
              />
            </form>
          ) : (
            <h2 className="leaf-panel__title">{leafNode.title}</h2>
          )}

          {(leafNode.anchor?.quote || leafNode.question) && (
            <div className="leaf-origin-quote">
              {leafNode.anchor?.quote && (
                <div className="leaf-origin-quote__src">
                  {isDivergent
                    ? t(`关联词：「${leafNode.anchor.quote}」`, `Related to “${leafNode.anchor.quote}”`)
                    : t(`「${leafNode.anchor.quote}」`, `“${leafNode.anchor.quote}”`)}
                  {leafNode.anchor.sourceNodeId &&
                    leafNode.anchor.sourceNodeId !== leafNode.parentId &&
                    chapter.nodes[leafNode.anchor.sourceNodeId] && (
                      <button
                        type="button"
                        className="link-btn"
                        style={{ marginLeft: 8, fontSize: 11.5 }}
                        onClick={() => {
                          const srcId = leafNode.anchor!.sourceNodeId!;
                          const srcNode = chapter.nodes[srcId];
                          if (!srcNode) return;
                          const srcTrunk = findOwningTrunkId(chapter, srcId);
                          if (srcTrunk === srcId) onJumpToTrunk(srcId, leafNode.anchor?.quote);
                          else onSelectLeaf(srcId);
                        }}
                      >
                        {t(
                          `原摘录处：${chapter.nodes[leafNode.anchor.sourceNodeId]!.title}`,
                          `Go to original passage · ${chapter.nodes[leafNode.anchor.sourceNodeId]!.title}`,
                        )}
                      </button>
                    )}
                </div>
              )}
              {leafNode.question && <div className="leaf-origin-quote__q">{leafNode.question}</div>}
            </div>
          )}

          {leafNode.content ? (
            <MarkdownArticle
              markdown={leafNode.content}
              childNodes={directChildLeaves}
              citations={leafNode.citations}
              quizContext={quizContext}
              isStreaming={leafNode.status === 'streaming'}
              onTermClick={(anchor, rect) => onTermClick(leafNode.id, anchor, rect)}
              onHighlightClick={onHighlightClick}
              onTextSelect={(anchor, rect) => onTextSelect(leafNode.id, anchor, rect)}
              onCitationClick={onCitationClick}
            />
          ) : isStreaming ? (
            <div className="skeleton-lines" aria-label={t('正在生成概念解答', 'Generating answer')}>
              <span style={{ width: '92%' }} />
              <span style={{ width: '80%' }} />
              <span style={{ width: '64%' }} />
            </div>
          ) : null}

          {leafNode.status === 'error' && !isStreaming && (
            <div className="inline-retry-line">
              <span>{leafNode.content
                ? t('回答中断，已保留正文。', 'Answer interrupted. The partial answer was saved.')
                : leafNode.errorMessage || t('概念解答生成中断。', 'Answer interrupted.')}</span>
              {!!leafNode.content.trim() && (
                <button type="button" className="link-btn" onClick={() => onRetryLeaf(leafNode.id, 'resume')}>{t('从断点继续', 'Resume')}</button>
              )}
              <button type="button" className="link-btn" onClick={() => onRetryLeaf(leafNode.id)}>
                <RotateCcw size={12} /> {t('重试', 'Retry')}
              </button>
            </div>
          )}

          {discussion}

          {/* Quiet Feynman Self-Check Block (Digesting -> Mastered Loop) */}
          {!isStreaming && leafNode.content && (
            <section className="feynman-box" aria-label={t('费曼复述检验', 'Feynman self-check')}>
              {leafNode.feynman && !feynmanOpen ? (
                <div className={`feynman-result${leafNode.feynman.passed ? ' is-pass' : ' is-revise'}`}>
                  <div className="feynman-result__head">
                    <span className="feynman-result__badge">
                      {leafNode.feynman.passed ? t('✓ 复述通过 · 已掌握', '✓ Passed · Mastered') : t('待完善 · 再理顺一下', 'Needs work · Try again')}
                    </span>
                    <button
                      type="button"
                      className="link-btn"
                      style={{ fontSize: 12 }}
                      onClick={() => {
                        setFeynmanInput(input => input || leafNode.feynman?.userExplanation || '');
                        setFeynmanOpen(true);
                      }}
                    >
                      {t('再复述一次', 'Try again')}
                    </button>
                  </div>
                  <div className="feynman-result__mine">{t(`「${leafNode.feynman.userExplanation}」`, `“${leafNode.feynman.userExplanation}”`)}</div>
                  <p className="feynman-result__feedback">{leafNode.feynman.feedback}</p>
                </div>
              ) : feynmanOpen ? (
                <form className="feynman-form" onSubmit={(e) => void handleSubmitFeynman(e)}>
                  <div className="feynman-form__head">
                    <span>{t('用自己的话讲一遍', 'Explain it in your own words')}</span>
                    <button
                      type="button"
                      className="link-btn"
                      style={{ fontSize: 12 }}
                      onClick={() => setFeynmanOpen(false)}
                    >
                      {t('收起', 'Collapse')}
                    </button>
                  </div>
                  <textarea
                    className="text-area feynman-textarea"
                    rows={3}
                    value={feynmanInput}
                    onChange={(e) => setFeynmanInput(e.target.value)}
                    placeholder={t('试着不看上面，用一两句话说明它是什么、解决什么问题…', 'From memory, explain what it is and what problem it solves in a sentence or two…')}
                    disabled={feynmanBusy}
                    autoFocus
                  />
                  <div className="feynman-form__foot">
                    <span>{t('系统会指出遗漏或偏差，讲清楚后自动标为「已掌握」', 'You’ll get feedback on gaps or errors. A clear explanation marks this as mastered.')}</span>
                    <button
                      type="submit"
                      className="primary-btn"
                      style={{ padding: '5px 12px', fontSize: 12.5 }}
                      disabled={feynmanBusy || feynmanInput.trim().length < 2}
                    >
                      {feynmanBusy ? <Loader2 size={12} className="spin" /> : null}
                      {feynmanBusy ? t('检验中…', 'Checking…') : t('提交检验', 'Check')}
                    </button>
                  </div>
                </form>
              ) : (
                <button
                  type="button"
                  className="feynman-trigger"
                  onClick={() => setFeynmanOpen(true)}
                >
                  <MessageSquareText size={13} />
                  <span>{t('用自己的话复述一遍，检验是否真懂', 'Check your understanding by explaining it in your own words')}</span>
                  <ChevronRight size={13} />
                </button>
              )}
            </section>
          )}
        </div>
      </div>

      <div className="leaf-panel__composer">
        <form className="leaf-composer-box" onSubmit={e=>{e.preventDefault();submitQuestion();}}>
          <input type="text" value={question} maxLength={2000} aria-label={t('分支追问', 'Follow-up question')}
            onChange={e => onQuestionChange(e.target.value)}
            placeholder={t('接着这段对话提问…', 'Ask a follow-up…')} />
          <button type="submit" className="primary-btn" disabled={!question.trim() || questionPending || isStreaming || !leafNode.content.trim()}
            title={t('留在当前概念叶内继续多轮追问', 'Continue this discussion')}>{t('接着问', 'Ask')}</button>
          <button type="button" className="secondary-btn" onClick={()=>submitQuestion('child')}
            disabled={!question.trim() || questionPending || isStreaming}
            title={t('保留上下文，在右侧知识树新增下级概念叶', 'Start a branch in the knowledge tree with this context')}>
            {t('另开分支', 'New branch')}
          </button>
          <button type="button" className="icon-btn" onClick={()=>submitQuestion('divergent')}
            disabled={!question.trim() || questionPending || isStreaming}
            aria-label={t('另开发散分支', 'Explore a new topic')} title={t('跳出当前主题，另开发散分支', 'Start a branch beyond this topic')}>
            <Compass size={16}/>
          </button>
        </form>
      </div>
    </div>
  );
}

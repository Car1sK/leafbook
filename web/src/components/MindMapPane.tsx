import { createPortal } from 'react-dom';
import { useEscapeStack } from '../lib/useEscapeStack';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Handle,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useViewport,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Check,
  Compass,
  FolderInput,
  GitBranch,
  Maximize2,
  MoreHorizontal,
  Pencil,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { t, useLanguage } from '../lib/language';
import { computeCombTreeLayout, getDirectTrunks, wrapsTreeTitle } from '../lib/tree';
import type { BranchStyle, Chapter, KnowledgeNode, ThemeId } from '../types';

interface TrunkNodeData extends Record<string, unknown> {
  node: KnowledgeNode;
  trunkCode: string;
  leafCount: number;
  masteredLeafCount: number;
  isActiveTrunk: boolean;
  isOnActiveBranch: boolean;
  isForkChild: boolean;
  hasForkChildren: boolean;
  canDemoteToLeaf: boolean;
  isStreaming: boolean;
  width: number;
  height: number;
  onForkFromTrunk: (trunkId: string) => void;
  onDemoteTrunk?: (trunkId: string) => void;
  onRename: (nodeId: string, title: string) => void;
  onDelete: (nodeId: string) => void;
  onRegenerate: (nodeId: string) => void;
}

interface LeafNodeData extends Record<string, unknown> {
  node: KnowledgeNode;
  isSelectedLeaf: boolean;
  isOnLeafPath: boolean;
  isStreaming: boolean;
  width: number;
  height: number;
  onPromoteLeaf?: (leafId: string) => void;
  onMoveLeaf?: (leafId: string) => void;
  onToggleLeafStyle?: (leafId: string, nextStyle: BranchStyle) => void;
  onRename: (nodeId: string, title: string) => void;
  onDelete: (nodeId: string) => void;
}

interface ExpandNodeData extends Record<string, unknown> {
  trunkId: string;
  hiddenCount: number;
  onExpand: (trunkId: string) => void;
}

type TrunkFlowNode = Node<TrunkNodeData, 'trunk'>;
type LeafFlowNode = Node<LeafNodeData, 'leaf'>;
type ExpandFlowNode = Node<ExpandNodeData, 'expand'>;
type StudyFlowNode = TrunkFlowNode | LeafFlowNode | ExpandFlowNode;

function NodeActions({ label, size, children }: { label: string; size: number; children: React.ReactNode }) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  return <>
    <button type="button" className="tree-node-more nodrag nopan nokey" title=""
      aria-label={label} aria-expanded={!!anchor}
      onClick={event => {
        event.stopPropagation();
        setAnchor(anchor ? null : event.currentTarget);
      }}>
      <MoreHorizontal size={size} />
    </button>
    {anchor && createPortal(
      <NodePopup anchor={anchor} label={label} close={setAnchor}>{children}</NodePopup>,
      document.body,
    )}
  </>;
}

// Keep actions outside the transformed, clipped graph. Only an open popup
// observes the viewport, so panning doesn't rerender every node.
function NodePopup({ anchor, label, close, children }: {
  anchor: HTMLButtonElement; label: string; close: (value: null) => void; children: React.ReactNode;
}) {
  const popup = useRef<HTMLDivElement>(null);
  const { x, y, zoom } = useViewport();
  useEscapeStack(true, () => {
    close(null);
    anchor.focus({ preventScroll: true });
  }, 20);

  useLayoutEffect(() => {
    const panel = popup.current!;
    const card = anchor.parentElement!;
    const canvas = anchor.closest('.mindmap-canvas-wrap')!;
    function place() {
      const rect = card.getBoundingClientRect();
      const button = anchor.getBoundingClientRect();
      const bounds = canvas.getBoundingClientRect();
      if (button.right <= bounds.left || button.left >= bounds.right ||
          button.bottom <= bounds.top || button.top >= bounds.bottom) return close(null);
      const below = window.innerHeight - rect.bottom - 12;
      const above = rect.top - 12;
      const up = panel.scrollHeight + 2 > below && above > below;
      panel.style.maxHeight = Math.max(48, up ? above : below) + 'px';
      panel.style.left = Math.max(8, Math.min(rect.right, window.innerWidth - 8) - panel.offsetWidth) + 'px';
      panel.style.top = (up ? rect.top - panel.offsetHeight - 4 : rect.bottom + 4) + 'px';
    }
    place();
    const observer = new ResizeObserver(place);
    observer.observe(canvas);
    observer.observe(card);
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('resize', place);
      observer.disconnect();
    };
  }, [anchor, close, x, y, zoom]);

  useLayoutEffect(() => {
    const panel = popup.current!;
    function outside(event: Event) {
      const target = event.target as globalThis.Node;
      if (!panel.contains(target) && !anchor.contains(target)) close(null);
    }
    panel.querySelector('button')?.focus({ preventScroll: true });
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside, true);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside, true);
    };
  }, [anchor, close]);

  return <div ref={popup} role="group" aria-label={label} className="rf-node-menu nokey"
    onClick={event => {
      event.stopPropagation();
      if ((event.target as Element).closest('button')) close(null);
    }}>
    {children}
  </div>;
}

const TrunkNodeCard = memo(function TrunkNodeCard({ data }: NodeProps<TrunkFlowNode>) {
  const language = useLanguage();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(data.node.title);

  useEffect(() => {
    setDraft(data.node.title);
  }, [data.node.title]);

  const {
    node,
    trunkCode,
    leafCount,
    masteredLeafCount,
    isActiveTrunk,
    isOnActiveBranch,
    isForkChild,
    hasForkChildren,
    isStreaming,
    width,
    height,
  } = data;
  const isRoot = node.parentId === null;
  const isError = node.status === 'error';

  function commitRename(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = draft.trim();
    setEditing(false);
    if (cleaned && cleaned !== node.title) data.onRename(node.id, cleaned);
    else setDraft(node.title);
  }

  return (
    <div
      className={`tree-trunk-card${isActiveTrunk ? ' is-active' : ''}${!isOnActiveBranch ? ' is-inactive-branch' : ''}${isError ? ' is-interrupted' : ''}`}
      style={{ width, height }}
      data-wrap-title={wrapsTreeTitle(node.title) || undefined}
      title={language === 'en' && node.question && node.question !== node.title
        ? `${node.title}\n${node.question}`
        : node.question || node.title}
    >
      {!isRoot && !isForkChild && <Handle type="target" position={Position.Top} id="spine-in" />}
      {!isRoot && isForkChild && <Handle type="target" position={Position.Left} id="branch-in" />}
      <Handle type="source" position={Position.Bottom} id="spine-out" />
      <Handle type="source" position={Position.Left} id="branch-out" style={{ top: '75%' }} />
      <Handle type="source" position={Position.Right} id="twig-out" />

      <div className="tree-trunk-card__top">
        <span className="tree-trunk-card__idx">{trunkCode}</span>
        {editing ? (
          <form className="nodrag nopan" style={{ flex: 1 }} onSubmit={commitRename} onClick={(e) => e.stopPropagation()}>
            <input
              className="text-input"
              style={{ padding: '2px 5px', fontSize: 12 }}
              aria-label={t('重命名本节', 'Rename section')}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commitRename}
              autoFocus
            />
          </form>
        ) : (
          <span className="tree-trunk-card__title">{node.title}</span>
        )}
        {isStreaming && <span className="tree-live-dot" title={t('生成中', 'Generating…')} />}
      </div>

      <div className="tree-trunk-card__foot">
        <span>
          {leafCount > 0
            ? masteredLeafCount > 0
              ? masteredLeafCount === leafCount
                ? t(`${leafCount} 片叶 · 全懂`, `All mastered (${leafCount})`)
                : t(`${leafCount} 片叶 · 已懂 ${masteredLeafCount}`, `${masteredLeafCount}/${leafCount} mastered`)
              : t(`${leafCount} 片概念叶`, leafCount === 1 ? '1 side question' : `${leafCount} side questions`)
            : hasForkChildren
              ? t('有分支', 'Has branches')
              : isRoot
                ? t('主线起点', 'Main path start')
                : isForkChild
                  ? t('平行分支', 'Parallel branch')
                  : t('主线续节', 'Main path')}
        </span>
        {isError && <span className="tree-trunk-card__warn">{t('中断', 'Interrupted')}</span>}
      </div>

      <NodeActions label={t('主干节点操作', 'Section actions')} size={12}>
        <button type="button" onClick={() => data.onForkFromTrunk(node.id)}>
          <GitBranch size={12} /> {t('从此分叉', 'Branch here')}
        </button>
        <button type="button" onClick={() => setEditing(true)}>
          <Pencil size={12} /> {t('重命名', 'Rename')}
        </button>
        <button type="button" onClick={() => data.onRegenerate(node.id)}>
          <RotateCcw size={12} /> {t('重新生成', 'Regenerate')}
        </button>
        {data.canDemoteToLeaf && data.onDemoteTrunk && (
          <button type="button" onClick={() => data.onDemoteTrunk!(node.id)}>
            <ArrowDownLeft size={12} /> {t('转为旁支', 'Convert to side question')}
          </button>
        )}
        {!isRoot && (
          <button type="button" className="is-danger" onClick={() => data.onDelete(node.id)}>
            <Trash2 size={12} /> {t('删除此节及全部下级', 'Delete section and branches')}
          </button>
        )}
      </NodeActions>
    </div>
  );
});

const LeafNodeCard = memo(function LeafNodeCard({ data }: NodeProps<LeafFlowNode>) {
  useLanguage();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(data.node.title);

  useEffect(() => {
    setDraft(data.node.title);
  }, [data.node.title]);

  const { node, isSelectedLeaf, isOnLeafPath, isStreaming, width, height } = data;
  const isError = node.status === 'error';
  const isMastered = node.mastery === 'mastered';
  const isDivergent = node.branchStyle === 'divergent';

  function commitRename(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = draft.trim();
    setEditing(false);
    if (cleaned && cleaned !== node.title) data.onRename(node.id, cleaned);
    else setDraft(node.title);
  }

  return (
    <div
      className={`tree-leaf-pill${isSelectedLeaf ? ' is-selected' : ''}${isOnLeafPath ? ' is-on-path' : ''}${isMastered ? ' is-mastered' : ''}${isDivergent ? ' is-divergent' : ''}${isError ? ' is-interrupted' : ''}`}
      style={{ width, height }}
      data-wrap-title={wrapsTreeTitle(node.title) || undefined}
      title={
        node.anchor?.quote
          ? t(
              `${isDivergent ? '发散自' : '源自'}：「${node.anchor.quote}」${isMastered ? ' · 已掌握' : ''}`,
              `${node.title}${isMastered ? ' · Mastered' : ''}\n${isDivergent ? 'Inspired by' : 'From'} “${node.anchor.quote}”`,
            )
          : t(
              `${isDivergent ? '发散 · ' : ''}${node.title}${isMastered ? ' · 已掌握' : ''}`,
              `${isDivergent ? 'Beyond this chapter · ' : ''}${node.title}${isMastered ? ' · Mastered' : ''}`,
            )
      }
    >
      <Handle type="target" position={Position.Left} id="twig-in" />
      <Handle type="source" position={Position.Right} id="subtwig-out" />

      {!editing && isMastered ? (
        <Check size={11} className="tree-leaf-pill__check" aria-label={t('已掌握', 'Mastered')} />
      ) : !editing && isDivergent ? (
        <Compass size={11} className="tree-leaf-pill__diverge-icon" aria-label={t('发散对话', 'Beyond this chapter')} />
      ) : null}

      {editing ? (
        <form className="nodrag nopan" style={{ flex: 1 }} onSubmit={commitRename} onClick={(e) => e.stopPropagation()}>
          <input
            className="text-input"
            style={{ padding: '1px 5px', fontSize: 12 }}
            aria-label={t('重命名此概念叶', 'Rename side question')}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitRename}
            autoFocus
          />
        </form>
      ) : (
        <span className="tree-leaf-pill__label">{node.title}</span>
      )}

      {isStreaming && <span className="tree-live-dot" title={t('生成中', 'Generating…')} />}

      <NodeActions label={t('叶节点操作', 'Side question actions')} size={11}>
        {data.onPromoteLeaf && (
          <button type="button" onClick={() => data.onPromoteLeaf!(node.id)}>
            <ArrowUpRight size={12} /> {t('收入主线', 'Add to main path')}
          </button>
        )}
        {data.onMoveLeaf && (
          <button type="button" onClick={() => data.onMoveLeaf!(node.id)}>
            <FolderInput size={12} /> {t('移动到…', 'Move to…')}
          </button>
        )}
        {data.onToggleLeafStyle && (
          <button
            type="button"
            onClick={() => {
              data.onToggleLeafStyle!(node.id, isDivergent ? 'child' : 'divergent');
            }}
          >
            <Compass size={12} /> {isDivergent ? t('切回紧扣本节', 'Focus on section') : t('切为开放联想', 'Explore beyond')}
          </button>
        )}
        <button type="button" onClick={() => setEditing(true)}>
          <Pencil size={12} /> {t('重命名', 'Rename')}
        </button>
        <button type="button" className="is-danger" onClick={() => data.onDelete(node.id)}>
          <Trash2 size={12} /> {t('删除此叶及全部下级', 'Delete question and branches')}
        </button>
      </NodeActions>
    </div>
  );
});

const ClusterExpandChip = memo(function ClusterExpandChip({ data }: NodeProps<ExpandFlowNode>) {
  useLanguage();
  return (
    <button
      type="button"
      className="tree-expand-chip nodrag nopan"
      style={{ width: '100%', height: '100%' }}
      onClick={(e) => {
        e.stopPropagation();
        data.onExpand(data.trunkId);
      }}
    >
      <Handle type="target" position={Position.Left} id="twig-in" />
      {t(`+${data.hiddenCount} 片概念叶`, `+${data.hiddenCount} more`)}
    </button>
  );
});

const nodeTypes = {
  trunk: TrunkNodeCard,
  leaf: LeafNodeCard,
  expand: ClusterExpandChip,
};

const MIN_ZOOM = 0.1;
const AUTO_FIT_MIN_ZOOM = 0.45;

interface MindMapState {
  chapter: Chapter;
  activeTrunkId: string | undefined;
  activeLeafId: string | undefined;
  visibleTrunkIds: Set<string>;
  streamingNodeIds: Set<string>;
  theme: ThemeId;
}

interface MindMapActions {
  onSelectTrunk: (trunkId: string) => void;
  onSelectLeaf: (leafId: string) => void;
  onForkFromTrunk: (trunkId: string) => void;
  onPromoteLeaf?: (leafId: string) => void;
  onDemoteTrunk?: (trunkId: string) => void;
  onMoveNode?: (nodeId: string) => void;
  onToggleLeafStyle?: (leafId: string, nextStyle: BranchStyle) => void;
  onRenameNode: (nodeId: string, title: string) => void;
  onDeleteNode: (nodeId: string) => void;
  onRegenerateNode: (nodeId: string) => void;
}

function sameIds(a: Set<string>, b: Set<string>) {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

function sameTree(a: Chapter, b: Chapter) {
  if (a === b) return true;
  if (a.id !== b.id || a.rootNodeId !== b.rootNodeId || a.outline !== b.outline) return false;
  const ids = Object.keys(a.nodes);
  if (ids.length !== Object.keys(b.nodes).length) return false;
  return ids.every(id => {
    const prev = a.nodes[id]!;
    const next = b.nodes[id];
    if (prev === next) return true;
    if (!next) return false;
    // 流式追加只替换正文或追问列表。保留其余字段的比较，包括新增和移除的可选字段。
    const keys = Object.keys({ ...prev, ...next }) as (keyof KnowledgeNode)[];
    return keys.every(key => key === 'content' || key === 'turns' || prev[key] === next[key]);
  });
}

const MindMapInner = memo(function MindMapInner({
  chapter,
  activeTrunkId,
  activeLeafId,
  visibleTrunkIds,
  streamingNodeIds,
  theme,
  actions,
}: MindMapState & { actions: MindMapActions }) {
  const {
    onSelectTrunk, onSelectLeaf, onForkFromTrunk, onPromoteLeaf, onDemoteTrunk,
    onMoveNode, onToggleLeafStyle, onRenameNode, onDeleteNode, onRegenerateNode,
  } = actions;
  const language = useLanguage();
  const [expandedClusters, setExpandedClusters] = useState<Set<string>>(() => new Set());
  const wrapperRef = useRef<HTMLDivElement>(null);
  const manuallyMoved = useRef(false);
  const { setViewport, viewportInitialized } = useReactFlow();

  const handleExpandCluster = useCallback((trunkId: string) => {
    setExpandedClusters((prev) => {
      const next = new Set(prev);
      next.add(trunkId);
      return next;
    });
  }, []);

  const layout = useMemo(
    () =>
      computeCombTreeLayout({
        chapter,
        activeTrunkId: undefined,
        activeLeafId,
        visibleTrunkIds,
        expandedClusterIds: expandedClusters,
      }),
    [chapter, activeLeafId, visibleTrunkIds, expandedClusters],
  );

  const flowNodes: StudyFlowNode[] = useMemo(
    () =>
      layout.nodes.map((item): StudyFlowNode => {
        if (item.role === 'expand') {
          return {
            id: item.id,
            type: 'expand',
            position: { x: item.x, y: item.y },
            width: item.width,
            height: item.height,
            draggable: false,
            selectable: false,
            data: {
              trunkId: item.owningTrunkId,
              hiddenCount: item.hiddenCount ?? 1,
              onExpand: handleExpandCluster,
            },
          };
        }
        const node = chapter.nodes[item.id]!;
        if (item.role === 'trunk') {
          return {
            id: item.id,
            type: 'trunk',
            position: { x: item.x, y: item.y },
            initialWidth: item.width,
            initialHeight: item.height,
            draggable: false,
            selectable: true,
            focusable: true,
            data: {
              node,
              trunkCode: item.trunkCode ?? '01',
              leafCount: item.totalClusterLeaves ?? 0,
              masteredLeafCount: item.masteredClusterLeaves ?? 0,
              isActiveTrunk: activeTrunkId === item.id,
              isOnActiveBranch: item.isOnActiveBranch ?? true,
              isForkChild: Boolean(item.isForkChild),
              hasForkChildren: Boolean(item.hasForkChildren),
              canDemoteToLeaf: node.parentId !== null && getDirectTrunks(chapter, node.id).length === 0,
              isStreaming: streamingNodeIds.has(item.id) || node.status === 'streaming',
              width: item.width,
              height: item.height,
              onForkFromTrunk,
              onDemoteTrunk,
              onRename: onRenameNode,
              onDelete: onDeleteNode,
              onRegenerate: onRegenerateNode,
            },
          };
        }
        return {
          id: item.id,
          type: 'leaf',
          position: { x: item.x, y: item.y },
          initialWidth: item.width,
          initialHeight: item.height,
          draggable: false,
          selectable: true,
          focusable: true,
          data: {
            node,
            isSelectedLeaf: activeLeafId === item.id,
            isOnLeafPath: layout.activeLeafPath.has(item.id),
            isStreaming: streamingNodeIds.has(item.id) || node.status === 'streaming',
            width: item.width,
            height: item.height,
            onPromoteLeaf,
            onMoveLeaf: onMoveNode,
            onToggleLeafStyle,
            onRename: onRenameNode,
            onDelete: onDeleteNode,
          },
        };
      }),
    [
      layout,
      chapter,
      activeTrunkId,
      activeLeafId,
      streamingNodeIds,
      handleExpandCluster,
      onForkFromTrunk,
      onPromoteLeaf,
      onDemoteTrunk,
      onMoveNode,
      onToggleLeafStyle,
      onRenameNode,
      onDeleteNode,
      onRegenerateNode,
    ],
  );

  const flowEdges: Edge[] = useMemo(
    () =>
      layout.edges.map((edge) => {
        const source = chapter.nodes[edge.source]!.title;
        const target = chapter.nodes[edge.target]?.title ?? t('更多旁支', 'More side questions');
        const ariaLabel = t(`从「${source}」到「${target}」`, `From “${source}” to “${target}”`);
        if (edge.kind === 'spine') {
          return {
            id: edge.id,
            ariaLabel,
            source: edge.source,
            sourceHandle: 'spine-out',
            target: edge.target,
            targetHandle: 'spine-in',
            type: 'straight',
            style: {
              stroke: edge.isActive ? 'var(--spine-color)' : 'var(--edge-inactive)',
              strokeWidth: edge.isActive ? 2 : 1.5,
              transition: 'stroke 200ms ease',
            },
          };
        }
        if (edge.kind === 'branch') {
          return {
            id: edge.id,
            ariaLabel,
            source: edge.source,
            sourceHandle: 'branch-out',
            target: edge.target,
            targetHandle: 'branch-in',
            type: 'smoothstep',
            pathOptions: { borderRadius: 8, offset: 12 },
            style: {
              stroke: edge.isActive ? 'var(--spine-color)' : 'var(--edge-inactive)',
              strokeWidth: edge.isActive ? 2.1 : 1.5,
              transition: 'stroke 200ms ease',
            },
          };
        }
        return {
          id: edge.id,
          source: edge.source,
          ariaLabel,
          sourceHandle: edge.kind === 'twig' ? 'twig-out' : 'subtwig-out',
          target: edge.target,
          targetHandle: 'twig-in',
          type: edge.kind === 'subtwig' || theme === 'swiss' ? 'smoothstep' : 'default',
          pathOptions: { borderRadius: 6, offset: 10 },
          style: {
            stroke: edge.isActive ? 'var(--edge-active)' : 'var(--edge-inactive)',
            strokeWidth: edge.isActive ? 2 : edge.kind === 'subtwig' ? 1.15 : 1.35,
            ...(edge.isDivergent ? { strokeDasharray: '4 4' } : {}),
            transition: 'stroke 240ms ease, stroke-width 240ms ease',
          },
        };
      }),
    [layout.edges, chapter.nodes, theme, language],
  );

  // React Flow may still be measuring a newly inserted node. Use the same
  // dimensions we render and depend on geometry, not streaming text updates.
  const { minX, minY, maxX, maxY } = useMemo(() => {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const item of layout.nodes) {
      minX = Math.min(minX, item.x);
      minY = Math.min(minY, item.y);
      maxX = Math.max(maxX, item.x + item.width);
      maxY = Math.max(maxY, item.y + item.height);
    }
    return { minX, minY, maxX, maxY };
  }, [layout.nodes]);
  const focus = layout.nodes.find(item => item.id === (activeLeafId ?? activeTrunkId)) ?? layout.nodes[0];
  const focusX = focus ? focus.x + focus.width / 2 : 0;
  const focusY = focus ? focus.y + focus.height / 2 : 0;

  const fitView = useCallback((overview = false) => {
    const el = wrapperRef.current;
    if (!el || el.clientWidth < 40 || el.clientHeight < 40 || !viewportInitialized) return;
    const paneW = el.clientWidth;
    const paneH = el.clientHeight;
    const padX = 20;
    const padTop = Math.max(64, Math.min(108, Math.round(paneH * 0.11)));
    const padBottom = 48;
    const treeW = maxX - minX;
    const treeH = maxY - minY;
    const fitX = (paneW - 2 * padX) / treeW;
    const fitY = (paneH - padTop - padBottom) / treeH;

    // Keep the active node in view when the whole tree would be too small to read.
    // The explicit fit button can zoom further out for an overview.
    const zoom = Math.max(overview ? MIN_ZOOM : AUTO_FIT_MIN_ZOOM, Math.min(1, fitX, fitY));
    const top = treeH * zoom < paneH * 0.62 ? padTop : (paneH - treeH * zoom) / 2;
    const x = zoom <= fitX
      ? (paneW - treeW * zoom) / 2 - minX * zoom
      : Math.min(padX - minX * zoom, Math.max(paneW - padX - maxX * zoom, paneW / 2 - focusX * zoom));
    const y = zoom <= fitY
      ? top - minY * zoom
      : Math.min(padTop - minY * zoom, Math.max(paneH - padBottom - maxY * zoom, paneH / 2 - focusY * zoom));
    void setViewport({ x: Math.round(x), y: Math.round(y), zoom });
  }, [viewportInitialized, setViewport, minX, minY, maxX, maxY, focusX, focusY]);

  useLayoutEffect(() => {
    const el = wrapperRef.current;
    if (!el || !viewportInitialized) return;
    const autoFit = () => {
      if (!manuallyMoved.current) fitView();
    };
    autoFit();
    const observer = new ResizeObserver(autoFit);
    observer.observe(el);
    return () => observer.disconnect();
  }, [fitView, viewportInitialized]);

  const handleNodeClick = useCallback(
    (_event: React.MouseEvent, node: StudyFlowNode) => {
      if (node.type === 'trunk') {
        onSelectTrunk(node.id);
      } else if (node.type === 'leaf') {
        onSelectLeaf(node.id);
      }
    },
    [onSelectTrunk, onSelectLeaf],
  );

  if (!chapter.rootNodeId || flowNodes.length === 0) {
    return (
      <div className="mindmap-empty">
        <GitBranch size={20} style={{ color: 'var(--text-muted)' }} />
        <div>{t('本章开始后，主线小节与旁支概念叶会显示在这里', 'Start this chapter to see the main path and your side questions here.')}</div>
      </div>
    );
  }

  return (
    <div ref={wrapperRef} className="mindmap-canvas-wrap">
      <button
        type="button"
        className="tree-fit-btn"
        title={t('缩放以查看整棵知识树', 'Fit the whole knowledge tree in view')}
        onClick={() => {
          manuallyMoved.current = false;
          fitView(true);
        }}
      >
        <Maximize2 size={12} /> {t('适配', 'Fit')}
      </button>

      <ReactFlow
        nodes={flowNodes}
        edges={flowEdges}
        nodeTypes={nodeTypes}
        ariaLabelConfig={{
          'node.a11yDescription.default': t('按回车或空格选择节点，按 Esc 取消。', 'Press Enter or Space to select a node. Press Esc to cancel.'),
          'edge.a11yDescription.default': t('按回车或空格选择连线，按 Esc 取消。', 'Press Enter or Space to select a connection. Press Esc to cancel.'),
        }}
        onNodeClick={handleNodeClick}
        onMove={event => {
          if (event) manuallyMoved.current = true;
        }}
        minZoom={MIN_ZOOM}
        maxZoom={1.35}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={true}
        proOptions={{ hideAttribution: true }}
      />
    </div>
  );
}, (a, b) => a.actions === b.actions && a.theme === b.theme &&
  a.activeTrunkId === b.activeTrunkId && a.activeLeafId === b.activeLeafId &&
  sameIds(a.visibleTrunkIds, b.visibleTrunkIds) && sameIds(a.streamingNodeIds, b.streamingNodeIds) &&
  sameTree(a.chapter, b.chapter));

export const MindMapPane = memo(function MindMapPane(props: MindMapState & MindMapActions) {
  // 跳转和分叉等操作会捕获最新章节。复用画布时仍调用最新操作，菜单随可用操作变化。
  const latest = useRef(props);
  useLayoutEffect(() => { latest.current = props; });
  const actions = useMemo<MindMapActions>(() => ({
    onSelectTrunk: id => latest.current.onSelectTrunk(id),
    onSelectLeaf: id => latest.current.onSelectLeaf(id),
    onForkFromTrunk: id => latest.current.onForkFromTrunk(id),
    onRegenerateNode: id => latest.current.onRegenerateNode(id),
    onRenameNode: (id, title) => latest.current.onRenameNode(id, title),
    onDeleteNode: id => latest.current.onDeleteNode(id),
    onPromoteLeaf: props.onPromoteLeaf && (id => latest.current.onPromoteLeaf?.(id)),
    onDemoteTrunk: props.onDemoteTrunk && (id => latest.current.onDemoteTrunk?.(id)),
    onMoveNode: props.onMoveNode && (id => latest.current.onMoveNode?.(id)),
    onToggleLeafStyle: props.onToggleLeafStyle && ((id, style) => latest.current.onToggleLeafStyle?.(id, style)),
  }), [!!props.onPromoteLeaf, !!props.onDemoteTrunk, !!props.onMoveNode, !!props.onToggleLeafStyle]);
  return (
    <ReactFlowProvider key={props.chapter.id}>
      <MindMapInner {...props} actions={actions} />
    </ReactFlowProvider>
  );
});

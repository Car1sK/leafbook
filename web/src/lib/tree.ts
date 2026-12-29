import type { Chapter, ChapterOutlinePart, KnowledgeNode, NodeRole } from '../types';

export const SYLLABUS_BRANCH_CHOICE = '__syllabus__';

// Exercise groups have their own source and question numbers. Other
// outlines can depend on the previous lesson or still be getting planned.
export function groupedExercises(chapter: Chapter | undefined) {
  const outline = chapter?.outline;
  return !!outline && !outline.review && outline.parts.length > 1 && outline.parts.every(p => !!p.exercise);
}

export function getNodeRole(node: Pick<KnowledgeNode, 'kind' | 'parentId' | 'anchor'>): NodeRole {
  if (node.parentId === null || node.kind === 'lecture' || node.kind === 'trunk') return 'trunk';
  if (node.kind === 'leaf') return 'leaf';
  return node.anchor?.quote ? 'leaf' : 'trunk';
}

/**
 * Returns direct Trunk continuation children of a Trunk node, always ordering
 * AI-planned syllabus nodes before user fork branches so the original mainline stays Index 0.
 */
export function getDirectTrunks(chapter: Chapter, nodeId: string): KnowledgeNode[] {
  const node = chapter.nodes[nodeId];
  if (!node) return [];
  const trunks = (node.childrenIds ?? [])
    .map((cid) => chapter.nodes[cid])
    .filter((child): child is KnowledgeNode => Boolean(child && getNodeRole(child) === 'trunk'));
  if (trunks.length <= 1) return trunks;
  return [...trunks].sort((a, b) => {
    const aSyl = a.outlinePartId ? 0 : 1;
    const bSyl = b.outlinePartId ? 0 : 1;
    return aSyl - bSyl;
  });
}

export interface ChapterSyllabusProgress {
  hasOutline: boolean;
  parts: ChapterOutlinePart[];
  totalParts: number;
  generatedCount: number;
  remainingCount: number;
  nextUngeneratedPart?: ChapterOutlinePart;
  interruptedPart?: ChapterOutlinePart;
  isComplete: boolean;
}

export function getChapterSyllabusProgress(chapter: Chapter | undefined): ChapterSyllabusProgress {
  const parts = chapter?.outline?.parts ?? [];
  if (!chapter || parts.length === 0) {
    return {
      hasOutline: false,
      parts: [],
      totalParts: 0,
      generatedCount: 0,
      remainingCount: 0,
      isComplete: false,
    };
  }
  const isPartReady = (p: ChapterOutlinePart) => Boolean(p.nodeId && chapter.nodes[p.nodeId]?.status === 'ready');
  const isPartCreated = (p: ChapterOutlinePart) => Boolean(p.nodeId && chapter.nodes[p.nodeId]);
  const generatedCount = parts.filter(isPartReady).length;
  const remainingCount = Math.max(0, parts.length - generatedCount);
  const nextUngeneratedPart = parts.find((p) => !isPartCreated(p));
  return {
    hasOutline: true,
    parts,
    totalParts: parts.length,
    generatedCount,
    remainingCount,
    nextUngeneratedPart,
    interruptedPart: parts.find(p => p.nodeId && chapter.nodes[p.nodeId]?.status === 'error'),
    isComplete: remainingCount === 0,
  };
}

/**
 * Given a trunk node on the AI syllabus, returns the immediate next syllabus part
 * if it has not been generated yet (so user forks never swallow ungenerated original mainline).
 */
export function getNextUngeneratedSyllabusPartAfter(
  chapter: Chapter,
  trunkNode: KnowledgeNode,
): ChapterOutlinePart | undefined {
  const parts = chapter.outline?.parts;
  if (!parts || parts.length === 0 || !trunkNode.outlinePartId) return undefined;
  const idx = parts.findIndex((p) => p.id === trunkNode.outlinePartId);
  if (idx < 0 || idx + 1 >= parts.length) return undefined;
  const next = parts[idx + 1]!;
  if (next.nodeId && chapter.nodes[next.nodeId]) return undefined;
  return next;
}

/**
 * For a node inside a user fork branch (no `outlinePartId`), finds the closest ancestor on the AI syllabus
 * and returns the original mainline continuation point (either an ungenerated next part or an already-generated node).
 */
export function getOriginalSyllabusReturnTarget(
  chapter: Chapter,
  branchNode: KnowledgeNode | undefined,
):
  | {
      forkOriginId: string;
      nextPart?: ChapterOutlinePart;
      nextGeneratedNode?: KnowledgeNode;
    }
  | undefined {
  if (!branchNode || branchNode.outlinePartId || !chapter.outline?.parts?.length) return undefined;
  const parts = chapter.outline.parts;
  const seen = new Set<string>();
  let cur: string | null = branchNode.parentId;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const candidate = chapter.nodes[cur];
    if (!candidate) break;
    if (candidate.outlinePartId) {
      const idx = parts.findIndex((p) => p.id === candidate.outlinePartId);
      if (idx >= 0 && idx + 1 < parts.length) {
        const nextPart = parts[idx + 1]!;
        const nextGen = nextPart.nodeId ? chapter.nodes[nextPart.nodeId] : undefined;
        return {
          forkOriginId: candidate.id,
          nextPart,
          ...(nextGen ? { nextGeneratedNode: nextGen } : {}),
        };
      }
      return { forkOriginId: candidate.id };
    }
    cur = candidate.parentId;
  }
  return undefined;
}

/**
 * Returns direct concept leaf children of a given node (both 'child' and 'divergent', excluding trunks).
 */
export function getDirectLeaves(chapter: Chapter, nodeId: string): KnowledgeNode[] {
  const node = chapter.nodes[nodeId];
  if (!node) return [];
  return (node.childrenIds ?? [])
    .map((cid) => chapter.nodes[cid])
    .filter((child): child is KnowledgeNode => Boolean(child && getNodeRole(child) === 'leaf'));
}

export interface VisibleTrunkItem {
  node: KnowledgeNode;
  stepIndex: number; // 1-based depth along trunk spine
  code: string; // e.g. '01', '02', '02-A', '03-A'
  branchTag: string; // '' before any fork, 'A' / 'B' / 'A.B' after forks
  isForkStart: boolean; // true right after entering a branch from a Fork Gate
  isSyllabusPart: boolean;
  syllabusPartIndex?: number;
  syllabusTotalParts?: number;
  /** Non-empty when this node has an ungenerated next part along the AI syllabus. */
  pendingSyllabusNextPart?: ChapterOutlinePart;
  /** User fork branches (or sibling trunk branches when >=2 routes exist at this seam). */
  forkChildren: KnowledgeNode[];
  chosenForkChildId?: string; // which branch is currently entered from this fork, if any
}

export interface VisibleTrunkPathResult {
  items: VisibleTrunkItem[];
  visibleTrunkIds: Set<string>;
  /** Set when the reading stream pauses at a Fork Gate awaiting user branch choice. */
  pendingForkNode?: KnowledgeNode;
  /** The last currently visible trunk node in the stream. */
  tailTrunkNode?: KnowledgeNode;
}

/**
 * Walks the chapter's trunk tree down the currently entered branch selections.
 * - Keeps the AI's original planned syllabus (`outlinePartId`) as an independent route even before its
 *   next part is generated, so creating a user fork NEVER swallows ungenerated original syllabus parts.
 * - When the original syllabus already has its next part generated alongside user forks, reading flows
 *   smoothly along the original mainline unless the user explicitly switches into a branch.
 */
export function getVisibleTrunkPath(
  chapter: Chapter,
  selectedBranches: Record<string, string | undefined>,
): VisibleTrunkPathResult {
  const rootId = chapter.rootNodeId;
  const visibleTrunkIds = new Set<string>();
  if (!rootId || !chapter.nodes[rootId]) {
    return { items: [], visibleTrunkIds };
  }

  const outlineParts = chapter.outline?.parts ?? [];
  const partIndexById = new Map(outlineParts.map((p) => [p.id, p.index]));

  const items: VisibleTrunkItem[] = [];
  const visited = new Set<string>();
  let cur: KnowledgeNode | undefined = chapter.nodes[rootId];
  let stepIndex = 1;
  let branchTag = '';
  let isForkStart = false;
  let pendingForkNode: KnowledgeNode | undefined;

  while (cur && !visited.has(cur.id)) {
    visited.add(cur.id);
    visibleTrunkIds.add(cur.id);

    const childTrunks = getDirectTrunks(chapter, cur.id);
    const pendingSyllabusNextPart = getNextUngeneratedSyllabusPartAfter(chapter, cur);
    const hasSyllabusChild = Boolean(childTrunks[0]?.outlinePartId);
    const isLastSyllabusPart = Boolean(
      cur.outlinePartId &&
        outlineParts.length > 0 &&
        cur.outlinePartId === outlineParts[outlineParts.length - 1]!.id,
    );
    const hasVirtualSyllabusFork = Boolean(pendingSyllabusNextPart && childTrunks.length >= 1);
    const isSyllabusTerminalWithForks = Boolean(isLastSyllabusPart && childTrunks.length >= 1);
    const isMultiRoute = childTrunks.length >= 2 || hasVirtualSyllabusFork || isSyllabusTerminalWithForks;

    const rawChosen = isMultiRoute ? selectedBranches[cur.id] : undefined;
    let chosenIndex = rawChosen ? childTrunks.findIndex((c) => c.id === rawChosen) : -1;
    let chosenChild = chosenIndex >= 0 ? childTrunks[chosenIndex] : undefined;

    // Smooth linear mainline default: when original AI syllabus child already exists alongside user forks,
    // default smoothly to the original syllabus (index 0) unless user explicitly selected a user fork!
    if (isMultiRoute && !chosenChild && rawChosen !== SYLLABUS_BRANCH_CHOICE && hasSyllabusChild) {
      chosenIndex = 0;
      chosenChild = childTrunks[0];
    }

    const code = `${String(stepIndex).padStart(2, '0')}${branchTag ? `-${branchTag}` : ''}`;
    const syllabusPartIndex = cur.outlinePartId ? partIndexById.get(cur.outlinePartId) : undefined;

    items.push({
      node: cur,
      stepIndex,
      code,
      branchTag,
      isForkStart,
      isSyllabusPart: Boolean(cur.outlinePartId),
      ...(syllabusPartIndex !== undefined
        ? { syllabusPartIndex, syllabusTotalParts: outlineParts.length }
        : {}),
      ...(pendingSyllabusNextPart ? { pendingSyllabusNextPart } : {}),
      forkChildren: isMultiRoute ? childTrunks : [],
      chosenForkChildId: chosenChild?.id,
    });

    if (childTrunks.length === 0) {
      break;
    }

    if (childTrunks.length === 1 && !pendingSyllabusNextPart && !isSyllabusTerminalWithForks) {
      cur = childTrunks[0];
      stepIndex += 1;
      isForkStart = false;
      continue;
    }

    // Multi-route seam (either >=2 real child trunks, or 1+ user forks alongside an ungenerated syllabus part)
    if (!chosenChild) {
      pendingForkNode = cur;
      break;
    }

    const isContinuingOriginalSyllabus = Boolean(chosenChild.outlinePartId);
    if (isContinuingOriginalSyllabus) {
      cur = chosenChild;
      stepIndex += 1;
      isForkStart = false;
    } else {
      const userForkIdx = hasSyllabusChild ? Math.max(0, chosenIndex - 1) : chosenIndex;
      const letter = String.fromCharCode(65 + userForkIdx);
      branchTag = branchTag ? `${branchTag}.${letter}` : letter;
      cur = chosenChild;
      stepIndex += 1;
      isForkStart = true;
    }
  }

  return {
    items,
    visibleTrunkIds,
    pendingForkNode,
    tailTrunkNode: items.at(-1)?.node,
  };
}

/**
 * Legacy helper returning the linear path down the first branch (still handy for default lookups).
 */
export function getTrunkChain(chapter: Chapter): KnowledgeNode[] {
  const rootId = chapter.rootNodeId;
  if (!rootId || !chapter.nodes[rootId]) return [];
  const chain: KnowledgeNode[] = [];
  const visited = new Set<string>();
  let cur: KnowledgeNode | undefined = chapter.nodes[rootId];
  while (cur && !visited.has(cur.id)) {
    visited.add(cur.id);
    chain.push(cur);
    cur = getDirectTrunks(chapter, cur.id)[0];
  }
  return chain;
}

/**
 * Walks ancestors from any node up to the root.
 */
export function getAncestorPathIds(chapter: Chapter, nodeId: string | undefined): string[] {
  if (!nodeId) return [];
  const path: string[] = [];
  const visited = new Set<string>();
  let cursor: string | null = nodeId;
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    const node: KnowledgeNode | undefined = chapter.nodes[cursor];
    if (!node) break;
    path.unshift(cursor);
    cursor = node.parentId;
  }
  return path;
}

/**
 * Computes the exact fork selections (`forkParentId -> childTrunkId`) needed to reveal
 * a target trunk or leaf node in the middle reading stream.
 */
export function computeBranchesForTargetNode(
  chapter: Chapter,
  targetNodeId: string,
): Record<string, string> {
  const owningTrunkId = findOwningTrunkId(chapter, targetNodeId);
  if (!owningTrunkId) return {};
  const pathIds = getAncestorPathIds(chapter, owningTrunkId);
  const selections: Record<string, string> = {};
  const outlineParts = chapter.outline?.parts ?? [];
  const lastOutlinePartId = outlineParts.length > 0 ? outlineParts[outlineParts.length - 1]!.id : undefined;
  for (let i = 0; i < pathIds.length - 1; i += 1) {
    const parentId = pathIds[i]!;
    const childId = pathIds[i + 1]!;
    const parentNode = chapter.nodes[parentId];
    const childTrunks = getDirectTrunks(chapter, parentId);
    const hasPendingSyllabus = Boolean(parentNode && getNextUngeneratedSyllabusPartAfter(chapter, parentNode));
    const isTerminalSyllabusFork = Boolean(
      parentNode?.outlinePartId && parentNode.outlinePartId === lastOutlinePartId && childTrunks.length >= 1,
    );
    if (
      (childTrunks.length >= 2 || (childTrunks.length === 1 && (hasPendingSyllabus || isTerminalSyllabusFork))) &&
      childTrunks.some((c) => c.id === childId)
    ) {
      selections[parentId] = childId;
    }
  }
  return selections;
}

/**
 * Returns human-friendly trunk display code (e.g. '01', '02', '02-A', '03-B') for any trunk node.
 */
export function getTrunkDisplayCode(chapter: Chapter, trunkId: string | undefined): string {
  if (!trunkId || !chapter.rootNodeId) return '01';
  const pathIds = getAncestorPathIds(chapter, trunkId);
  let branchTag = '';
  for (let i = 0; i < pathIds.length - 1; i += 1) {
    const parentId = pathIds[i]!;
    const childId = pathIds[i + 1]!;
    const childTrunks = getDirectTrunks(chapter, parentId);
    if (childTrunks.length >= 2) {
      const idx = childTrunks.findIndex((c) => c.id === childId);
      if (idx >= 0) {
        const letter = String.fromCharCode(65 + idx);
        branchTag = branchTag ? `${branchTag}.${letter}` : letter;
      }
    }
  }
  const stepNum = Math.max(1, pathIds.length);
  return `${String(stepNum).padStart(2, '0')}${branchTag ? `-${branchTag}` : ''}`;
}

/**
 * Finds the nearest owning Trunk node for any leaf (or returns itself if already a trunk).
 */
export function findOwningTrunkId(chapter: Chapter, nodeId: string | undefined): string | undefined {
  if (!nodeId) return chapter.rootNodeId;
  const visited = new Set<string>();
  let cursor: string | null = nodeId;
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    const node: KnowledgeNode | undefined = chapter.nodes[cursor];
    if (!node) break;
    if (getNodeRole(node) === 'trunk') return node.id;
    cursor = node.parentId;
  }
  return chapter.rootNodeId;
}

/**
 * Counts all leaf descendants belonging to a Trunk cluster.
 */
export function countClusterLeaves(chapter: Chapter, trunkId: string): number {
  let count = 0;
  const walk = (id: string) => {
    for (const leaf of getDirectLeaves(chapter, id)) {
      count += 1;
      walk(leaf.id);
    }
  };
  walk(trunkId);
  return count;
}

/**
 * Collects all top-level and nested leaves belonging to one Trunk cluster in DFS order.
 */
export function flattenClusterLeaves(
  chapter: Chapter,
  trunkId: string,
): Array<{ node: KnowledgeNode; leafDepth: number }> {
  const result: Array<{ node: KnowledgeNode; leafDepth: number }> = [];
  const walk = (parentId: string, depth: number) => {
    for (const leaf of getDirectLeaves(chapter, parentId)) {
      result.push({ node: leaf, leafDepth: depth });
      walk(leaf.id, depth + 1);
    }
  };
  walk(trunkId, 1);
  return result;
}

export interface CombTreeNodeLayout {
  id: string;
  role: 'trunk' | 'leaf' | 'expand';
  x: number;
  y: number;
  width: number;
  height: number;
  trunkCode?: string; // e.g. '01', '02-A'
  isOnActiveBranch?: boolean;
  isForkChild?: boolean; // connects via left branch-in handle instead of top spine-in
  hasForkChildren?: boolean; // has >=2 trunk children
  leafDepth?: number; // 1 for direct leaf, 2+ for nested leaf
  owningTrunkId: string;
  hiddenCount?: number; // for expand chip
  totalClusterLeaves?: number; // for trunk nodes
  masteredClusterLeaves?: number; // for trunk nodes
}

export interface CombTreeEdgeLayout {
  id: string;
  source: string;
  target: string;
  kind: 'spine' | 'branch' | 'twig' | 'subtwig';
  isActive: boolean;
  isDivergent?: boolean;
}

export interface CombTreeLayoutResult {
  nodes: CombTreeNodeLayout[];
  edges: CombTreeEdgeLayout[];
  activeLeafPath: Set<string>;
}

const MAX_VISIBLE_LEAVES_COLLAPSED = 12;

export function wrapsTreeTitle(title: string) {
  return title.length > 15 && /\p{Script=Latin}/u.test(title);
}

/**
 * Branch-Aware Vertical Comb-Cluster Tree Layout:
 * - Unbranched trunks flow cleanly down the vertical left spine (x=20, 172x54 cards).
 * - Forked trunks indent 28px per fork and connect along the left of the spine.
 * - Each leaf gets its own row in depth-first order and a full column per generation.
 *   The gutters between columns stay clear for edges to later siblings.
 */
export function computeCombTreeLayout(params: {
  chapter: Chapter;
  activeTrunkId: string | undefined;
  activeLeafId: string | undefined;
  visibleTrunkIds?: Set<string>;
  expandedClusterIds: Set<string>;
}): CombTreeLayoutResult {
  const { chapter, activeLeafId, expandedClusterIds } = params;
  const activeLeafPath = new Set(activeLeafId ? getAncestorPathIds(chapter, activeLeafId) : []);

  const rootId = chapter.rootNodeId;
  if (!rootId || !chapter.nodes[rootId]) {
    return { nodes: [], edges: [], activeLeafPath };
  }

  const activeBranchSet = params.visibleTrunkIds ?? new Set(getTrunkChain(chapter).map((t) => t.id));

  const BASE_TRUNK_X = 20;
  const BRANCH_INDENT = 28;
  const TRUNK_W = 172;
  // Long Latin titles need a second line. Keep the compact layout for short labels
  // and compute the matching edge positions from the same card dimensions.
  const wrapTitles = Object.values(chapter.nodes).some(n => wrapsTreeTitle(n.title));
  const TRUNK_H = wrapTitles ? 72 : 54;
  const COLUMN_GAP = 36;
  const LEAF_W = 166;
  const LEAF_H = wrapTitles ? 48 : 30;
  const LEAF_GAP = 8;
  const EXPAND_H = 28;
  const CLUSTER_GAP = 30;

  const nodes: CombTreeNodeLayout[] = [];
  const edges: CombTreeEdgeLayout[] = [];
  const visited = new Set<string>();

  let cursorY = 28;

  const layoutTrunkSubtree = (
    trunk: KnowledgeNode,
    stepNum: number,
    branchTag: string,
    branchDepth: number,
    parentTrunkId: string | null,
    isForkChild: boolean,
  ): void => {
    if (visited.has(trunk.id)) return;
    visited.add(trunk.id);

    const trunkX = BASE_TRUNK_X + branchDepth * BRANCH_INDENT;
    const leafBaseX = trunkX + TRUNK_W + COLUMN_GAP;
    const childTrunks = getDirectTrunks(chapter, trunk.id);
    const pendingNextPart = getNextUngeneratedSyllabusPartAfter(chapter, trunk);
    const outlineParts = chapter.outline?.parts ?? [];
    const isTerminalSyllabusWithFork = Boolean(
      trunk.outlinePartId &&
        outlineParts.length > 0 &&
        trunk.outlinePartId === outlineParts[outlineParts.length - 1]!.id &&
        childTrunks.length >= 1,
    );
    const hasForkChildren =
      childTrunks.length >= 2 || (childTrunks.length === 1 && (Boolean(pendingNextPart) || isTerminalSyllabusWithFork));

    const allLeaves = flattenClusterLeaves(chapter, trunk.id);
    const totalLeaves = allLeaves.length;
    const masteredLeaves = allLeaves.filter((entry) => entry.node.mastery === 'mastered').length;
    const isExpanded =
      expandedClusterIds.has(trunk.id) ||
      (activeLeafId !== undefined && allLeaves.some((entry) => entry.node.id === activeLeafId));

    const visibleLeaves =
      !isExpanded && totalLeaves > MAX_VISIBLE_LEAVES_COLLAPSED
        ? allLeaves.slice(0, MAX_VISIBLE_LEAVES_COLLAPSED)
        : allLeaves;
    const hiddenCount = totalLeaves - visibleLeaves.length;

    const leavesBlockHeight =
      Math.max(0, visibleLeaves.length * (LEAF_H + LEAF_GAP) - LEAF_GAP) +
      (hiddenCount > 0 ? LEAF_GAP + EXPAND_H : 0);
    const clusterHeight = Math.max(TRUNK_H, leavesBlockHeight);
    const trunkY = cursorY + Math.min(20, Math.round((clusterHeight - TRUNK_H) / 2));
    const leavesTop = cursorY + Math.round((clusterHeight - leavesBlockHeight) / 2);

    const trunkCode = `${String(stepNum).padStart(2, '0')}${branchTag ? `-${branchTag}` : ''}`;
    const isOnActiveBranch = activeBranchSet.has(trunk.id);

    nodes.push({
      id: trunk.id,
      role: 'trunk',
      x: trunkX,
      y: trunkY,
      width: TRUNK_W,
      height: TRUNK_H,
      trunkCode,
      isOnActiveBranch,
      isForkChild,
      hasForkChildren,
      owningTrunkId: trunk.id,
      totalClusterLeaves: totalLeaves,
      masteredClusterLeaves: masteredLeaves,
    });

    if (parentTrunkId) {
      edges.push({
        id: `${isForkChild ? 'branch' : 'spine'}:${parentTrunkId}->${trunk.id}`,
        source: parentTrunkId,
        target: trunk.id,
        kind: isForkChild ? 'branch' : 'spine',
        isActive: isOnActiveBranch && activeBranchSet.has(parentTrunkId),
      });
    }

    const visibleIds = new Set(visibleLeaves.map((e) => e.node.id));
    visibleLeaves.forEach((entry, leafIdx) => {
      const leafY = leavesTop + leafIdx * (LEAF_H + LEAF_GAP);
      const leafX = leafBaseX + (entry.leafDepth - 1) * (LEAF_W + COLUMN_GAP);
      nodes.push({
        id: entry.node.id,
        role: 'leaf',
        x: leafX,
        y: leafY,
        width: LEAF_W,
        height: LEAF_H,
        leafDepth: entry.leafDepth,
        owningTrunkId: trunk.id,
      });

      const parentId =
        entry.node.parentId && (entry.node.parentId === trunk.id || visibleIds.has(entry.node.parentId))
          ? entry.node.parentId
          : trunk.id;
      const isActiveEdge = activeLeafPath.has(entry.node.id);
      const isDivergent = entry.node.branchStyle === 'divergent';

      edges.push({
        id: `twig:${parentId}->${entry.node.id}`,
        source: parentId,
        target: entry.node.id,
        kind: parentId === trunk.id ? 'twig' : 'subtwig',
        isActive: isActiveEdge,
        isDivergent,
      });
    });

    if (hiddenCount > 0) {
      const expandY = leavesTop + visibleLeaves.length * (LEAF_H + LEAF_GAP);
      const expandId = `__expand__:${trunk.id}`;
      nodes.push({
        id: expandId,
        role: 'expand',
        x: leafBaseX,
        y: expandY,
        width: 112,
        height: EXPAND_H,
        owningTrunkId: trunk.id,
        hiddenCount,
      });
      edges.push({
        id: `twig:${trunk.id}->${expandId}`,
        source: trunk.id,
        target: expandId,
        kind: 'twig',
        isActive: false,
      });
    }

    cursorY += clusterHeight + CLUSTER_GAP;

    if (childTrunks.length === 1) {
      const onlyChild = childTrunks[0]!;
      const isUserForkOffSyllabus = Boolean(
        trunk.outlinePartId && !onlyChild.outlinePartId && (pendingNextPart || isTerminalSyllabusWithFork),
      );
      if (isUserForkOffSyllabus) {
        const nextTag = branchTag ? `${branchTag}.A` : 'A';
        layoutTrunkSubtree(onlyChild, stepNum + 1, nextTag, branchDepth + 1, trunk.id, true);
      } else {
        layoutTrunkSubtree(onlyChild, stepNum + 1, branchTag, branchDepth, trunk.id, false);
      }
    } else if (childTrunks.length >= 2) {
      const hasSyllabusChild = Boolean(childTrunks[0]?.outlinePartId);
      let userForkCounter = 0;
      childTrunks.forEach((child) => {
        if (hasSyllabusChild && child.outlinePartId) {
          layoutTrunkSubtree(child, stepNum + 1, branchTag, branchDepth, trunk.id, false);
        } else {
          const letter = String.fromCharCode(65 + userForkCounter);
          userForkCounter += 1;
          const nextTag = branchTag ? `${branchTag}.${letter}` : letter;
          layoutTrunkSubtree(child, stepNum + 1, nextTag, branchDepth + 1, trunk.id, true);
        }
      });
    }
  };

  layoutTrunkSubtree(chapter.nodes[rootId]!, 1, '', 0, null, false);

  return { nodes, edges, activeLeafPath };
}

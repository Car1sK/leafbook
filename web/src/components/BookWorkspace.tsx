import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookMarked,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Circle,
  Compass,
  CornerUpLeft,
  Download,
  Edit3,
  FileJson,
  FileText,
  GitBranch,
  ListTree,
  Network,
  Plus,
  RotateCcw,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { api, ApiError, type ConceptSelection } from '../lib/api';
import { BookLanguages } from './LanguageControls';
import { hasReviewHeading } from '../../../server/src/shared/review-sections';
import { ConceptPicker } from './ConceptPicker';
import { appendFrame, applyNodeEdit, connectTrunkOrLeaf, orderExerciseParts, preserveStreams, ReaderStreams, useQuestionDraft, type AcceptQuestion, type StreamChannel, type TextDelta } from '../lib/reader-streams';
import { deletionVersion } from '../../../server/src/outline-snapshot';
import { confirmDeletion } from '../lib/confirm-deletion';
import { t, useLanguage } from '../lib/language';
import { useEscapeStack } from '../lib/useEscapeStack';
import { getReadingGroup } from '../lib/reading-groups';
import { useLeafPosition, useTrunkPosition } from '../lib/useReadingPosition';
import { useExerciseQueue } from '../lib/useExerciseQueue';
import {
  computeBranchesForTargetNode,
  countClusterLeaves,
  findOwningTrunkId,
  flattenClusterLeaves,
  getChapterSyllabusProgress,
  groupedExercises,
  getDirectLeaves,
  getDirectTrunks,
  getNodeRole,
  getOriginalSyllabusReturnTarget,
  getTrunkDisplayCode,
  getVisibleTrunkPath,
  SYLLABUS_BRANCH_CHOICE,
} from '../lib/tree';
import type {
  AnchorQuote,
  Book,
  BookSource,
  BranchStyle,
  Chapter,
  ChapterOutlinePart,
  DiscussionTurn,
  KnowledgeNode,
  LayoutMode,
  LearningMode,
  MasteryStatus,
  NodeCitation,
  StreamSseEvent,
  ThemeId,
} from '../types';
import { AskPopover, type AskPopoverState } from './AskPopover';
import { ChapterSupplement } from './ChapterSupplement';
import { DiagnosticAdaptModal } from './DiagnosticAdaptModal';
import { Discussion, VersionPicker, type PickVersion } from './Discussion';
import { LeafReaderPanel } from './LeafReaderPanel';
import { MarkdownArticle } from './MarkdownArticle';
import { MindMapPane } from './MindMapPane';
import { OutlineEditorModal } from './OutlineEditorModal';
import { QuickAddChapterItem, SidebarFocusDirective, SidebarUncoveredNotice } from './SidebarExtras';
import { ReviewMap, gapNotice } from './ReviewMap';
import type { QuizPersistenceContext } from './StudyBlocks';
import type { SavedQuizAnswer } from '../types';
import { SourceInspectorPane } from './SourceInspectorPane';
import { SourcesModal } from './SourcesModal';
import '../styles/deep-roadmap.css';

interface BookWorkspaceProps {
  book: Book;
  hasOtherConcepts?: boolean;
  needsConnection?: boolean;
  settingsOpen?: boolean;
  theme: ThemeId;
  layoutMode: LayoutMode;
  sidebarOpen: boolean;
  jumpTarget?: { chapterId: string; nodeId?: string; nonce: number } | null;
  onBookChange: (book: Book) => void;
  onLayoutModeChange: (mode: LayoutMode) => void;
  onBackToShelf: () => void;
  onOpenSettings: () => void;
  onReviewUpdated?: () => void;
  onToast: (message: string, code?: string) => void;
  onHeaderTitleChange: (title: string) => void;
}

interface BranchPickerState {
  nodes: KnowledgeNode[];
  rect: DOMRect;
}

interface ScopedAskPopover extends AskPopoverState {
  parentNodeId: string;
}

const MAP_WIDTH_KEY = 'study-book:map-width-px';
const EMPTY_NODES: KnowledgeNode[] = [];
function quizKey(chapterId: string, nodeId: string) {
  return JSON.stringify([chapterId, nodeId]);
}

function previewSnippet(markdown: string, maxLen = 46): string {
  const clean = markdown
    .replace(/```mermaid[\s\S]*?```/gi, t(' [示意图] ', ' [Diagram] '))
    .replace(/(```|~~~)(?:quiz|reveal|think)[\s\S]*?\1/gi, t(' [例题] ', ' [Example] '))
    .replace(/```[\s\S]*?```/g, t(' [代码] ', ' [Code] '))
    .replace(/\[\[([^[\]\n]{1,60})\]\]/g, '$1')
    .replace(/[#>*`_\-|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return t('点击进入这条分支路线…', 'Open this branch…');
  return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean;
}

function computeDefaultMapWidth(sidebarOpen: boolean): number {
  try {
    const saved = Number(localStorage.getItem(MAP_WIDTH_KEY));
    if (Number.isFinite(saved) && saved >= 360 && saved <= 720) return saved;
  } catch {
    // ignore
  }
  const vw = window.innerWidth;
  const tocW = sidebarOpen && vw >= 1280 ? 224 : 0;
  return Math.max(380, Math.min(Math.round(vw * 0.42), vw - tocW - 700));
}

export function BookWorkspace({
  book,
  hasOtherConcepts,
  needsConnection,
  settingsOpen,
  theme,
  layoutMode,
  sidebarOpen,
  jumpTarget,
  onBookChange: reportChange,
  onLayoutModeChange,
  onBackToShelf,
  onOpenSettings,
  onReviewUpdated,
  onToast,
  onHeaderTitleChange,
}: BookWorkspaceProps) {
  const language = useLanguage();
  const deep = (book.learningMode ?? 'deep') === 'deep';
  const [activeChapterId, setActiveChapterId] = useState<string>(() => book.chapters[0]?.id ?? '');
  const [activeTrunkId, setActiveTrunkId] = useState<string | undefined>(() => book.chapters[0]?.rootNodeId);
  const [activeLeafId, setActiveLeafId] = useState<string | undefined>(undefined);
  const [jump, setJump] = useState<{ nodeId: string; quote?: string }>();
  const [askPopover, setAskPopover] = useState<ScopedAskPopover | null>(null);
  const closeAskPopover = useCallback(() => setAskPopover(null), []);
  const [branchPicker, setBranchPicker] = useState<BranchPickerState | null>(null);
  const [concepts, setConcepts] = useState<ConceptSelection>();
  const canPick = hasOtherConcepts && book.learningMode !== 'review';
  const [composerLeafStyle, setComposerLeafStyle] = useState<BranchStyle>('child');
  const [selectedBranches, setSelectedBranches] = useState<Record<string, string | undefined>>({});
  const [expandedSeamBranches, setExpandedSeamBranches] = useState<Record<string, boolean>>({});
  const [forkDraftParentId, setForkDraftParentId] = useState<string | null>(null);
  const [forkDraftMode, setForkDraftMode] = useState<'fork' | 'continue'>('fork');
  const [moveNodeId, setMoveNodeId] = useState<string | null>(null);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [diagnosticOpen, setDiagnosticOpen] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [anchorsOpen, setAnchorsOpen] = useState(false);
  const [rightTab, setRightTab] = useState<'tree' | 'source'>('tree');
  const [activeCitation, setActiveCitation] = useState<NodeCitation | null>(null);
  const [quizAnswersByNodeId, setQuizAnswersByNodeId] = useState<Record<string, Record<string, SavedQuizAnswer>>>({});
  const [checks, setChecks] = useState<Record<string, { turnId?: string; kind: 'quiz' | 'lesson' }>>({});
  const [streamingNodeIds, setStreamingNodeIds] = useState<Set<string>>(() => new Set());
  const [pendingChapters, setPendingChapters] = useState<ReadonlyMap<string, string | undefined>>(() => new Map());
  const [mapWidthPx, setMapWidthPx] = useState<number>(() => computeDefaultMapWidth(sidebarOpen));
  const [draggingSplit, setDraggingSplit] = useState(false);

  const mounted = useRef(false);
  const refreshId = useRef(0);
  const settledEdits = useRef(0);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const onBookChange = useCallback((updated: Book) => {
    if (mounted.current && updated.id === book.id) reportChange(updated);
  }, [book.id, reportChange]);

  const bookRef = useRef(book);
  bookRef.current = book;

  const [streams] = useState(() => new ReaderStreams(setStreamingNodeIds));
  const deltaBufferRef = useRef(new Map<string, TextDelta>());
  const deltaRafRef = useRef<number | null>(null);

  const workspaceRef = useRef<HTMLDivElement>(null);

  const activeChapter: Chapter | undefined = useMemo(
    () => book.chapters.find((c) => c.id === activeChapterId) ?? book.chapters[0],
    [book.chapters, activeChapterId],
  );

  const visiblePath = useMemo(
    () =>
      activeChapter
        ? getVisibleTrunkPath(activeChapter, selectedBranches)
        : { items: [], visibleTrunkIds: new Set<string>(), pendingForkNode: undefined, tailTrunkNode: undefined },
    [activeChapter, selectedBranches],
  );

  const trunkChain: KnowledgeNode[] = useMemo(
    () => visiblePath.items.map((item) => item.node),
    [visiblePath.items],
  );

  const readingGroup = useMemo(
    () => getReadingGroup(visiblePath.items, activeTrunkId),
    [visiblePath.items, activeTrunkId],
  );
  const readingNodes = useMemo(() => readingGroup.items.map(item => item.node), [readingGroup]);

  // Stabilize per-trunk direct leaf array identities across SSE delta frames so untouched
  // MarkdownArticle / CodeBlock instances never re-render when another node streams.
  const prevDirectLeavesRef = useRef<Map<string, KnowledgeNode[]>>(new Map());
  const directLeavesByTrunkId = useMemo(() => {
    const nextMap = new Map<string, KnowledgeNode[]>();
    if (!activeChapter) {
      prevDirectLeavesRef.current = nextMap;
      return nextMap;
    }
    const prevMap = prevDirectLeavesRef.current;
    for (const trunk of readingNodes) {
      const fresh = getDirectLeaves(activeChapter, trunk.id);
      if (fresh.length === 0) {
        nextMap.set(trunk.id, EMPTY_NODES);
        continue;
      }
      const prev = prevMap.get(trunk.id);
      if (prev && prev.length === fresh.length && prev.every((n, i) => n === fresh[i])) {
        nextMap.set(trunk.id, prev);
      } else {
        nextMap.set(trunk.id, fresh);
      }
    }
    prevDirectLeavesRef.current = nextMap;
    return nextMap;
  }, [activeChapter, readingNodes]);

  const tailTrunkNode: KnowledgeNode | undefined = visiblePath.tailTrunkNode;

  const syllabusProgress = useMemo(() => getChapterSyllabusProgress(activeChapter), [activeChapter]);

  const branchReturnTarget = useMemo(
    () => (activeChapter && tailTrunkNode ? getOriginalSyllabusReturnTarget(activeChapter, tailTrunkNode) : undefined),
    [activeChapter, tailTrunkNode],
  );

  const nextAvailableChapter = useMemo(() => {
    if (!activeChapter) return undefined;
    const idx = book.chapters.findIndex((c) => c.id === activeChapter.id);
    if (idx < 0) return undefined;
    return book.chapters.slice(idx + 1).find((c) => !c.archived);
  }, [book.chapters, activeChapter]);

  const activeLeafNode: KnowledgeNode | undefined =
    activeChapter && activeLeafId ? activeChapter.nodes[activeLeafId] : undefined;

  const targetParentId = activeTrunkId && activeChapter?.nodes[activeTrunkId] ? activeTrunkId : tailTrunkNode?.id;
  const composerTarget = activeChapter && targetParentId
    ? `${getTrunkDisplayCode(activeChapter, targetParentId)} · ${activeChapter.nodes[targetParentId]!.title}`
    : '';
  useEffect(() => { setConcepts(undefined); }, [book.id, book.learningMode, activeChapterId, targetParentId]);
  const side = useQuestionDraft(JSON.stringify([activeChapter?.id, targetParentId]));
  const leaf = useQuestionDraft(JSON.stringify([activeChapter?.id, activeLeafNode?.id]));
  const fork = useQuestionDraft(JSON.stringify([activeChapter?.id, forkDraftParentId, forkDraftMode]));
  const reading = useRef({ activeChapterId, activeTrunkId, activeLeafId, askPopover });
  reading.current = { activeChapterId, activeTrunkId, activeLeafId, askPopover };

  const leafScrollRef = useLeafPosition(activeChapter?.id, activeLeafNode?.id, layoutMode === 'mindmap');
  const { reader: readerScrollRef, sections: trunkSectionRefs, remember, lastRead, navigate } = useTrunkPosition(
    activeChapter?.id, readingNodes, Boolean(activeLeafNode) || layoutMode === 'mindmap', setActiveTrunkId,
  );

  // Keep chapter & active node IDs valid across updates
  useEffect(() => {
    if (!activeChapter) return;
    if (activeChapter.id !== activeChapterId) setActiveChapterId(activeChapter.id);
    if (activeTrunkId && !visiblePath.visibleTrunkIds.has(activeTrunkId)) {
      setActiveTrunkId(activeChapter.rootNodeId);
    } else if (!activeTrunkId && activeChapter.rootNodeId) {
      setActiveTrunkId(activeChapter.rootNodeId);
    }
    if (activeLeafId && !activeChapter.nodes[activeLeafId]) {
      setActiveLeafId(undefined);
    }
  }, [activeChapter, activeChapterId, activeTrunkId, activeLeafId, visiblePath.visibleTrunkIds]);

  // Sync clean minimalist header title
  useEffect(() => {
    if (!activeChapter) {
      onHeaderTitleChange(book.title);
      return;
    }
    onHeaderTitleChange(t(
      `第 ${activeChapter.index} 章 · ${activeChapter.title}`,
      `Chapter ${activeChapter.index} · ${activeChapter.title}`,
    ));
  }, [book.title, activeChapter, onHeaderTitleChange, language]);

  useEffect(() => {
    if (!jump) return;
    const timer = window.setTimeout(() => setJump(undefined), 1100);
    return () => window.clearTimeout(timer);
  }, [jump]);

  const jumpToTrunk = useCallback(
    (trunkId: string, quoteToFlash?: string) => {
      navigate({ nodeId: trunkId, align: quoteToFlash ? 'start' : 'resume' });
      if (layoutMode === 'mindmap') {
        onLayoutModeChange(window.innerWidth < 960 ? 'read' : 'split');
      }
      if (activeChapter) {
        const needed = computeBranchesForTargetNode(activeChapter, trunkId);
        if (Object.keys(needed).length > 0) {
          setSelectedBranches((prev) => ({ ...prev, ...needed }));
        }
      }
      setActiveLeafId(undefined);
      setActiveTrunkId(trunkId);
      setAskPopover(null);
      setBranchPicker(null);

      setJump({ nodeId: trunkId, quote: quoteToFlash });
    },
    [activeChapter, layoutMode, onLayoutModeChange, navigate],
  );

  const selectChapter = useCallback((chapter: Chapter) => {
    const last = lastRead(chapter.id);
    const target = last && chapter.nodes[last] && getNodeRole(chapter.nodes[last]) === 'trunk' ? last : chapter.rootNodeId;
    setActiveChapterId(chapter.id);
    setActiveTrunkId(target);
    setActiveLeafId(undefined);
    setSelectedBranches(target ? computeBranchesForTargetNode(chapter, target) : {});
    setExpandedSeamBranches({});
    setMoveNodeId(null);
    setForkDraftParentId(null);
    setAskPopover(null);
    setBranchPicker(null);
    setJump(undefined);
  }, [lastRead]);

  const openLeaf = useCallback(
    (leafId: string) => {
      if (!activeChapter) return;
      if (layoutMode === 'mindmap') {
        onLayoutModeChange(window.innerWidth < 960 ? 'read' : 'split');
      }
      setJump(undefined);
      setActiveLeafId(leafId);
      setAskPopover(null);
      setBranchPicker(null);
    },
    [activeChapter, layoutMode, onLayoutModeChange],
  );

  const startForkFromTrunk = useCallback(
    (trunkId: string) => {
      if (layoutMode === 'mindmap') {
        onLayoutModeChange(window.innerWidth < 960 ? 'read' : 'split');
      }
      setActiveLeafId(undefined);
      if (activeChapter) {
        const needed = computeBranchesForTargetNode(activeChapter, trunkId);
        if (Object.keys(needed).length > 0) {
          setSelectedBranches((prev) => ({ ...prev, ...needed }));
        }
      }
      if (!trunkSectionRefs.current.has(trunkId)) {
        setActiveTrunkId(trunkId);
        navigate({ nodeId: trunkId, align: 'end' });
      }
      setForkDraftParentId(trunkId);
      setForkDraftMode('fork');
    },
    [activeChapter, layoutMode, onLayoutModeChange, navigate, trunkSectionRefs],
  );

  const startContinueFromTrunk = useCallback((trunkId: string) => {
    setForkDraftParentId(trunkId);
    setForkDraftMode('continue');
  }, []);

  const enterBranch = useCallback((forkParentId: string, branchNodeId: string) => {
    setSelectedBranches(prev => ({ ...prev, [forkParentId]: branchNodeId }));
    setActiveTrunkId(branchNodeId);
    setJump(undefined);
    navigate({ nodeId: branchNodeId, align: 'resume' });
  }, [navigate]);

  const switchToOriginalSyllabus = useCallback((forkParentId: string, targetNodeId?: string) => {
    setSelectedBranches((prev) => ({
      ...prev,
      [forkParentId]: targetNodeId ?? SYLLABUS_BRANCH_CHOICE,
    }));
    setJump(undefined);
    setActiveTrunkId(targetNodeId ?? forkParentId);
    navigate({ nodeId: targetNodeId ?? forkParentId, align: targetNodeId ? 'resume' : 'end' });
  }, [navigate]);

  // Close multi-branch picker / move dialog on Escape
  useEscapeStack(Boolean(branchPicker), () => setBranchPicker(null), 20);
  const dialogRef = useEscapeStack(Boolean(moveNodeId), () => setMoveNodeId(null), 25);

  useEffect(() => {
    if (!branchPicker) return;
    const close = () => setBranchPicker(null);
    window.addEventListener('mousedown', close);
    return () => {
      window.removeEventListener('mousedown', close);
    };
  }, [branchPicker]);

  // Resizable split divider drag handling with persistence
  useEffect(() => {
    if (!draggingSplit) return;
    const onMove = (e: MouseEvent) => {
      const box = workspaceRef.current?.getBoundingClientRect();
      if (!box || box.width <= 0) return;
      const rightPx = Math.round(box.right - e.clientX);
      const maxPx = Math.round(box.width * 0.48);
      const clamped = Math.max(360, Math.min(maxPx, rightPx));
      setMapWidthPx(clamped);
      try {
        localStorage.setItem(MAP_WIDTH_KEY, String(clamped));
      } catch {
        // ignore
      }
    };
    const onUp = () => setDraggingSplit(false);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [draggingSplit]);

  // Cleanup active streams & pending animation frames on unmount
  useEffect(() => {
    return () => {
      if (deltaRafRef.current !== null) window.cancelAnimationFrame(deltaRafRef.current);
      streams.dispose();
    };
  }, [streams]);

  const exerciseQueue = useExerciseQueue(book, async (chapter, part, controller) => {
    if (part.nodeId && streams.live.has(part.nodeId)) return;
    await runGeneration(chapter.id, channel => api.streamGenerateChapterPart(book.id,chapter.id,part.id,channel),
      {nodeId:part.nodeId,partId:part.id,controller});
  });
  const occupied = useMemo(() => new Set([
    ...streamingNodeIds, ...exerciseQueue.jobs.flatMap(j=>j.part.nodeId ? [j.part.nodeId] : []),
  ]), [streamingNodeIds,exerciseQueue.jobs]);
  const busyNode = (node: KnowledgeNode) =>
    occupied.has(node.id) || node.status === 'streaming' || !!node.generationToken;
  const parallel = book.learningMode === 'review' && groupedExercises(activeChapter);
  const scheduled = new Map(exerciseQueue.jobs.filter(j=>j.chapterId === activeChapter?.id)
    .map(j=>[j.part.id,j.controller ? 'running' as const : 'queued' as const]));
  const generatingMainline = (chapter: Chapter) =>
    pendingChapters.has(chapter.id) || exerciseQueue.jobs.some(j=>j.chapterId===chapter.id) ||
    Boolean((deep || groupedExercises(chapter)) && chapter.outline?.parts.some(part => {
      const node = part.nodeId && chapter.nodes[part.nodeId];
      return node && node.status !== 'ready' && busyNode(node);
    }));
  const isAnyTrunkStreaming = trunkChain.some(busyNode) || Boolean(activeChapter && generatingMainline(activeChapter));

  const flushBufferedDeltas = useCallback(() => {
    deltaRafRef.current = null;
    if (deltaBufferRef.current.size === 0) return;
    const next = appendFrame(bookRef.current, deltaBufferRef.current);
    deltaBufferRef.current.clear();
    if (next === bookRef.current) return;
    bookRef.current = next;
    onBookChange(next);
  }, [onBookChange]);

  const applySseEvent = useCallback(
    (chapterId: string, event: StreamSseEvent) => {
      if (event.type === 'interrupted') {
        // 重新读取书本前丢弃尚未绘制的片段，防止下一帧把它追加到原稿上。
        deltaBufferRef.current.delete(event.nodeId);
        return;
      }
      if (event.type === 'delta') {
        const existing = deltaBufferRef.current.get(event.nodeId);
        if (existing) existing.text += event.delta;
        else deltaBufferRef.current.set(event.nodeId, { chapterId, turnId: event.turnId, text: event.delta });
        if (deltaRafRef.current === null) {
          deltaRafRef.current = window.requestAnimationFrame(flushBufferedDeltas);
        }
        return;
      }

      if (deltaRafRef.current !== null) {
        window.cancelAnimationFrame(deltaRafRef.current);
        flushBufferedDeltas();
      }
      if (event.type === 'done' || event.type === 'error') settledEdits.current++;

      const current = bookRef.current;
      const next: Book = {
        ...current,
        chapters: current.chapters.map((ch) => {
          if (ch.id !== chapterId) return ch;
          const nextNodes = { ...ch.nodes };

          if (event.type === 'outline') {
            if (event.nodeOutlineLinks && event.nodeOutlineLinks.length > 0) {
              for (const link of event.nodeOutlineLinks) {
                if (nextNodes[link.nodeId]) {
                  nextNodes[link.nodeId] = {
                    ...nextNodes[link.nodeId]!,
                    outlinePartId: link.outlinePartId,
                    ...(link.title ? { title: link.title } : {}),
                  };
                }
              }
            } else if (event.rootNodeId && nextNodes[event.rootNodeId]) {
              nextNodes[event.rootNodeId] = {
                ...nextNodes[event.rootNodeId]!,
                ...(event.rootNodeTitle ? { title: event.rootNodeTitle } : {}),
                ...(event.outlinePartId ? { outlinePartId: event.outlinePartId } : {}),
              };
            }
            return orderExerciseParts({
              ...ch,
              outline: event.outline,
              nodes: nextNodes,
            });
          }

          if (event.type === 'started') {
            nextNodes[event.nodeId] = event.node;
            return event.turnId ? { ...ch, nodes: nextNodes } : orderExerciseParts(connectTrunkOrLeaf(ch, nextNodes, event.node));
          }

          if ((event.type === 'done' || event.type === 'error') && event.node) {
            nextNodes[event.node.id] = event.node;
            if (event.node.parentId !== null) return orderExerciseParts({ ...ch, nodes: nextNodes });
            return orderExerciseParts({
              ...ch,
              status: event.chapterStatus ?? ch.status,
              errorMessage: event.chapterErrorMessage,
              outline: event.outline === undefined ? ch.outline : event.outline ?? undefined,
              nodes: nextNodes,
            });
          }

          if (event.type === 'error' && event.nodeId) {
            const target = nextNodes[event.nodeId];
            if (target) {
              nextNodes[event.nodeId] = {
                ...target,
                status: 'error',
                generationToken: undefined,
                errorMessage: event.message,
                ...(event.partialContent !== undefined ? { content: event.partialContent } : {}),
              };
            }
            const isRoot = ch.rootNodeId === event.nodeId;
            return {
              ...ch,
              ...(isRoot ? { status: 'error' as const, errorMessage: event.message } : {}),
              nodes: nextNodes,
            };
          }

          return ch;
        }),
      };
      bookRef.current = next;
      onBookChange(next);
    },
    [flushBufferedDeltas, onBookChange],
  );

  const stopNodeStream = useCallback((nodeId: string) => {
    deltaBufferRef.current.delete(nodeId);
    streams.stop(nodeId);
  }, [streams]);

  const patchNodeInBook = useCallback(
    (chapterId: string, node: KnowledgeNode, field: 'title' | 'mastery' | 'feynman' | 'answer') => {
      if (!mounted.current) return;
      const next = applyNodeEdit(bookRef.current, chapterId, node, field);
      if (next === bookRef.current) return;
      settledEdits.current++;
      bookRef.current = next;
      onBookChange(next);
    },
    [onBookChange],
  );

  /**
   * Removes deleted nodes from bookRef.current in-place without clobbering concurrent streams.
   */
  const patchDeletedNodesInBook = useCallback(
    (chapterId: string, deletedIds: string[]) => {
      if (deletedIds.length === 0) return;
      settledEdits.current++;
      const delSet = new Set(deletedIds);
      const current = bookRef.current;
      const next: Book = {
        ...current,
        chapters: current.chapters.map((ch) => {
          if (ch.id !== chapterId) return ch;
          const nextNodes: Record<string, KnowledgeNode> = {};
          for (const [id, node] of Object.entries(ch.nodes)) {
            if (delSet.has(id)) continue;
            const prunedChildren = node.childrenIds.filter((cid) => !delSet.has(cid));
            if (node.anchor?.sourceNodeId && delSet.has(node.anchor.sourceNodeId)) {
              const { sourceNodeId: _previous, ...anchor } = node.anchor;
              nextNodes[id] = { ...node, anchor, childrenIds: prunedChildren };
            } else {
              nextNodes[id] = prunedChildren.length === node.childrenIds.length ? node : { ...node, childrenIds: prunedChildren };
            }
          }
          const nextOutline = ch.outline
            ? {
                ...ch.outline,
                parts: ch.outline.parts.map((p) =>
                  p.nodeId && delSet.has(p.nodeId) ? { ...p, nodeId: undefined } : p,
                ),
              }
            : undefined;
          return { ...ch, ...(nextOutline ? { outline: nextOutline } : {}), nodes: nextNodes };
        }),
      };
      bookRef.current = next;
      onBookChange(next);
    },
    [onBookChange],
  );

  /**
   * Merges a full-book response (e.g. outline/sources edit or disk refresh) while preserving
   * any currently active in-flight streaming nodes from bookRef.current.
   */
  const mergeBookPreservingStreams = useCallback(
    (incoming: Book) => {
      if (!mounted.current || incoming.id !== bookRef.current.id) return;
      settledEdits.current++;
      const merged = preserveStreams(incoming, bookRef.current, streams.live);
      bookRef.current = merged;
      onBookChange(merged);
    },
    [onBookChange, streams],
  );

  async function refreshBookFromDisk(manual = false) {
    if (!mounted.current) return;
    const request = ++refreshId.current;
    try {
      // A finished stream no longer appears in streams.live. A read begun before
      // that commit cannot restore the just-finished answer to a stale checkpoint.
      while (mounted.current && request === refreshId.current) {
        const revision = settledEdits.current;
        const fresh = await api.getBook(book.id);
        if (revision !== settledEdits.current) continue;
        if (request === refreshId.current) mergeBookPreservingStreams(fresh.book);
        break;
      }
    } catch (error) {
      if (manual && mounted.current && request === refreshId.current) {
        onToast(error instanceof Error ? error.message : t('刷新失败，请重试。', 'Could not refresh. Try again.'));
      }
    }
  }

  // Closing a stream and reading the saved draft use different connections.
  // Only recheck while the server still reports the request we just stopped.
  async function refreshStoppedDraft(chapterId: string, nodeId?: string, token?: string, partId?: string) {
    for (const delay of [0, 80, 200, 500, 1000]) {
      if (delay) await new Promise(resolve => window.setTimeout(resolve,delay));
      if (!mounted.current) return;
      await refreshBookFromDisk();
      const chapter = bookRef.current.chapters.find(ch => ch.id === chapterId);
      const id = nodeId ?? chapter?.outline?.parts.find(p => p.id === partId)?.nodeId;
      const node = id && chapter?.nodes[id];
      if (!node || streams.live.has(node.id) || (token && token !== node.generationToken) ||
          (!node.generationToken && node.status !== 'streaming')) return;
    }
  }

  function streamControl(id: string, placement: 'root' | 'part' | 'leaf') {
    const waiting = exerciseQueue.jobs.find(j=>j.part.nodeId === id && !j.controller);
    if (waiting) return (
      <button type="button" className="link-btn" onClick={()=>exerciseQueue.cancel(waiting.chapterId,waiting.part.id)}>
        <X size={12}/> {t('取消排队','Cancel queued section')}
      </button>
    );
    const local = streamingNodeIds.has(id);
    const Icon = local ? Square : RotateCcw;
    return (
      <button type="button" className={placement === 'leaf' ? 'secondary-btn' : 'link-btn'}
        style={placement === 'leaf' ? {padding:'4px 9px',fontSize:12} : placement === 'part' ? {fontSize:12} : undefined}
        onClick={() => local ? stopNodeStream(id) : void refreshBookFromDisk(true)}>
        <Icon size={placement === 'root' ? 11 : 10} />{' '}
        {!local ? t('刷新进度', 'Refresh progress') : placement === 'root' ? t('停止生成', 'Stop generating') : t('停止', 'Stop')}
      </button>
    );
  }

  // MarkdownArticle memoizes saved paragraphs across connection changes.
  // Read the live setting when a quiz or manual check is actually invoked.
  const connectionRequired = useRef(needsConnection);
  connectionRequired.current = needsConnection;
  function requireModel(message: string) {
    if (!connectionRequired.current) return true;
    onToast(message, 'model_required');
    return false;
  }

  async function runGeneration(
    chapterId: string,
    send: (channel: StreamChannel) => Promise<void>,
    options: { nodeId?: string; partId?: string; refresh?: boolean; started?: (node: KnowledgeNode) => void; accept?: AcceptQuestion; controller?: AbortController } = {},
  ) {
    const connected = options.accept
      ? requireModel(t('提问需要先连接模型。已保留问题。', 'Connect a model to ask a question. Your draft is still here.'))
      : requireModel(t('生成新内容需要先连接模型。已保存的内容可继续阅读。', 'Connect a model to generate new content. You can still read saved content.'));
    if (!connected) return;
    if (options.nodeId) deltaBufferRef.current.delete(options.nodeId);
    let awaitingAcceptance = !!options.accept;
    let started: KnowledgeNode | undefined;
    let checking: Extract<StreamSseEvent, { type: 'checking' }> | undefined;
    try {
      const result = await streams.run(send, event => {
        if (!mounted.current) return;
        if (event.type === 'checking') {
          checking = event;
          setChecks(prev => ({ ...prev, [event.nodeId]: event }));
          return;
        }
        if (event.type === 'error') {
          onToast(event.message, event.code);
          // A rejected turn has no answer yet. Its partial text cannot replace the parent.
          if (awaitingAcceptance) return;
        }
        applySseEvent(chapterId, event);
        if (event.type === 'started') {
          started = event.node;
          awaitingAcceptance = false;
          const stillCurrent = options.accept?.() ?? true;
          if (stillCurrent) options.started?.(event.node);
        }
      }, options.nodeId, options.controller);
      if (result === 'cancelled') {
        await refreshStoppedDraft(chapterId, started?.id ?? options.nodeId, started?.generationToken, options.partId);
      } else if (result === 'finished' && options.refresh) await refreshBookFromDisk();
    } catch (error) {
      if (!mounted.current) return;
      onToast(error instanceof Error ? error.message : t('生成失败，请重试。', 'Generation failed. Try again.'),
        error instanceof ApiError ? error.code : undefined);
      await refreshBookFromDisk();
    } finally {
      const mark = checking;
      if (mark && mounted.current) setChecks(prev => {
        if (prev[mark.nodeId] !== mark) return prev;
        const copy = { ...prev }; delete copy[mark.nodeId]; return copy;
      });
    }
  }

  // A new chapter or a continuation has no node ID during source retrieval.
  // Reserve the chapter immediately, without blocking other chapters or side questions.
  async function generateMainline(
    chapter: Chapter,
    send: (channel: StreamChannel) => Promise<void>,
    { nodeId, partId, refresh }: { nodeId?: string; partId?: string; refresh?: boolean },
  ) {
    if (pendingChapters.has(chapter.id)) return;
    setPendingChapters(prev => new Map(prev).set(chapter.id, partId));
    setActiveLeafId(undefined);
    try {
      await runGeneration(chapter.id, send, { nodeId, started: selectGeneratedTrunk, refresh });
    } finally {
      if (mounted.current) setPendingChapters(prev => {
        const next = new Map(prev);
        next.delete(chapter.id);
        return next;
      });
    }
  }

  function selectGeneratedTrunk(node: KnowledgeNode) {
    // Retrieval can finish after the reader has already opened a different section.
    const current = reading.current;
    if (current.activeChapterId !== activeChapterId || current.activeTrunkId !== activeTrunkId ||
        current.activeLeafId || current.askPopover !== askPopover) return;
    const ch = bookRef.current.chapters.find(c => c.id === activeChapter?.id);
    if (!ch || !ch.nodes[node.id]) return;
    setActiveTrunkId(node.id);
    // A part chosen from a branch can be several forks away, or earlier in the same group.
    if (deep && node.outlinePartId) {
      setSelectedBranches(computeBranchesForTargetNode(ch, node.id));
      navigate({ nodeId: node.id, align: 'start' });
      return;
    }
    const parent = node.parentId;
    if (parent) setSelectedBranches(prev => ({ ...prev, [parent]: node.id }));
    const route = getVisibleTrunkPath(ch, { ...selectedBranches, ...computeBranchesForTargetNode(ch, node.id) });
    if (getReadingGroup(route.items, node.id).items[0]?.node.id !== readingNodes[0]?.id) {
      navigate({ nodeId: node.id, align: 'start' });
    }
  }

  function handleGenerateChapter(chapter: Chapter) {
    return generateMainline(chapter, channel => api.streamGenerateChapter(book.id, chapter.id, channel),
      { nodeId: chapter.rootNodeId });
  }

  function queueSections(chapter: Chapter, parts: ChapterOutlinePart[]) {
    if (!requireModel(t('生成新内容需要先连接模型。已保存的内容可继续阅读。', 'Connect a model to generate new content. You can still read saved content.'))) return;
    exerciseQueue.add(chapter,parts);
  }

  function handleGenerateChapterPart(chapter: Chapter, part: ChapterOutlinePart) {
    if (parallel && part.exercise) return queueSections(chapter,[part]);
    return generateMainline(chapter, channel =>
      api.streamGenerateChapterPart(book.id, chapter.id, part.id, channel),
      { nodeId: part.nodeId, partId: part.id, refresh: true });
  }

  function handleContinueLegacyMainline(chapter: Chapter, parentNodeId: string) {
    return generateMainline(chapter, channel =>
      api.streamContinueLegacyMainline(book.id, chapter.id, parentNodeId, channel), { refresh: true });
  }

  async function handleAskNode(params: {
    concepts?: ConceptSelection;
    parentNodeId: string;
    question: string;
    customTitle?: string;
    role: 'trunk' | 'leaf';
    branchStyle?: BranchStyle;
    anchor?: AnchorQuote;
  }, accept: AcceptQuestion) {
    if (!activeChapter) return;
    await runGeneration(activeChapter.id, channel =>
      api.streamAskFollowup(book.id, activeChapter.id, params.parentNodeId, { ...channel, ...params }), {
      accept,
      started: node => {
        const current = reading.current;
        if (current.activeChapterId !== activeChapterId || current.activeLeafId !== activeLeafId ||
            current.activeTrunkId !== activeTrunkId || current.askPopover !== askPopover) return;
        if (params.role === 'trunk') return selectGeneratedTrunk(node);
        setActiveLeafId(node.id);
      },
    });
  }

  async function handleRetryNode(nodeId: string, action: 'retry' | 'resume' | 'regenerate' = 'retry') {
    if (!activeChapter || occupied.has(nodeId) || streams.live.has(nodeId)) return;
    await runGeneration(activeChapter.id, channel =>
      api.streamRetryNode(book.id, activeChapter.id, nodeId, { ...channel, resume: action === 'resume', regenerate: action === 'regenerate' }), { nodeId });
  }

  async function handleDiscuss(nodeId: string, input: { question: string } | { turnId: string; resume?: boolean }, accept?: AcceptQuestion) {
    if (!activeChapter || streams.live.has(nodeId)) return;
    await runGeneration(activeChapter.id, channel => api.discuss(book.id, activeChapter.id, nodeId, input, channel), {
      nodeId, accept,
    });
  }

  async function applyAnswerChange(chapterId: string, request: Promise<{ node: KnowledgeNode }>) {
    try {
      const { node } = await request;
      if (!streams.live.has(node.id)) patchNodeInBook(chapterId, node, 'answer');
    } catch (error) {
      onToast(error instanceof Error ? error.message : t('更新回答失败。', 'Couldn’t update the answer.'));
      await refreshBookFromDisk();
    }
  }

  const handlePickVersion: PickVersion = async (nodeId, version, from, turnId) => {
    if (!activeChapter || streams.live.has(nodeId)) return;
    await applyAnswerChange(
      activeChapter.id,
      api.selectVersion(book.id, activeChapter.id, nodeId, { version, from, turnId }),
    );
  };

  function removeTurn(nodeId: string, turn: DiscussionTurn) {
    if (!activeChapter || streams.live.has(nodeId)) return;
    if (!window.confirm(t(
      '删除这轮提问和它的所有回答版本？后续问答和下级分支会保留。删除后无法恢复。',
      'Delete this question and all versions of its answer? Later questions, answers and branches will be kept. This cannot be undone.',
    ))) return;
    void applyAnswerChange(
      activeChapter.id,
      api.removeTurn(book.id, activeChapter.id, nodeId, turn.id, turn.updatedAt),
    );
  }

  async function handleRenameNode(nodeId: string, title: string) {
    if (!activeChapter) return;
    try {
      const res = await api.renameNode(book.id, activeChapter.id, nodeId, title);
      patchNodeInBook(activeChapter.id, res.node, 'title');
    } catch (error) {
      onToast(error instanceof Error ? error.message : t('重命名失败。', 'Couldn’t rename this item.'));
    }
  }

  async function handleToggleMastery(nodeId: string, mastery: MasteryStatus) {
    if (!activeChapter) return;
    try {
      const res = await api.updateNodeMastery(book.id, activeChapter.id, nodeId, mastery);
      patchNodeInBook(activeChapter.id, res.node, 'mastery');
      onReviewUpdated?.();
      onToast(mastery === 'mastered' ? t('已标记为掌握。', 'Marked as mastered.') : t('已切回待消化。', 'Marked as still learning.'));
    } catch (error) {
      onToast(error instanceof Error ? error.message : t('更新状态失败。', 'Couldn’t update the status.'));
    }
  }

  async function handleRunFeynman(nodeId: string, explanation: string) {
    if (!activeChapter || !requireModel(t('复述检验需要先连接模型。', 'Connect a model to check your explanation.'))) return false;
    try {
      const res = await api.runFeynmanCheck(book.id, activeChapter.id, nodeId, explanation);
      patchNodeInBook(activeChapter.id, res.node, 'feynman');
      onReviewUpdated?.();
      onToast(
        res.feynman.passed
          ? t('复述通过，已标记为掌握。', 'You passed. Marked as mastered.')
          : t('已标出遗漏的要点，可以看完反馈再复述一次。', 'Review the missing points in the feedback, then try explaining it again.'),
      );
      return true;
    } catch (error) {
      onToast(error instanceof Error ? error.message : t('复述检验失败，请检查 AI 连接设置。', 'Couldn’t check your explanation. Check your AI connection settings.'));
      return false;
    }
  }

  async function handleSwitchLearningMode(nextMode: LearningMode) {
    if ((book.learningMode ?? 'deep') === nextMode) return;
    try {
      const res = await api.setLearningMode(book.id, nextMode);
      mergeBookPreservingStreams(res.book);
      onReviewUpdated?.();
      onToast(
        nextMode === 'deep'
          ? t('已切换为深学：按章分步讲透，配随堂小测与长期复习。', 'Switched to Deep study. Work through each chapter with quizzes and spaced review.')
          : nextMode === 'review'
            ? t('已切到复习档，直接看读题要点和解法，无需作答。', 'Exam review shows key information and worked solutions without quizzes.')
            : t('已切换为速查：直给核心结论、对比表与示例。', 'Switched to Quick lookup for key points, comparisons and examples.'),
      );
    } catch (error) {
      onToast(error instanceof Error ? error.message : t('切换学习档位失败。', 'Couldn’t switch study modes.'));
    }
  }

  function attachOriginal(source: BookSource) {
    const current = bookRef.current;
    if (!mounted.current || current.id !== book.id || !current.sources?.some(s => s.id === source.id)) return;
    const next = { ...current, sources:current.sources.map(s => s.id === source.id ? source : s) };
    bookRef.current = next;
    onBookChange(next);
  }

  const handleCitationClick = useCallback(
    (citation: NodeCitation) => {
      setActiveCitation({ ...citation });
      setRightTab('source');
      onLayoutModeChange(window.innerWidth < 960 ? 'mindmap' : 'split');
    },
    [onLayoutModeChange],
  );

  // Load persisted quiz attempts for this book so QuizCard answers survive page reloads
  useEffect(() => {
    let cancelled = false;
    setQuizAnswersByNodeId({});
    void api
      .latestQuizAnswers(book.id)
      .then((res) => {
        if (cancelled) return;
        const grouped: Record<string, Record<string, SavedQuizAnswer>> = {};
        for (const a of res.answers) {
          const key = quizKey(a.chapterId, a.nodeId);
          (grouped[key] ??= {})[a.questionHash] = { selectedIndex: a.selectedIndex, correctIndex: a.correctIndex, isCorrect: a.isCorrect };
        }
        setQuizAnswersByNodeId(current => {
          for (const [key, answers] of Object.entries(current)) {
            grouped[key] = { ...grouped[key], ...answers };
          }
          return grouped;
        });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [book.id]);

  // Honor external jump targets from Ctrl+K global search or FSRS review modal
  useEffect(() => {
    if (!jumpTarget) return;
    setJump(undefined);
    setAskPopover(null);
    setBranchPicker(null);
    setForkDraftParentId(null);
    const ch = bookRef.current.chapters.find((c) => c.id === jumpTarget.chapterId);
    if (!ch) return;
    if (layoutMode === 'mindmap') {
      onLayoutModeChange(window.innerWidth < 960 ? 'read' : 'split');
    }
    setActiveChapterId(ch.id);
    if (jumpTarget.nodeId && ch.nodes[jumpTarget.nodeId]) {
      const targetNode = ch.nodes[jumpTarget.nodeId]!;
      const role = getNodeRole(targetNode);
      if (role === 'leaf') {
        const ownerTrunk = findOwningTrunkId(ch, targetNode.id);
        if (ownerTrunk) {
          const branchPatch = computeBranchesForTargetNode(ch, ownerTrunk);
          setSelectedBranches((prev) => ({ ...prev, ...branchPatch }));
          setActiveTrunkId(ownerTrunk);
          navigate({nodeId:ownerTrunk, align:'resume'});
        }
        setActiveLeafId(targetNode.id);
      } else {
        setActiveLeafId(undefined);
        const branchPatch = computeBranchesForTargetNode(ch, targetNode.id);
        setSelectedBranches((prev) => ({ ...prev, ...branchPatch }));
        setActiveTrunkId(targetNode.id);
        navigate({ nodeId: targetNode.id, align: 'start' });
      }
    } else {
      setActiveLeafId(undefined);
      setActiveTrunkId(ch.rootNodeId);
    }
  }, [jumpTarget]);

  const handleQuizSaved = useCallback(
    (chapterId: string, nodeId: string, questionHash: string, selectedIndex: number, isCorrect: boolean, correctIndex: number) => {
      const key = quizKey(chapterId, nodeId);
      setQuizAnswersByNodeId((prev) => ({
        ...prev,
        [key]: { ...prev[key], [questionHash]: { selectedIndex, correctIndex, isCorrect } },
      }));
      if (!isCorrect) {
        onReviewUpdated?.();
      }
    },
    [onReviewUpdated],
  );

  async function handleConvertOrMoveNode(
    nodeId: string,
    patch: { kind?: 'trunk' | 'leaf'; branchStyle?: BranchStyle; parentId?: string },
  ) {
    if (!activeChapter) return;
    try {
      const res = await api.updateNode(book.id, activeChapter.id, nodeId, patch);
      mergeBookPreservingStreams(res.book);
      const updatedChapter = res.book.chapters.find((c) => c.id === activeChapter.id);
      if (patch.kind === 'trunk' && updatedChapter) {
        setActiveLeafId(undefined);
        const branchPatch = computeBranchesForTargetNode(updatedChapter, nodeId);
        setSelectedBranches((prev) => ({ ...prev, ...branchPatch }));
        setActiveTrunkId(nodeId);
        navigate({ nodeId, align: 'start' });
        onToast(t('已收入主线，作为平行分支保留。', 'Added to the main path as a parallel branch.'));
      } else if (patch.kind === 'leaf') {
        setActiveLeafId(nodeId);
        onToast(t('已转为旁支概念叶。', 'Converted to a side question.'));
      } else if (patch.parentId) {
        setMoveNodeId(null);
        onToast(t('已移动到新的挂载位置。', 'Moved to the new location.'));
      } else if (patch.branchStyle) {
        onToast(patch.branchStyle === 'divergent' ? t('已切换为开放联想视角。', 'Now exploring beyond this chapter.') : t('已切回紧扣本节视角。', 'Back to this section.'));
      }
    } catch (error) {
      onToast(error instanceof Error ? error.message : t('操作失败。', 'Action failed.'));
    }
  }

  async function handleDeleteNode(nodeId: string) {
    if (!activeChapter) return;
    const node = activeChapter.nodes[nodeId];
    if (!node) return;
    const role = getNodeRole(node);
    const parentId = node.parentId ?? undefined;
    try {
      const snapshot = confirmDeletion(activeChapter, nodeId);
      if (!snapshot) return;
      const res = await api.deleteNode(book.id, activeChapter.id, nodeId, {
        confirmed: true, version: await deletionVersion(snapshot),
      });
      for (const id of res.deletedIds) stopNodeStream(id);
      patchDeletedNodesInBook(activeChapter.id, res.deletedIds);
      onReviewUpdated?.();
      if (activeLeafId && res.deletedIds.includes(activeLeafId)) {
        const parentNode = parentId ? activeChapter.nodes[parentId] : undefined;
        setActiveLeafId(parentNode && getNodeRole(parentNode) === 'leaf' ? parentNode.id : undefined);
      }
      if (role === 'trunk' && activeTrunkId && res.deletedIds.includes(activeTrunkId)) {
        setActiveTrunkId(parentId ?? activeChapter.rootNodeId);
        if (parentId) navigate({ nodeId: parentId, align: 'resume' });
      }
      onToast(t(
        `已删除（共移除 ${res.deletedIds.length} 个节点）。`,
        res.deletedIds.length === 1 ? 'Deleted 1 node.' : `Deleted ${res.deletedIds.length} nodes.`,
      ));
    } catch (error) {
      onToast(error instanceof Error ? error.message : t('删除失败。', 'Couldn’t delete this item.'));
    }
  }

  // Stable action refs so typing in the bottom composer never triggers MindMapPane re-renders
  const treeHandlersRef = useRef({
    activeChapter,
    handleRenameNode,
    handleDeleteNode,
    handleRetryNode,
    handleConvertOrMoveNode,
  });
  treeHandlersRef.current = {
    activeChapter,
    handleRenameNode,
    handleDeleteNode,
    handleRetryNode,
    handleConvertOrMoveNode,
  };

  const stableTreeRename = useCallback((id: string, title: string) => {
    void treeHandlersRef.current.handleRenameNode(id, title);
  }, []);
  const stableTreeDelete = useCallback((id: string) => {
    void treeHandlersRef.current.handleDeleteNode(id);
  }, []);
  const stableTreePromoteLeaf = useCallback((id: string) => {
    void treeHandlersRef.current.handleConvertOrMoveNode(id, { kind: 'trunk' });
  }, []);
  const stableTreeDemoteTrunk = useCallback((id: string) => {
    void treeHandlersRef.current.handleConvertOrMoveNode(id, { kind: 'leaf', branchStyle: 'child' });
  }, []);
  const stableTreeMoveNode = useCallback((id: string) => {
    setMoveNodeId(id);
  }, []);
  const stableTreeToggleLeafStyle = useCallback((id: string, nextStyle: BranchStyle) => {
    void treeHandlersRef.current.handleConvertOrMoveNode(id, { branchStyle: nextStyle });
  }, []);
  const stableTreeRegenerate = useCallback((id: string) => {
    const ch = treeHandlersRef.current.activeChapter;
    if (!ch) return;
    const target = ch.nodes[id];
    if (target && getNodeRole(target) === 'trunk') jumpToTrunk(id);
    void treeHandlersRef.current.handleRetryNode(id, 'regenerate');
  }, [jumpToTrunk]);

  function handleHighlightClick(nodes: KnowledgeNode[], rect: DOMRect) {
    if (nodes.length === 1) {
      openLeaf(nodes[0]!.id);
      return;
    }
    if (nodes.length > 1) {
      setBranchPicker({ nodes, rect });
    }
  }

  function answerContext(chapter: Chapter, node: KnowledgeNode, turn?: DiscussionTurn): QuizPersistenceContext {
    const answer = turn ?? node;
    const version = answer.version ?? 1;
    const progress = checks[node.id];
    return {
      bookId: book.id, chapterId: chapter.id, nodeId: node.id, version, turnId: turn?.id,
      nodeTitle: (turn?.question || node.anchor?.quote || node.title).slice(0, 80),
      examReview: book.learningMode === 'review',
      ready: answer.status === 'ready',
      checking: progress?.turnId === turn?.id ? progress?.kind : undefined,
      quality: answer.quality,
      busy: streamingNodeIds.has(node.id) || !!node.generationToken,
      allowCheck: !answer.quality?.review?.length,
      requireModel: action => requireModel(t(`${action}需要先连接模型。`, 'Connect a model to check or regenerate content.')),
      savedAnswers: quizAnswersByNodeId[quizKey(chapter.id, node.id)],
      onSaved: (hash, idx, ok, correct) => handleQuizSaved(chapter.id, node.id, hash, idx, ok, correct),
      onEdit: async edit => {
        const updated = await api.changeQuiz(book.id, chapter.id, node.id, { ...edit, turnId: turn?.id, from: version });
        if (!mounted.current) return;
        const live = bookRef.current.chapters.find(c => c.id === chapter.id)?.nodes[node.id];
        if (!live || streams.live.has(node.id)) return;
        const current = turn ? live.turns?.find(t => t.id === turn.id) : live;
        if (!current || current.content !== answer.content || (current.version ?? 1) !== version) {
          await refreshBookFromDisk(); return;
        }
        patchNodeInBook(chapter.id, updated.node, 'answer');
        onToast(edit.action === 'confirm'
          ? t('已记录你的答案，原题保留在上一版。', 'Answer saved. The original question is in the previous version.')
          : t('已重出这一题，原题保留在上一版。', 'Question regenerated. The original is in the previous version.'));
      },
    };
  }

  function openAnswerQuestion(node: KnowledgeNode, anchor: AnchorQuote, rect: DOMRect, turn?: DiscussionTurn) {
    setAskPopover({
      parentNodeId: node.id,
      anchor: { ...anchor, sourceTurnId: turn?.id ?? '', sourceVersion: (turn ?? node).version ?? 1 },
      rect,
    });
  }

  function renderDiscussion(node: KnowledgeNode) {
    if (!activeChapter) return null;
    return (
      <Discussion
        node={node}
        busy={streamingNodeIds.has(node.id) || !!node.generationToken}
        onPick={handlePickVersion}
        onRetry={(turn, resume) => handleDiscuss(node.id, { turnId: turn.id, resume })}
        onRemove={turn => removeTurn(node.id, turn)}
        render={turn => (
          <MarkdownArticle
            markdown={turn.content}
            childNodes={getDirectLeaves(activeChapter, node.id)}
            citations={turn.citations}
            quizContext={answerContext(activeChapter, node, turn)}
            isStreaming={turn.status === 'streaming'}
            onTermClick={(anchor, rect) => openAnswerQuestion(node, anchor, rect, turn)}
            onTextSelect={(anchor, rect) => openAnswerQuestion(node, anchor, rect, turn)}
            onHighlightClick={handleHighlightClick}
            onCitationClick={handleCitationClick}
          />
        )}
      />
    );
  }

  function handleSideComposerSubmit(e: React.FormEvent) {
    e.preventDefault();
    const q = side.text.trim();
    if (!q || !targetParentId) return;
    void side.submit(accept => handleAskNode({
      concepts: canPick ? concepts : undefined,
      parentNodeId: targetParentId,
      question: q,
      role: 'leaf',
      branchStyle: composerLeafStyle,
    }, () => {
      setConcepts(current => current === concepts ? undefined : current);
      return accept();
    }));
  }

  function handleInlineForkSubmit(e: React.FormEvent, parentNodeId: string) {
    e.preventDefault();
    const q = fork.text.trim();
    if (!q) return;
    void fork.submit(accept => handleAskNode({ parentNodeId, question: q, role: 'trunk' }, () => {
      if (!accept()) return false;
      setForkDraftParentId(null);
      return true;
    }));
  }

  function handleReaderScroll() {
    if (askPopover && !settingsOpen) setAskPopover(null);
    if (branchPicker) setBranchPicker(null);
    remember();
  }

  const generatedCount = useMemo(() => book.chapters.filter(ch =>
    (deep || (book.learningMode === 'review' && groupedExercises(ch))) && ch.outline?.parts.length
      ? getChapterSyllabusProgress(ch).isComplete : ch.status === 'ready',
  ).length, [book.chapters, book.learningMode, deep]);
  const activeChapterLeaves = activeChapter
    ? Object.values(activeChapter.nodes).filter((n) => getNodeRole(n) === 'leaf')
    : [];
  const activeChapterLeafCount = activeChapterLeaves.length;
  const activeChapterMasteredCount = activeChapterLeaves.filter((n) => n.mastery === 'mastered').length;
  const sourceCount = book.sources?.length ?? 0;
  const roadmap = activeChapter && syllabusProgress.hasOutline && (deep || syllabusProgress.totalParts > 1) && (
    <ChapterRoadmap
      key={JSON.stringify([activeChapter.id, readingNodes[0]?.id])}
      deep={deep}
      chapter={activeChapter}
      progress={syllabusProgress}
      currentId={activeTrunkId}
      pendingPartId={pendingChapters.get(activeChapter.id)}
      busyNode={busyNode}
      generating={!parallel && isAnyTrunkStreaming}
      batch={parallel ? {
        scheduled,
        start: parts => queueSections(activeChapter,parts),
        cancelQueued: () => exerciseQueue.cancelQueued(activeChapter.id),
        cancel: part => {
          if (part.nodeId) deltaBufferRef.current.delete(part.nodeId);
          exerciseQueue.cancel(activeChapter.id,part.id);
        },
        control: id => streamControl(id,'part'),
      } : undefined}
      onJump={id => {
        if (deep) setSelectedBranches({});
        jumpToTrunk(id);
      }}
      onGenerate={part => void handleGenerateChapterPart(activeChapter, part)}
    />
  );
  const supplementButton = activeChapter && (
    <ChapterSupplement key={activeChapter.id} book={book} chapter={activeChapter} notify={onToast}
      onApplied={({ sources, sourceRefs, updatedAt }) => {
        const current = bookRef.current;
        if (current.id !== book.id) return;
        const byId = new Map(current.sources?.map(source => [source.id, source]));
        for (const source of sources) byId.set(source.id, source);
        const next = {
          ...current, sources: [...byId.values()], updatedAt,
          chapters: current.chapters.map(ch => ch.id === activeChapter.id ? { ...ch, sourceRefs, updatedAt } : ch),
        };
        bookRef.current = next;
        onBookChange(next);
      }} />
  );

  return (
    <div
      className="workspace"
      inert={settingsOpen}
      ref={workspaceRef}
      onClickCapture={remember}
      data-view={layoutMode}
      style={{ '--map-w': `${mapWidthPx}px` } as React.CSSProperties}
    >
      {/* Left Sidebar: Serene De-Noised Book TOC */}
      <aside className={`sidebar${sidebarOpen ? '' : ' is-collapsed'}`} aria-label={t('书本目录', 'Table of contents')}>
        <div className="sidebar__book">
          <div className="sidebar__book-top">
            <h2 className="sidebar__book-title" title={book.title}>{book.title}</h2>
            <div style={{ display: 'inline-flex', gap: 2 }}>
              {book.learningMode !== 'review' && <button
                type="button"
                className="icon-btn"
                style={{ width: 26, height: 26 }}
                title={t('摸底并调整目录路线', 'Check your level and adjust the outline')}
                aria-label={t('摸底并调整目录路线', 'Check your level and adjust the outline')}
                onClick={() => setDiagnosticOpen(true)}
              >
                <Compass size={13} />
              </button>}
              <button
                type="button"
                className="icon-btn"
                style={{ width: 26, height: 26 }}
                title={t('手动编辑书本目录', 'Edit the book outline manually')}
                aria-label={t('编辑书本目录', 'Edit book outline')}
                onClick={() => setOutlineOpen(true)}
              >
                <Edit3 size={13} />
              </button>
            </div>
          </div>
          <div className="sidebar__meta">
            {t(
              `已生成 ${generatedCount} / ${book.chapters.length} 章`,
              `${generatedCount} / ${book.chapters.length} ${book.chapters.length === 1 ? 'chapter' : 'chapters'} generated`,
            )}
            {activeChapterMasteredCount > 0
              ? t(` · 本章已吃透 ${activeChapterMasteredCount} 处`, ` · ${activeChapterMasteredCount} mastered`)
              : activeChapterLeafCount > 0
                ? t(` · 本章 ${activeChapterLeafCount} 条旁支`, activeChapterLeafCount === 1 ? ' · 1 side question' : ` · ${activeChapterLeafCount} side questions`)
                : ''}
          </div>
          {book.referenceAnchors && book.referenceAnchors.length > 0 && (
            <div className="sidebar__anchors">
              <button
                type="button"
                className="sidebar__anchors-btn"
                aria-expanded={anchorsOpen}
                onClick={() => setAnchorsOpen((v) => !v)}
                title={t('查看目录编排参照的教材与课程', 'View the textbooks and courses used to plan the outline')}
              >
                <BookMarked size={12} />
                <span className="sidebar__anchors-label" title={book.referenceAnchors[0]!.name}>
                  {book.referenceAnchors.length > 1
                    ? t(
                        `参照 · ${book.referenceAnchors[0]!.name} 等 ${book.referenceAnchors.length} 项`,
                        `References · ${book.referenceAnchors[0]!.name} +${book.referenceAnchors.length - 1}`,
                      )
                    : t(`参照 · ${book.referenceAnchors[0]!.name}`, `Reference · ${book.referenceAnchors[0]!.name}`)}
                </span>
                {anchorsOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              </button>
              {anchorsOpen && (
                <div className="sidebar__anchors-card">
                  <ul>
                    {book.referenceAnchors.map((anchor, idx) => (
                      <li key={`${anchor.name}-${idx}`}>
                        <div className="sidebar__anchor-name">{anchor.name}</div>
                        <div className="sidebar__anchor-role">{anchor.role}</div>
                      </li>
                    ))}
                  </ul>
                  <p className="sidebar__anchors-footnote">
                    {t(
                      '仅用于对齐章节结构和术语；只有正文里可点击的引文标签才对应右侧已上传原件。',
                      'These references guide the chapter structure and terminology. Only clickable citations in the text link to uploaded originals in Sources.',
                    )}
                  </p>
                </div>
              )}
            </div>
          )}
          <div className="sidebar__mode-row">
            <div className="mode-pill-group mode-pill-group--compact" role="group" aria-label={t('本书学习档位', 'Study mode for this book')}>
              <button
                type="button"
                className={(book.learningMode ?? 'deep') === 'deep' ? 'is-active' : ''}
                onClick={() => void handleSwitchLearningMode('deep')}
                title={t('深学：按章分步讲透，配随堂小测与长期复习', 'Study each chapter step by step with quizzes and spaced review')}
              >
                {t('深学', 'Deep study')}
              </button>
              <button
                type="button"
                className={book.learningMode === 'review' ? 'is-active' : ''}
                onClick={() => void handleSwitchLearningMode('review')}
                title={t('复习档直接讲原题、要点和答卷写法，无需作答，不加入长期复习', 'Read problems, key information and exam answers without quizzes or spaced review.')}
              >
                {t('复习', 'Exam review')}
              </button>
              <button
                type="button"
                className={book.learningMode === 'fast' ? 'is-active' : ''}
                onClick={() => void handleSwitchLearningMode('fast')}
                title={t('速查：直给核心结论、对比表与代码示例', 'Get key points, comparisons and code examples')}
              >
                {t('速查', 'Quick lookup')}
              </button>
            </div>
          </div>
          <BookLanguages book={book} onSaved={({ explanationLanguage, examAnswerLanguage, updatedAt }) => {
            if (!mounted.current || bookRef.current.id !== book.id) return;
            const next = { ...bookRef.current, explanationLanguage, examAnswerLanguage, updatedAt };
            bookRef.current = next;
            onBookChange(next);
          }} />
          <SidebarFocusDirective
            book={book}
            onBookUpdated={mergeBookPreservingStreams}
            onToast={onToast}
          />
        </div>

        {book.learningMode === 'review' && book.chapters.some(ch => !ch.archived && ch.outline?.review) ? (
          <ReviewMap book={book} current={activeChapter?.id} onOpen={selectChapter} />
        ) : (
          <SidebarUncoveredNotice book={book} onBookUpdated={mergeBookPreservingStreams} onToast={onToast} />
        )}

        <ul className="toc-list">
          {book.chapters.map(chapter => (
            <ChapterItem key={chapter.id} chapter={chapter} isActive={chapter.id === activeChapter?.id}
              isGenerating={generatingMainline(chapter) || chapter.status === 'generating' || Boolean(chapter.rootNodeId && streamingNodeIds.has(chapter.rootNodeId))}
              mode={book.learningMode} selectChapter={selectChapter} />
          ))}
          <QuickAddChapterItem
            bookId={book.id}
            onChapterAdded={(updated, newChapter) => {
              mergeBookPreservingStreams(updated);
              selectChapter(newChapter);
            }}
            onToast={onToast}
          />
        </ul>

        <div className="sidebar__footer">
          <button type="button" className="secondary-btn" onClick={onBackToShelf} title={t('返回我的书架', 'Back to bookshelf')}>
            <BookOpen size={13} /> {t('书架', 'Bookshelf')}
          </button>
          <button
            type="button"
            className={`secondary-btn${sourceCount > 0 ? ' is-accent-subtle' : ''}`}
            onClick={() => setSourcesOpen(true)}
            title={t('管理本书参考资料（PDF / 本地代码 / 网页）', 'Manage this book’s PDFs, local code and web pages')}
          >
            <FileText size={13} /> {sourceCount > 0 ? t(`资料 ${sourceCount}`, `Sources (${sourceCount})`) : t('资料', 'Sources')}
          </button>
          <a
            className="secondary-btn"
            style={{ textDecoration: 'none' }}
            href={api.exportBookUrl(book.id)}
            download={`${book.title}.md`}
            title={t('导出整本书为 Markdown', 'Export the book as Markdown')}
          >
            <Download size={13} /> MD
          </a>
          <a
            className="icon-btn"
            style={{ width: 30, height: 30, textDecoration: 'none' }}
            href={api.exportBookJsonUrl(book.id)}
            download={`${book.title}.json`}
            title={t('导出书本正文、资料文字和学习记录；PDF 和 PPTX 原件请随 data 文件夹一起备份。', 'Export the book, source text and study history. Back up the data folder to keep the original PDFs and PPTX files.')}
            aria-label={t('导出 JSON 备份（不含 PDF 和 PPTX 原件）', 'Export JSON backup without original PDFs or PPTX files')}
          >
            <FileJson size={13} />
          </a>
        </div>
      </aside>

      {/* Middle Pane: Chapter Trunk Stream ⇄ Selected Child/Divergent Leaf Content */}
      <main className={`reader-pane${activeLeafNode ? ' has-active-leaf' : ''}`}>
        {activeChapter && activeLeafNode && (
          <LeafReaderPanel
            key={quizKey(activeChapter.id, activeLeafNode.id)}
            bodyScrollRef={leafScrollRef}
            chapter={activeChapter}
            leafNode={activeLeafNode}
            isStreaming={busyNode(activeLeafNode)}
            quizContext={answerContext(activeChapter, activeLeafNode)}
            onClose={() => setActiveLeafId(undefined)}
            onSelectLeaf={openLeaf}
            onJumpToTrunk={(tid, q) => jumpToTrunk(tid, q)}
            discussion={renderDiscussion(activeLeafNode)}
            question={leaf.text}
            questionPending={leaf.pending}
            onQuestionChange={leaf.edit}
            onSubmitQuestion={(question, branchStyle) => void leaf.submit(accept =>
              branchStyle
                ? handleAskNode({ parentNodeId: activeLeafNode.id, question, role: 'leaf', branchStyle }, accept)
                : handleDiscuss(activeLeafNode.id, { question }, accept)
            )}
            onPick={handlePickVersion}
            streamControl={streamControl(activeLeafNode.id, 'leaf')}
            onRetryLeaf={(id, action) => void handleRetryNode(id, action)}
            onRenameLeaf={(id, title) => void handleRenameNode(id, title)}
            onDeleteLeaf={(id) => void handleDeleteNode(id)}
            onPromoteLeaf={(id) => void handleConvertOrMoveNode(id, { kind: 'trunk' })}
            onMoveLeaf={(id) => setMoveNodeId(id)}
            onToggleLeafStyle={(id, nextStyle) => void handleConvertOrMoveNode(id, { branchStyle: nextStyle })}
            onToggleMastery={handleToggleMastery}
            onRunFeynman={handleRunFeynman}
            onTermClick={(_, anchor, rect) => openAnswerQuestion(activeLeafNode, anchor, rect)}
            onHighlightClick={handleHighlightClick}
            onTextSelect={(_, anchor, rect) => openAnswerQuestion(activeLeafNode, anchor, rect)}
            onCitationClick={handleCitationClick}
          />
        )}

        <div className="reader-scroll" ref={readerScrollRef} onScroll={handleReaderScroll}>
          {!activeChapter ? (
            <div className="chapter-empty-minimal">
              <h1>{t('暂无章节', 'No chapters yet')}</h1>
            </div>
          ) : trunkChain.length === 0 ? (
            <div className="chapter-empty-minimal">
              <h1>{activeChapter.title}</h1>
              {book.learningMode === 'review' && activeChapter.outline?.review && activeChapter.summary !== activeChapter.title && (
                <p className="review-intro">{activeChapter.summary}</p>
              )}
              <button
                type="button"
                className="primary-btn"
                style={{ padding: '10px 22px', marginTop: 22 }}
                disabled={isAnyTrunkStreaming}
                onClick={() => void handleGenerateChapter(activeChapter)}
              >
                <Sparkles size={15} /> {isAnyTrunkStreaming ? t('正在生成…', 'Generating…') : t('开始本章', 'Start chapter')}
              </button>
              {supplementButton}
            </div>
          ) : (
            <div className="trunk-stream">
              {/* Keep the expanding outline outside the sections measured by useTrunkPosition. */}
              {(deep || (parallel && readingGroup.previous)) && roadmap}
              {readingGroup.previous && (
                <button type="button" className="link-btn reading-group-prev"
                  onClick={() => jumpToTrunk(readingGroup.previous!.node.id)}>
                  <ArrowLeft size={14} /> {t('上一组', 'Previous group')}
                </button>
              )}
              {readingGroup.items.map((item) => {
                const trunkNode = item.node;
                const isRoot = item.stepIndex === 1;
                const isReviewLesson = isRoot && book.learningMode === 'review' && !!activeChapter.outline?.review;
                const reviewGap = isReviewLesson ? gapNotice(trunkNode.content) : undefined;
                const pendingReview = isReviewLesson && (hasReviewHeading(trunkNode.content, 'pending') || reviewGap && trunkNode.status==='error');
                const isLastVisible = trunkNode.id === tailTrunkNode?.id;
                const nextPart = item.isSyllabusPart && isLastVisible
                  ? (trunkNode.status === 'error' ? item.pendingSyllabusNextPart : undefined)
                    ?? syllabusProgress.nextUngeneratedPart ?? syllabusProgress.interruptedPart
                  : item.pendingSyllabusNextPart;
                const isStreaming = busyNode(trunkNode);
                const directLeaves = directLeavesByTrunkId.get(trunkNode.id) ?? EMPTY_NODES;
                const totalClusterLeaves = countClusterLeaves(activeChapter, trunkNode.id);
                const isJumped = jump?.nodeId === trunkNode.id;
                const masteryTitle = trunkNode.mastery === 'mastered'
                  ? t('本节已掌握（点击切回待消化）', 'Section mastered. Mark as still learning.')
                  : t('标记本节已掌握', 'Mark this section as mastered');

                const userForkChildren = item.forkChildren.filter((c) => !c.outlinePartId);
                const routeCount = item.forkChildren.length + (item.pendingSyllabusNextPart ? 1 : 0);
                const syllabusNextGeneratedChild = item.forkChildren.find((c) => Boolean(c.outlinePartId));
                const isSeamBranchesOpen = Boolean(expandedSeamBranches[trunkNode.id]);
                const isSyllabusEnd = item.syllabusPartIndex !== undefined && item.syllabusPartIndex === item.syllabusTotalParts;
                const hasLegacyForkGate =
                  item.forkChildren.length >= 2 &&
                  !syllabusNextGeneratedChild &&
                  !item.pendingSyllabusNextPart &&
                  !isSyllabusEnd;
                const isCurrentlyInUserForkFromHere = Boolean(
                  item.chosenForkChildId && userForkChildren.some((c) => c.id === item.chosenForkChildId),
                );

                return (
                  <section
                    key={trunkNode.id}
                    data-trunk-id={trunkNode.id}
                    ref={(el) => {
                      if (el) trunkSectionRefs.current.set(trunkNode.id, el);
                      else trunkSectionRefs.current.delete(trunkNode.id);
                    }}
                    className={`trunk-section${isRoot ? ' is-root' : ' is-continuation'}${item.isForkStart ? ' is-fork-segment' : ''}${isJumped ? ' is-jumped' : ''}`}
                  >
                    {isRoot ? (
                      <header className="chapter-hero-head">
                        <h1>{activeChapter.title}</h1>
                        <div className="chapter-hero-actions">
                          <VersionPicker nodeId={trunkNode.id} answer={trunkNode} onPick={handlePickVersion} disabled={isStreaming} />
                          {isStreaming ? (
                            streamControl(trunkNode.id, 'root')
                          ) : (
                            <>
                              {supplementButton}
                              <button
                                type="button"
                                className={`trunk-mastery-btn${trunkNode.mastery === 'mastered' ? ' is-mastered' : ''}`}
                                title={masteryTitle}
                                onClick={() =>
                                  void handleToggleMastery(
                                    trunkNode.id,
                                    trunkNode.mastery === 'mastered' ? 'digesting' : 'mastered',
                                  )
                                }
                              >
                                {trunkNode.mastery === 'mastered' ? <Check size={11} /> : <Circle size={10} />}
                                <span>{trunkNode.mastery === 'mastered' ? t('已吃透', 'Mastered') : t('标记已懂', 'Mark as mastered')}</span>
                              </button>
                              <button
                                type="button"
                                className="icon-btn"
                                style={{ width: 28, height: 28 }}
                                title={t('重新生成本节', 'Regenerate this section')}
                                onClick={() => void handleRetryNode(trunkNode.id, 'regenerate')}
                              >
                                <RotateCcw size={14} />
                              </button>
                            </>
                          )}
                        </div>
                        <hr className="chapter-hero-rule" />

                        {!deep && roadmap}

                        {item.isSyllabusPart && syllabusProgress.totalParts > 1 && (
                          <div className="syllabus-part-kicker">
                            <span className="syllabus-part-kicker__badge">
                              {t(`第 1 / ${syllabusProgress.totalParts} 节`, `Section 1 of ${syllabusProgress.totalParts}`)}
                            </span>
                            <span className="syllabus-part-kicker__title">{trunkNode.title}</span>
                          </div>
                        )}
                      </header>
                    ) : (
                      <header className="trunk-turn-head">
                        <div className="trunk-turn-head__left">
                          <span className={`trunk-turn-idx${item.isForkStart ? ' is-fork' : ''}`}>
                            {item.isSyllabusPart && item.syllabusPartIndex && item.syllabusTotalParts
                              ? t(`第 ${item.syllabusPartIndex} / ${item.syllabusTotalParts} 节`, `Section ${item.syllabusPartIndex} of ${item.syllabusTotalParts}`)
                              : item.isForkStart
                                ? t(`你的分支 ${item.branchTag}`, `Your branch ${item.branchTag}`)
                                : `▸ ${item.code}`}
                          </span>
                          <span className="trunk-turn-q">{trunkNode.question || trunkNode.title}</span>
                        </div>
                        <div className="trunk-turn-head__actions">
                          <VersionPicker nodeId={trunkNode.id} answer={trunkNode} onPick={handlePickVersion} disabled={isStreaming} />
                          {isStreaming ? (
                            streamControl(trunkNode.id, 'part')
                          ) : (
                            <>
                              <button
                                type="button"
                                className={`trunk-mastery-btn${trunkNode.mastery === 'mastered' ? ' is-mastered' : ''}`}
                                title={masteryTitle}
                                onClick={() =>
                                  void handleToggleMastery(
                                    trunkNode.id,
                                    trunkNode.mastery === 'mastered' ? 'digesting' : 'mastered',
                                  )
                                }
                              >
                                {trunkNode.mastery === 'mastered' ? <Check size={11} /> : <Circle size={10} />}
                                <span>{trunkNode.mastery === 'mastered' ? t('已吃透', 'Mastered') : t('已懂', 'Got it')}</span>
                              </button>
                              <button
                                type="button"
                                className="icon-btn"
                                style={{ width: 26, height: 26 }}
                                title={t('重新生成此节', 'Regenerate this section')}
                                onClick={() => void handleRetryNode(trunkNode.id, 'regenerate')}
                              >
                                <RotateCcw size={13} />
                              </button>
                              <button
                                type="button"
                                className="icon-btn"
                                style={{ width: 26, height: 26 }}
                                title={t('删除此节及其全部后续小节和分支', 'Delete this section and all sections and branches under it')}
                                onClick={() => void handleDeleteNode(trunkNode.id)}
                              >
                                <Trash2 size={13} />
                              </button>
                            </>
                          )}
                        </div>
                      </header>
                    )}

                    {trunkNode.content ? (
                      <MarkdownArticle
                        markdown={trunkNode.content}
                        childNodes={directLeaves}
                        citations={trunkNode.citations}
                        quizContext={answerContext(activeChapter, trunkNode)}
                        isStreaming={isStreaming}
                        flashQuote={isJumped ? jump.quote : undefined}
                        onTermClick={(anchor, rect) => openAnswerQuestion(trunkNode, anchor, rect)}
                        onHighlightClick={handleHighlightClick}
                        onTextSelect={(anchor, rect) => openAnswerQuestion(trunkNode, anchor, rect)}
                        onCitationClick={handleCitationClick}
                      />
                    ) : isStreaming ? (
                      <div className="skeleton-lines" aria-label={t('正在生成讲解', 'Generating explanation')}>
                        <span style={{ width: '94%' }} />
                        <span style={{ width: '82%' }} />
                        <span style={{ width: '66%' }} />
                      </div>
                    ) : null}

                    {/* Inline quiet error + retry right where the prose sits */}
                    {trunkNode.status === 'error' && !isStreaming && (
                      <div className="inline-retry-line">
                        <span>
                          {trunkNode.content && !pendingReview
                            ? t('本节生成中断，已保留正文。', 'Generation stopped. The partial section was saved.')
                            : trunkNode.errorMessage || t('本节生成未完成。', 'This section is incomplete.')}
                        </span>
                        <div style={{ display: 'inline-flex', gap: 12 }}>
                          {!!trunkNode.content.trim() && !pendingReview && (
                            <button type="button" className="link-btn" onClick={() => void handleRetryNode(trunkNode.id, 'resume')}>
                              {t('从断点继续', 'Resume')}
                            </button>
                          )}
                          <button type="button" className="link-btn" onClick={() => void handleRetryNode(trunkNode.id)}>
                            <RotateCcw size={12} /> {t('重试', 'Retry')}
                          </button>
                          <button type="button" className="link-btn" onClick={onOpenSettings}>
                            {t('检查连接', 'Check connection')}
                          </button>
                        </div>
                      </div>
                    )}

                    {!!trunkNode.turns?.length && renderDiscussion(trunkNode)}

                    {/* Pure Reading-Only mode leaf picker (when right tree is hidden) */}
                    {layoutMode === 'read' && totalClusterLeaves > 0 && (
                      <button
                        type="button"
                        className="read-only-leaf-link"
                        onClick={(e) => {
                          const cluster = flattenClusterLeaves(activeChapter, trunkNode.id).map((entry) => entry.node);
                          if (cluster.length === 1) {
                            openLeaf(cluster[0]!.id);
                          } else if (cluster.length > 1) {
                            setBranchPicker({ nodes: cluster, rect: e.currentTarget.getBoundingClientRect() });
                          }
                        }}
                      >
                        <span>{t(`本节 ${totalClusterLeaves} 条旁支笔记`, totalClusterLeaves === 1 ? '1 side question in this section' : `${totalClusterLeaves} side questions in this section`)}</span>
                        <ChevronRight size={13} />
                      </button>
                    )}

                    {/* Always-Visible, Fixed-Height Seam Bar between already-continued sections (Zero hover shift!) */}
                    {!isLastVisible && !isStreaming && (
                      <div className="trunk-seam-bar" role="group" aria-label={t(`节点 ${item.code} 接缝操作`, `Actions after section ${item.code}`)}>
                        <span className="trunk-seam-bar__line" />
                        <div className="trunk-seam-bar__controls">
                          {isCurrentlyInUserForkFromHere && (
                            <button
                              type="button"
                              className="seam-pill-btn is-return"
                              onClick={() =>
                                switchToOriginalSyllabus(trunkNode.id, syllabusNextGeneratedChild?.id)
                              }
                            >
                              <CornerUpLeft size={11} />
                              <span>
                                {syllabusNextGeneratedChild
                                  ? t('切回原主线', 'Back to main path')
                                  : item.pendingSyllabusNextPart
                                    ? t(`切回原主线 · 待讲第 ${item.pendingSyllabusNextPart.index} 节`, `Main path · Section ${item.pendingSyllabusNextPart.index} pending`)
                                    : t('回到原主线完结区', 'End of main path')}
                              </span>
                            </button>
                          )}

                          {userForkChildren.length > 0 && !hasLegacyForkGate && (
                            <button
                              type="button"
                              className={`seam-pill-btn${isSeamBranchesOpen ? ' is-active' : ''}`}
                              onClick={() =>
                                setExpandedSeamBranches((prev) => ({
                                  ...prev,
                                  [trunkNode.id]: !prev[trunkNode.id],
                                }))
                              }
                            >
                              <GitBranch size={11} />
                              <span>
                                {isSeamBranchesOpen ? t('收起分支', 'Hide branches') : t(`分支 (${userForkChildren.length})`, `Branches (${userForkChildren.length})`)}
                              </span>
                            </button>
                          )}

                          <button
                            type="button"
                            className="seam-fork-btn"
                            title={t('从这里另开平行分支，原主线完整保留，随时可切回', 'Start a parallel branch here. You can return to the main path anytime.')}
                            onClick={() => startForkFromTrunk(trunkNode.id)}
                          >
                            <GitBranch size={12} />
                            <span>{t('从此分叉', 'Branch here')}</span>
                          </button>
                        </div>
                        <span className="trunk-seam-bar__line" />
                      </div>
                    )}

                    {/* Tail Action Bar at the end of the latest visible section */}
                    {isLastVisible && !isStreaming && (
                      <div className="trunk-tail-actions" role="region" aria-label={t('继续本节或创建分支', 'Continue this section or start a branch')}>
                        {/* Case 1: On AI Syllabus with remaining ungenerated next part */}
                        {nextPart ? (
                          <div className="trunk-tail-row">
                            <button
                              type="button"
                              className="primary-btn trunk-continue-btn"
                              title={nextPart.title}
                              disabled={parallel ? scheduled.has(nextPart.id) || Boolean(nextPart.nodeId && activeChapter.nodes[nextPart.nodeId] && busyNode(activeChapter.nodes[nextPart.nodeId]!)) : isAnyTrunkStreaming}
                              onClick={() =>
                                void handleGenerateChapterPart(activeChapter, nextPart)
                              }
                            >
                              <ArrowRight size={14} />
                              <span>
                                {nextPart.nodeId && activeChapter.nodes[nextPart.nodeId]
                                  ? t(`重试第 ${nextPart.index} 节 · ${nextPart.title}`, `Retry section ${nextPart.index} · ${nextPart.title}`)
                                  : nextPart.index < (item.syllabusPartIndex ?? 1)
                                    ? t(`补讲第 ${nextPart.index} 节 · ${nextPart.title}`, `Catch up on section ${nextPart.index} · ${nextPart.title}`)
                                    : t(`继续生成第 ${nextPart.index} 节 · ${nextPart.title}`, `Generate section ${nextPart.index} · ${nextPart.title}`)}
                              </span>
                              <span className="trunk-continue-btn__rem">
                                {t(`剩 ${syllabusProgress.remainingCount} 节`, `${syllabusProgress.remainingCount} left`)}
                              </span>
                            </button>

                            <button
                              type="button"
                              className="seam-fork-btn is-tail"
                              title={t('不想按原提纲走？从这里另开平行分支，原提纲继续保留', 'Start a parallel branch here and keep the original outline.')}
                              onClick={() => startForkFromTrunk(trunkNode.id)}
                            >
                              <GitBranch size={13} />
                              <span>{t('从这里另开分支', 'New branch')}</span>
                            </button>
                          </div>
                        ) : syllabusProgress.hasOutline && syllabusProgress.isComplete && item.isSyllabusPart ? (
                          /* Case 2: Original AI Syllabus Complete */
                          <div className="chapter-complete-card">
                            <div className="chapter-complete-card__head">
                              <span className="chapter-complete-card__badge">
                                {isReviewLesson
                                  ? reviewGap?.title ?? t('本章作答要点', 'Key points for your answer')
                                  : <><Check size={12} /> {t(
                                      `本章提纲已全部讲完（共 ${syllabusProgress.totalParts} 节）`,
                                      syllabusProgress.totalParts === 1 ? 'Chapter complete · 1 section' : `Chapter complete · ${syllabusProgress.totalParts} sections`,
                                    )}</>}
                              </span>
                              <span className="chapter-complete-card__hint">
                                {book.learningMode === 'review'
                                  ? reviewGap?.hint
                                  : t('标记“已吃透”会加入长期复习；也可以从这里另开分支继续深挖。', 'Mark this section as mastered to add it to spaced review, or start a new branch to dig deeper.')}
                              </span>
                            </div>
                            <div className="trunk-tail-row">
                              <button
                                type="button"
                                className={`secondary-btn${trunkNode.mastery === 'mastered' ? ' is-accent-subtle' : ''}`}
                                onClick={() =>
                                  void handleToggleMastery(
                                    trunkNode.id,
                                    trunkNode.mastery === 'mastered' ? 'digesting' : 'mastered',
                                  )
                                }
                              >
                                {trunkNode.mastery === 'mastered' ? <Check size={13} /> : <Circle size={12} />}
                                <span>{trunkNode.mastery === 'mastered' ? t('本节已吃透', 'Section mastered') : t('标记本节已吃透', 'Mark as mastered')}</span>
                              </button>
                              <button
                                type="button"
                                className="seam-fork-btn is-tail"
                                onClick={() => startForkFromTrunk(trunkNode.id)}
                              >
                                <GitBranch size={13} />
                                <span>{t('从这里另开分支', 'New branch')}</span>
                              </button>
                              {nextAvailableChapter && (
                                <button
                                  type="button"
                                  className="primary-btn"
                                  title={nextAvailableChapter.title}
                                  onClick={() => selectChapter(nextAvailableChapter)}
                                >
                                  <span>{t(
                                    `进入第 ${nextAvailableChapter.index} 章 · ${nextAvailableChapter.title}`,
                                    `Go to chapter ${nextAvailableChapter.index} · ${nextAvailableChapter.title}`,
                                  )}</span>
                                  <ArrowRight size={13} />
                                </button>
                              )}
                            </div>
                          </div>
                        ) : syllabusProgress.hasOutline && !item.isSyllabusPart ? (
                          /* Case 3: Inside a User Fork Branch (free exploration + 1-click return to original syllabus) */
                          <div className="trunk-tail-row">
                            <button
                              type="button"
                              className="primary-btn"
                              disabled={isAnyTrunkStreaming}
                              onClick={() => startContinueFromTrunk(trunkNode.id)}
                            >
                              <ArrowRight size={14} />
                              <span>{t('顺着这条思路继续', 'Continue this branch')}</span>
                            </button>
                            <button
                              type="button"
                              className="seam-fork-btn is-tail"
                              onClick={() => startForkFromTrunk(trunkNode.id)}
                            >
                              <GitBranch size={13} />
                              <span>{t('从此再开分支', 'New branch')}</span>
                            </button>
                            {branchReturnTarget && (
                              <button
                                type="button"
                                className="secondary-btn"
                                onClick={() => {
                                  if (branchReturnTarget.nextGeneratedNode) {
                                    switchToOriginalSyllabus(
                                      branchReturnTarget.forkOriginId,
                                      branchReturnTarget.nextGeneratedNode.id,
                                    );
                                  } else if (branchReturnTarget.nextPart) {
                                    switchToOriginalSyllabus(branchReturnTarget.forkOriginId);
                                  } else {
                                    switchToOriginalSyllabus(branchReturnTarget.forkOriginId);
                                  }
                                }}
                              >
                                <CornerUpLeft size={13} />
                                <span>
                                  {branchReturnTarget.nextGeneratedNode
                                    ? t(`回到原主线 · 第 ${branchReturnTarget.nextPart?.index ?? ''} 节`, `Main path · Section ${branchReturnTarget.nextPart?.index ?? ''}`)
                                    : branchReturnTarget.nextPart
                                      ? t(`回到原主线 · 继续第 ${branchReturnTarget.nextPart.index} 节`, `Main path · Resume at section ${branchReturnTarget.nextPart.index}`)
                                      : t('回到原主线', 'Back to main path')}
                                </span>
                              </button>
                            )}
                          </div>
                        ) : (
                          /* Case 4: Legacy Chapter without outline yet -> 1-click AI continue (auto-plans remaining syllabus, zero typing!) */
                          <div className="trunk-tail-row">
                            <button
                              type="button"
                              className="primary-btn trunk-continue-btn"
                              disabled={isAnyTrunkStreaming}
                              title={t('自动承接上文生成下一节，无需手动输入', 'Generate the next section from the text above without typing a prompt')}
                              onClick={() => void handleContinueLegacyMainline(activeChapter, trunkNode.id)}
                            >
                              <ArrowRight size={14} />
                              <span>{t('继续生成下一节', 'Generate next section')}</span>
                            </button>
                            <button
                              type="button"
                              className="seam-fork-btn is-tail"
                              title={t('按你自己的思路另开一条主线分支', 'Take the main path in a new direction')}
                              onClick={() => startForkFromTrunk(trunkNode.id)}
                            >
                              <GitBranch size={13} />
                              <span>{t('从这里另开分支', 'New branch')}</span>
                            </button>
                          </div>
                        )}

                        {/* Show existing user forks at this tail if user returned to original syllabus while a fork exists */}
                        {userForkChildren.length > 0 && (item.pendingSyllabusNextPart || isSyllabusEnd) && (
                          <div className="trunk-tail-forks">
                            <span className="trunk-tail-forks__label">{t('本节已建的你的分支：', 'Your branches')}</span>
                            {userForkChildren.map((branchNode, bIdx) => (
                              <button
                                key={branchNode.id}
                                type="button"
                                className="seam-pill-btn"
                                title={branchNode.title}
                                onClick={() => enterBranch(trunkNode.id, branchNode.id)}
                              >
                                <GitBranch size={11} />
                                <span>
                                  {t(
                                    `分支 ${String.fromCharCode(65 + bIdx)} · ${branchNode.title}`,
                                    `Branch ${String.fromCharCode(65 + bIdx)} · ${branchNode.title}`,
                                  )}
                                </span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Inline Fork / Continue Creator (triggered explicitly by click) */}
                    {forkDraftParentId === trunkNode.id && (
                      <form
                        className="fork-inline-composer"
                        onSubmit={(e) => handleInlineForkSubmit(e, trunkNode.id)}
                      >
                        <div className="fork-inline-composer__head">
                          <span>
                            {forkDraftMode === 'fork' ? (
                              <>
                                <GitBranch size={13} /> {t(
                                  `从 ${item.code} 另开分支（原主线会保留，可随时切回）`,
                                  `Branch from ${item.code}. You can return to the main path anytime.`,
                                )}
                              </>
                            ) : (
                              <>
                                <ArrowRight size={13} /> {t(`顺着 ${item.code} 继续往下推进`, `Continue from ${item.code}`)}
                              </>
                            )}
                          </span>
                          <button
                            type="button"
                            className="link-btn"
                            style={{ fontSize: 12 }}
                            onClick={() => {
                              fork.edit('');
                              setForkDraftParentId(null);
                            }}
                          >
                            {t('取消', 'Cancel')}
                          </button>
                        </div>
                        <div className="fork-inline-composer__row">
                          <input
                            type="text"
                            className="text-input"
                            value={fork.text}
                            onChange={(e) => fork.edit(e.target.value)}
                            placeholder={
                              forkDraftMode === 'fork'
                                ? t('输入你想换的新角度、应用场景或推理路线…', 'Try a new angle, application or line of reasoning…')
                                : t('输入接下来想继续深入的问题…', 'What would you like to explore next?')
                            }
                            autoFocus
                          />
                          <button type="submit" className="primary-btn" disabled={fork.pending || !fork.text.trim()}>
                            {forkDraftMode === 'fork' ? t('开启分支', 'Start branch') : t('继续讲', 'Continue')}
                          </button>
                        </div>
                      </form>
                    )}

                    {/* Branch Switcher Gate: shown when user explicitly opens seam branches OR on a legacy multi-branch gate */}
                    {(hasLegacyForkGate || (isSeamBranchesOpen && userForkChildren.length > 0)) && (
                      <div className="fork-gate" role="region" aria-label={t(`节点 ${item.code} 的分支切换`, `Switch branches at section ${item.code}`)}>
                        <div className="fork-gate__head">
                          <span className="fork-gate__title">
                            <GitBranch size={13} /> {t(`路线切换（${routeCount}）`, `Switch paths (${routeCount})`)}
                          </span>
                          <button
                            type="button"
                            className="link-btn"
                            style={{ fontSize: 12 }}
                            onClick={() => startForkFromTrunk(trunkNode.id)}
                          >
                            <Plus size={12} /> {t('新开一条', 'New branch')}
                          </button>
                        </div>
                        <div className="fork-gate__grid">
                          {item.pendingSyllabusNextPart && (
                            <button
                              type="button"
                              className={`fork-gate__card${!item.chosenForkChildId ? ' is-entered' : ''}`}
                              onClick={() => {
                                setExpandedSeamBranches((prev) => ({ ...prev, [trunkNode.id]: false }));
                                switchToOriginalSyllabus(trunkNode.id);
                              }}
                            >
                              <div className="fork-gate__card-top">
                                <span className="fork-gate__badge">{t('原主线 · 待生成', 'Main path · Pending')}</span>
                                <span className="fork-gate__action">
                                  {t('切回', 'Switch back')} <ArrowRight size={12} />
                                </span>
                              </div>
                              <div className="fork-gate__card-q">
                                {t(
                                  `第 ${item.pendingSyllabusNextPart.index} 节 · ${item.pendingSyllabusNextPart.title}`,
                                  `Section ${item.pendingSyllabusNextPart.index} · ${item.pendingSyllabusNextPart.title}`,
                                )}
                              </div>
                              <div className="fork-gate__card-preview">{item.pendingSyllabusNextPart.goal}</div>
                            </button>
                          )}
                          {item.forkChildren.map((branchNode, bIdx) => {
                            const isOriginal = Boolean(branchNode.outlinePartId);
                            const letter = String.fromCharCode(65 + bIdx);
                            const isEntered = item.chosenForkChildId === branchNode.id;
                            const branchLeaves = countClusterLeaves(activeChapter, branchNode.id);
                            return (
                              <button
                                key={branchNode.id}
                                type="button"
                                className={`fork-gate__card${isEntered ? ' is-entered' : ''}`}
                                aria-pressed={isEntered}
                                onClick={() => {
                                  setExpandedSeamBranches((prev) => ({ ...prev, [trunkNode.id]: false }));
                                  enterBranch(trunkNode.id, branchNode.id);
                                }}
                              >
                                <div className="fork-gate__card-top">
                                  <span className="fork-gate__badge">
                                    {isOriginal
                                      ? isEntered
                                        ? t('当前 · 原主线', 'Current · Main path')
                                        : t('原主线', 'Main path')
                                      : isEntered
                                        ? t(`已进入 · 分支 ${letter}`, `Current · Branch ${letter}`)
                                        : t(`你的分支 ${letter}`, `Your branch ${letter}`)}
                                  </span>
                                  <span className="fork-gate__action">
                                    {isEntered ? t('当前', 'Current') : t('切换', 'Switch')} <ArrowRight size={12} />
                                  </span>
                                </div>
                                <div className="fork-gate__card-q">
                                  {branchNode.question || branchNode.title}
                                </div>
                                <div className="fork-gate__card-preview">
                                  {previewSnippet(branchNode.content)}
                                </div>
                                {branchLeaves > 0 && (
                                  <div className="fork-gate__card-meta">
                                    {t(`含 ${branchLeaves} 条旁支`, branchLeaves === 1 ? '1 side question' : `${branchLeaves} side questions`)}
                                  </div>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </section>
                );
              })}
              {readingGroup.next && (
                <button type="button" className="secondary-btn reading-group-next"
                  title={readingGroup.next.node.title}
                  onClick={() => jumpToTrunk(readingGroup.next!.node.id)}>
                  <span>{t(`下一组 · ${readingGroup.next.node.title}`, `Next group · ${readingGroup.next.node.title}`)}</span> <ArrowRight size={15} />
                </button>
              )}
            </div>
          )}
        </div>

        {/* Default Side-Branch Composer (attaches to the currently-read section, never pollutes mainline) */}
        {tailTrunkNode && activeChapter && (
          <div className="reader-composer">
            <div className="composer-context-row">
              <span className="composer-context-row__target" title={composerTarget}>
                {t(`旁支追问（不打断主线）→ 挂在「${composerTarget}」`, `Side question → ${composerTarget}`)}
              </span>
              {canPick && <ConceptPicker bookId={book.id} value={concepts} onChange={setConcepts} />}
              <div className="composer-style-toggle" role="group" aria-label={t('旁支回答视角', 'Side question focus')}>
                <button
                  type="button"
                  className={composerLeafStyle === 'child' ? 'is-active' : ''}
                  onClick={() => setComposerLeafStyle('child')}
                  title={t('结合当前小节正文与资料解答，挂到右侧知识树', 'Use this section and its sources. Save the answer in the knowledge tree.')}
                >
                  {t('紧扣本节', 'This section')}
                </button>
                <button
                  type="button"
                  className={composerLeafStyle === 'divergent' ? 'is-active' : ''}
                  onClick={() => setComposerLeafStyle('divergent')}
                  title={t('跳出当前章节做跨领域联想与讨论，挂到右侧知识树', 'Explore other fields and save the answer in the knowledge tree.')}
                >
                  <Compass size={11} /> {t('开放联想', 'Explore beyond')}
                </button>
              </div>
            </div>
            <form className="composer-box" onSubmit={handleSideComposerSubmit}>
              <input
                type="text"
                value={side.text}
                onChange={(e) => side.edit(e.target.value)}
                placeholder={
                  composerLeafStyle === 'divergent'
                    ? t('想到了什么新问题？', 'What else are you curious about?')
                    : t('本节还有哪里没看懂？', 'What’s unclear in this section?')
                }
              />
              <button type="submit" className="primary-btn" disabled={side.pending || !side.text.trim()}>
                {composerLeafStyle === 'divergent' ? t('发散提问', 'Explore') : t('旁支提问', 'Ask')}
              </button>
            </form>
          </div>
        )}
      </main>

      {/* Resizable Split Handle */}
      <div
        className={`split-handle${draggingSplit ? ' is-dragging' : ''}`}
        role="separator"
        aria-orientation="vertical"
        aria-label={t('拖动调整阅读区与右侧栏宽度', 'Drag to resize the reader and sidebar')}
        onMouseDown={(e) => {
          e.preventDefault();
          setDraggingSplit(true);
        }}
      />

      {/* Right Column: Always-Expanded Comb Tree + On-Demand Source & Code Inspector Tab */}
      <section className="mindmap-pane" aria-label={t('右侧知识树与原文溯源栏', 'Knowledge tree and sources')}>
        <div className="right-rail-tabs" role="tablist" aria-label={t('右侧栏切换', 'Sidebar tabs')}>
          <button
            type="button"
            role="tab"
            aria-selected={rightTab === 'tree'}
            className={`right-rail-tab${rightTab === 'tree' ? ' is-active' : ''}`}
            onClick={() => setRightTab('tree')}
          >
            <Network size={13} />
            <span>{t('知识树', 'Knowledge tree')}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={rightTab === 'source'}
            className={`right-rail-tab${rightTab === 'source' ? ' is-active' : ''}`}
            onClick={() => setRightTab('source')}
          >
            <BookMarked size={13} />
            <span>{sourceCount > 0 ? t(`原文与源码 (${sourceCount})`, `Sources (${sourceCount})`) : t('原文与源码', 'Sources')}</span>
          </button>
          {rightTab === 'source' && layoutMode === 'mindmap' && (
            <button type="button" className="link-btn source-return" onClick={() => onLayoutModeChange('read')}>{t('返回正文', 'Back to text')}</button>
          )}
        </div>

        <div className="right-rail-panel" style={{ display: rightTab === 'tree' ? 'flex' : 'none' }}>
          {activeChapter ? (
            <MindMapPane
              chapter={activeChapter}
              activeTrunkId={activeLeafNode ? findOwningTrunkId(activeChapter, activeLeafNode.id) : activeTrunkId}
              activeLeafId={activeLeafId}
              visibleTrunkIds={visiblePath.visibleTrunkIds}
              streamingNodeIds={occupied}
              theme={theme}
              onSelectTrunk={jumpToTrunk}
              onSelectLeaf={openLeaf}
              onForkFromTrunk={startForkFromTrunk}
              onPromoteLeaf={stableTreePromoteLeaf}
              onDemoteTrunk={stableTreeDemoteTrunk}
              onMoveNode={stableTreeMoveNode}
              onToggleLeafStyle={stableTreeToggleLeafStyle}
              onRenameNode={stableTreeRename}
              onDeleteNode={stableTreeDelete}
              onRegenerateNode={stableTreeRegenerate}
            />
          ) : null}
        </div>

        {rightTab === 'source' && layoutMode !== 'read' && (
          <div className="right-rail-panel">
            <SourceInspectorPane
              book={book}
              activeCitation={activeCitation}
              onOriginalAttached={attachOriginal}
              onSelectSource={() => setActiveCitation(null)}
              onBookUpdated={mergeBookPreservingStreams}
              onOpenSourcesModal={() => setSourcesOpen(true)}
              onBackToTree={() => setRightTab('tree')}
              onToast={onToast}
            />
          </div>
        )}
      </section>

      {/* Unified Highlight / Dotted Term Ask Popover -> Child or Divergent Leaf */}
      {askPopover && (
        <AskPopover
          key={JSON.stringify([askPopover.parentNodeId, askPopover.anchor])}
          state={askPopover}
          study={book}
          onSubmit={(question, branchStyle, accept, customTitle) => handleAskNode({
            parentNodeId: askPopover.parentNodeId, question, customTitle,
            role: 'leaf', branchStyle, anchor: askPopover.anchor,
          }, accept)}
          onClose={closeAskPopover}
        />
      )}

      {/* Multi-Leaf Picker Popover */}
      {branchPicker && (
        <div
          className="branch-picker"
          style={{
            top: Math.min(window.innerHeight - 180, branchPicker.rect.bottom + 8),
            left: Math.min(window.innerWidth - 280, Math.max(12, branchPicker.rect.left)),
          }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="branch-picker__label">
            {t(`选择要打开的概念叶（${branchPicker.nodes.length}）`, `Choose a side question (${branchPicker.nodes.length})`)}
          </div>
          {branchPicker.nodes.map((n) => (
            <button key={n.id} type="button" title={n.title} onClick={() => openLeaf(n.id)}>
              {n.title}
            </button>
          ))}
        </div>
      )}

      {/* Move / Reparent Node Modal */}
      {moveNodeId && activeChapter && activeChapter.nodes[moveNodeId] && (() => {
        const movingNode = activeChapter.nodes[moveNodeId]!;
        const movingRole = getNodeRole(movingNode);
        const descendants = new Set<string>([moveNodeId]);
        const stack = [moveNodeId];
        while (stack.length > 0) {
          const curId = stack.pop()!;
          for (const cid of activeChapter.nodes[curId]?.childrenIds ?? []) {
            if (!descendants.has(cid)) {
              descendants.add(cid);
              stack.push(cid);
            }
          }
        }
        const candidates = Object.values(activeChapter.nodes).filter((n) => {
          if (descendants.has(n.id) || n.id === movingNode.parentId) return false;
          if (movingRole === 'trunk' && getNodeRole(n) !== 'trunk') return false;
          return true;
        });
        candidates.sort((a, b) => {
          const aTrunk = getNodeRole(a) === 'trunk' ? 0 : 1;
          const bTrunk = getNodeRole(b) === 'trunk' ? 0 : 1;
          if (aTrunk !== bTrunk) return aTrunk - bTrunk;
          return a.createdAt.localeCompare(b.createdAt);
        });

        return (
          <div className="modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) setMoveNodeId(null); }}>
            <div className="modal-card move-node-modal" ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={t('移动节点到其他位置', 'Move node')}>
              <div className="modal-card__head">
                <h2>{t('移动到其他枝干下', 'Move to another branch')}</h2>
                <button type="button" className="icon-btn" onClick={() => setMoveNodeId(null)} aria-label={t('关闭', 'Close')}>
                  <X size={16} />
                </button>
              </div>
              <div className="modal-card__body">
                <p className="move-node-modal__sub">
                  {language === 'en'
                    ? <>Moving <strong>{movingNode.title}</strong> with all its branches. The link to the original passage stays intact.</>
                    : <>正在移动：<strong>{movingNode.title}</strong>（下级节点会一并移动，原划词出处保留）</>}
                </p>
                {candidates.length === 0 ? (
                  <div className="note-box">{t('当前章节暂无其他可挂载的目标节点。', 'There’s nowhere else to move this in the current chapter.')}</div>
                ) : (
                  <div className="move-node-modal__list">
                    {candidates.map((cand) => {
                      const isTrunk = getNodeRole(cand) === 'trunk';
                      const code = isTrunk ? getTrunkDisplayCode(activeChapter, cand.id) : undefined;
                      return (
                        <button
                          key={cand.id}
                          type="button"
                          className="move-node-option"
                          onClick={() => void handleConvertOrMoveNode(moveNodeId, { parentId: cand.id })}
                        >
                          <span className={`move-node-option__badge${isTrunk ? ' is-trunk' : ''}`}>
                            {isTrunk ? t(`主线 ${code}`, `Main path ${code}`) : t('旁支', 'Side question')}
                          </span>
                          <span className="move-node-option__title" title={cand.title}>{cand.title}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {/* Outline Editor Modal */}
      <OutlineEditorModal
        book={book}
        open={outlineOpen}
        onSaved={(updated) => {
          mergeBookPreservingStreams(updated);
          onReviewUpdated?.();
          onToast(t('目录已保存。', 'Outline saved.'));
        }}
        onClose={() => setOutlineOpen(false)}
      />

      {/* 30-Second Diagnostic & Non-Destructive Outline Adaptation Modal */}
      <DiagnosticAdaptModal
        book={book}
        open={book.learningMode !== 'review' && diagnosticOpen}
        onUpdated={mergeBookPreservingStreams}
        onToast={onToast}
        onClose={() => setDiagnosticOpen(false)}
      />

      {/* Book Reference Sources Modal */}
      <SourcesModal
        book={book}
        open={sourcesOpen}
        onOriginalAttached={attachOriginal}
        onAdded={({source, updatedAt}) => {
          const current = bookRef.current;
          if (!mounted.current || current.id !== book.id || current.sources?.some(s => s.id === source.id)) return;
          const next = { ...current, sources: [...current.sources ?? [], source], updatedAt };
          bookRef.current = next;
          onBookChange(next);
        }}
        onUpdated={mergeBookPreservingStreams}
        onToast={onToast}
        onClose={() => setSourcesOpen(false)}
      />
    </div>
  );
}

function ChapterRoadmap({ deep, chapter, progress, currentId, pendingPartId, busyNode, generating, batch, onJump, onGenerate }: {
  deep: boolean;
  chapter: Chapter;
  progress: ReturnType<typeof getChapterSyllabusProgress>;
  currentId?: string;
  pendingPartId?: string;
  busyNode: (node: KnowledgeNode) => boolean;
  generating: boolean;
  batch?: {
    scheduled: ReadonlyMap<string, 'running' | 'queued'>;
    start: (parts: ChapterOutlinePart[]) => void;
    cancelQueued: () => void;
    cancel: (part: ChapterOutlinePart) => void;
    control: (id: string) => React.ReactNode;
  };
  onJump: (nodeId: string) => void;
  onGenerate: (part: ChapterOutlinePart) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const { generatedCount, totalParts, remainingCount, isComplete } = progress;
  const unstarted = batch ? progress.parts.filter(p => !p.nodeId && !batch.scheduled.has(p.id)) : [];
  const waiting = batch ? [...batch.scheduled.values()].filter(state => state === 'queued').length : 0;
  const showBatch = batch && unstarted.length > 1 && waiting < 2;
  return (
    <div className={`chapter-roadmap${deep ? ' deep-roadmap' : batch ? ' grouped-roadmap' : ''}`}>
      <div className="chapter-roadmap__bar">
        <div className="chapter-roadmap__summary">
          <ListTree size={13} />
          <span>
            {t('本章主线', 'Main path')} · <strong>{generatedCount}</strong> / {totalParts} {t('节', totalParts === 1 ? 'section' : 'sections')}
          </span>
          {!showBatch && waiting < 2 && <span className={`chapter-roadmap__pill${isComplete ? ' is-done' : ''}`}>
            {isComplete ? t('全部讲完', 'Complete') : t(`剩 ${remainingCount} 节`, `${remainingCount} left`)}
          </span>}
        </div>
        {showBatch && <button type="button" className="secondary-btn chapter-roadmap__batch"
          title={t('并行讲解还没开始的小节，保留已生成的内容和中断的草稿', 'Generate unstarted sections together. Keep completed answers and interrupted drafts.')}
          onClick={() => {setExpanded(true);batch.start(unstarted);}}>
          <Sparkles size={13} />
          {t(`生成剩余 ${unstarted.length} 节`, `Generate ${unstarted.length} remaining sections`)}
        </button>}
        {batch && waiting > 1 && <button type="button" className="link-btn chapter-roadmap__cancel"
          onClick={batch.cancelQueued}>
          <X size={12}/>
          {t(`取消 ${waiting} 节排队`, `Cancel ${waiting} queued sections`)}
        </button>}
        <button type="button" className="link-btn chapter-roadmap__toggle" aria-expanded={expanded}
          onClick={() => setExpanded(v => !v)}>
          {expanded ? t('收起提纲', 'Hide outline') : t('查看提纲', 'Show outline')}
          {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </button>
      </div>
      {expanded && (
        <ol className="chapter-roadmap__list">
          {progress.parts.map(part => {
            const node = part.nodeId ? chapter.nodes[part.nodeId] : undefined;
            const ready = node?.status === 'ready';
            const job = batch?.scheduled.get(part.id);
            const live = !ready && (!!job || (node ? busyNode(node) : deep && part.id === pendingPartId));
            const interrupted = !live && node?.status === 'error';
            const current = node && node.id === currentId;
            return (
              <li key={part.id} className={`chapter-roadmap__item${current ? ' is-current' : ''}${interrupted ? ' is-interrupted' : ''}${live ? ' is-running' : ''}`}
                aria-current={current ? 'step' : undefined}>
                <div className="chapter-roadmap__item-info">
                  <span className={`chapter-roadmap__num${ready ? ' is-ready' : ''}`}>
                    {ready && !deep ? <Check size={10} /> : part.index}
                  </span>
                  <div className="chapter-roadmap__text">
                    <div className="chapter-roadmap__title">
                      {part.title}
                      {(deep || batch && (live || interrupted)) && (
                        <span className={`deep-roadmap__status${live ? ' is-live' : ''}`}>
                          {ready ? t('已讲', 'Covered') : job === 'queued' ? t('排队中', 'Queued') : live ? t('生成中', 'Generating')
                            : interrupted ? t('已中断', 'Interrupted') : t('未生成', 'Not generated')}
                        </span>
                      )}
                    </div>
                    <div className="chapter-roadmap__goal">{part.goal}</div>
                  </div>
                </div>
                {node && (ready || deep || batch && (live || node.content)) && (
                  <button type="button" className="secondary-btn chapter-roadmap__btn" onClick={() => {
                    if (deep) setExpanded(false);
                    onJump(node.id);
                  }}>
                    {t('定位', 'Go to')}
                  </button>
                )}
                {batch && live && (job
                  ? <button type="button" className="link-btn chapter-roadmap__cancel" onClick={() => batch.cancel(part)}>
                      {job === 'queued' ? <X size={12}/> : <Square size={11}/>}
                      {job === 'queued' ? t('取消排队', 'Cancel') : t('停止', 'Stop')}
                    </button>
                  : node && batch.control(node.id))}
                {!deep && !batch && live && <span className="chapter-roadmap__live">{t('生成中…', 'Generating…')}</span>}
                {!ready && !live && (
                  <button type="button" className="secondary-btn chapter-roadmap__btn" disabled={generating}
                    onClick={() => onGenerate(part)}>
                    {interrupted ? t('重试这一节', 'Retry') : t('讲这一节', 'Generate')}
                  </button>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

const ChapterItem = memo(function ChapterItem({ chapter, isActive, isGenerating, mode, selectChapter }: {
  chapter: Chapter;
  isActive: boolean;
  isGenerating: boolean;
  mode?: LearningMode;
  selectChapter: (chapter: Chapter) => void;
}) {
  useLanguage();
  const leafCount = Object.values(chapter.nodes).filter((n) => getNodeRole(n) === 'leaf').length;
  const progress = ((mode ?? 'deep') === 'deep' || (mode === 'review' && groupedExercises(chapter))) && chapter.outline?.parts.length
    ? getChapterSyllabusProgress(chapter) : undefined;

  return (
    <li>
      <button
        type="button"
        className={`toc-item${isActive ? ' is-active' : ''}${chapter.status === 'pending' ? ' is-pending' : ''}${chapter.archived ? ' is-archived' : ''}`}
        onClick={() => selectChapter(chapter)}
      >
        <span className="toc-num">{String(chapter.index).padStart(2, '0')}</span>
        <div className="toc-body">
          <div className="toc-title" title={chapter.title}>{chapter.title}</div>
          {chapter.archived ? (
            <div className="toc-sub">{t('已跳过 · 点此仍可打开', 'Skipped · Open anyway')}</div>
          ) : progress ? (
            <div className={`toc-sub${isGenerating ? ' is-live' : progress.interruptedPart ? ' is-warn' : ''}`}>
              {progress.isComplete && <span className="toc-dot is-ready" />}
              <span>
                {t(`已讲 ${progress.generatedCount} / ${progress.totalParts} 节`,
                  `${progress.generatedCount} / ${progress.totalParts} ${progress.totalParts === 1 ? 'section' : 'sections'} covered`)}
                {isGenerating ? t(' · 生成中', ' · Generating') : progress.interruptedPart ? t(' · 已中断', ' · Interrupted') : ''}
              </span>
            </div>
          ) : isGenerating ? (
            <div className="toc-sub is-live">{t('正在生成…', 'Generating…')}</div>
          ) : chapter.status === 'ready' ? (
            <div className="toc-sub">
              <span className="toc-dot is-ready" />
              <span>{leafCount > 0
                ? t(`${leafCount} 片叶`, leafCount === 1 ? '1 side question' : `${leafCount} side questions`)
                : mode === 'fast' ? t('已读', 'Read') : t('已生成', 'Generated')}</span>
            </div>
          ) : chapter.status === 'error' ? (
            <div className="toc-sub is-warn">
              <span className="toc-dot is-warn" />
              <span>{leafCount > 0
                ? t(`部分中断 · ${leafCount} 叶`, leafCount === 1 ? 'Interrupted · 1 side question' : `Interrupted · ${leafCount} side questions`)
                : t('部分中断', 'Interrupted')}</span>
            </div>
          ) : null}
        </div>
      </button>
    </li>
  );
});

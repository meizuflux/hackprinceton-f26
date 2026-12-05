import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  Controls,
  MarkerType,
  applyNodeChanges,
  type NodeChange,
  useNodesState,
  useEdgesState,
  type Node,
  type Edge,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { Focus, Network, Search, X } from "lucide-react";
import type { CaseData, EvidenceEdge } from "../api/types";
import { CanvasMinimap, ZoomReadout, nodeSize } from "./CanvasMinimap";
import { boundsOf } from "./minimap-geometry";
import { EvidenceNode, type PinData } from "./EvidenceNode";
import { ThreadEdge, type ThreadData } from "./ThreadEdge";
import { arrangePins, getPinDimensions, settlePinMoves } from "./board-layout";
import { layoutCaseGraph } from "./graph-layout";
import {
  ZoomLevelWatcher,
  cardWording,
  createReuse,
  nextSearchIndex,
  searchText,
  threadLayout,
  useHoverLabels,
} from "./board-render";
import { cardTitle, sourceHeading } from "./readable";
import { StoryCardNode, StoryGroupNode, type StoryExcerpt } from "./StoryCard";
import {
  STORY_CARD,
  STORY_EXPANDED,
  STORY_GROUP,
  aggregateLabel,
  hiddenNeighbours,
  isGroupId,
  planFocus,
  storyThreads,
} from "./board-story";
import {
  sameFindingSelection,
  toFindingSelection,
  type FindingSelection,
} from "../finding-return";
import type { Selection } from "./Inspector";
import { relationshipKind } from "./relationships";
import {
  boardColorVars,
  threadBadge,
  threadCategory,
  threadColors,
  threadDash,
} from "./board-colors";
import { BoardLegend } from "./BoardLegend";
import { formatCaseSubtitle } from "./presentation";
import {
  getFocusFitOptions,
  getFocusPadding,
  getStoryPadding,
  getNodesForSelection,
  getNodesForTab,
  type Tab,
} from "./board-focus";
import { CaseTitle } from "./CaseWorkspace";
import { AskWidget } from "./AskWidget";
import { AnalysisEntries } from "./AnalysisEntries";
import { resolveHeadline } from "./headline";
import { RUN_PANEL_EVENT } from "../replay/ReplayHud";
import { useStoryMorph } from "../replay/useStoryMorph";
import { isMock } from "../api/client";
import {
  ReviewDock,
  type ReviewDockMode,
  type ReviewReturnMode,
  type ReviewTab,
} from "./ReviewDock";
import { useStoryBoard } from "./useStoryBoard";

const nodeTypes = {
  evidence: EvidenceNode,
  storyCard: StoryCardNode,
  storyGroup: StoryGroupNode,
};
const edgeTypes = { thread: ThreadEdge };

const isNarrowViewport = () =>
  typeof window !== "undefined" &&
  window.matchMedia("(max-width: 900px)").matches;
// A replay's expanded run panel covers the left of the board; story fits make room for it.
const isRunPanelOpen = () =>
  typeof document !== "undefined" && !!document.querySelector(".replay-hud");

/** One React Flow thread for an API relationship, shared by both views. */
function threadEdge(e: EvidenceEdge): Edge<ThreadData> {
  const kind = relationshipKind(e.type, e.certainty);
  const category = threadCategory(e.type);
  const ink = threadColors[category].ink;
  return {
    id: e.id,
    source: e.source,
    target: e.target,
    data: {
      kind,
      category,
      badge: threadBadge(e.type, e.certainty),
      label: e.label,
      directed: e.directed === true,
      origin: e.origin,
      onInspect: () => {},
    },
    ariaLabel: `${threadColors[category].label}: ${e.label}. Inspect relationship and sources`,
    type: "thread",
    markerEnd:
      e.directed === true
        ? {
            type: MarkerType.ArrowClosed,
            color: ink,
            width: 12,
            height: 12,
          }
        : undefined,
    style: {
      stroke: ink,
      strokeWidth: 3,
      strokeLinecap: "round",
      strokeDasharray: threadDash(kind),
    },
  };
}

interface BoardCanvasProps {
  data: CaseData;
  /** The full case, laid out once so cards revealed by a replay keep their final positions. */
  layoutData?: CaseData;
  /** A replay is revealing the board: animate arrivals and gently refit. */
  growing?: boolean;
  projectName?: string;
  /** Opens raw evidence, carrying the finding being inspected when there is one. */
  onOpenSource: (sourceId: string, fromFinding?: FindingSelection) => void;
  active: boolean;
  focusSelection?: Selection | null;
  onClearFocusSelection?: () => void;
}

function BoardCanvas({
  data,
  layoutData = data,
  growing = false,
  projectName,
  onOpenSource,
  active,
  focusSelection,
  onClearFocusSelection,
}: BoardCanvasProps) {
  const { fitView, fitBounds, getViewport, setViewport } = useReactFlow();
  const [selection, setSelection] = useState<Selection | null>(null);

  // The dock state is declared below; story fits read it when they run.
  const dockOpenRef = useRef(false);
  const storyPadding = useCallback(
    () =>
      getStoryPadding({
        runPanelOpen: isRunPanelOpen(),
        isNarrow: isNarrowViewport(),
        dockOpen: dockOpenRef.current,
      }),
    [],
  );
  const {
    story,
    groups,
    groupById,
    nodeById,
    sourceById,
    viewMode,
    setViewMode,
    storyMode,
    storyModeRef,
    expandedId,
    setExpandedId,
    storyNodes,
    storyVisibleIds,
    storyNodesRef,
    revealCards,
    fitCards,
    toggleGroup,
    showConnections,
    openAggregate,
    onStoryNodesChange,
  } = useStoryBoard({ data, growing, fitView, storyPadding });
  const hover = useHoverLabels();
  // Far zoom shows titles only; set by ZoomLevelWatcher on threshold crossings.
  const [farZoom, setFarZoom] = useState(false);
  // Card actions stay stable across renders so memoized cards skip re-rendering.
  const inspectRef = useRef<(kind: Selection["kind"], id: string) => void>(
    () => {},
  );
  const stableInspect = useCallback(
    (kind: Selection["kind"], id: string) => inspectRef.current(kind, id),
    [],
  );
  const [tab, setTab] = useState<Tab>("gaps");
  // The backend's headline finding opens in the dock when the case loads.
  const headline = useMemo(() => resolveHeadline(data), [data]);
  const [dockMode, setDockMode] = useState<ReviewDockMode>(() =>
    headline ? "overview" : "closed",
  );
  const [returnMode, setReturnMode] = useState<ReviewReturnMode>("analysis");
  const [search, setSearch] = useState("");
  const [searchIndex, setSearchIndex] = useState(0);
  const dockRef = useRef<HTMLElement>(null);
  const analysisRef = useRef<HTMLElement>(null);
  const previousDockMode = useRef(dockMode);
  useEffect(() => {
    // The headline opens with the case; on narrow screens it waits below the
    // board instead of scrolling the page away from it. Only a change of mode
    // scrolls (a ref, not a mount flag, so StrictMode's rerun is a no-op).
    if (previousDockMode.current === dockMode) return;
    previousDockMode.current = dockMode;
    if (
      dockMode !== "closed" &&
      window.matchMedia("(max-width: 900px)").matches
    ) {
      dockRef.current?.scrollIntoView({ block: "start" });
    }
  }, [dockMode]);
  const searchRef = useRef<HTMLInputElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const focusAnalysisEntry = useCallback(
    () => document.getElementById(`analysis-entry-${tab}`)?.focus(),
    [tab],
  );

  const focusTarget = useCallback(
    (
      targetNodeIds: Set<string> | string[],
      options?: { dockOpen?: boolean; reveal?: boolean },
    ) => {
      let ids = Array.from(targetNodeIds);
      if (ids.length === 0) return;
      let delay = 0;
      if (storyModeRef.current) {
        // Hidden targets come onto the story board first; for broad focus
        // (a whole analysis tab) their group cards stand in for them.
        const visible = new Set(storyNodesRef.current.map((node) => node.id));
        const plan = planFocus(ids, visible, groups, options?.reveal ?? true);
        if (plan.reveal.length) {
          revealCards(plan.reveal);
          delay = 80;
        }
        ids = plan.focus;
        if (ids.length === 0) return;
      }
      const isNarrow =
        typeof window !== "undefined" &&
        window.matchMedia("(max-width: 900px)").matches;
      const isDockOpen = options?.dockOpen ?? dockMode !== "closed";
      const fitOptions = getFocusFitOptions({
        nodeCount: ids.length,
        isNarrow,
        dockOpen: isDockOpen,
      });
      if (storyModeRef.current)
        fitOptions.padding = getStoryPadding({
          runPanelOpen: isRunPanelOpen(),
          isNarrow,
          dockOpen: isDockOpen,
        });

      const fit = () =>
        requestAnimationFrame(() => {
          try {
            fitView({
              nodes: ids.map((id) => ({ id })),
              ...fitOptions,
            });
          } catch {
            // Graceful fallback
          }
        });
      if (delay) window.setTimeout(fit, delay);
      else fit();
    },
    [fitView, dockMode, groups, revealCards],
  );

  const resetBoardView = useCallback(() => {
    requestAnimationFrame(() => {
      try {
        fitView(
          storyModeRef.current
            ? {
                padding: storyPadding(),
                duration: 650,
                minZoom: 0.3,
                maxZoom: 1,
              }
            : {
                padding: {
                  top: "90px",
                  bottom: "100px",
                  left: "90px",
                  right: "60px",
                },
                duration: 650,
                minZoom: 0.5,
                maxZoom: 1.1,
              },
        );
      } catch {
        // Graceful fallback
      }
    });
  }, [fitView, storyPadding]);
  // The story fit leaves room for an open run panel; refit when it opens or collapses so the story uses the space.
  useEffect(() => {
    const refit = () => {
      // A morph is already easing the camera to the story.
      if (storyModeRef.current && !morph.morphingRef.current) resetBoardView();
    };
    window.addEventListener(RUN_PANEL_EVENT, refit);
    return () => window.removeEventListener(RUN_PANEL_EVENT, refit);
  }, [resetBoardView]);

  const inspect = useCallback(
    (kind: Selection["kind"], id: string, sourceId?: string) => {
      openerRef.current =
        document.activeElement instanceof HTMLElement &&
        document.activeElement !== document.body
          ? document.activeElement
          : null;
      setReturnMode(dockMode === "inspector" ? returnMode : dockMode);
      const nextSelection: Selection = { kind, id, sourceId };
      setSelection(nextSelection);
      setDockMode("inspector");

      const targetNodes = getNodesForSelection(nextSelection, data);
      if (targetNodes.size > 0) {
        focusTarget(targetNodes, { dockOpen: true });
      }
    },
    [dockMode, returnMode, data, focusTarget],
  );
  inspectRef.current = inspect;

  const closeInspector = useCallback(() => {
    setSelection(null);
    setDockMode(returnMode);
    if (returnMode === "closed") {
      resetBoardView();
    } else if (returnMode === "analysis") {
      const targetNodes = getNodesForTab(tab, data);
      if (targetNodes.size > 0)
        focusTarget(targetNodes, { dockOpen: true, reveal: false });
    }
    requestAnimationFrame(() => {
      if (openerRef.current?.isConnected) openerRef.current.focus();
      else if (returnMode === "analysis") analysisRef.current?.focus();
      else focusAnalysisEntry();
    });
  }, [returnMode, resetBoardView, tab, data, focusTarget, focusAnalysisEntry]);

  /** Opens the dock on one analysis tab; pressing the open tab's entry closes it. */
  const openAnalysis = useCallback(
    (next: Tab, options?: { toggle?: boolean }) => {
      if (
        options?.toggle !== false &&
        dockMode === "analysis" &&
        tab === next
      ) {
        setDockMode("closed");
        resetBoardView();
        return;
      }
      setDockMode("analysis");
      setSelection(null);
      setTab(next);
      focusTarget(getNodesForTab(next, data), {
        dockOpen: true,
        reveal: false,
      });
    },
    [dockMode, tab, data, focusTarget, resetBoardView],
  );
  const analysisShown =
    dockMode === "analysis" ||
    (dockMode === "inspector" && returnMode === "analysis");
  const selectDockTab = useCallback(
    (next: ReviewTab) => {
      setSelection(null);
      if (next === "overview") {
        setDockMode("overview");
        return;
      }
      setDockMode("analysis");
      setTab(next);
      // Tab-level focus highlights group cards rather than revealing every hidden card.
      focusTarget(getNodesForTab(next, data), {
        dockOpen: true,
        reveal: false,
      });
    },
    [data, focusTarget],
  );

  useEffect(() => {
    if (focusSelection && active) {
      // An explicit return may already show the same inspector: keep its scroll
      // and expanded source instead of reopening it.
      if (!sameFindingSelection(selection, focusSelection))
        inspect(
          focusSelection.kind,
          focusSelection.id,
          focusSelection.sourceId,
        );
      onClearFocusSelection?.();
    }
  }, [focusSelection, active, selection, inspect, onClearFocusSelection]);
  // Fixture positions are hand-placed; backend positions are column placeholders.
  const layout = useMemo(
    () =>
      isMock ? undefined : layoutCaseGraph(layoutData.nodes, layoutData.edges),
    [layoutData],
  );
  const initialNodes: Node<PinData>[] = useMemo(
    () =>
      arrangePins(
        layoutData.nodes.map((n) => {
          const dim = getPinDimensions(n);
          const laidOut = layout?.get(n.id);
          const wording = cardWording(n, layoutData);
          return {
            id: n.id,
            type: "evidence",
            ariaLabel: `${wording.title}. ${n.type}. Inspect evidence and sources`,
            position: laidOut
              ? { x: 100 + laidOut.x, y: laidOut.y }
              : { x: 100 + n.position.x, y: n.position.y * 1.2 },
            width: dim.width,
            height: dim.height,
            data: {
              ...n,
              ...wording,
              timeZone: layoutData.timezone,
              caseId: layoutData.id,
              width: dim.width,
              height: dim.height,
              onInspect: () => stableInspect("node", n.id),
              onInspectGap: n.gapId
                ? () => stableInspect("gap", n.gapId!)
                : undefined,
            },
          };
        }),
      ),
    [layoutData, stableInspect, layout],
  );
  const initialEdges: Edge<ThreadData>[] = useMemo(
    () => layoutData.edges.map(threadEdge),
    [layoutData],
  );
  const [nodes, setNodes] = useNodesState(initialNodes);
  const onNodesChange = useCallback(
    (changes: NodeChange<Node<PinData>>[]) => {
      setNodes((current) => {
        const next = applyNodeChanges(changes, current);
        const settledIds = changes.flatMap((change) =>
          change.type === "position" && !change.dragging ? [change.id] : [],
        );
        return settledIds.length ? settlePinMoves(next, settledIds) : next;
      });
    },
    [setNodes],
  );
  const [edges, setEdges, onEdgesChange] = useEdgesState(initialEdges);
  // The full board arrives after the run when a live import started on an empty map.
  const laidOutFor = useRef(layoutData);
  useEffect(() => {
    if (laidOutFor.current === layoutData) return;
    laidOutFor.current = layoutData;
    setNodes(initialNodes);
    setEdges(initialEdges);
  }, [layoutData, initialNodes, initialEdges, setNodes, setEdges]);
  const revealedNodeIds = useMemo(
    () => new Set(data.nodes.map((n) => n.id)),
    [data.nodes],
  );
  const revealedEdgeIds = useMemo(
    () => new Set(data.edges.map((e) => e.id)),
    [data.edges],
  );
  // Full graph <-> story animation, also when a replay hands over to the story.
  const morph = useStoryMorph({
    caseId: data.id,
    growing,
    active,
    opensOnStory: storyMode,
    fullNodes: nodes,
    storyNodes,
    groups,
    shownIds: revealedNodeIds,
    getViewport,
    fitView,
    storyPadding,
  });
  // Fit the board beside the dock when it is open, including the headline on load.
  dockOpenRef.current = dockMode !== "closed";
  const fitPadding = storyMode
    ? getStoryPadding({
        runPanelOpen: isRunPanelOpen(),
        isNarrow: isNarrowViewport(),
        dockOpen: dockMode !== "closed",
      })
    : {
        ...getFocusPadding({
          isNarrow: isNarrowViewport(),
          dockOpen: dockMode !== "closed",
        }),
        top: "90px" as const,
      };
  // An expanded card must be readable whole: once it has grown, pan the view
  // (never the layout) so it sits inside the visible canvas.
  useEffect(() => {
    if (!expandedId) return;
    const timer = window.setTimeout(() => {
      const card = document.querySelector(
        `.react-flow__node[data-id="${CSS.escape(expandedId)}"] .story-card`,
      );
      const wrap = card?.closest(".canvas-wrap");
      if (!card || !wrap) return;
      const box = card.getBoundingClientRect();
      const area = wrap.getBoundingClientRect();
      const pad = getStoryPadding({
        runPanelOpen: isRunPanelOpen(),
        isNarrow: isNarrowViewport(),
        dockOpen: dockOpenRef.current,
      });
      const bounds = {
        top: area.top + parseFloat(pad.top),
        bottom: area.bottom - parseFloat(pad.bottom),
        left: area.left + parseFloat(pad.left),
        right: area.right - parseFloat(pad.right),
      };
      let dx = 0;
      let dy = 0;
      if (box.bottom > bounds.bottom) dy = bounds.bottom - box.bottom;
      if (box.top + dy < bounds.top) dy = bounds.top - box.top;
      if (box.right > bounds.right) dx = bounds.right - box.right;
      if (box.left + dx < bounds.left) dx = bounds.left - box.left;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
      const view = getViewport();
      void setViewport(
        { x: view.x + dx, y: view.y + dy, zoom: view.zoom },
        { duration: 320 },
      );
    }, 380);
    return () => window.clearTimeout(timer);
  }, [expandedId, getViewport, setViewport]);
  // The story always fits whole, so its group cards are never cropped.
  const fitZoom = storyMode
    ? { minZoom: 0.3, maxZoom: 1 }
    : { minZoom: 0.5, maxZoom: 1.1 };
  const normalizedSearch = search.trim().toLowerCase();
  const revealedNodes = useMemo(
    () => nodes.filter((n) => revealedNodeIds.has(n.id)),
    [nodes, revealedNodeIds],
  );
  const matchingNodes = useMemo(
    () =>
      normalizedSearch
        ? revealedNodes.filter((n) =>
            searchText(n.data).includes(normalizedSearch),
          )
        : revealedNodes,
    [revealedNodes, normalizedSearch],
  );
  const matchingNodeIds = useMemo(
    () => (normalizedSearch ? new Set(matchingNodes.map((n) => n.id)) : null),
    [matchingNodes, normalizedSearch],
  );
  const rawFocusedNodeIds = useMemo(() => {
    if (selection) {
      return getNodesForSelection(selection, data);
    }
    if (dockMode === "analysis") {
      return getNodesForTab(tab, data);
    }
    return null;
  }, [selection, dockMode, tab, data]);
  // In the story view, a hidden target is represented by its group card.
  const focusedNodeIds = useMemo(
    () =>
      rawFocusedNodeIds && storyMode
        ? new Set(
            planFocus(rawFocusedNodeIds, storyVisibleIds, groups, false).focus,
          )
        : rawFocusedNodeIds,
    [rawFocusedNodeIds, storyMode, storyVisibleIds, groups],
  );
  /** Search matches still folded into groups. */
  const hiddenMatches = useMemo(
    () =>
      storyMode && matchingNodeIds
        ? Array.from(matchingNodeIds).filter((id) => !storyVisibleIds.has(id))
        : [],
    [storyMode, matchingNodeIds, storyVisibleIds],
  );

  const excerptsFor = useCallback(
    (citations: string[]): StoryExcerpt[] =>
      citations.slice(0, 3).flatMap((id) => {
        const source = sourceById.get(id);
        if (!source) return [];
        return [{ id, ...sourceHeading(source), text: source.excerpt }];
      }),
    [sourceById],
  );

  // Story card actions go through a ref so their data objects can be reused.
  const storyActions = useRef({ toggleGroup, showConnections });
  storyActions.current = { toggleGroup, showConnections };
  const reuseStory = useMemo(() => createReuse<Node>(), []);
  const storyFlowNodes = useMemo(() => {
    if (!storyMode || !story) return [];
    return storyNodes.map((n): Node => {
      const isFocused = focusedNodeIds ? focusedNodeIds.has(n.id) : false;
      const group = groupById.get(n.id);
      if (group) {
        const matches = matchingNodeIds
          ? group.memberIds.filter(
              (id) => matchingNodeIds.has(id) && !storyVisibleIds.has(id),
            ).length
          : 0;
        const isDimmed = Boolean(
          (matchingNodeIds && matches === 0) || (focusedNodeIds && !isFocused),
        );
        const hidden = group.memberIds.filter(
          (id) => !storyVisibleIds.has(id),
        ).length;
        return reuseStory(
          n.id,
          [n, group, isFocused, isDimmed, matches, hidden],
          () => ({
            ...n,
            className:
              `${isDimmed ? "dimmed-node" : ""} ${isFocused ? "focused-node" : ""}`.trim(),
            data: {
              title: group.title,
              rule: group.rule,
              nodeType: group.nodeType,
              total: group.memberIds.length,
              hidden,
              width: n.width ?? STORY_GROUP.width,
              height: n.height ?? STORY_GROUP.height,
              isFocused,
              matches,
              onToggle: () => storyActions.current.toggleGroup(n.id),
            },
          }),
        );
      }
      const source = nodeById.get(n.id)!;
      const expanded = expandedId === n.id;
      const isDimmed = Boolean(
        (matchingNodeIds && !matchingNodeIds.has(n.id)) ||
        (focusedNodeIds && !isFocused),
      );
      const active =
        selection?.kind === "node" ? selection.id === n.id : isFocused;
      const hiddenCount = hiddenNeighbours(
        n.id,
        data.edges,
        storyVisibleIds,
      ).length;
      return reuseStory(
        n.id,
        [n, source, isFocused, isDimmed, expanded, active, hiddenCount, data],
        () => ({
          ...n,
          zIndex: expanded ? 1000 : undefined,
          className:
            `${isDimmed && !expanded ? "dimmed-node" : ""} ${isFocused ? "focused-node" : ""}`.trim(),
          data: {
            ...cardWording(source, data),
            label: source.label,
            type: source.type,
            subtitle: source.subtitle,
            citations: source.citations,
            time: source.time,
            timeZone: data.timezone,
            certainty: source.certainty,
            origin: source.origin,
            stage: source.stage,
            media: source.media,
            caseId: data.id,
            gapId: source.gapId,
            width: n.width ?? STORY_CARD.width,
            height: n.height ?? STORY_CARD.height,
            hero: n.id === story.centerId,
            expanded,
            active,
            isFocused,
            excerpts: expanded ? excerptsFor(source.citations) : [],
            hiddenNeighbours: hiddenCount,
            arriveFrom: n.data.arriveFrom,
            onToggle: () =>
              setExpandedId((current) => (current === n.id ? null : n.id)),
            onCollapse: () => setExpandedId(null),
            onInspect: () => stableInspect("node", n.id),
            onInspectGap: source.gapId
              ? () => stableInspect("gap", source.gapId!)
              : undefined,
            onShowConnections: () => storyActions.current.showConnections(n.id),
          },
        }),
      );
    });
  }, [
    storyMode,
    story,
    storyNodes,
    focusedNodeIds,
    groupById,
    matchingNodeIds,
    storyVisibleIds,
    nodeById,
    expandedId,
    data,
    selection,
    excerptsFor,
    stableInspect,
    reuseStory,
  ]);

  /** Story threads: real threads between visible cards, plus one aggregate per card and group. */
  const storyEdges = useMemo(() => {
    if (!storyMode || !story) return [];
    const { shown, aggregates } = storyThreads(
      data.edges,
      storyVisibleIds,
      groups,
    );
    const inStory = new Set(story.nodeIds);
    const real = shown.map((e) => {
      const edge = threadEdge(e);
      return {
        ...edge,
        data: {
          ...edge.data!,
          quiet: !(inStory.has(e.source) && inStory.has(e.target)),
        },
      };
    });
    const folded: Edge<ThreadData>[] = aggregates.map((thread) => {
      const category = thread.category ?? "other";
      const kind = thread.kind === "mixed" ? "inference" : thread.kind;
      const label = aggregateLabel(thread);
      const group = groupById.get(thread.target);
      const fromNode = nodeById.get(thread.source);
      const from = fromNode ? cardTitle(fromNode) : thread.source;
      return {
        id: thread.id,
        source: thread.source,
        target: thread.target,
        type: "thread",
        className: "aggregate-edge",
        ariaLabel: `${label} between ${from} and cards in ${group?.title}`,
        data: {
          kind,
          category,
          label,
          directed: false,
          aggregateCount: thread.count,
          quiet: true,
          ariaLabel: `${label} between ${from} and cards folded into ${group?.title}. Show those ${thread.count === 1 ? "card" : "cards"}`,
          onInspect: () => openAggregate(thread.source, thread.edgeIds),
        },
        style: {
          stroke: threadColors[category].ink,
          strokeWidth: 3,
          strokeLinecap: "round",
          strokeDasharray: threadDash(kind),
        },
      };
    });
    return [...real, ...folded];
  }, [
    storyMode,
    story,
    data.edges,
    storyVisibleIds,
    groups,
    groupById,
    nodeById,
    openAggregate,
  ]);

  // Items revealed in the same tick fade in a few tens of ms apart.
  const revealDelays = useRef(new Map<string, number>());
  // Unchanged cards and threads keep their object identity, so React Flow
  // re-renders only what a selection, search, drag or reveal changed.
  const reuseNode = useMemo(() => createReuse<Node<PinData>>(), []);
  const visibleNodes = useMemo(() => {
    let fresh = 0;
    return revealedNodes.map((n) => {
      const isFocused = focusedNodeIds ? focusedNodeIds.has(n.id) : false;
      const isDimmed = Boolean(
        (matchingNodeIds && !matchingNodeIds.has(n.id)) ||
        (focusedNodeIds && !isFocused),
      );
      if (growing && !revealDelays.current.has(n.id))
        revealDelays.current.set(n.id, Math.min(fresh++, 6) * 50);
      const delay = revealDelays.current.get(n.id);
      const active =
        selection?.kind === "node" ? selection.id === n.id : isFocused;
      return reuseNode(n.id, [n, isFocused, isDimmed, active, delay], () => ({
        ...n,
        ...(delay
          ? { style: { ...n.style, "--reveal-delay": `${delay}ms` } }
          : {}),
        className:
          `${isDimmed ? "dimmed-node" : ""} ${isFocused ? "focused-node" : ""}`.trim(),
        data: { ...n.data, active, isFocused },
      }));
    });
  }, [
    revealedNodes,
    matchingNodeIds,
    focusedNodeIds,
    selection,
    growing,
    reuseNode,
  ]);

  const { decorate: decorateMorph } = morph;
  const flowNodes = useMemo(
    () => decorateMorph((storyMode ? storyFlowNodes : visibleNodes) as Node[]),
    [decorateMorph, storyMode, storyFlowNodes, visibleNodes],
  );

  // Handles and label spots follow the cards; while a card is being dragged
  // the label spots keep their last placement so dragging stays smooth.
  const lastSpots = useRef({
    spots: new Map<string, number>(),
    covered: new Set<string>(),
  });
  const edgeList = useMemo(
    () =>
      storyMode
        ? storyEdges
        : edges.filter((edge) => revealedEdgeIds.has(edge.id)),
    [storyMode, storyEdges, edges, revealedEdgeIds],
  );
  const placedCards: Node[] = storyMode ? storyNodes : revealedNodes;
  const threadGeometry = useMemo(() => {
    // An expanded story card overlays its neighbours; labels avoid it too,
    // while its threads still attach to its compact footprint.
    const expanded =
      storyMode && expandedId
        ? placedCards.find((node) => node.id === expandedId)
        : undefined;
    const obstacles = expanded
      ? [
          {
            x:
              expanded.position.x -
              (STORY_EXPANDED.width - (expanded.width ?? 0)) / 2,
            y: expanded.position.y,
            ...STORY_EXPANDED,
          },
        ]
      : [];
    const dragging = placedCards.some((node) => node.dragging);
    const result = threadLayout(edgeList, placedCards, obstacles);
    if (dragging) return { ...result, ...lastSpots.current };
    lastSpots.current = { spots: result.spots, covered: result.covered };
    return result;
  }, [edgeList, placedCards, storyMode, expandedId]);
  const reuseEdge = useMemo(() => createReuse<Edge<ThreadData>>(), []);
  const visibleEdges = useMemo(() => {
    const { handles, spots, covered } = threadGeometry;
    return edgeList.map((edge) => {
      const isFocused = focusedNodeIds
        ? focusedNodeIds.has(edge.source) && focusedNodeIds.has(edge.target)
        : false;
      const isDimmed = Boolean(focusedNodeIds && !isFocused);
      const selected =
        selection?.kind === "edge" ? selection.id === edge.id : isFocused;
      const pair = handles.get(edge.id);
      const labelT = spots.get(edge.id);
      const labelCovered = covered.has(edge.id);
      return reuseEdge(
        edge.id,
        [
          edge,
          isFocused,
          isDimmed,
          selected,
          pair?.sourceHandle,
          pair?.targetHandle,
          labelT,
          labelCovered,
        ],
        () => ({
          ...edge,
          className:
            `${edge.className ?? ""} ${isDimmed ? "dimmed-edge" : ""} ${isFocused ? "focused-edge" : ""}`.trim(),
          ...(pair ?? {}),
          selected,
          data: edge.data
            ? {
                ...edge.data,
                isFocused,
                isDimmed,
                labelT,
                labelCovered,
                onInspect: edge.data.aggregateCount
                  ? edge.data.onInspect
                  : () => stableInspect("edge", edge.id),
              }
            : undefined,
        }),
      );
    });
  }, [
    threadGeometry,
    edgeList,
    focusedNodeIds,
    selection,
    stableInspect,
    reuseEdge,
  ]);

  const switchView = useCallback(
    (mode: "story" | "full") => {
      if (mode === viewMode) return;
      setExpandedId(null);
      const morphing = morph.start(mode);
      setViewMode(mode);
      window.setTimeout(() => {
        const targets = selection
          ? getNodesForSelection(selection, data)
          : null;
        if (targets && targets.size && mode === "full")
          focusTarget(targets, { reveal: false });
        else if (morphing && mode === "story") morph.fitStory();
        else resetBoardView();
      }, 40);
    },
    [viewMode, selection, data, focusTarget, resetBoardView, morph],
  );
  // A replay frames the finished layout once, so cards appear in place while the camera holds still.
  // An import starts before its layout exists (an empty case), so frame once per layout, and only
  // when it has cards; otherwise the camera would stay fixed on an empty frame.
  const framedReplay = useRef<CaseData | null>(null);
  const [flowReady, setFlowReady] = useState(false);
  const needsFitOnReturn = useRef(!active);
  const prevLayoutForFit = useRef(layoutData);
  useEffect(() => {
    if (!active && (growing || prevLayoutForFit.current !== layoutData)) {
      needsFitOnReturn.current = true;
    }
    prevLayoutForFit.current = layoutData;
    if (
      !active ||
      growing ||
      !needsFitOnReturn.current ||
      !flowReady ||
      flowNodes.length === 0
    )
      return;
    needsFitOnReturn.current = false;
    const timer = window.setTimeout(() => {
      requestAnimationFrame(() => {
        try {
          void fitView(
            storyModeRef.current
              ? {
                  padding: storyPadding(),
                  duration: 450,
                  minZoom: 0.35,
                  maxZoom: 1,
                }
              : {
                  padding: fitPadding,
                  ...fitZoom,
                  duration: 450,
                },
          );
        } catch {
          // Graceful fallback
        }
      });
    }, 40);
    return () => window.clearTimeout(timer);
  }, [
    active,
    growing,
    flowReady,
    flowNodes.length,
    layoutData,
    fitView,
    storyPadding,
    fitPadding,
    fitZoom,
  ]);
  // Opening on the story as a replay ends: ease from the growing board's camera.
  const morphFit = useRef(false);
  const { handoff: morphHandoff, begin: beginMorph, fitStory } = morph;
  useEffect(() => {
    if (!morphHandoff || !flowReady || morphFit.current) return;
    morphFit.current = true;
    window.setTimeout(() => {
      beginMorph();
      fitStory();
    }, 30);
  }, [morphHandoff, flowReady, beginMorph, fitStory]);
  useEffect(() => {
    if (!growing) {
      framedReplay.current = null;
      return;
    }
    if (
      framedReplay.current === layoutData ||
      nodes.length === 0 ||
      !flowReady ||
      !active ||
      dockMode !== "closed"
    )
      return;
    framedReplay.current = layoutData;
    const bounds = boundsOf(
      nodes.map((node) => ({ ...node.position, ...nodeSize(node) })),
    );
    // Leave room on the left for the run panel.
    const panel = bounds.width * 0.3;
    void fitBounds(
      { ...bounds, x: bounds.x - panel, width: bounds.width + panel },
      { padding: 0.08, duration: 400 },
    );
  }, [growing, flowReady, active, dockMode, fitBounds, nodes, layoutData]);
  return (
    <>
      <div className="workspace">
        <div className="board-area">
          <div className="board-toolbar">
            <CaseTitle
              title={projectName || data.title}
              subtitle={formatCaseSubtitle(data.subtitle, data.timezone)}
            />
            <div className="board-actions">
              <label className="board-search">
                <Search size={14} />
                <input
                  ref={searchRef}
                  aria-label="Find evidence"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setSearchIndex(0);
                  }}
                  onKeyDown={(e) => {
                    if (e.key !== "Enter") return;
                    // Enter first brings matches folded into story groups onto the board,
                    // then cycles through visible matches (Shift+Enter cycles backwards).
                    if (hiddenMatches.length) {
                      const ids = hiddenMatches.slice(0, 12);
                      revealCards(ids);
                      fitCards(ids, 120);
                      setSearchIndex(0);
                      return;
                    }
                    if (!matchingNodes.length) return;
                    const index = searchIndex % matchingNodes.length;
                    const target = matchingNodes[index];
                    focusTarget([target.id]);
                    setSearchIndex(
                      nextSearchIndex(index, matchingNodes.length, e.shiftKey),
                    );
                  }}
                  placeholder="Find a pin…"
                />
                {search && (
                  <button
                    className="icon-button"
                    aria-label="Clear evidence search"
                    onClick={() => {
                      setSearch("");
                      setSearchIndex(0);
                      searchRef.current?.focus();
                    }}
                  >
                    <X size={13} />
                  </button>
                )}
              </label>
              <AnalysisEntries
                data={data}
                active={analysisShown ? tab : null}
                onOpen={(next) => openAnalysis(next)}
              />
            </div>
          </div>
          <div
            className={`canvas-wrap ${storyMode ? "is-story" : ""}${growing ? " replay-growing" : ""}${farZoom ? " is-far" : ""}${morph.className}`}
            style={{ ...boardColorVars(), ...morph.style }}
          >
            <ReactFlow
              nodes={flowNodes}
              edges={visibleEdges}
              onNodesChange={
                (storyMode ? onStoryNodesChange : onNodesChange) as (
                  changes: NodeChange<Node>[],
                ) => void
              }
              onEdgesChange={onEdgesChange}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              onNodeClick={(event, n) => {
                if (!storyMode) {
                  inspect("node", n.id);
                  return;
                }
                if (isGroupId(n.id)) toggleGroup(n.id);
                else if (
                  !(event.target as HTMLElement).closest(".story-card-body")
                )
                  setExpandedId((current) => (current === n.id ? null : n.id));
              }}
              onEdgeClick={(_, e) => {
                const edge = visibleEdges.find((entry) => entry.id === e.id);
                if (edge?.data?.aggregateCount) edge.data.onInspect();
                else inspect("edge", e.id);
              }}
              onNodeMouseEnter={hover.onNodeMouseEnter}
              onNodeMouseLeave={hover.onLeave}
              onEdgeMouseEnter={hover.onEdgeMouseEnter}
              onEdgeMouseLeave={hover.onLeave}
              onPaneClick={() => {
                if (expandedId) setExpandedId(null);
                else if (dockMode === "inspector") closeInspector();
              }}
              onInit={() => setFlowReady(true)}
              fitView={!growing && !morph.handoff}
              defaultViewport={morph.handoff?.viewport}
              fitViewOptions={{ padding: fitPadding, ...fitZoom }}
              panOnScroll
              panOnScrollSpeed={1}
              zoomOnScroll={false}
              zoomOnPinch
              minZoom={0.15}
              maxZoom={1.8}
              nodesConnectable={false}
              // Each card's inspect button and each thread's label button are
              // the keyboard stops; the wrappers would add a second, unstyled
              // stop per card and thread.
              nodesFocusable={false}
              edgesFocusable={false}
              deleteKeyCode={null}
              proOptions={{ hideAttribution: true }}
            >
              <Controls
                position="bottom-right"
                showInteractive={false}
                fitViewOptions={{ padding: fitPadding, ...fitZoom }}
              >
                <ZoomReadout />
              </Controls>
              {!storyMode && <CanvasMinimap frameNodes={nodes} />}
              <ZoomLevelWatcher onFarChange={setFarZoom} />
            </ReactFlow>
            {story && !growing && (
              <div
                className="board-view-switch"
                role="group"
                aria-label="Board view"
              >
                <button
                  type="button"
                  aria-pressed={storyMode}
                  title={`${story.reason} ${storyVisibleIds.size - groups.length} of ${data.nodes.length} cards on the board.`}
                  onClick={() => switchView("story")}
                >
                  <Focus size={14} aria-hidden="true" /> Story
                  <span className="board-view-count">
                    {storyVisibleIds.size - groups.length}
                  </span>
                </button>
                <button
                  type="button"
                  aria-pressed={!storyMode}
                  onClick={() => switchView("full")}
                >
                  <Network size={14} aria-hidden="true" /> Full graph
                  <span className="board-view-count">{data.nodes.length}</span>
                </button>
              </div>
            )}
            {search.trim() && (
              <div className="search-feedback" role="status">
                {matchingNodes.length
                  ? `${matchingNodes.length} matching pin${matchingNodes.length === 1 ? "" : "s"}. Other pins are dimmed.`
                  : "No matching evidence. Try a name, device, or location."}
                {hiddenMatches.length > 0 && (
                  <>
                    {" "}
                    {hiddenMatches.length} folded into groups.{" "}
                    <button
                      type="button"
                      className="search-feedback-action"
                      onClick={() => {
                        const ids = hiddenMatches.slice(0, 12);
                        revealCards(ids);
                        fitCards(ids, 120);
                      }}
                    >
                      Show {hiddenMatches.length > 12 ? "first 12" : "them"}
                    </button>
                  </>
                )}
              </div>
            )}
            <BoardLegend
              nodes={data.nodes}
              edges={data.edges}
              yield={dockMode !== "closed"}
            />
          </div>
        </div>
        <ReviewDock
          data={data}
          headline={headline}
          dockMode={dockMode}
          returnMode={returnMode}
          tab={tab}
          selection={selection}
          active={active}
          dockRef={dockRef}
          analysisRef={analysisRef}
          onClose={() => {
            setSelection(null);
            setDockMode("closed");
            resetBoardView();
            focusAnalysisEntry();
          }}
          onSelectTab={selectDockTab}
          onInspect={inspect}
          onSelect={setSelection}
          onCloseInspector={closeInspector}
          onOpenSource={(sourceId) =>
            onOpenSource(sourceId, toFindingSelection(selection))
          }
          onFocusOnBoard={(sel) => {
            const targetNodes = getNodesForSelection(sel, data);
            if (targetNodes.size > 0)
              focusTarget(targetNodes, { dockOpen: true });
          }}
        />
      </div>
    </>
  );
}

export function Board(
  props: BoardCanvasProps & {
    /** Run panel from the replay, mounted beside the Ask widget. */
    hud?: ReactNode;
    caseReady?: boolean;
    onAskQuestion: () => void;
  },
) {
  return (
    <>
      <ReactFlowProvider>
        <BoardCanvas {...props} />
      </ReactFlowProvider>
      {props.hud}
      <AskWidget
        caseId={props.data.id}
        enabled={props.caseReady}
        onAsk={props.onAskQuestion}
      />
    </>
  );
}

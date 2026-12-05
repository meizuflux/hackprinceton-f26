import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  applyNodeChanges,
  useNodesState,
  type Node,
  type NodeChange,
  type ReactFlowInstance,
} from "@xyflow/react";
import type { CaseData } from "../api/types";
import type { getStoryPadding } from "./board-focus";
import { settlePinMoves, type Pin, type Point } from "./board-layout";
import {
  STORY_CARD,
  STORY_EXPANDED,
  STORY_GROUP,
  STORY_HERO,
  buildStoryGroups,
  hiddenNeighbours,
  isGroupId,
  layoutStory,
  placeAround,
  resolveStory,
  revealAnchor,
} from "./board-story";

/** Story-view node state; card content is read from the case at render. */
type StoryNodeState = { arriveFrom?: Point };

const centreOf = (node: {
  position: Point;
  width?: number;
  height?: number;
}): Point => ({
  x: node.position.x + (node.width ?? 0) / 2,
  y: node.position.y + (node.height ?? 0) / 2,
});

/** Decides whether an async case update changed the story structure and whether view mode should switch. */
export function resolveStoryTransition(
  previousKey: string,
  nextKey: string,
  hasStory: boolean,
): { changed: boolean; nextViewMode?: "story" | "full" } {
  if (previousKey === nextKey) return { changed: false };
  if (!hasStory) return { changed: true, nextViewMode: "full" };
  return {
    changed: true,
    nextViewMode: previousKey.startsWith("[null") ? "story" : undefined,
  };
}

/** Owns the story view's card positions, expansion and folded groups. */
export function useStoryBoard({
  data,
  growing,
  fitView,
  storyPadding,
}: {
  data: CaseData;
  growing: boolean;
  fitView: ReactFlowInstance["fitView"];
  storyPadding: () => ReturnType<typeof getStoryPadding>;
}) {
  // Story view: the backend's opening selection, with the rest of the board
  // folded into presentation-only group cards.
  const story = useMemo(() => resolveStory(data), [data]);
  const groups = useMemo(
    () =>
      story ? buildStoryGroups(data.nodes, data.edges, story.nodeIds) : [],
    [data, story],
  );
  const storyStateKey = useMemo(
    () =>
      JSON.stringify([
        story?.centerId ?? null,
        story?.nodeIds ?? [],
        groups.map((group) => [group.id, group.memberIds]),
      ]),
    [story, groups],
  );
  const groupById = useMemo(
    () => new Map(groups.map((group) => [group.id, group])),
    [groups],
  );
  const nodeById = useMemo(
    () => new Map(data.nodes.map((node) => [node.id, node])),
    [data],
  );
  const sourceById = useMemo(
    () => new Map(data.sources.map((source) => [source.id, source])),
    [data],
  );
  const [viewMode, setViewMode] = useState<"story" | "full">(
    story ? "story" : "full",
  );
  // A running replay grows the full layout; the story view takes over once the run has finished.
  const storyMode = viewMode === "story" && story !== null && !growing;
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const storyPin = useCallback(
    (id: string, position: Point, arriveFrom?: Point): Node<StoryNodeState> => {
      const size = isGroupId(id)
        ? STORY_GROUP
        : id === story?.centerId
          ? STORY_HERO
          : STORY_CARD;
      return {
        id,
        type: isGroupId(id) ? "storyGroup" : "storyCard",
        position,
        width: size.width,
        height: size.height,
        data: arriveFrom ? { arriveFrom } : {},
      };
    },
    [story],
  );
  const initialStoryNodes = useMemo(
    () =>
      story
        ? Array.from(layoutStory(story, data.edges, groups), ([id, point]) =>
            storyPin(id, point),
          )
        : [],
    [story, data.edges, groups, storyPin],
  );
  const [storyNodes, setStoryNodes] =
    useNodesState<Node<StoryNodeState>>(initialStoryNodes);
  const previousStoryKey = useRef(storyStateKey);
  useEffect(() => {
    const transition = resolveStoryTransition(
      previousStoryKey.current,
      storyStateKey,
      story !== null,
    );
    if (!transition.changed) return;
    previousStoryKey.current = storyStateKey;
    window.clearTimeout(arrivalTimer.current);
    setStoryNodes(initialStoryNodes);
    setExpandedId(null);
    if (transition.nextViewMode) setViewMode(transition.nextViewMode);
  }, [storyStateKey, story, initialStoryNodes, setStoryNodes]);
  const storyNodesRef = useRef(storyNodes);
  storyNodesRef.current = storyNodes;
  const expandedRef = useRef(expandedId);
  expandedRef.current = expandedId;
  const storyVisibleIds = useMemo(
    () => new Set(storyNodes.map((node) => node.id)),
    [storyNodes],
  );
  const arrivalTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(arrivalTimer.current), []);

  /** Puts hidden cards on the story board beside a linked visible card, animating out of it. */
  const revealCards = useCallback(
    (ids: string[], anchorId?: string) => {
      if (!story || ids.length === 0) return;
      setStoryNodes((current) => {
        const present = new Set(current.map((node) => node.id));
        const fresh = ids.filter((id) => !present.has(id) && nodeById.has(id));
        if (!fresh.length) return current;
        const centre = current.find((node) => node.id === story.centerId);
        const away = centre ? centreOf(centre) : { x: 0, y: 0 };
        const obstacles: Pin[] = current.map((node) =>
          node.id === expandedRef.current
            ? {
                id: node.id,
                position: {
                  x:
                    node.position.x -
                    (STORY_EXPANDED.width - (node.width ?? 0)) / 2,
                  y: node.position.y,
                },
                ...STORY_EXPANDED,
              }
            : {
                id: node.id,
                position: node.position,
                width: node.width,
                height: node.height,
              },
        );
        const byAnchor = new Map<string, string[]>();
        for (const id of fresh) {
          const anchor =
            anchorId ??
            revealAnchor(id, data.edges, present, groups) ??
            story.centerId;
          byAnchor.set(anchor, [...(byAnchor.get(anchor) ?? []), id]);
        }
        const added: Node<StoryNodeState>[] = [];
        for (const [anchor, list] of byAnchor) {
          const anchorNode = current.find((node) => node.id === anchor);
          if (!anchorNode) continue;
          const spots = placeAround(
            {
              id: anchor,
              position: anchorNode.position,
              width: anchorNode.width,
              height: anchorNode.height,
            },
            list.map((id) => ({ id, ...STORY_CARD })),
            [
              ...obstacles,
              ...added.map((node) => ({
                id: node.id,
                position: node.position,
                ...STORY_CARD,
              })),
            ],
            away,
          );
          const from = centreOf(anchorNode);
          for (const id of list) {
            const spot = spots.get(id)!;
            added.push(
              storyPin(id, spot, {
                x: from.x - (spot.x + STORY_CARD.width / 2),
                y: from.y - (spot.y + STORY_CARD.height / 2),
              }),
            );
          }
        }
        return [...current, ...added];
      });
      window.clearTimeout(arrivalTimer.current);
      arrivalTimer.current = window.setTimeout(
        () =>
          setStoryNodes((current) =>
            current.map((node) =>
              node.data.arriveFrom ? { ...node, data: {} } : node,
            ),
          ),
        900,
      );
    },
    [story, nodeById, data.edges, groups, storyPin, setStoryNodes],
  );
  const hideCards = useCallback(
    (ids: string[]) => {
      const hide = new Set(ids.filter((id) => !story?.nodeIds.includes(id)));
      setStoryNodes((current) => current.filter((node) => !hide.has(node.id)));
      setExpandedId((current) =>
        current && hide.has(current) ? null : current,
      );
    },
    [story, setStoryNodes],
  );
  const fitCards = useCallback(
    (ids: string[], delay = 80) => {
      window.setTimeout(
        () =>
          requestAnimationFrame(() => {
            try {
              fitView({
                nodes: ids.map((id) => ({ id })),
                padding: storyPadding(),
                duration: 650,
                minZoom: 0.4,
                maxZoom: 1,
              });
            } catch {
              // Graceful fallback
            }
          }),
        delay,
      );
    },
    [fitView, storyPadding],
  );
  /** Fans a group's hidden cards out around it, or folds them all back. */
  const toggleGroup = useCallback(
    (groupId: string) => {
      const group = groupById.get(groupId);
      if (!group) return;
      const visible = new Set(storyNodesRef.current.map((node) => node.id));
      const hidden = group.memberIds.filter((id) => !visible.has(id));
      if (hidden.length) {
        revealCards(hidden, groupId);
        fitCards([groupId, ...group.memberIds]);
      } else {
        hideCards(group.memberIds);
        // Settle the view back on what is left.
        fitCards(
          [...visible].filter(
            (id) =>
              !group.memberIds.includes(id) || story?.nodeIds.includes(id),
          ),
        );
      }
    },
    [groupById, story, revealCards, hideCards, fitCards],
  );
  const showConnections = useCallback(
    (id: string) => {
      const visible = new Set(storyNodesRef.current.map((node) => node.id));
      const hidden = hiddenNeighbours(id, data.edges, visible);
      if (!hidden.length) return;
      revealCards(hidden, id);
      fitCards([id, ...hidden]);
    },
    [data.edges, revealCards, fitCards],
  );
  /** An aggregate thread opens the hidden cards it stands for, beside its card. */
  const openAggregate = useCallback(
    (source: string, edgeIds: string[]) => {
      const ids = edgeIds.flatMap((edgeId) => {
        const edge = data.edges.find((entry) => entry.id === edgeId);
        if (!edge) return [];
        return [edge.source === source ? edge.target : edge.source];
      });
      revealCards(ids, source);
      fitCards([source, ...ids]);
    },
    [data.edges, revealCards, fitCards],
  );
  const storyModeRef = useRef(storyMode);
  storyModeRef.current = storyMode;
  const onStoryNodesChange = useCallback(
    (changes: NodeChange<Node<StoryNodeState>>[]) => {
      setStoryNodes((current) => {
        const next = applyNodeChanges(changes, current);
        const settledIds = changes.flatMap((change) =>
          change.type === "position" && !change.dragging ? [change.id] : [],
        );
        return settledIds.length ? settlePinMoves(next, settledIds) : next;
      });
    },
    [setStoryNodes],
  );
  return {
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
  };
}

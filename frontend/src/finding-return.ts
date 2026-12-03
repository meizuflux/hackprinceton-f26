import type { CaseData } from "./api/types";

/** Board inspector selections that name a finding, rather than a bare source. */
export const findingKinds = [
  "node",
  "edge",
  "gap",
  "insight",
  "suggestion",
  "contradiction",
] as const;
export type FindingKind = (typeof findingKinds)[number];

/** The finding a raw-evidence visit came from, kept with that history entry. */
export interface FindingSelection {
  kind: FindingKind;
  id: string;
  sourceId?: string;
}

interface FindingReturnEntry {
  caseId: string;
  selection: FindingSelection;
}

/** History-state key for a raw-evidence visit opened from a finding. */
export const findingReturnKey = "mapletraceFindingReturn";

function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/** Accepts only the inspector selections that can represent a finding. */
export function toFindingSelection(
  value: { kind: string; id: string; sourceId?: string } | null | undefined,
): FindingSelection | undefined {
  if (!value || !isText(value.id)) return undefined;
  if (!findingKinds.includes(value.kind as FindingKind)) return undefined;
  return {
    kind: value.kind as FindingKind,
    id: value.id,
    ...(isText(value.sourceId) ? { sourceId: value.sourceId } : {}),
  };
}

/** The state to attach when opening raw evidence from a finding. */
export function findingReturnState(
  caseId: string,
  selection: FindingSelection,
): { [findingReturnKey]: FindingReturnEntry } {
  return { [findingReturnKey]: { caseId, selection } };
}

/** Reads a provenance marker, ignoring other history state and other cases. */
export function readFindingReturn(
  state: unknown,
  caseId: string,
): FindingSelection | undefined {
  if (!state || typeof state !== "object") return undefined;
  const entry = (state as Record<string, unknown>)[findingReturnKey];
  if (!entry || typeof entry !== "object") return undefined;
  const { caseId: originCase, selection } = entry as {
    caseId?: unknown;
    selection?: unknown;
  };
  if (originCase !== caseId) return undefined;
  return toFindingSelection(
    selection as { kind: string; id: string; sourceId?: string } | null,
  );
}

/** Whether the board already shows this finding with the same selected source. */
export function sameFindingSelection(
  left: { kind: string; id: string; sourceId?: string } | null | undefined,
  right: { kind: string; id: string; sourceId?: string } | null | undefined,
): boolean {
  return Boolean(
    left &&
    right &&
    left.kind === right.kind &&
    left.id === right.id &&
    left.sourceId === right.sourceId,
  );
}

/** Whether the loaded case still contains the finding the marker points at. */
export function caseHasFinding(
  data: CaseData,
  selection: FindingSelection,
): boolean {
  switch (selection.kind) {
    case "node":
      return data.nodes.some((item) => item.id === selection.id);
    case "edge":
      return data.edges.some((item) => item.id === selection.id);
    case "gap":
      return data.gaps.some((item) => item.id === selection.id);
    case "insight":
      return data.insights.some((item) => item.id === selection.id);
    case "suggestion":
      return data.suggestions.some((item) => item.id === selection.id);
    case "contradiction":
      return (data.contradictions ?? []).some(
        (item) => item.id === selection.id,
      );
  }
}

import { useCallback, useEffect, useState } from "react";
import {
  findingReturnState,
  readFindingReturn,
  type FindingSelection,
} from "./finding-return";

export type WorkspaceView =
  "board" | "files" | "insights" | "evidence" | "chat" | "audit";

/** Insights subsections: open questions, what records show, what analysis infers. */
export const insightsTabs = ["questions", "evidence", "inferences"] as const;
export type InsightsTab = (typeof insightsTabs)[number];

export type AppRoute =
  | { kind: "welcome" }
  | { kind: "projects" }
  | { kind: "new-project" }
  | {
      kind: "case";
      caseId: string;
      view?: WorkspaceView;
      sourceId?: string;
      insightsTab?: InsightsTab;
      /** Present when this evidence entry was opened from a board finding. */
      findingReturn?: FindingSelection;
    }
  | { kind: "not-found" };

/** Parse only the routes supported by the prototype. Case existence is checked against CaseApi data. */
export function parseRoute(pathname: string): AppRoute {
  if (pathname === "/") return { kind: "welcome" };
  if (/^\/projects\/?$/.test(pathname)) return { kind: "projects" };
  if (/^\/projects\/new\/?$/.test(pathname)) return { kind: "new-project" };

  const match =
    /^\/cases\/([^/]+)(?:\/(evidence|files|insights|chat|audit)(?:\/([^/]+))?)?\/?$/.exec(
      pathname,
    );
  if (!match) return { kind: "not-found" };

  let caseId: string;
  try {
    caseId = decodeURIComponent(match[1]);
  } catch {
    return { kind: "not-found" };
  }
  if (
    !caseId ||
    caseId === "." ||
    caseId === ".." ||
    /[\u0000-\u001f\u007f/\\]/.test(caseId)
  ) {
    return { kind: "not-found" };
  }
  const view = match[2] as WorkspaceView | undefined;
  if (match[3] && view === "insights") {
    const tab = match[3] as InsightsTab;
    if (!insightsTabs.includes(tab)) return { kind: "not-found" };
    return { kind: "case", caseId, view, insightsTab: tab };
  }
  if (match[3] && view !== "evidence") return { kind: "not-found" };
  let sourceId: string | undefined;
  if (match[3]) {
    try {
      sourceId = decodeURIComponent(match[3]);
    } catch {
      return { kind: "not-found" };
    }
    if (!isSafeSegment(sourceId)) return { kind: "not-found" };
  }
  return {
    kind: "case",
    caseId,
    ...(view ? { view } : {}),
    ...(sourceId ? { sourceId } : {}),
  };
}

function isSafeSegment(value: string): boolean {
  return (
    !!value &&
    value !== "." &&
    value !== ".." &&
    !/[\u0000-\u001f\u007f/\\]/.test(value)
  );
}

export function casePath(
  caseId: string,
  view: WorkspaceView = "board",
  sourceId?: string,
): string {
  if (!isSafeSegment(caseId)) {
    throw new Error("Case ID must be a non-empty path segment");
  }
  if (
    sourceId !== undefined &&
    (view !== "evidence" || !isSafeSegment(sourceId))
  ) {
    throw new Error(
      "Source links require a safe source ID and the evidence view",
    );
  }
  return `/cases/${encodeURIComponent(caseId)}${view === "board" ? "" : `/${view}`}${sourceId ? `/${encodeURIComponent(sourceId)}` : ""}`;
}

export function insightsPath(caseId: string, tab: InsightsTab): string {
  if (!insightsTabs.includes(tab))
    throw new Error(`Unknown insights tab: ${tab}`);
  return `${casePath(caseId, "insights")}/${tab}`;
}

export interface NavigateOptions {
  replace?: boolean;
  /** Marks this evidence visit as opened from a board finding. */
  findingReturn?: FindingSelection;
}

/**
 * Adds a finding marker only to an evidence route whose history entry carries one for
 * this case. Other routes and direct raw URLs never gain a return affordance.
 */
export function routeWithFindingReturn(
  route: AppRoute,
  state: unknown,
): AppRoute {
  if (route.kind !== "case" || route.view !== "evidence" || !route.sourceId)
    return route;
  const findingReturn = readFindingReturn(state, route.caseId);
  return findingReturn ? { ...route, findingReturn } : route;
}

function routeFromLocation(): AppRoute {
  if (typeof window === "undefined") return { kind: "welcome" };
  return routeWithFindingReturn(
    parseRoute(window.location.pathname),
    window.history.state,
  );
}

/** Minimal browser-history router; URLs remain the source of truth for back/forward and reloads. */
export function useRouter() {
  const [route, setRoute] = useState<AppRoute>(routeFromLocation);

  useEffect(() => {
    const syncRoute = () => setRoute(routeFromLocation());
    window.addEventListener("popstate", syncRoute);
    return () => window.removeEventListener("popstate", syncRoute);
  }, []);

  const navigate = useCallback(
    (path: string, options: NavigateOptions = {}) => {
      const next = parseRoute(path);
      if (next.kind === "not-found")
        throw new Error(`Unsupported application route: ${path}`);
      const destination: AppRoute =
        next.kind === "case" &&
        next.view === "evidence" &&
        next.sourceId &&
        options.findingReturn
          ? { ...next, findingReturn: options.findingReturn }
          : next;
      const state =
        destination.kind === "case" && destination.findingReturn
          ? findingReturnState(destination.caseId, destination.findingReturn)
          : null;
      if (options.replace) window.history.replaceState(state, "", path);
      else window.history.pushState(state, "", path);
      setRoute(destination);
    },
    [],
  );

  return { route, navigate };
}

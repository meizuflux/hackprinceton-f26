import { LoaderCircle } from "lucide-react";
import type { CaseData } from "../api/types";
import { UPLOADS_ENABLED } from "../config";
import type { SessionProject } from "../onboarding/Onboarding";
import { ReplayedCase } from "../replay/ReplayedCase";
import { casePath, type AppRoute, type NavigateOptions } from "../routing";
import { Board } from "./Board";
import { CaseWorkspace } from "./CaseWorkspace";
import { ErrorBoundary, ErrorFallback } from "./ErrorBoundary";
import type { Selection } from "./Inspector";
import { WorkspaceNavigation } from "./WorkspaceNavigation";

export function WorkspaceRoute({
  route,
  navigate,
  data,
  opening,
  notReady,
  notFound,
  error,
  onRetry,
  onCaseFailed,
  projects,
  projectName,
  focusSelection,
  onFocusSelection,
}: {
  route: Extract<AppRoute, { kind: "case" | "not-found" }>;
  navigate: (path: string, options?: NavigateOptions) => void;
  data: CaseData | undefined;
  opening: boolean;
  notReady: boolean;
  notFound: boolean;
  error: Error | null;
  onRetry: () => void;
  /** Called once the trace reports a terminal failure, so the caller can stop polling. */
  onCaseFailed: () => void;
  projects: SessionProject[];
  projectName: string | undefined;
  focusSelection: Selection | null;
  onFocusSelection: (selection: Selection | null) => void;
}) {
  return (
    <div className="app-shell">
      {(route.kind !== "case" ||
        opening ||
        notFound ||
        (!!error && !notReady)) && (
        <WorkspaceNavigation
          navigate={navigate}
          projects={projects}
          activeCaseId={route.kind === "case" ? route.caseId : undefined}
        />
      )}
      <main className="workspace-main">
        {route.kind === "not-found" || notFound ? (
          <div className="center-state">
            <h2>
              {route.kind === "not-found" ? "Page not found" : "Case not found"}
            </h2>
            <button
              className="button button-primary"
              onClick={() => navigate("/")}
            >
              Go home
            </button>
          </div>
        ) : opening ? (
          <div className="center-state">
            <LoaderCircle className="spin" />
            <h2>Opening evidence workspace…</h2>
          </div>
        ) : error && !notReady ? (
          <div className="center-state">
            <h2>Couldn’t load the case</h2>
            <p>{error.message}</p>
            <div className="center-state-actions">
              <button className="button button-primary" onClick={onRetry}>
                Try again
              </button>
              <button
                className="button button-secondary"
                onClick={() => navigate("/projects")}
              >
                Back to projects
              </button>
            </div>
          </div>
        ) : (
          <ErrorBoundary
            key={route.caseId}
            fallback={(retry) => (
              <ErrorFallback
                title="This case could not be displayed"
                detail="The case data arrived, but the workspace failed to render. Your evidence is unchanged."
                onRetry={retry}
              />
            )}
          >
            <ReplayedCase
              caseId={route.caseId}
              data={data}
              title={projectName ?? route.caseId}
              onProjects={() => navigate("/projects")}
              onRetry={onRetry}
              onFailed={onCaseFailed}
              onNewProject={
                UPLOADS_ENABLED ? () => navigate("/projects/new") : undefined
              }
              fallback={
                <div className="center-state">
                  <h2>This case is still being analysed</h2>
                  <div className="center-state-actions">
                    <button className="button button-primary" onClick={onRetry}>
                      Check again
                    </button>
                    <button
                      className="button button-secondary"
                      onClick={() => navigate("/projects")}
                    >
                      Back to projects
                    </button>
                  </div>
                </div>
              }
            >
              {(shown, context) => (
                <CaseWorkspace
                  key={route.caseId}
                  data={shown}
                  caseReady={context.caseReady}
                  view={route.view ?? "board"}
                  sourceId={route.sourceId}
                  insightsTab={route.insightsTab}
                  findingReturn={route.findingReturn}
                  navigate={navigate}
                  onFocusOnBoard={(selection) => {
                    onFocusSelection(selection);
                    if (route.view) navigate(casePath(route.caseId));
                  }}
                  projectName={projectName}
                >
                  <Board
                    // The story is laid out from complete data, so the board starts afresh when a replay ends.
                    key={context.growing ? "replay-growing" : "settled"}
                    layoutData={context.layoutData}
                    growing={context.growing}
                    caseReady={context.caseReady}
                    hud={context.hud}
                    data={shown}
                    active={!route.view}
                    focusSelection={focusSelection}
                    onClearFocusSelection={() => onFocusSelection(null)}
                    projectName={projectName}
                    onAskQuestion={() =>
                      navigate(casePath(route.caseId, "chat"))
                    }
                    onOpenSource={(sourceId, fromFinding) =>
                      navigate(
                        casePath(route.caseId, "evidence", sourceId),
                        fromFinding
                          ? { findingReturn: fromFinding }
                          : undefined,
                      )
                    }
                  />
                </CaseWorkspace>
              )}
            </ReplayedCase>
          </ErrorBoundary>
        )}
      </main>
    </div>
  );
}

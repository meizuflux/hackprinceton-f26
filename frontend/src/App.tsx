import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api/client";
import { isApiError } from "./api/http";
import { loadRetryDelay, shouldRetryLoad } from "./api/retry";
import type { Selection } from "./components/Inspector";
import {
  Landing,
  ProjectManager,
  type SessionProject,
} from "./onboarding/Onboarding";
import { UploadModal } from "./onboarding/UploadModal";
import { caseOpenFailure, loadDemoCase } from "./onboarding/demo-open";
import { useCaseUpload } from "./onboarding/useCaseUpload";
import { replayRequested, requestReplay } from "./replay/intent";
import { casePath, useRouter, type AppRoute } from "./routing";

const WorkspaceRoute = lazy(() =>
  import("./components/WorkspaceRoute").then((module) => ({
    default: module.WorkspaceRoute,
  })),
);

/** Only active case routes fetch GET /case; landing and project routes must not. */
export function shouldFetchCase(kind: AppRoute["kind"]): boolean {
  return kind === "case";
}

export default function App() {
  const { route, navigate } = useRouter();
  const queryClient = useQueryClient();
  const [openingCase, setOpeningCase] = useState(false);
  const openingCaseRef = useRef(false);
  const [demoError, setDemoError] = useState("");
  const [focusSelection, setFocusSelection] = useState<Selection | null>(null);
  const [failedCaseId, setFailedCaseId] = useState<string | null>(null);
  const uploadOpen = route.kind === "new-project";
  const [projects, setProjects] = useState<SessionProject[]>([]);
  const { projectName, error, setError, closeUpload, modalProps } =
    useCaseUpload({
      open: uploadOpen,
      onClose: () => navigate("/projects", { replace: true }),
      onLiveUpload: ({ caseId, name }) => {
        requestReplay(caseId);
        setProjects((current) => [
          { caseId, name },
          ...current.filter((p) => p.caseId !== caseId),
        ]);
        void queryClient.invalidateQueries({ queryKey: ["cases"] });
        navigate(casePath(caseId));
      },
    });
  const routeCaseId = route.kind === "case" ? route.caseId : undefined;
  const markCaseFailed = useCallback(() => {
    if (routeCaseId) setFailedCaseId(routeCaseId);
  }, [routeCaseId]);
  const caseQuery = useQuery({
    queryKey: ["case", routeCaseId ?? "latest"],
    queryFn: () => api.getCase(routeCaseId),
    enabled: shouldFetchCase(route.kind),
    retry: (count, error) => shouldRetryLoad(count, error),
    retryDelay: loadRetryDelay,
    // A case opened while its import still runs becomes loadable when it finishes.
    refetchInterval: (query) =>
      isApiError(query.state.error, "not_ready") && routeCaseId !== failedCaseId
        ? 1500
        : false,
  });
  const casesQuery = useQuery({
    queryKey: ["cases"],
    queryFn: () => api.listCases(),
    enabled: api.mode === "live" && route.kind !== "welcome",
    retry: (count, error) => shouldRetryLoad(count, error),
    retryDelay: loadRetryDelay,
  });
  const projectsError =
    casesQuery.isError || casesQuery.isRefetchError
      ? casesQuery.error instanceof Error
        ? casesQuery.error.message
        : "The case service is unreachable."
      : undefined;
  const caseNotReady = isApiError(caseQuery.error, "not_ready");
  // A query with no data goes back to "pending" on every refetch. While an import runs, those
  // refetches must not swap the board for the opening spinner: that remounts the replay and
  // restarts it, so the run would never be seen growing. Once a case has answered "not ready"
  // (or opened to replay), keep the board mounted until its data arrives.
  const awaitingRunRef = useRef<string | null>(null);
  if (routeCaseId && (caseNotReady || replayRequested(routeCaseId)))
    awaitingRunRef.current = routeCaseId;
  const caseOpening =
    caseQuery.isPending &&
    !(routeCaseId && awaitingRunRef.current === routeCaseId);
  const caseNotFound =
    route.kind === "case" &&
    ((caseQuery.data !== undefined && caseQuery.data.id !== route.caseId) ||
      isApiError(caseQuery.error, "case_not_found") ||
      isApiError(caseQuery.error, "bad_case_id"));
  const listedProjects = useMemo(() => {
    const listed = (casesQuery.data ?? [])
      .filter((entry) => entry.ready)
      .map((entry) => ({ caseId: entry.caseId, name: entry.title }));
    return [
      ...projects,
      ...listed.filter(
        (entry) => !projects.some((project) => project.caseId === entry.caseId),
      ),
    ];
  }, [projects, casesQuery.data]);
  useEffect(() => {
    if (route.kind !== "case" || caseQuery.data?.id !== route.caseId) return;
    const data = caseQuery.data;
    setProjects((current) =>
      current.some((project) => project.caseId === data.id)
        ? current
        : [...current, { caseId: data.id, name: data.title }],
    );
  }, [route, caseQuery.data]);
  /** Opens a case by ID, or the demo case when no ID is given. */
  async function openCase(requestedId?: string) {
    // A ref, not `openingCase`, so a double click in one tick cannot start two requests.
    if (openingCaseRef.current) return;
    openingCaseRef.current = true;
    setDemoError("");
    setError("");
    setOpeningCase(true);
    try {
      const data = await loadDemoCase(requestedId, {
        openDemo: () => api.openDemo(),
        getCase: (caseId) =>
          queryClient.fetchQuery({
            queryKey: ["case", caseId],
            queryFn: () => api.getCase(caseId),
          }),
        isLive: api.mode === "live",
        // The demo opens on an empty map and replays its recorded run.
        requestReplay,
      });
      queryClient.setQueryData(["case", data.id], data);
      void queryClient.invalidateQueries({ queryKey: ["cases"] });
      setProjects((current) => [
        { caseId: data.id, name: projectName.trim() || data.title },
        ...current.filter((p) => p.caseId !== data.id),
      ]);
      if (uploadOpen) closeUpload();
      if (route.kind !== "case" || route.caseId !== data.id)
        navigate(casePath(data.id));
    } catch (e) {
      const failure = caseOpenFailure(requestedId, e);
      if (failure.target === "upload") setError(failure.message);
      else setDemoError(failure.message);
    } finally {
      openingCaseRef.current = false;
      setOpeningCase(false);
    }
  }
  if (route.kind === "welcome")
    return (
      <Landing
        navigate={navigate}
        onDemo={() => void openCase()}
        opening={openingCase}
        error={demoError}
        caseData={caseQuery.data}
      />
    );
  return (
    <>
      {route.kind === "projects" || route.kind === "new-project" ? (
        <ProjectManager
          data={caseQuery.data}
          projects={listedProjects}
          projectsError={projectsError}
          projectsLoading={api.mode === "live" && casesQuery.isPending}
          projectsRetrying={
            casesQuery.isFetching && projectsError !== undefined
          }
          onRetryProjects={() => {
            if (!casesQuery.isFetching)
              void casesQuery.refetch({ cancelRefetch: false });
          }}
          persistent={api.mode === "live"}
          navigate={navigate}
          onDemo={() => void openCase()}
          opening={openingCase}
          // An upload failure is the active error while its dialog is open; a
          // stale demo message must not mask it.
          error={error || demoError}
        />
      ) : (
        <Suspense
          fallback={
            <main
              className="workspace-loading"
              role="status"
              aria-live="polite"
            >
              Loading workspace…
            </main>
          }
        >
          <WorkspaceRoute
            route={route}
            navigate={navigate}
            data={caseQuery.data}
            opening={caseOpening}
            notReady={caseNotReady}
            notFound={caseNotFound}
            error={caseQuery.error}
            onRetry={() => void caseQuery.refetch()}
            onCaseFailed={markCaseFailed}
            projects={listedProjects}
            projectName={
              projects.find((project) => project.caseId === routeCaseId)?.name
            }
            focusSelection={focusSelection}
            onFocusSelection={setFocusSelection}
          />
        </Suspense>
      )}
      {uploadOpen && (
        <UploadModal
          {...modalProps}
          openingCase={openingCase}
          onOpenCase={(caseId) => void openCase(caseId)}
        />
      )}
    </>
  );
}

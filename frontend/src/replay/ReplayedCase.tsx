import { useEffect, useMemo, type ReactNode } from "react";
import { isMock } from "../api/client";
import type { CaseData } from "../api/types";
import { FailedRun } from "./FailedRun";
import { ReplayHud } from "./ReplayHud";
import { emptyCase, revealCase } from "./reveal";
import { useReplay } from "./useReplay";

export interface ReplayContext {
  /** The full case, for layout: revealed cards keep their final positions. */
  layoutData: CaseData;
  hud: ReactNode;
  /** The board is filling in as the clock advances. */
  growing: boolean;
  /** True after the backend has published the case data (including empty cases). */
  caseReady: boolean;
}

/**
 * Runs the replay for a case and hands the children the case as revealed so
 * far. `data` is undefined while a live run has not produced the board yet.
 */
export function ReplayedCase({
  caseId,
  data,
  title,
  fallback,
  onProjects,
  onRetry,
  onNewProject,
  onFailed,
  children,
}: {
  caseId: string;
  data: CaseData | undefined;
  title: string;
  fallback: ReactNode;
  /** Recovery actions for a terminal failed run. */
  onProjects?: () => void;
  onRetry?: () => void;
  onNewProject?: () => void;
  /** Called once the trace reports a terminal failure, so the caller can stop polling. */
  onFailed?: () => void;
  children: (shown: CaseData, context: ReplayContext) => ReactNode;
}) {
  const replay = useReplay(caseId, !isMock);
  const failed = replay.failed;
  useEffect(() => {
    if (failed) onFailed?.();
  }, [failed, onFailed]);
  const base = useMemo(
    () => data ?? emptyCase(caseId, title),
    [data, caseId, title],
  );
  const shown = useMemo(
    () => (replay.filtering ? revealCase(base, replay.progress) : base),
    [base, replay.filtering, replay.progress],
  );
  if (replay.failed && !data)
    return (
      <FailedRun
        message={replay.failureMessage}
        onProjects={onProjects}
        onRetry={onRetry}
        onNewProject={onNewProject}
      />
    );
  if (!data && replay.mode === "none") return <>{fallback}</>;
  return (
    <>
      {children(shown, {
        layoutData: base,
        hud:
          replay.mode === "none" ? null : (
            <ReplayHud replay={replay} onProjects={onProjects} />
          ),
        growing: replay.filtering && !replay.finished,
        caseReady: data !== undefined,
      })}
    </>
  );
}

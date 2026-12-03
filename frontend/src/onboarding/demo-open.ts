import type { CaseData } from "../api/types";
import { isApiError } from "../api/http";
import { UPLOADS_ENABLED } from "../config";

/** The demo either fails on `POST /demo` or on the board fetch that follows it. */
export function demoErrorMessage(
  error: unknown,
  uploadsEnabled = UPLOADS_ENABLED,
): string {
  if (isApiError(error, "no_demo_snapshot")) {
    return uploadsEnabled
      ? "The demo case has not been prepared on this server. Upload a ZIP instead."
      : "The demo case is not available on this deployment. Try again later.";
  }
  if (error instanceof Error) {
    const message = error.message.trim();
    if (message) return message;
  }
  return "Could not open the demo case. Try again.";
}

/**
 * Names the surface that shows an open failure. Requested IDs come from the
 * upload dialog, whose error lives in `useCaseUpload`; only a demo open belongs
 * to the landing alert.
 */
export function caseOpenFailure(
  requestedId: string | undefined,
  error: unknown,
): { target: "upload"; message: string } | { target: "demo"; message: string } {
  return {
    target: requestedId === undefined ? "demo" : "upload",
    message: demoErrorMessage(error),
  };
}

/**
 * Opens the fixture or the prepared backend demo, then loads its board. Keeping
 * the replay request inside this step means a failed fetch still leaves the case
 * queued for replay when the investigator retries.
 */
export async function loadDemoCase(
  requestedId: string | undefined,
  source: {
    openDemo: () => Promise<string>;
    getCase: (caseId: string) => Promise<CaseData>;
    isLive: boolean;
    requestReplay: (caseId: string) => void;
  },
): Promise<CaseData> {
  const caseId = requestedId ?? (await source.openDemo());
  if (!requestedId && source.isLive) source.requestReplay(caseId);
  return source.getCase(caseId);
}

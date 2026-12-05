import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FailedRun } from "./FailedRun";
import { ReplayHud } from "./ReplayHud";
import { summarize } from "./trace";
import { traceStillRunning, type ReplayState } from "./useReplay";

const failedReplay: ReplayState = {
  mode: "replay",
  loading: false,
  filtering: true,
  timing: "recorded",
  status: "failed",
  events: [],
  shown: [],
  progress: summarize([]),
  clockMs: 0,
  endMs: 0,
  wallMs: 0,
  playing: false,
  speed: 1,
  finished: false,
  failed: true,
  failureMessage: "RuntimeError: ingest_zip: unknown archive",
  completedWatching: false,
  pace: undefined,
  setSpeed: () => {},
  togglePlaying: () => {},
  skipToEnd: () => {},
  restart: () => {},
};

describe("failed run", () => {
  it("treats a failed trace as terminal and stops polling", () => {
    expect(traceStillRunning("failed")).toBe(false);
    expect(traceStillRunning("ready")).toBe(false);
    expect(traceStillRunning("processing")).toBe(true);
  });

  it("renders the server's failure message with recovery actions", () => {
    const html = renderToStaticMarkup(
      <FailedRun
        message={failedReplay.failureMessage}
        onRetry={() => {}}
        onProjects={() => {}}
        onNewProject={() => {}}
      />,
    );
    expect(html).toContain("Analysis failed");
    expect(html).toContain("RuntimeError: ingest_zip: unknown archive");
    expect(html).toContain("Check again");
    expect(html).toContain("New project");
    expect(html).toContain("Back to projects");
    expect(html).not.toContain("still being analysed");
  });

  it("explains a failed run when the server sends no message", () => {
    const html = renderToStaticMarkup(<FailedRun />);
    expect(html).toContain("stopped before it produced an evidence board");
  });

  it("labels the run panel as failed instead of an empty replay", () => {
    const html = renderToStaticMarkup(<ReplayHud replay={failedReplay} />);
    expect(html).toContain("Run failed");
    expect(html).toContain("Analysis failed");
    expect(html).toContain("RuntimeError: ingest_zip: unknown archive");
    expect(html).not.toContain("Replay of recorded run");
  });

  it("keeps the failed label on the collapsed chip", () => {
    const html = renderToStaticMarkup(
      <ReplayHud replay={{ ...failedReplay, finished: true }} />,
    );
    expect(html).toContain("replay-chip");
    expect(html).toContain("Run failed");
  });

  it("renders unavailable timing cleanly without inventing a duration", () => {
    const noTiming: ReplayState = {
      ...failedReplay,
      failed: false,
      status: "ready",
      timing: null,
      loading: false,
      finished: false,
    };
    const expanded = renderToStaticMarkup(<ReplayHud replay={noTiming} />);
    expect(expanded).toContain("Timing: timing unavailable");
    expect(expanded).toContain("Run timing is unavailable.");

    const loading = renderToStaticMarkup(
      <ReplayHud replay={{ ...noTiming, loading: true }} />,
    );
    expect(loading).toContain("Loading run trace…");

    const chip = renderToStaticMarkup(
      <ReplayHud replay={{ ...noTiming, finished: true }} />,
    );
    expect(chip).toContain("replay-chip");
    expect(chip).not.toContain("0:00");
  });

  it("uses neutral Run copy for estimated finished runs", () => {
    const html = renderToStaticMarkup(
      <ReplayHud
        replay={{
          ...failedReplay,
          failed: false,
          status: "ready",
          timing: "estimated",
          endMs: 12_000,
          finished: false,
        }}
      />,
    );
    expect(html).toContain("Run 0:12");
    expect(html).not.toContain("Recorded run");
  });
});

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { EvidenceView } from "../api/types";
import { EvidenceFileViewer } from "./EvidenceFileViewer";

const baseView = (
  kind: EvidenceView["kind"],
  filename: string,
): EvidenceView => ({
  evidenceId: "EV-1",
  fileId: 1,
  path: `evidence/${filename}`,
  filename,
  sha256: "a".repeat(64),
  bytes: 1024,
  format: kind,
  evidenceType: "media",
  parseStatus: "parsed",
  manifestMatch: true,
  recordCount: 1,
  kind,
  mediaType: kind === "pdf" ? "application/pdf" : null,
  notes: [],
  target: null,
});

function renderView(view: EvidenceView) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(["evidence-view", "c1", "EV-1", "", "auto"], view);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <EvidenceFileViewer caseId="c1" target={{ evidenceId: "EV-1" }} />
    </QueryClientProvider>,
  );
}

describe("EvidenceFileViewer media and PDF affordances", () => {
  afterEach(() => vi.restoreAllMocks());

  it("provides an original PDF link beside the iframe when file URLs are available", () => {
    vi.spyOn(api, "evidenceFileUrl").mockImplementation(
      (caseId, evidenceId, options) =>
        `/api/cases/${caseId}/evidence/${evidenceId}${options?.inline ? "?inline=true" : ""}`,
    );
    const html = renderView({
      ...baseView("pdf", "report.pdf"),
      target: {
        locator: "page=3",
        resolved: true,
        recordIds: [1],
        sharedRecordIds: [],
        ranges: [],
        sharedRanges: [],
        page: 3,
        whole: false,
      },
    });
    expect(html).toContain("raw-pdf-wrap");
    expect(html).toContain("Open original PDF");
    expect(html).toContain('href="/api/cases/c1/evidence/EV-1?inline=true"');
    expect(html).toContain(
      'src="/api/cases/c1/evidence/EV-1?inline=true#page=3"',
    );
  });

  it("renders an accessible fallback when inline media or PDF bytes are unavailable", () => {
    vi.spyOn(api, "evidenceFileUrl").mockReturnValue(undefined);
    for (const [kind, file] of [
      ["image", "photo.jpg"],
      ["video", "clip.mp4"],
      ["audio", "call.mp3"],
      ["pdf", "report.pdf"],
    ] as const) {
      const html = renderView(baseView(kind, file));
      expect(html).toContain("Original file unavailable");
      expect(html).not.toContain("<iframe");
      expect(html).not.toContain("<img");
      expect(html).not.toContain("<video");
      expect(html).not.toContain("<audio");
    }
  });
});

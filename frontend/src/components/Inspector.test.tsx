import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CaseData } from "../api/types";
import { Inspector } from "./Inspector";

const baseCase: CaseData = {
  id: "case-1",
  title: "Test case",
  subtitle: "Test",
  timeRange: { start: "2026-10-17T00:00:00Z", end: "2026-10-18T00:00:00Z" },
  sources: [
    {
      id: "EV-075:row=72",
      path: "evidence/06_logs/ws_exec0001.csv",
      fileLabel: "Workstation log",
      kind: "csv",
      hash: "placeholder",
      timestamp: "2026-10-17T21:36:00Z",
      excerpt: "row 72 content",
      metadata: { locator: "row=72" },
    },
  ],
  nodes: [
    {
      id: "n-1",
      type: "event",
      label: "DOOR_HELD_OPEN @ P2 lobby door",
      subtitle: "",
      summary: "raw summary",
      displaySummary: "Readable door held open summary",
      citations: ["EV-075:row=72"],
      position: { x: 0, y: 0 },
    },
    {
      id: "n-2",
      type: "device",
      label: "SC-EBC-01",
      displayLabel: "Secure cabinet, EBC",
      subtitle: "",
      summary: "Cabinet",
      citations: ["EV-075:row=72"],
      position: { x: 100, y: 0 },
    },
  ],
  edges: [
    {
      id: "e-1",
      source: "n-1",
      target: "n-2",
      type: "mentions",
      label: "near",
      citations: ["EV-075:row=72"],
      directed: true,
    },
  ],
  gaps: [],
  insights: [],
  suggestions: [],
  audit: [],
};

describe("Inspector readable fallbacks", () => {
  it("uses tidied node title, display summary, and readable source label", () => {
    const html = renderToStaticMarkup(
      <Inspector
        selection={{ kind: "node", id: "n-1" }}
        data={baseCase}
        onClose={() => {}}
        onSelect={() => {}}
      />,
    );
    expect(html).toContain("Door held open at P2 lobby door");
    expect(html).toContain("DOOR_HELD_OPEN @ P2 lobby door");
    expect(html).toContain("Readable door held open summary");
    expect(html).toContain("Workstation log");
  });

  it("uses readable node titles in edge descriptions", () => {
    const html = renderToStaticMarkup(
      <Inspector
        selection={{ kind: "edge", id: "e-1" }}
        data={baseCase}
        onClose={() => {}}
        onSelect={() => {}}
      />,
    );
    expect(html).toContain("Door held open at P2 lobby door");
    expect(html).toContain("Secure cabinet, EBC");
  });
});

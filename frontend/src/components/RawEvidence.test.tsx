import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CaseData } from "../api/types";
import { RawEvidence } from "./RawEvidence";

const data = {
  id: "case-1",
  title: "Test case",
  subtitle: "",
  timeRange: { start: "", end: "" },
  nodes: [],
  edges: [],
  gaps: [],
  insights: [],
  suggestions: [],
  sources: [],
  audit: [],
} satisfies CaseData;

function render(onBackToFinding?: () => void) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <RawEvidence
        data={data}
        sourceId="EV-090:line=14"
        onOpen={() => {}}
        onBackToFinding={onBackToFinding}
      />
    </QueryClientProvider>,
  );
}

describe("raw evidence finding return", () => {
  it("offers an accessible return when a finding opened the evidence", () => {
    const html = render(() => {});

    expect(html).toContain("Back to finding");
    expect(html).toContain('class="text-button raw-back-to-finding"');
  });

  it("keeps the direct raw-evidence visit unchanged without provenance", () => {
    const html = render();

    expect(html).not.toContain("Back to finding");
    expect(html).not.toContain("raw-back-to-finding");
  });
});

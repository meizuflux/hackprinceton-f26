import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { CaseData } from "../api/types";
import { WorkspaceRoute } from "./WorkspaceRoute";

const baseCase: CaseData = {
  id: "case-1",
  title: "Case One",
  subtitle: "Test",
  timeRange: { start: "", end: "" },
  nodes: [],
  edges: [],
  gaps: [],
  insights: [],
  suggestions: [],
  sources: [],
  audit: [],
};

const renderRoute = (
  overrides: Partial<Parameters<typeof WorkspaceRoute>[0]> = {},
) => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <WorkspaceRoute
        route={{ kind: "case", caseId: "case-1" }}
        navigate={() => {}}
        data={undefined}
        opening={false}
        notReady={false}
        notFound={false}
        error={null}
        onRetry={() => {}}
        onCaseFailed={() => {}}
        projects={[{ caseId: "case-1", name: "Case One" }]}
        projectName="Case One"
        focusSelection={null}
        onFocusSelection={() => {}}
        {...overrides}
      />
    </QueryClientProvider>,
  );
};

describe("WorkspaceRoute recovery navigation", () => {
  it("keeps WorkspaceNavigation visible while opening, errored, or not found", () => {
    const openingHtml = renderRoute({ opening: true });
    expect(openingHtml).toContain("Workspace navigation");
    expect(openingHtml).toContain("Opening evidence workspace");

    const errorHtml = renderRoute({ error: new Error("Service down") });
    expect(errorHtml).toContain("Workspace navigation");
    expect(errorHtml).toContain("Couldn’t load the case");
    expect(errorHtml).toContain("Back to projects");

    const notFoundHtml = renderRoute({ notFound: true });
    expect(notFoundHtml).toContain("Workspace navigation");
    expect(notFoundHtml).toContain("Case not found");

    const missingRouteHtml = renderRoute({ route: { kind: "not-found" } });
    expect(missingRouteHtml).toContain("Workspace navigation");
    expect(missingRouteHtml).toContain("Page not found");
  });

  it("offers Back to projects when a case is still being analysed without a trace", () => {
    const html = renderRoute({ notReady: true });
    expect(html).toContain("This case is still being analysed");
    expect(html).toContain("Check again");
    expect(html).toContain("Back to projects");
  });

  it("omits WorkspaceNavigation once CaseWorkspace mounts with case data", () => {
    const html = renderRoute({ data: baseCase });
    expect(html).not.toContain('aria-label="Workspace navigation"');
    expect(html).toContain('aria-label="Workspace toolbar"');
    vi.restoreAllMocks();
  });
});

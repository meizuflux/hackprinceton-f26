import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ErrorBoundary, ErrorFallback } from "./ErrorBoundary";

describe("ErrorBoundary", () => {
  it("keeps a failure state for render errors", () => {
    expect(ErrorBoundary.getDerivedStateFromError()).toEqual({ failed: true });
  });

  it("renders its children while healthy", () => {
    const html = renderToStaticMarkup(
      <ErrorBoundary>
        <span>board content</span>
      </ErrorBoundary>,
    );
    expect(html).toContain("board content");
    expect(html).not.toContain('role="alert"');
  });

  it("offers retry and a way back to projects in the fallback", () => {
    const html = renderToStaticMarkup(
      <ErrorFallback
        title="This case could not be displayed"
        detail="Try a reload."
      />,
    );
    expect(html).toContain("This case could not be displayed");
    expect(html).toContain("Try a reload.");
    expect(html).toContain('href="/projects"');
  });

  it("renders a caller's custom recovery screen", () => {
    const boundary = new ErrorBoundary({
      children: null,
      fallback: (retry) => <ErrorFallback onRetry={retry} />,
    });
    boundary.state = { failed: true };
    const html = renderToStaticMarkup(<>{boundary.render()}</>);
    expect(html).toContain("Try again");
  });
});

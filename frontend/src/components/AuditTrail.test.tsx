import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AuditChainFailure } from "./AuditTrail";

describe("audit chain verification failure", () => {
  it("keeps the failure visible and offers a manual retry", () => {
    const html = renderToStaticMarkup(
      <AuditChainFailure
        message="The audit service is unreachable."
        retrying={false}
        onRetry={() => {}}
      />,
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain("Could not verify the audit chain");
    expect(html).toContain("The audit service is unreachable.");
    expect(html).toContain("Try again");
    expect(html).not.toContain("disabled");
  });

  it("does not start a duplicate retry while one is in flight", () => {
    const onRetry = vi.fn();
    const html = renderToStaticMarkup(
      <AuditChainFailure
        message="The audit service is unreachable."
        retrying
        onRetry={onRetry}
      />,
    );
    expect(html).toContain("Retrying…");
    expect(html).toContain("disabled");
    expect(onRetry).not.toHaveBeenCalled();
  });
});

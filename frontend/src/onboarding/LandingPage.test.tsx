import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LandingPage } from "./LandingPage";

const render = (props: { opening?: boolean; error?: string } = {}) =>
  renderToStaticMarkup(
    <LandingPage navigate={() => {}} onDemo={() => {}} {...props} />,
  );

const heroDemoButton = (html: string) =>
  html.match(
    /<button[^>]*class="[^"]*hero-btn-primary[^"]*"[^>]*>[\s\S]*?<\/button>/,
  )?.[0];

const retryButton = (html: string) =>
  html.match(
    /<button[^>]*class="[^"]*landing-demo-alert-retry[^"]*"[^>]*>Try again<\/button>/,
  )?.[0];

describe("landing demo recovery", () => {
  it("shows the failure as an accessible alert with a retry", () => {
    const html = render({
      error:
        "The demo case is not available on this deployment. Try again later.",
    });
    expect(html).toContain('role="alert"');
    expect(html).toContain(
      "The demo case is not available on this deployment. Try again later.",
    );
    expect(html).toContain("Try again");
    expect(retryButton(html)).not.toContain("disabled");
  });

  it("has no alert while the demo is not failing", () => {
    expect(render()).not.toContain('role="alert"');
  });

  it("disables demo triggers while a case opens", () => {
    expect(heroDemoButton(render({ opening: true }))).toContain("disabled");
    expect(heroDemoButton(render())).not.toContain("disabled");
    expect(
      retryButton(render({ opening: true, error: "Temporary failure." })),
    ).toContain("disabled");
  });

  it("discloses mock mode and that ZIP contents are never read", () => {
    const html = render();
    expect(html).toContain("ZIP contents are never read");
    expect(html).toContain("mock adapter");
  });
});

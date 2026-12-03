import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LandingPage } from "./LandingPage";

const render = (props: { opening?: boolean; error?: string } = {}) =>
  renderToStaticMarkup(
    <LandingPage navigate={() => {}} onDemo={() => {}} {...props} />,
  );

const footerDemoButton = (html: string) =>
  html.match(
    /<button[^>]*class="footer-link-btn"[^>]*>Demo case<\/button>/,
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
  });

  it("has no alert while the demo is not failing", () => {
    expect(render()).not.toContain('role="alert"');
  });

  it("disables the footer demo trigger while a case opens", () => {
    expect(footerDemoButton(render({ opening: true }))).toContain("disabled");
    expect(footerDemoButton(render())).not.toContain("disabled");
  });
});

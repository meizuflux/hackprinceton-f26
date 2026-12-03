import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { demoCase } from "../api/fixtures";
import type { CaseData } from "../api/types";
import { ProjectManager, type SessionProject } from "./Onboarding";

const render = ({
  projects,
  persistent,
  data,
}: {
  projects: SessionProject[];
  persistent?: boolean;
  data?: CaseData;
}) =>
  renderToStaticMarkup(
    <ProjectManager
      data={data}
      projects={projects}
      persistent={persistent}
      navigate={() => {}}
      onDemo={() => {}}
      opening={false}
      error=""
    />,
  );

describe("project manager demo entry", () => {
  it("offers the Kestrel demo in live mode when the demo is not listed", () => {
    const html = render({
      persistent: true,
      projects: [{ caseId: "harbor-review", name: "Harbor review" }],
    });
    expect(html).toContain("Open the Kestrel demo");
  });

  it("does not repeat the demo action when the live demo case is listed", () => {
    const html = render({
      persistent: true,
      projects: [{ caseId: "kestrel-demo", name: "Kestrel" }],
    });
    expect(html).not.toContain("Open the Kestrel demo");
  });

  it("shows one demo action in an empty live project list", () => {
    const html = render({ persistent: true, projects: [] });
    expect(html.match(/Explore the demo case/g)).toHaveLength(1);
    expect(html).not.toContain("Open the Kestrel demo");
  });

  it("keeps the session project's fictional case entry", () => {
    const html = render({ data: demoCase, projects: [] });
    expect(html).toContain(demoCase.title);
    expect(html).toContain("Open case");
  });
});

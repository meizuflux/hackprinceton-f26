import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { demoCase } from "../api/fixtures";
import type { CaseData } from "../api/types";
import { ProjectManager, type SessionProject } from "./Onboarding";

const render = ({
  projects,
  persistent,
  data,
  projectsError,
  projectsRetrying,
  projectsLoading,
  opening = false,
}: {
  projects: SessionProject[];
  persistent?: boolean;
  data?: CaseData;
  projectsError?: string;
  projectsRetrying?: boolean;
  projectsLoading?: boolean;
  opening?: boolean;
}) =>
  renderToStaticMarkup(
    <ProjectManager
      data={data}
      projects={projects}
      projectsError={projectsError}
      projectsRetrying={projectsRetrying}
      projectsLoading={projectsLoading}
      onRetryProjects={() => {}}
      persistent={persistent}
      navigate={() => {}}
      onDemo={() => {}}
      opening={opening}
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

  it("keeps exactly one demo action when an empty live project list fails", () => {
    const html = render({
      persistent: true,
      projects: [],
      projectsError: "The case service is unreachable.",
    });
    expect(
      html.match(/Explore the demo case|Open the Kestrel demo/g) ?? [],
    ).toHaveLength(1);
    expect(html).toContain("Open the Kestrel demo");
    expect(html).not.toContain("Explore the demo case");
  });

  it("keeps the session project's fictional case entry", () => {
    const html = render({ data: demoCase, projects: [] });
    expect(html).toContain(demoCase.title);
    expect(html).toContain("Open case");
  });

  it("shows a retry instead of an empty list when the project query fails", () => {
    const html = render({
      persistent: true,
      projects: [],
      projectsError: "The case service is unreachable.",
    });
    expect(html).toContain("Could not load projects from the case service.");
    expect(html).toContain("The case service is unreachable.");
    expect(html).toContain("Try again");
    expect(html).not.toContain("No projects yet");
  });

  it("disables the project retry while it is already in flight", () => {
    const html = render({
      persistent: true,
      projects: [],
      projectsError: "The case service is unreachable.",
      projectsRetrying: true,
    });
    expect(html).toContain("Retrying…");
    expect(html).toContain("disabled");
  });

  it("shows a loading status instead of an empty state while live projects load", () => {
    const html = render({
      persistent: true,
      projects: [],
      projectsLoading: true,
    });
    expect(html).toContain("Loading projects…");
    expect(html).toContain("<span>—</span>");
    expect(html).not.toContain("No projects yet");
    expect(html).toContain("Open the Kestrel demo");
  });

  it("disables project cards while a case is opening", () => {
    const html = render({
      persistent: true,
      projects: [{ caseId: "harbor-review", name: "Harbor review" }],
      opening: true,
    });
    expect(html).toContain('class="project-card" disabled=""');
  });
});

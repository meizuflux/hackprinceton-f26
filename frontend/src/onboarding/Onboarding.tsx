import {
  ArrowRight,
  ArrowUpRight,
  FolderOpen,
  LoaderCircle,
  Plus,
  RotateCw,
  Search,
  X,
} from "lucide-react";
import { useState } from "react";
import type { CaseData } from "../api/types";
import { BrandMark } from "../components/BrandMark";
import { DEMO_CASE_ID, UPLOADS_ENABLED, UPLOADS_OFF_REASON } from "../config";
import "./onboarding.css";

export { LandingPage as Landing } from "./LandingPage";

type Navigate = (path: string) => void;

export interface SessionProject {
  caseId: string;
  name: string;
}

export function ProjectManager({
  data,
  projects,
  projectsError,
  projectsRetrying = false,
  projectsLoading = false,
  onRetryProjects,
  persistent = false,
  navigate,
  onDemo,
  opening,
  error,
}: {
  data?: CaseData;
  projects: SessionProject[];
  /** The case service rejected the project list; show a retry instead of an empty list. */
  projectsError?: string;
  projectsRetrying?: boolean;
  projectsLoading?: boolean;
  onRetryProjects?: () => void;
  /** True when cases come from the backend rather than session state. */
  persistent?: boolean;
  navigate: Navigate;
  onDemo: () => void;
  opening: boolean;
  error: string;
}) {
  const [search, setSearch] = useState("");
  const matching = projects.filter((project) =>
    project.name.toLowerCase().includes(search.toLowerCase()),
  );
  // Backend cases use the fixed demo ID; session projects (mock) use the fixture ID.
  const demoCaseId = persistent ? DEMO_CASE_ID : data?.id;
  const hasFictionalCase =
    !!demoCaseId && projects.some((project) => project.caseId === demoCaseId);
  // The empty live project list already offers the demo action; avoid duplicating it below.
  const demoInEmptyState =
    !UPLOADS_ENABLED &&
    persistent &&
    projects.length === 0 &&
    !projectsError &&
    !projectsLoading;
  const showDemo = !hasFictionalCase && !demoInEmptyState;

  return (
    <div className="onboarding project-page">
      <header className="onboarding-nav">
        <a
          className="onboarding-brand"
          href="/"
          onClick={(event) => {
            event.preventDefault();
            navigate("/");
          }}
        >
          <BrandMark size={20} />
          MapleTrace
        </a>
      </header>

      <main className="onboarding-main project-main">
        <div className="project-heading">
          <div>
            <h1>Projects</h1>
            <p>
              {persistent
                ? "Cases analysed by the case service."
                : "Projects are kept for this session."}
            </p>
          </div>
          {UPLOADS_ENABLED ? (
            <div className="project-new-off">
              <button
                className="button button-primary"
                aria-describedby={
                  persistent ? undefined : "project-upload-note"
                }
                onClick={() => navigate("/projects/new")}
              >
                <Plus size={17} aria-hidden="true" /> New project
              </button>
              {!persistent && (
                <span id="project-upload-note">
                  In mock mode, ZIP contents are never read.
                </span>
              )}
            </div>
          ) : (
            <div className="project-new-off">
              <button
                type="button"
                className="button button-secondary is-off"
                aria-disabled="true"
                aria-describedby="project-upload-note"
              >
                <Plus size={17} aria-hidden="true" /> New project
              </button>
              <span id="project-upload-note">{UPLOADS_OFF_REASON}</span>
            </div>
          )}
        </div>

        <div className="project-toolbar">
          <h2>
            Your projects{" "}
            <span>
              {(projectsError || projectsLoading) && projects.length === 0
                ? "—"
                : projects.length}
            </span>
          </h2>
          <label className="project-search">
            <Search size={16} aria-hidden="true" />
            <input
              aria-label="Search projects"
              placeholder="Search projects"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            {search && (
              <button
                type="button"
                className="icon-button"
                aria-label="Clear project search"
                onClick={() => setSearch("")}
              >
                <X size={14} aria-hidden="true" />
              </button>
            )}
          </label>
        </div>

        {projectsLoading && projects.length === 0 && !projectsError && (
          <p
            className="project-no-results project-loading"
            role="status"
            aria-live="polite"
          >
            <LoaderCircle size={15} className="spin" aria-hidden="true" />
            Loading projects…
          </p>
        )}

        {projectsError && (
          <div className="project-status" role="alert">
            <div>
              <strong>Could not load projects from the case service.</strong>
              <p>{projectsError}</p>
            </div>
            {onRetryProjects && (
              <button
                type="button"
                className="button button-secondary"
                onClick={onRetryProjects}
                disabled={projectsRetrying}
              >
                <RotateCw size={15} aria-hidden="true" />
                {projectsRetrying ? "Retrying…" : "Try again"}
              </button>
            )}
          </div>
        )}

        {matching.length > 0 ? (
          <div className="project-list">
            {matching.map((project) => (
              <button
                className="project-card"
                key={project.caseId}
                disabled={opening}
                onClick={() =>
                  navigate(`/cases/${encodeURIComponent(project.caseId)}`)
                }
              >
                <span className="project-card-icon">
                  <FolderOpen size={20} aria-hidden="true" />
                </span>
                <span className="project-card-content">
                  <span className="project-card-title">{project.name}</span>
                  <span className="project-card-detail">
                    {data?.id === project.caseId
                      ? `${data.sources.length} sources · ${data.nodes.length} evidence pins`
                      : persistent
                        ? "Analysed case"
                        : "Session project"}
                  </span>
                </span>
                <span className="project-card-kind">
                  {persistent
                    ? "Case"
                    : data?.id === project.caseId
                      ? "Fictional data"
                      : "Session project"}
                </span>
                <ArrowUpRight size={17} aria-hidden="true" />
              </button>
            ))}
          </div>
        ) : projects.length > 0 ? (
          <p className="project-no-results">No projects match “{search}”.</p>
        ) : projectsError || projectsLoading ? null : (
          <section className="project-empty">
            <h2>No projects yet</h2>
            <p>
              {!UPLOADS_ENABLED
                ? "Open the fictional Kestrel case to explore a finished analysis."
                : persistent
                  ? "Select New project to upload a ZIP of case evidence."
                  : "Select New project to simulate opening a case ZIP."}
            </p>
            {!UPLOADS_ENABLED && persistent && (
              <button
                className="button button-primary"
                disabled={opening}
                onClick={onDemo}
              >
                {opening ? "Opening case…" : "Explore the demo case"}
                {!opening && <ArrowRight size={16} aria-hidden="true" />}
              </button>
            )}
          </section>
        )}

        {showDemo && (
          <section className="fictional-case">
            <div>
              <h2>
                {persistent
                  ? "The Kestrel demo case"
                  : (data?.title ?? "The fictional case")}
              </h2>
              <p>
                Fictional case · source-linked records, open questions, and an
                audit trail.
              </p>
            </div>
            <button
              className={`button ${UPLOADS_ENABLED && !persistent ? "button-secondary" : "button-primary"}`}
              disabled={opening}
              onClick={onDemo}
            >
              {opening
                ? "Opening case…"
                : persistent
                  ? "Open the Kestrel demo"
                  : "Open case"}
              {!opening && <ArrowRight size={16} aria-hidden="true" />}
            </button>
          </section>
        )}

        {error && (
          <p role="alert" className="error-message">
            {error}
          </p>
        )}
      </main>
    </div>
  );
}

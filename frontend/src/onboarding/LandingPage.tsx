import { AlertTriangle, ArrowRight, Lock } from "lucide-react";
import { api } from "../api/client";
import type { CaseData } from "../api/types";
import { BrandMark } from "../components/BrandMark";
import { UPLOADS_ENABLED, UPLOADS_OFF_REASON } from "../config";
import "./landing-page.css";

type Navigate = (path: string) => void;

interface LandingPageProps {
  navigate: Navigate;
  onDemo?: () => void;
  opening?: boolean;
  error?: string;
  caseData?: CaseData;
}

/*
 * Every example on this page is quoted from the fictional Kestrel case in cases/kestrel/evidence,
 * with the citation the backend gives it in the committed demo snapshot (backend/demo/kestrel.tar.gz):
 * the hero is contradiction X-01, and the case premise comes from the generated evidence. They are
 * illustrations for the page, not data the workspace reads.
 */

const PIPELINE_STEPS = [
  {
    title: "Verify and ingest",
    body: "Files are hashed against the manifest and kept as read-only copies. Every row, line or page becomes a record with its locator, a UTC time and a flag for any time-zone assumption.",
    detail: "SHA-256 · manifest check · read-only copies",
  },
  {
    title: "Connect and reason",
    body: "Rules find key events, contradictions and gaps. Classical ML adds leads, and an optional AI agent proposes cited insights; model output never changes the findings.",
    detail: "rules · classical ML · agent",
  },
  {
    title: "Inspect and defend",
    body: "Every card, thread and insight opens the file, row or line it came from. Contradictions list possible explanations, not a verdict, and the audit chain can be re-verified.",
    detail: "citations resolve · hashes match · audit chain",
  },
];

export function LandingPage({
  navigate,
  onDemo,
  opening,
  error,
}: LandingPageProps) {
  const demoButtonLabel = opening ? "Opening case…" : "Explore the demo case";

  function handleOpenCase() {
    if (onDemo) {
      onDemo();
    } else {
      navigate("/projects");
    }
  }

  return (
    <div className="landing-viewport">
      <header className="landing-nav">
        <div className="landing-nav-inner">
          <a
            className="landing-brand"
            href="/"
            onClick={(e) => {
              e.preventDefault();
              window.scrollTo({ top: 0, behavior: "smooth" });
            }}
          >
            <BrandMark size={20} />
            <span className="landing-brand-text">MapleTrace</span>
          </a>

          <nav className="landing-links" aria-label="Page sections">
            <a href="#pipeline" className="landing-link">
              How it works
            </a>
            <a href="#kestrel" className="landing-link">
              The case
            </a>
          </nav>

          <div className="landing-nav-actions">
            <a
              className="landing-link landing-nav-projects"
              href="/projects"
              onClick={(e) => {
                e.preventDefault();
                navigate("/projects");
              }}
            >
              Projects
            </a>
          </div>
        </div>
      </header>

      {error && (
        <div className="landing-demo-alert" role="alert">
          <AlertTriangle size={17} aria-hidden="true" />
          <p>{error}</p>
          <button
            type="button"
            className="button button-secondary landing-demo-alert-retry"
            onClick={handleOpenCase}
            disabled={opening}
          >
            Try again
          </button>
        </div>
      )}

      <main className="landing-main">
        <section className="landing-hero-section">
          <div className="landing-hero-container">
            <div className="landing-hero-copy">
              <h1 className="landing-hero-title">
                <span className="hero-line">Evidence, connected.</span>{" "}
                <span className="hero-line">Reasoning, defensible.</span>
              </h1>
              <p className="landing-hero-lead">
                MapleTrace turns a case archive of logs, phone extractions,
                photos, CCTV and statements into an evidence board. Every card
                and thread opens the file and line it came from.
              </p>

              <div className="landing-hero-ctas">
                <button
                  type="button"
                  className="button button-primary hero-btn-primary"
                  onClick={handleOpenCase}
                  disabled={opening}
                  aria-busy={opening}
                >
                  {demoButtonLabel}
                  <ArrowRight size={17} aria-hidden="true" />
                </button>
                <UploadButton
                  className="hero-btn-secondary"
                  noteId="hero-upload-note"
                  onUpload={() => navigate("/projects/new")}
                />
              </div>
              {(!UPLOADS_ENABLED || api.mode === "mock") && (
                <p className="landing-hero-note" id="hero-upload-note">
                  {!UPLOADS_ENABLED && <Lock size={13} aria-hidden="true" />}
                  <span>
                    {!UPLOADS_ENABLED && UPLOADS_OFF_REASON}
                    {!UPLOADS_ENABLED && api.mode === "mock" && " "}
                    {api.mode === "mock" &&
                      "In mock mode, ZIP contents are never read."}
                  </span>
                </p>
              )}
            </div>

            <figure className="hero-pinboard-showcase">
              <div
                className="micro-pinboard-canvas"
                role="img"
                aria-label="Contradiction example: Richard Halvorsen's statement, cited EV-090 line 14, that he was home for a quiet night, joined by a red thread to a badge record, cited EV-070 event BDG-000614, showing access at the P2 garage elevator lobby door at 21:36."
              >
                <svg
                  className="micro-pinboard-svg"
                  viewBox="0 0 540 230"
                  preserveAspectRatio="none"
                  aria-hidden="true"
                >
                  <path
                    d="M 170 115 C 230 50, 310 180, 370 115"
                    className="micro-thread-path"
                  />
                </svg>

                <div className="micro-card card-a statement">
                  <span className="micro-pushpin" aria-hidden="true" />
                  <span className="micro-card-type">Statement</span>
                  <span className="micro-card-title">Richard Halvorsen</span>
                  <span className="micro-card-note">
                    “At home. A quiet night. My wife and I watched something and
                    I went to bed early.”
                  </span>
                  <span className="micro-card-footer">
                    <span>EV-090 · line 14</span>
                    <span className="micro-reliability asserted">Asserted</span>
                  </span>
                </div>

                <span className="micro-thread-label">Contradiction</span>

                <div className="micro-card card-b event">
                  <span className="micro-pushpin" aria-hidden="true" />
                  <span className="micro-card-type">Event</span>
                  <span className="micro-card-title">Badge BID-100001</span>
                  <span className="micro-card-note">
                    Access granted at the P2 garage elevator lobby door, Sat 17
                    Oct, 21:36.
                  </span>
                  <span className="micro-card-footer">
                    <span>EV-070 · BDG-000614</span>
                    <span className="micro-reliability recorded">Recorded</span>
                  </span>
                </div>
              </div>

              <figcaption className="micro-sources">
                <span className="micro-sources-title">Cited evidence</span>
                <dl className="micro-source-list">
                  <div>
                    <dt>EV-090:line=14</dt>
                    <dd>
                      [0014] HALVORSEN: At home. A quiet night. My wife and I
                      watched something and I went to bed early.
                    </dd>
                  </div>
                  <div>
                    <dt>EV-070:event_id=BDG-000614</dt>
                    <dd>
                      BDG-000614,2026-10-17 21:36:31,E-P2-ELEV,P2 garage
                      elevator lobby door,BID-100001,"HALVORSEN,
                      RICHARD",ACCESS_GRANTED
                    </dd>
                  </div>
                </dl>
                <p className="micro-sources-note">
                  A badge record shows the card was used, not who held it. The
                  board raises this as a question to check, not as proof.
                </p>
              </figcaption>
            </figure>
          </div>
        </section>

        <section className="landing-section" id="pipeline">
          <div className="landing-section-header">
            <h2 className="landing-section-title">
              How a case becomes a board
            </h2>
            <p className="landing-section-desc">
              Ingestion and reasoning are deterministic until the optional AI
              layer, which only adds cited leads. Every step is written to a
              hash-chained audit log.
            </p>
            {api.mode === "mock" && (
              <p className="landing-mock-note">
                This build uses the mock adapter: it shows fictional data and
                does not run these steps.
              </p>
            )}
          </div>

          <ol className="pipeline-steps">
            {PIPELINE_STEPS.map((step, index) => (
              <li key={step.title} className="pipeline-step">
                <span className="pipeline-step-num" aria-hidden="true">
                  {index + 1}
                </span>
                <h3 className="pipeline-step-title">{step.title}</h3>
                <p className="pipeline-step-body">{step.body}</p>
                <span className="pipeline-step-detail">{step.detail}</span>
              </li>
            ))}
          </ol>
        </section>

        <section
          className="landing-section landing-kestrel-section"
          id="kestrel"
        >
          <div className="kestrel-panel">
            <div className="kestrel-copy">
              <h2 className="landing-section-title">The Kestrel case</h2>
              <p className="kestrel-premise">
                An unreleased AX-9 GPU engineering sample went missing from a
                secure cabinet at Aurion Compute over the weekend of 17 October.
                The archive holds badge and access logs, call records, location
                history, CCTV, interviews and lab reports.
              </p>
            </div>

            <aside className="kestrel-note" aria-label="About the demo">
              <p>
                <strong>Fictional case.</strong> Every person, company, phone
                number and record is invented for this HackPrinceton prototype.
              </p>
              <p>
                The demo replays a finished analysis, so the board opens
                instantly and makes no model calls.
              </p>
            </aside>
          </div>
        </section>
      </main>

      <footer className="landing-footer">
        <div className="landing-footer-inner">
          <div className="footer-brand-col">
            <div className="landing-brand">
              <BrandMark size={16} />
              <span className="landing-brand-text">MapleTrace</span>
            </div>
            <p className="footer-tagline">
              An evidence board where every card cites its source. Built at
              HackPrinceton Fall 2026.
            </p>
          </div>

          <nav className="footer-links-col" aria-label="Page links">
            <span className="footer-group-title">Navigate</span>
            <a
              className="footer-link"
              href="/projects"
              onClick={(e) => {
                e.preventDefault();
                navigate("/projects");
              }}
            >
              Projects
            </a>
            <a className="footer-link" href="#pipeline">
              How it works
            </a>
            <a className="footer-link" href="#kestrel">
              The case
            </a>
          </nav>

          <div className="footer-links-col">
            <span className="footer-group-title">On the board</span>
            <span className="footer-kbd-item">
              <kbd>Two-finger swipe</kbd> Pan
            </span>
            <span className="footer-kbd-item">
              <kbd>Pinch</kbd> Zoom
            </span>
            <span className="footer-kbd-item">
              <kbd>Thread label</kbd> Open its sources
            </span>
          </div>
        </div>
      </footer>
    </div>
  );
}

/**
 * "Upload case ZIP". While uploads are off it stays visible but inert: aria-disabled keeps it
 * focusable so screen readers reach it and read the reason from the note it points to.
 */
function UploadButton({
  className,
  noteId,
  onUpload,
}: {
  className?: string;
  noteId: string;
  onUpload: () => void;
}) {
  if (UPLOADS_ENABLED)
    return (
      <button
        type="button"
        className={`button button-secondary ${className ?? ""}`}
        onClick={onUpload}
        aria-describedby={api.mode === "mock" ? noteId : undefined}
      >
        Upload case ZIP
      </button>
    );
  return (
    <button
      type="button"
      className={`button button-secondary is-off ${className ?? ""}`}
      aria-disabled="true"
      aria-describedby={noteId}
    >
      Upload case ZIP
    </button>
  );
}

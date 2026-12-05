import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Files,
  FolderOpen,
  GitBranch,
  History,
  Lightbulb,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  ScanText,
} from "lucide-react";
import type { CaseData } from "../api/types";
import { caseHasFinding, type FindingSelection } from "../finding-return";
import {
  casePath,
  type InsightsTab,
  type NavigateOptions,
  type WorkspaceView,
} from "../routing";
import { isMock } from "../api/client";
import { formatCaseSubtitle } from "./presentation";
import { EvidenceBrowser } from "./EvidenceBrowser";
import { RecordsBrowser } from "./RecordsBrowser";
import { RawEvidence } from "./RawEvidence";
import { InsightsPage } from "./InsightsPage";
import { ChatPanel } from "./ChatPanel";
import { AuditTrail } from "./AuditTrail";
import { BrandMark } from "./BrandMark";
import { Inspector, type Selection } from "./Inspector";
import "./case-workspace.css";

const views = [
  { id: "board", label: "Mind map", icon: GitBranch },
  { id: "files", label: "Generalized files", icon: Files },
  { id: "insights", label: "Insights", icon: Lightbulb },
  { id: "evidence", label: "Raw evidence", icon: ScanText },
  { id: "chat", label: "Chat", icon: MessageSquare },
  { id: "audit", label: "Audit trail", icon: History },
] as const;

/** The case heading shared by the mind map's top bar and the section pages. */
export function CaseTitle({
  title,
  subtitle,
}: {
  title: string;
  subtitle: string;
}) {
  return (
    <div className="board-title">
      <div className="case-title-line">
        <span className="case-eyebrow">Investigation</span>
        <h1>{title}</h1>
      </div>
      <span>{subtitle}</span>
    </div>
  );
}

export function CaseWorkspace({
  data,
  caseReady = true,
  projectName,
  view,
  sourceId,
  insightsTab,
  findingReturn,
  navigate,
  onFocusOnBoard,
  children,
}: {
  data: CaseData;
  caseReady?: boolean;
  projectName?: string;
  view: WorkspaceView;
  sourceId?: string;
  insightsTab?: InsightsTab;
  /** The board finding this evidence visit came from, when the history entry has one. */
  findingReturn?: FindingSelection;
  navigate: (path: string, options?: NavigateOptions) => void;
  onFocusOnBoard?: (selection: Selection) => void;
  children: ReactNode;
}) {
  const [selection, setSelection] = useState<Selection | null>(null);
  const [toolbarExpanded, setToolbarExpanded] = useState(false);
  const toolbarToggle = useRef<HTMLButtonElement>(null);
  const workspaceRef = useRef<HTMLDivElement>(null);
  // React Flow needs a visible container for its initial fit. Retain it after
  // the first visit so later section changes preserve pan, zoom and selection.
  const [boardVisited, setBoardVisited] = useState(view === "board");
  const [filesVisited, setFilesVisited] = useState(view === "files");
  const [auditVisited, setAuditVisited] = useState(view === "audit");
  useEffect(() => {
    if (view === "files") setFilesVisited(true);
    if (view === "audit") setAuditVisited(true);
  }, [view]);
  useEffect(() => {
    if (view === "board") setBoardVisited(true);
  }, [view]);
  const opener = useRef<HTMLElement | null>(null);
  const inspectorDock = useRef<HTMLElement | null>(null);
  useEffect(() => setSelection(null), [view, sourceId, insightsTab]);
  useEffect(() => {
    if (selection && window.matchMedia("(max-width: 900px)").matches) {
      inspectorDock.current?.scrollIntoView({ block: "start" });
    }
  }, [selection]);

  useEffect(() => {
    const root = workspaceRef.current;
    if (!root) return;

    let resizeObserver: ResizeObserver | null = null;
    let observedElement: HTMLElement | null = null;

    const updateClearance = () => {
      const topbar = root.querySelector<HTMLElement>(
        ".board-toolbar, .workspace-topbar",
      );
      if (!topbar) return;
      const topbarRect = topbar.getBoundingClientRect();
      const rootRect = root.getBoundingClientRect();
      if (topbarRect.height > 0) {
        const bottomOffset = topbarRect.bottom - rootRect.top;
        const clearance = Math.round(bottomOffset + 16);
        root.style.setProperty("--topbar-clearance-y", `${clearance}px`);
        root.style.setProperty(
          "--topbar-height",
          `${Math.round(topbarRect.height)}px`,
        );
      }
    };

    const attachObserver = () => {
      const topbar = root.querySelector<HTMLElement>(
        ".board-toolbar, .workspace-topbar",
      );
      if (topbar === observedElement) return;

      if (resizeObserver && observedElement) {
        resizeObserver.unobserve(observedElement);
      }

      observedElement = topbar;
      if (topbar && typeof ResizeObserver !== "undefined") {
        if (!resizeObserver) {
          resizeObserver = new ResizeObserver(() => {
            updateClearance();
          });
        }
        resizeObserver.observe(topbar);
      }
      updateClearance();
    };

    attachObserver();

    let mutationObserver: MutationObserver | null = null;
    if (typeof MutationObserver !== "undefined") {
      mutationObserver = new MutationObserver(() => {
        attachObserver();
      });
      const container =
        view === "board" ? root.querySelector(".case-board-panel") : root;
      if (container)
        mutationObserver.observe(container, {
          childList: true,
          subtree: view === "board",
        });
    }

    window.addEventListener("resize", updateClearance);

    return () => {
      window.removeEventListener("resize", updateClearance);
      if (mutationObserver) {
        mutationObserver.disconnect();
      }
      if (resizeObserver && observedElement) {
        resizeObserver.unobserve(observedElement);
      }
    };
  }, [view, data.title, data.subtitle, projectName]);
  const inspect = (next: Selection) => {
    opener.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setSelection(next);
  };
  const closeInspector = () => {
    setSelection(null);
    requestAnimationFrame(
      () => opener.current?.isConnected && opener.current.focus(),
    );
  };
  // The case is authoritative: a marker for an item that no longer exists is ignored.
  const validFindingReturn =
    findingReturn && caseHasFinding(data, findingReturn)
      ? findingReturn
      : undefined;
  const openSource = (id: string) =>
    navigate(
      casePath(data.id, "evidence", id),
      validFindingReturn ? { findingReturn: validFindingReturn } : undefined,
    );
  const backToFinding = validFindingReturn
    ? () => {
        // Ask the board for the finding saved in this history entry, not whatever
        // inspector happens to be mounted: Back/Forward can leave another one open.
        if (onFocusOnBoard) {
          onFocusOnBoard(validFindingReturn);
          return;
        }
        navigate(casePath(data.id));
      }
    : undefined;
  return (
    <div className="case-workspace" ref={workspaceRef}>
      <aside
        className="case-toolbar"
        data-expanded={toolbarExpanded}
        aria-label="Workspace toolbar"
        onKeyDown={(event) => {
          if (event.key === "Escape" && toolbarExpanded) {
            event.preventDefault();
            event.stopPropagation();
            setToolbarExpanded(false);
            toolbarToggle.current?.focus();
          }
        }}
      >
        <div className="case-toolbar-header">
          <button
            ref={toolbarToggle}
            className="case-toolbar-toggle"
            type="button"
            aria-label={
              toolbarExpanded
                ? "Collapse workspace toolbar"
                : "Expand workspace toolbar"
            }
            title={toolbarExpanded ? "Collapse toolbar" : "Expand toolbar"}
            aria-expanded={toolbarExpanded}
            aria-controls="case-toolbar-content"
            onClick={() => setToolbarExpanded((expanded) => !expanded)}
          >
            {toolbarExpanded ? (
              <PanelLeftClose size={16} />
            ) : (
              <PanelLeftOpen size={16} />
            )}
          </button>
          <span className="case-toolbar-caption" hidden={!toolbarExpanded}>
            <BrandMark size={16} /> MapleTrace
          </span>
        </div>
        <div id="case-toolbar-content" className="case-toolbar-content">
          <nav className="case-toolbar-sections" aria-label="Case sections">
            {views.map(({ id, label, icon: Icon }) => (
              <a
                key={id}
                href={casePath(data.id, id)}
                aria-current={view === id ? "page" : undefined}
                aria-label={label}
                title={!toolbarExpanded ? label : undefined}
                onClick={(event) => {
                  if (
                    event.metaKey ||
                    event.ctrlKey ||
                    event.shiftKey ||
                    event.altKey
                  )
                    return;
                  event.preventDefault();
                  navigate(casePath(data.id, id));
                  if (window.matchMedia("(max-width: 640px)").matches)
                    setToolbarExpanded(false);
                }}
              >
                <Icon size={16} aria-hidden="true" />
                <span hidden={!toolbarExpanded}>{label}</span>
              </a>
            ))}
          </nav>
          <nav
            className="case-toolbar-project-actions"
            aria-label="Project navigation"
          >
            <a
              href="/projects"
              aria-label="All projects"
              title={!toolbarExpanded ? "All projects" : undefined}
              onClick={(event) => {
                if (
                  event.metaKey ||
                  event.ctrlKey ||
                  event.shiftKey ||
                  event.altKey
                )
                  return;
                event.preventDefault();
                navigate("/projects");
              }}
            >
              <FolderOpen size={16} aria-hidden="true" />
              <span hidden={!toolbarExpanded}>All projects</span>
            </a>
          </nav>
        </div>
      </aside>
      {view !== "board" && (
        <header className="workspace-topbar">
          <CaseTitle
            title={projectName || data.title}
            subtitle={`${formatCaseSubtitle(data.subtitle, data.timezone)} · ${views.find((v) => v.id === view)?.label}`}
          />
        </header>
      )}
      <div className="case-panels">
        <section
          className="case-board-panel"
          aria-label="Mind map"
          hidden={view !== "board"}
        >
          {(view === "board" || boardVisited) && children}
        </section>
        <section
          className="case-content-panel"
          aria-label="Raw evidence"
          hidden={view !== "evidence"}
        >
          {isMock ? (
            <EvidenceBrowser
              data={data}
              mode="raw"
              selectedSourceId={sourceId}
              onInspect={openSource}
            />
          ) : (
            <RawEvidence
              data={data}
              sourceId={sourceId}
              onOpen={openSource}
              onInspectSource={(id) => inspect({ kind: "source", id })}
              onBackToFinding={backToFinding}
            />
          )}
        </section>
        <section
          className="case-content-panel"
          aria-label="Generalized files"
          hidden={view !== "files"}
        >
          {isMock ? (
            <EvidenceBrowser
              data={data}
              mode="generalized"
              generalizedRecords={data.normalizedRecords}
              onInspect={(id) => inspect({ kind: "source", id })}
            />
          ) : (
            (view === "files" || filesVisited) && (
              <RecordsBrowser
                data={data}
                onInspect={(id) => inspect({ kind: "source", id })}
                onOpenSource={openSource}
              />
            )
          )}
        </section>
        <section
          className="case-content-panel"
          aria-label="Insights"
          hidden={view !== "insights"}
        >
          <InsightsPage
            data={data}
            tab={insightsTab}
            navigate={navigate}
            onInspect={inspect}
            onOpenSource={openSource}
            onFocusOnBoard={onFocusOnBoard}
          />
        </section>
        <section
          className="case-content-panel"
          aria-label="Chat"
          hidden={view !== "chat"}
        >
          <ChatPanel
            caseId={data.id}
            availabilityReady={caseReady}
            onOpenSource={openSource}
            sourceIds={data.sources.map((source) => source.id)}
          />
        </section>
        <section
          className="case-content-panel"
          aria-label="Audit trail"
          hidden={view !== "audit"}
        >
          {(view === "audit" || auditVisited) && (
            <AuditTrail
              data={data}
              onOpenEvidence={openSource}
              onInspectSource={(id) => inspect({ kind: "source", id })}
            />
          )}
        </section>
        {view !== "board" && selection && (
          <aside
            ref={inspectorDock}
            className="review-dock is-open section-inspector"
            aria-label="Source review"
          >
            <Inspector
              data={data}
              selection={selection}
              onSelect={setSelection}
              onClose={closeInspector}
              onOpenSource={openSource}
              onFocusOnBoard={onFocusOnBoard}
              backLabel={`Back to ${views.find((item) => item.id === view)?.label.toLowerCase()}`}
            />
          </aside>
        )}
      </div>
    </div>
  );
}

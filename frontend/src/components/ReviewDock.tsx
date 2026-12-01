import {
  ArrowUpRight,
  Lightbulb,
  ShieldCheck,
  SlidersHorizontal,
  Target,
  X,
} from "lucide-react";
import type { RefObject } from "react";
import { isMock } from "../api/client";
import type { CaseData } from "../api/types";
import type { Tab } from "./board-focus";
import { HeadlinePanel } from "./HeadlinePanel";
import type { Headline } from "./headline";
import { Inspector, type Selection } from "./Inspector";
import { insightKind, insightStrength, scoreLabel } from "./presentation";

export type ReviewReturnMode = "closed" | "overview" | "analysis";
export type ReviewDockMode = ReviewReturnMode | "inspector";
export type ReviewTab = Tab | "overview";

export function ReviewDock({
  data,
  headline,
  dockMode,
  returnMode,
  tab,
  selection,
  active,
  dockRef,
  analysisRef,
  onClose,
  onSelectTab: selectDockTab,
  onInspect: inspect,
  onSelect: setSelection,
  onCloseInspector: closeInspector,
  onOpenSource,
  onFocusOnBoard,
}: {
  data: CaseData;
  headline: Headline | null;
  dockMode: ReviewDockMode;
  returnMode: ReviewReturnMode;
  tab: Tab;
  selection: Selection | null;
  active: boolean;
  dockRef: RefObject<HTMLElement | null>;
  analysisRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  onSelectTab: (tab: ReviewTab) => void;
  onInspect: (kind: Selection["kind"], id: string, sourceId?: string) => void;
  onSelect: (selection: Selection) => void;
  onCloseInspector: () => void;
  onOpenSource: (sourceId: string) => void;
  onFocusOnBoard: (selection: Selection) => void;
}) {
  const dockTabs: ReadonlyArray<readonly [ReviewTab, string, number | null]> = [
    ...(headline ? [["overview", "Key finding", null] as const] : []),
    ["gaps", "Gaps", data.gaps.length],
    ["insights", "Insights", data.insights.length],
    ["suggestions", "Next evidence", data.suggestions.length],
  ];
  const activeDockTab = dockMode === "overview" ? "overview" : tab;
  return (
    <aside
      className={`review-dock ${dockMode !== "closed" ? "is-open" : ""}`}
      ref={dockRef}
      id="review-dock"
      data-mode={dockMode}
      aria-label="Review dock"
      hidden={dockMode === "closed"}
    >
      {dockMode !== "inspector" && (
        <div className="review-dock-header">
          <div>
            <h2>Analysis</h2>
          </div>
          <button
            className="icon-button"
            aria-label="Close review dock"
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>
      )}
      <div
        className="analysis-tabs"
        role="tablist"
        aria-label="Case analysis"
        hidden={dockMode !== "analysis" && dockMode !== "overview"}
      >
        {dockTabs.map(([id, label, count]) => (
          <button
            key={id}
            role="tab"
            id={`tab-${id}`}
            aria-controls={`panel-${id}`}
            aria-selected={activeDockTab === id}
            tabIndex={activeDockTab === id ? 0 : -1}
            onKeyDown={(event) => {
              const ids = dockTabs.map(([entry]) => entry);
              const offset =
                event.key === "ArrowRight"
                  ? 1
                  : event.key === "ArrowLeft"
                    ? -1
                    : 0;
              if (offset || event.key === "Home" || event.key === "End") {
                event.preventDefault();
                const next =
                  event.key === "Home"
                    ? ids[0]
                    : event.key === "End"
                      ? ids[ids.length - 1]
                      : ids[
                          (ids.indexOf(activeDockTab) + offset + ids.length) %
                            ids.length
                        ];
                selectDockTab(next);
                document.getElementById(`tab-${next}`)?.focus();
              }
            }}
            className={activeDockTab === id ? "active" : ""}
            onClick={() => selectDockTab(id)}
          >
            {label}
            {count !== null && <span>{count}</span>}
          </button>
        ))}
      </div>
      {headline && (
        <section
          className="panel-content overview-panel"
          role="tabpanel"
          id="panel-overview"
          aria-labelledby="tab-overview"
          hidden={dockMode !== "overview"}
        >
          <HeadlinePanel
            headline={headline}
            data={data}
            onInspectSource={(sourceId) =>
              inspect(headline.kind, headline.id, sourceId)
            }
            onReviewSources={() => {
              inspect(headline.kind, headline.id);
              // Land on the full source list rather than the item summary.
              requestAnimationFrame(() =>
                requestAnimationFrame(() =>
                  dockRef.current
                    ?.querySelector(".inspector .sources-section")
                    ?.scrollIntoView({ block: "start" }),
                ),
              );
            }}
          />
        </section>
      )}
      <aside
        className="analysis-panel"
        ref={analysisRef}
        tabIndex={-1}
        aria-label="Analysis"
        hidden={dockMode !== "analysis"}
      >
        <div
          className="panel-content"
          role="tabpanel"
          id={`panel-${tab}`}
          aria-labelledby={`tab-${tab}`}
        >
          <div className="panel-section-label">
            <span>
              {tab === "gaps"
                ? isMock
                  ? "Priority order · illustrative scores"
                  : "Priority order · computed rank scores"
                : tab === "insights"
                  ? "Inferences · require verification"
                  : "Suggested evidence to request"}
            </span>
            <SlidersHorizontal size={12} />
          </div>
          {tab === "gaps" &&
            data.gaps.map((g, i) => (
              <button
                key={g.id}
                className={`analysis-card gap-card ${selection?.id === g.id ? "selected" : ""}`}
                onClick={() => inspect("gap", g.id)}
              >
                <div className="card-topline">
                  <span className="card-index">0{i + 1}</span>
                  <span className="priority-badge">
                    {scoreLabel(g.score, "rank")}
                  </span>
                </div>
                <h3>{g.title}</h3>
                <p>{g.description}</p>
                <div className="card-bottomline">
                  <span>
                    <ShieldCheck size={12} /> {g.citations.length} cited source
                    {g.citations.length === 1 ? "" : "s"}
                  </span>
                  <span>
                    Review gap <ArrowUpRight size={13} />
                  </span>
                </div>
              </button>
            ))}
          {tab === "insights" &&
            data.insights.map((g) => (
              <button
                key={g.id}
                className={`analysis-card insight-card ${selection?.id === g.id ? "selected" : ""}`}
                onClick={() => inspect("insight", g.id)}
              >
                <div className="insight-label">
                  <Lightbulb size={13} /> {insightKind(g)} ·{" "}
                  {insightStrength(g)}
                </div>
                <h3>{g.title}</h3>
                <p>{g.text}</p>
                <div className="card-bottomline">
                  <span>{g.citations.length} cited sources</span>
                  <ArrowUpRight size={14} />
                </div>
              </button>
            ))}
          {tab === "suggestions" &&
            data.suggestions.map((g, i) => (
              <button
                key={g.id}
                className={`analysis-card ${selection?.id === g.id ? "selected" : ""}`}
                onClick={() => inspect("suggestion", g.id)}
              >
                <div className="insight-label">
                  <Target size={13} /> PRIORITY {i + 1}
                </div>
                <h3>{g.title}</h3>
                <p>{g.description}</p>
                <div className="card-bottomline">
                  <span>View example query</span>
                  <ArrowUpRight size={14} />
                </div>
              </button>
            ))}
          <div className="reasoning-note">
            <ShieldCheck size={16} />
            <p>
              {tab === "gaps"
                ? "A gap is a question, not a conclusion. Scores help prioritize what to verify next."
                : tab === "insights"
                  ? "An insight is an inference. Open it to inspect the cited sources."
                  : "A suggestion is a next request, not a finding. Open it to see the example and its source."}
            </p>
          </div>
        </div>
      </aside>
      <Inspector
        selection={active && dockMode === "inspector" ? selection : null}
        data={data}
        onSelect={setSelection}
        onClose={closeInspector}
        onOpenSource={onOpenSource}
        onFocusOnBoard={onFocusOnBoard}
        backLabel={
          returnMode === "overview"
            ? "Back to key finding"
            : returnMode === "closed"
              ? "Back to board"
              : tab === "gaps"
                ? "Back to gaps"
                : tab === "insights"
                  ? "Back to insights"
                  : "Back to next evidence"
        }
      />
    </aside>
  );
}

import { describe, expect, it } from "vitest";
import type { CaseData } from "./api/types";
import {
  caseHasFinding,
  findingReturnState,
  readFindingReturn,
  sameFindingSelection,
  toFindingSelection,
  type FindingSelection,
} from "./finding-return";
import { parseRoute, routeWithFindingReturn } from "./routing";

const contradiction: FindingSelection = {
  kind: "contradiction",
  id: "C-1",
};

const data = {
  id: "case-1",
  title: "Test case",
  subtitle: "",
  timeRange: { start: "", end: "" },
  nodes: [],
  edges: [],
  gaps: [],
  insights: [],
  suggestions: [],
  sources: [],
  audit: [],
  contradictions: [
    {
      id: "C-1",
      title: "Two accounts disagree",
      text: "",
      severity: "medium",
      kind: "statement",
      possibleReasons: [],
      resolvingEvidence: [],
      citations: ["EV-090:line=14"],
    },
  ],
} satisfies CaseData;

describe("finding return provenance", () => {
  it("round-trips a finding marker for the same case", () => {
    const state = findingReturnState("case-1", contradiction);

    expect(readFindingReturn(state, "case-1")).toEqual(contradiction);
    expect(readFindingReturn(state, "case-2")).toBeUndefined();
    expect(readFindingReturn(null, "case-1")).toBeUndefined();
    expect(readFindingReturn({}, "case-1")).toBeUndefined();
  });

  it("accepts only finding selections with a usable ID", () => {
    expect(
      toFindingSelection({
        kind: "node",
        id: "N-1",
        sourceId: "EV-1:line=4",
      }),
    ).toEqual({ kind: "node", id: "N-1", sourceId: "EV-1:line=4" });
    expect(toFindingSelection({ kind: "source", id: "EV-1:line=4" })).toBe(
      undefined,
    );
    expect(toFindingSelection({ kind: "node", id: "" })).toBeUndefined();
    expect(toFindingSelection(null)).toBeUndefined();
  });

  it("keeps the marker on evidence routes only, and only for the same case", () => {
    const evidence = parseRoute("/cases/case-1/evidence/EV-090:line=14");
    const state = findingReturnState("case-1", contradiction);

    expect(routeWithFindingReturn(evidence, state)).toMatchObject({
      findingReturn: contradiction,
    });
    expect(routeWithFindingReturn(parseRoute("/cases/case-1"), state)).toEqual(
      parseRoute("/cases/case-1"),
    );
    expect(
      routeWithFindingReturn(
        evidence,
        findingReturnState("case-2", contradiction),
      ),
    ).toEqual(evidence);
    expect(routeWithFindingReturn(evidence, null)).toEqual(evidence);
  });

  it("only skips reopening the same inspector and selected source", () => {
    const opened = {
      kind: "contradiction",
      id: "C-1",
      sourceId: "EV-090:line=14",
    };

    expect(sameFindingSelection(opened, opened)).toBe(true);
    expect(sameFindingSelection(opened, { ...opened, id: "C-2" })).toBe(false);
    expect(
      sameFindingSelection(opened, { ...opened, sourceId: "EV-091:line=2" }),
    ).toBe(false);
    expect(sameFindingSelection(opened, null)).toBe(false);
  });

  it("verifies that the loaded case still contains the finding", () => {
    expect(caseHasFinding(data, contradiction)).toBe(true);
    expect(
      caseHasFinding(data, { kind: "contradiction", id: "C-missing" }),
    ).toBe(false);
    expect(caseHasFinding(data, { kind: "node", id: "C-1" })).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { demoCase } from "../api/fixtures";
import { ApiError } from "../api/http";
import { caseOpenFailure, demoErrorMessage, loadDemoCase } from "./demo-open";

describe("demo failure message", () => {
  it("uses public-demo wording when the snapshot is unavailable", () => {
    const message = demoErrorMessage(
      new ApiError(404, "no_demo_snapshot", "No demo snapshot."),
      false,
    );
    expect(message).toContain("not available on this deployment");
    expect(message).not.toContain("Upload");
  });

  it("still points to an upload when uploads are enabled", () => {
    const message = demoErrorMessage(
      new ApiError(404, "no_demo_snapshot", "No demo snapshot."),
      true,
    );
    expect(message).toContain("Upload a ZIP");
  });

  it("keeps the backend message for other failures", () => {
    expect(
      demoErrorMessage(new ApiError(503, "unavailable", "Try again shortly.")),
    ).toBe("Try again shortly.");
  });

  it("falls back when an error has no message", () => {
    expect(demoErrorMessage(new Error("   "))).toBe(
      "Could not open the demo case. Try again.",
    );
    expect(demoErrorMessage(undefined)).toBe(
      "Could not open the demo case. Try again.",
    );
  });
});

describe("open failure surface", () => {
  it("routes a requested upload case to the modal error", () => {
    expect(
      caseOpenFailure("uploaded-case", new Error("Board is still loading.")),
    ).toEqual({
      target: "upload",
      message: "Board is still loading.",
    });
  });

  it("routes a demo open to the landing alert", () => {
    expect(
      caseOpenFailure(undefined, new Error("Demo is warming up.")),
    ).toEqual({
      target: "demo",
      message: "Demo is warming up.",
    });
  });
});

describe("loading the demo case", () => {
  it("recovers when the demo request fails and the retry succeeds", async () => {
    let attempts = 0;
    const replayed: string[] = [];
    const source = {
      openDemo: async () => {
        attempts += 1;
        if (attempts === 1)
          throw new ApiError(503, "unavailable", "Demo is warming up.");
        return demoCase.id;
      },
      getCase: async () => demoCase,
      isLive: true,
      requestReplay: (caseId: string) => replayed.push(caseId),
    };

    await expect(loadDemoCase(undefined, source)).rejects.toBeInstanceOf(
      ApiError,
    );
    await expect(loadDemoCase(undefined, source)).resolves.toBe(demoCase);
    expect(attempts).toBe(2);
    expect(replayed).toEqual([demoCase.id]);
  });

  it("recovers when the board fetch fails after the demo opens", async () => {
    let attempts = 0;
    const source = {
      openDemo: async () => demoCase.id,
      getCase: async () => {
        attempts += 1;
        if (attempts === 1)
          throw new ApiError(500, "internal_error", "Board is still loading.");
        return demoCase;
      },
      isLive: true,
      requestReplay: () => {},
    };

    await expect(loadDemoCase(undefined, source)).rejects.toBeInstanceOf(
      ApiError,
    );
    await expect(loadDemoCase(undefined, source)).resolves.toBe(demoCase);
  });

  it("keeps an existing case ID on its own fetch without reopening the demo", async () => {
    let opened = 0;
    const replayed: string[] = [];
    const data = await loadDemoCase("kestrel-demo", {
      openDemo: async () => {
        opened += 1;
        return demoCase.id;
      },
      getCase: async () => demoCase,
      isLive: true,
      requestReplay: (caseId) => replayed.push(caseId),
    });
    expect(data).toBe(demoCase);
    expect(opened).toBe(0);
    expect(replayed).toEqual([]);
  });
});

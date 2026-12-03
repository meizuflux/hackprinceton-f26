import { describe, expect, it } from "vitest";
import { ApiError } from "./http";
import { loadRetryDelay, shouldRetryLoad } from "./retry";

describe("case and project load retries", () => {
  it("retries transient network and server failures", () => {
    expect(shouldRetryLoad(0, new ApiError(0, "unreachable", "offline"))).toBe(
      true,
    );
    expect(shouldRetryLoad(0, new ApiError(503, "unavailable", "busy"))).toBe(
      true,
    );
    expect(shouldRetryLoad(0, new ApiError(408, "timeout", "slow"))).toBe(true);
    expect(shouldRetryLoad(0, new ApiError(429, "rate_limited", "wait"))).toBe(
      true,
    );
    expect(shouldRetryLoad(0, new TypeError("Failed to fetch"))).toBe(true);
  });

  it("does not retry permanent client errors", () => {
    for (const status of [400, 401, 403, 404, 409, 422]) {
      expect(shouldRetryLoad(0, new ApiError(status, "bad", "no"))).toBe(false);
    }
  });

  it("stops after the retry budget", () => {
    const offline = new ApiError(0, "unreachable", "offline");
    expect(shouldRetryLoad(0, offline)).toBe(true);
    expect(shouldRetryLoad(1, offline)).toBe(true);
    expect(shouldRetryLoad(2, offline)).toBe(false);
  });

  it("backs off with a bounded delay", () => {
    expect([0, 1, 2, 3, 4, 8].map(loadRetryDelay)).toEqual([
      1000, 2000, 4000, 8000, 8000, 8000,
    ]);
  });
});

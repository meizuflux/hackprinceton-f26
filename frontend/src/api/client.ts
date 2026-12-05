import { createHttpApi } from "./http";
import type { CaseApi } from "./types";

/**
 * App builds default to the backend at `/api`. Set `VITE_API_BASE_URL=mock`
 * to build a standalone fixture demo. Tests default to the fixture adapter.
 */
export function resolveApiBase(
  configured: string | undefined,
  mode: string,
): string | undefined {
  if (configured === "mock" || (configured === undefined && mode === "test"))
    return undefined;
  return configured?.trim() || "/api";
}

const configured = import.meta.env.VITE_API_BASE_URL;
const mode = import.meta.env.MODE;

/**
 * Kept as literal comparisons so Vite's build-time replacement lets Rollup drop
 * the fixture import below from live builds: only a mock build has a chunk that
 * contains `demoCase`.
 */
const mockBuild =
  configured === "mock" || (configured === undefined && mode === "test");

export const api: CaseApi = mockBuild
  ? (await import("./mock")).mockApi
  : createHttpApi(resolveApiBase(configured, mode) ?? "/api");

export const isMock = api.mode === "mock";

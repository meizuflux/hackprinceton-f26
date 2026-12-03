import { createHttpApi } from "./http";
import type { CaseApi } from "./types";

/**
 * `VITE_API_BASE_URL` selects the backend; `mock` (or an empty value outside
 * development) selects the fixture adapter. Development defaults to `/api`,
 * which Vite proxies to the backend.
 */
export function resolveApiBase(
  configured: string | undefined,
  mode: string,
): string | undefined {
  const value = configured?.trim();
  if (value === "mock") return undefined;
  if (value) return value;
  return mode === "development" ? "/api" : undefined;
}

const configured = import.meta.env.VITE_API_BASE_URL;
const mode = import.meta.env.MODE;

/**
 * Kept as literal comparisons so Vite's build-time replacement lets Rollup drop
 * the fixture import below from live builds: only a mock build has a chunk that
 * contains `demoCase`.
 */
const mockBuild =
  configured === "mock" || (configured === undefined && mode !== "development");

export const api: CaseApi = mockBuild
  ? (await import("./mock")).mockApi
  : createHttpApi(resolveApiBase(configured, mode) ?? "/api");

export const isMock = api.mode === "mock";

import { isApiError } from "./http";

/** How many times a case load or project list is retried after its first failure. */
export const MAX_LOAD_RETRIES = 2;

/**
 * Retry transient failures: an unreachable service (status 0), server errors,
 * request timeouts and rate limits. Permanent 4xx answers are not retried.
 */
export function shouldRetryLoad(
  failureCount: number,
  error: unknown,
  maxRetries = MAX_LOAD_RETRIES,
): boolean {
  if (failureCount >= maxRetries) return false;
  if (!isApiError(error)) return true;
  return (
    error.status === 0 ||
    error.status === 408 ||
    error.status === 429 ||
    error.status >= 500
  );
}

/** Bounded exponential backoff: 1s, 2s, 4s, then no more than 8s. */
export function loadRetryDelay(failureCount: number): number {
  return Math.min(1000 * 2 ** failureCount, 8000);
}

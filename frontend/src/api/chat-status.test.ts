import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

const loadChatWithBackend = async () => {
  vi.stubEnv("VITE_API_BASE_URL", "http://127.0.0.1:8000");
  vi.resetModules();
  return import("./chat");
};

describe("chat status with a configured backend", () => {
  it("rejects a failed status check so the caller can offer a retry", async () => {
    const { chatApi } = await loadChatWithBackend();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
    await expect(chatApi.status("case-123")).rejects.toThrow("offline");
  });

  it("preserves an aborted status request", async () => {
    const { chatApi } = await loadChatWithBackend();
    const abort = new DOMException("Aborted", "AbortError");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(abort));
    await expect(chatApi.status("case-123")).rejects.toBe(abort);
  });

  it("returns the mock unavailable status without fetching when no backend is configured outside test mode", async () => {
    vi.stubEnv("MODE", "production");
    vi.stubEnv("VITE_API_BASE_URL", "mock");
    vi.stubEnv("VITE_CHAT_API_BASE_URL", "");
    vi.resetModules();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { chatApi } = await import("./chat");
    await expect(chatApi.status("case-123")).resolves.toEqual({
      available: false,
      reason: "Chat is unavailable for this fictional preview case.",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

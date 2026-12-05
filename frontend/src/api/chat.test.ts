import { afterEach, describe, expect, it, vi } from "vitest";
import { chatApi, ChatRequestError, resolveChatBase } from "./chat";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("chat base URL", () => {
  it("uses a bare backend origin without inventing an /api prefix", () => {
    const base = resolveChatBase(
      "http://127.0.0.1:8000",
      undefined,
      "development",
    );
    const url = `${base}/chat/status?case_id=case-123`;
    expect(url).toBe("http://127.0.0.1:8000/chat/status?case_id=case-123");
    expect(url).not.toContain("/api");
  });

  it("keeps exactly one /api when the configured base has it", () => {
    for (const configured of ["/api/", "http://127.0.0.1:8000/api/"]) {
      const base = resolveChatBase(configured, undefined, "production");
      expect(base.endsWith("/api")).toBe(true);
      expect(`${base}/chat/status`.match(/\/api(?=\/)/g)).toHaveLength(1);
    }
  });

  it("follows the shared API base when no chat base is set", () => {
    expect(resolveChatBase(undefined, undefined, "development")).toBe("/api");
    expect(resolveChatBase(undefined, "/api", "production")).toBe("/api");
    expect(
      resolveChatBase(undefined, "http://127.0.0.1:8000", "production"),
    ).toBe("http://127.0.0.1:8000");
    const url = `${resolveChatBase(undefined, "/api", "production")}/chat/status`;
    expect(url.match(/\/api(?=\/)/g)).toHaveLength(1);
  });
});

describe("chat API adapter", () => {
  it("enables chat only for an authoritative matching case", async () => {
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            available: true,
            authoritative: true,
            case_id: "case-123",
          }),
          { status: 200 },
        ),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(chatApi.status("case-123")).resolves.toEqual({
      available: true,
      authoritative: true,
      case_id: "case-123",
    });
    await expect(chatApi.status("other-case")).resolves.toMatchObject({
      available: false,
      reason: "Chat is connected to a different case.",
    });
  });

  it("does not enable non-authoritative chat", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(
            JSON.stringify({ available: true, case_id: "case-123" }),
            { status: 200 },
          ),
        ),
    );
    await expect(chatApi.status("case-123")).resolves.toMatchObject({
      available: false,
      reason: "Chat is not connected to an authoritative ingested case.",
    });
  });

  it("keeps the fictional preview message without a configured backend", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
    await expect(chatApi.status("case-123")).resolves.toEqual({
      available: false,
      reason: "Chat is unavailable for this fictional preview case.",
    });
  });

  it("preserves an aborted status request", async () => {
    const abort = new DOMException("Aborted", "AbortError");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(abort));
    await expect(chatApi.status("case-123")).rejects.toBe(abort);
  });

  it("sends a multi-turn request with its thread ID and propagates cancellation", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          thread_id: "thread-1",
          message: { role: "assistant", content: "No sourced answer yet." },
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const controller = new AbortController();

    await expect(
      chatApi.send("case/one", "Follow up", "thread-1", controller.signal),
    ).resolves.toMatchObject({ thread_id: "thread-1" });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/cases/case%2Fone/chat",
      expect.objectContaining({
        method: "POST",
        signal: controller.signal,
        body: JSON.stringify({ message: "Follow up", thread_id: "thread-1" }),
      }),
    );

    const cancelled = new AbortController();
    cancelled.abort();
    fetchMock.mockRejectedValueOnce(new DOMException("Aborted", "AbortError"));
    await expect(
      chatApi.send("case-123", "Question", undefined, cancelled.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it("surfaces backend errors without inventing a reply", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ detail: "Model is not configured." }), {
          status: 503,
        }),
      ),
    );
    await expect(chatApi.send("case-123", "Question")).rejects.toThrow(
      "Model is not configured.",
    );
  });

  it("rejects malformed replies before they reach the transcript", async () => {
    for (const payload of [
      null,
      {},
      { thread_id: "a", message: { role: "user", content: "spoof" } },
      {
        thread_id: "a",
        message: { role: "assistant", content: "text", citations: [null] },
      },
    ]) {
      vi.stubGlobal(
        "fetch",
        vi
          .fn()
          .mockResolvedValue(
            new Response(JSON.stringify(payload), { status: 200 }),
          ),
      );
      await expect(chatApi.send("case-123", "Question")).rejects.toThrow(
        "invalid response",
      );
    }
  });

  it("keeps suggested questions with their recorded flag", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            available: true,
            authoritative: true,
            case_id: "case-123",
            live: false,
            mode: "replay",
            suggestions: [
              { question: "Who was at the door?", recorded: true },
              { question: "", recorded: true },
            ],
          }),
          { status: 200 },
        ),
      ),
    );
    await expect(chatApi.status("case-123")).resolves.toMatchObject({
      available: true,
      live: false,
      suggestions: [{ question: "Who was at the door?", recorded: true }],
    });
  });

  it("reports a replay miss without a key as needs_api_key", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: { code: "needs_api_key", message: "Not recorded." },
          }),
          { status: 503 },
        ),
      ),
    );
    const error = await chatApi.send("case-123", "Question").catch((e) => e);
    expect(error).toBeInstanceOf(ChatRequestError);
    expect(error).toMatchObject({ code: "needs_api_key", status: 503 });
  });

  it("drops observations whose citations do not resolve", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            thread_id: "t",
            replayed: true,
            message: {
              role: "assistant",
              content: "Answer",
              evidence_status: "partial",
              summary: "Answer",
              citations: [
                {
                  evidence_id: "EV-071",
                  locator: "seq=40162",
                  excerpt: "x",
                  source_id: "EV-071:seq=40162",
                },
              ],
              observations: [
                { text: "kept", citations: [0] },
                { text: "out of range", citations: [3] },
                { text: "uncited", citations: [] },
              ],
              inference: "maybe",
              unknowns: ["who"],
            },
          }),
          { status: 200 },
        ),
      ),
    );
    const reply = await chatApi.send("case-123", "Question");
    expect(reply.replayed).toBe(true);
    expect(reply.message.observations).toEqual([
      { text: "kept", citations: [0] },
    ]);
    expect(reply.message.inference).toBe("maybe");
  });

  it("maps offline failures and non-JSON responses to ChatRequestError", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new TypeError("Failed to fetch")),
    );
    await expect(chatApi.send("case-123", "Question")).rejects.toMatchObject({
      name: "ChatRequestError",
      code: "unreachable",
      message: "Failed to fetch",
    });

    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("")));
    await expect(chatApi.send("case-123", "Question")).rejects.toMatchObject({
      name: "ChatRequestError",
      code: "unreachable",
      message: "The chat service is unreachable.",
    });

    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response("<html>502 Bad Gateway</html>", { status: 502 }),
        ),
    );
    await expect(chatApi.send("case-123", "Question")).rejects.toMatchObject({
      name: "ChatRequestError",
      status: 502,
      message: "Chat service returned 502.",
    });

    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response("<html>not json</html>", { status: 200 }),
        ),
    );
    await expect(chatApi.send("case-123", "Question")).rejects.toMatchObject({
      name: "ChatRequestError",
      code: "invalid_response",
      status: 200,
    });
  });
});

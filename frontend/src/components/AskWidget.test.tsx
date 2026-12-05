import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AskWidget, submitToChat } from "./AskWidget";
import { takeQueuedQuestion } from "./chat-handoff";
import { useCaseChat } from "./useCaseChat";

vi.mock("./useCaseChat", () => ({ useCaseChat: vi.fn() }));

describe("AskWidget", () => {
  it("queues the question and opens the chat tab instead of answering on the map", () => {
    const onAsk = vi.fn();
    expect(
      submitToChat("c1", "  What happened? ", true, true, false, onAsk),
    ).toBe(true);
    expect(onAsk).toHaveBeenCalledOnce();
    expect(takeQueuedQuestion("c1")).toBe("What happened?");
    expect(takeQueuedQuestion("c1")).toBeUndefined();
  });
  it("ignores empty questions and unavailable chat", () => {
    const onAsk = vi.fn();
    expect(submitToChat("c2", "   ", true, true, false, onAsk)).toBe(false);
    expect(submitToChat("c2", "Hi", false, true, false, onAsk)).toBe(false);
    expect(onAsk).not.toHaveBeenCalled();
    expect(takeQueuedQuestion("c2")).toBeUndefined();
  });
  it("renders only a small input, never answers", () => {
    vi.mocked(useCaseChat).mockReturnValue({
      status: { available: false, suggestions: [] },
      live: false,
    } as unknown as ReturnType<typeof useCaseChat>);
    const html = renderToStaticMarkup(
      <AskWidget caseId="c3" onAsk={() => {}} />,
    );
    expect(html).toContain("ask-box");
    expect(html).not.toContain("chat-message");
  });
  it("disables free-form chat in replay-only mode and keeps recorded suggestions usable", () => {
    vi.mocked(useCaseChat).mockReturnValue({
      status: {
        available: true,
        live: false,
        reason: "Replay-only mode",
        suggestions: [{ question: "What happened?", recorded: true }],
      },
      live: false,
    } as unknown as ReturnType<typeof useCaseChat>);

    const onAsk = vi.fn();
    const html = renderToStaticMarkup(<AskWidget caseId="c4" onAsk={onAsk} />);

    expect(html).toContain('id="ask-widget-input"');
    expect(html).toContain(
      'disabled="" placeholder="Live questions are disabled on this server"',
    );
    expect(html).toContain(
      'class="ask-send" aria-label="Send question" disabled=""',
    );
    expect(html).toContain('class="ask-chip"');
    expect(html).toContain('aria-label="Recorded questions"');
    expect(html).toContain(
      "Replay-only: choose a recorded question to hear its answer.",
    );
    expect(
      submitToChat("c4", "What happened?", true, false, false, onAsk),
    ).toBe(false);
    expect(submitToChat("c4", "What happened?", true, false, true, onAsk)).toBe(
      true,
    );
    expect(onAsk).toHaveBeenCalledOnce();
  });

  it("stays disabled while chat availability waits on an unfinished upload", () => {
    const html = renderToStaticMarkup(
      <AskWidget caseId="c4" enabled={false} onAsk={() => {}} />,
    );
    expect(html).toContain("Chat is unavailable");
    expect(html).toContain("disabled");
  });
});

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChatThread } from "./ChatPanel";
import type { useCaseChat } from "./useCaseChat";

type CaseChat = ReturnType<typeof useCaseChat>;

const chat = (overrides: Partial<CaseChat> = {}): CaseChat =>
  ({
    status: null,
    statusError: undefined,
    messages: [],
    pending: false,
    failure: undefined,
    live: false,
    ask: () => false,
    retry: () => {},
    cancel: () => {},
    recheck: () => {},
    ...overrides,
  }) as CaseChat;

describe("ChatThread availability check", () => {
  it("keeps the pending check visible while availability is unknown", () => {
    const html = renderToStaticMarkup(
      <ChatThread chat={chat()} sourceIds={[]} onOpenSource={() => {}} />,
    );
    expect(html).toContain("Checking chat availability");
    expect(html).not.toContain("Could not check chat availability");
  });

  it("offers a manual retry after a rejected status request", () => {
    const html = renderToStaticMarkup(
      <ChatThread
        chat={chat({ statusError: "The chat service is unreachable." })}
        sourceIds={[]}
        onOpenSource={() => {}}
      />,
    );
    expect(html).toContain("Could not check chat availability");
    expect(html).toContain("The chat service is unreachable.");
    expect(html).toContain("Try again");
    expect(html).not.toContain("Checking chat availability");
  });
});

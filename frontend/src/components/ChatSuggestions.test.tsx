import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ChatStatus } from "../api/chat";
import { ChatComposer } from "./ChatComposer";
import { ChatFailureNotice, ChatSuggestions } from "./ChatSuggestions";

const status: ChatStatus = {
  available: true,
  live: false,
  suggestions: [
    { question: "Who was there?", recorded: true },
    { question: "Where was he?", recorded: true },
    { question: "Who uses the phone?", recorded: false },
  ],
};

describe("ChatSuggestions", () => {
  it("lists every suggestion before the first question", () => {
    const html = renderToStaticMarkup(
      <ChatSuggestions
        status={status}
        live={false}
        disabled={false}
        onAsk={() => {}}
      />,
    );
    expect(html).toContain("Suggested questions");
    expect(html).toContain("Who was there?");
    expect(html).toContain("Who uses the phone?");
  });

  it("shows only questions not yet asked once a conversation exists", () => {
    const html = renderToStaticMarkup(
      <ChatSuggestions
        status={status}
        live={false}
        disabled={false}
        onAsk={() => {}}
        compact
        asked={["Who was there?"]}
      />,
    );
    expect(html).toContain("Ask next");
    expect(html).not.toContain("Who was there?");
    expect(html).toContain("Where was he?");
  });

  it("holds suggestions while an answer is still playing", () => {
    const html = renderToStaticMarkup(
      <ChatSuggestions
        status={status}
        live={false}
        disabled
        onAsk={() => {}}
        compact
        asked={[]}
      />,
    );
    expect(html.match(/disabled=""/g)?.length).toBe(3);
  });

  it("renders nothing when every suggestion has been asked", () => {
    const html = renderToStaticMarkup(
      <ChatSuggestions
        status={status}
        live={false}
        disabled={false}
        onAsk={() => {}}
        compact
        asked={status.suggestions!.map((s) => s.question)}
      />,
    );
    expect(html).toBe("");
  });

  it("names the configured key from the server's status reason", () => {
    const html = renderToStaticMarkup(
      <ChatSuggestions
        status={{
          available: true,
          live: false,
          reason:
            "Live questions need an API key (GEMINI_API_KEY) for google_genai:gemini-pro on the server.",
          suggestions: [{ question: "Who was there?", recorded: false }],
        }}
        live={false}
        disabled={false}
        onAsk={() => {}}
      />,
    );
    expect(html).toContain("GEMINI_API_KEY");
    expect(html).not.toContain("Anthropic");
  });

  it("renders replay_only failures as a status notice without Retry", () => {
    const html = renderToStaticMarkup(
      <ChatFailureNotice
        failure={{
          code: "replay_only",
          message:
            "This deployment answers only recorded questions. Live questions are disabled by the server.",
        }}
        pending={false}
        onRetry={() => {}}
      />,
    );
    expect(html).toContain('role="status"');
    expect(html).toContain("Replay-only mode.");
    expect(html).toContain("Live questions are disabled by the server.");
    expect(html).not.toContain("Needs an API key");
    expect(html).not.toContain("Retry");
  });
});

describe("ChatComposer", () => {
  it("explains replay-only deployments without asking for an API key", () => {
    const html = renderToStaticMarkup(
      <ChatComposer
        inputId="chat-test"
        live={false}
        available
        pending={false}
        replayOnly
        onAsk={() => false}
        onCancel={() => {}}
      />,
    );
    expect(html).toContain("Live questions are disabled on this server");
    expect(html).toContain("replay-only");
    expect(html).not.toContain("API key");
  });
});

describe("ChatFailureNotice", () => {
  it("keeps the backend's provider and key hint", () => {
    const html = renderToStaticMarkup(
      <ChatFailureNotice
        failure={{
          code: "needs_api_key",
          message:
            "This answer has not been recorded, and live questions need an API key (GEMINI_API_KEY) on the server.",
        }}
        pending={false}
        onRetry={() => {}}
      />,
    );
    expect(html).toContain("GEMINI_API_KEY");
    expect(html).not.toContain("Anthropic");
  });

  it("renders replay_only failures as a status notice without Retry", () => {
    const html = renderToStaticMarkup(
      <ChatFailureNotice
        failure={{
          code: "replay_only",
          message:
            "This deployment answers only recorded questions. Live questions are disabled by the server.",
        }}
        pending={false}
        onRetry={() => {}}
      />,
    );
    expect(html).toContain('role="status"');
    expect(html).toContain("Replay-only mode.");
    expect(html).toContain("Live questions are disabled by the server.");
    expect(html).not.toContain("Needs an API key");
    expect(html).not.toContain("Retry");
  });
});

describe("ChatComposer", () => {
  it("explains replay-only deployments without asking for an API key", () => {
    const html = renderToStaticMarkup(
      <ChatComposer
        inputId="chat-test"
        live={false}
        available
        pending={false}
        replayOnly
        onAsk={() => false}
        onCancel={() => {}}
      />,
    );
    expect(html).toContain("Live questions are disabled on this server");
    expect(html).toContain("replay-only");
    expect(html).not.toContain("API key");
  });
});

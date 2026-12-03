import { KeyRound, RotateCw } from "lucide-react";
import type { ChatStatus } from "../api/chat";
import type { ChatFailure } from "./useCaseChat";

/**
 * Suggested questions: recorded answers replay without a model call; others need a live (billed) call.
 * Before the first question they are the full list; once a conversation exists, `compact` shows the questions not yet
 * asked as a short row above the composer, so they never push the conversation down.
 */
export function ChatSuggestions({
  status,
  live,
  disabled,
  onAsk,
  compact = false,
  asked = [],
}: {
  status: ChatStatus;
  live: boolean;
  disabled: boolean;
  onAsk: (question: string) => void;
  compact?: boolean;
  asked?: readonly string[];
}) {
  const suggestions = (status.suggestions ?? []).filter(
    (s) => !compact || !asked.includes(s.question),
  );
  if (!suggestions.length) return null;
  const anyRecorded = suggestions.some((s) => s.recorded);
  if (compact) {
    return (
      <div className="chat-next" aria-label="More suggested questions">
        <span className="chat-next-label">Ask next</span>
        <ul>
          {suggestions.map((s) => (
            <li key={s.question}>
              <button
                type="button"
                className="chat-next-chip"
                title={s.question}
                disabled={disabled || !(s.recorded || live)}
                onClick={() => onAsk(s.question)}
              >
                {s.question}
              </button>
            </li>
          ))}
        </ul>
      </div>
    );
  }
  return (
    <div className="chat-suggestions">
      <h3 id="chat-suggestions-heading">Suggested questions</h3>
      {!live && !anyRecorded && (
        <p className="chat-hint">
          <KeyRound size={13} aria-hidden="true" />
          {status.reason ??
            "Answers to these questions have not been recorded, and live questions need an API key on the server."}
        </p>
      )}
      <ul aria-labelledby="chat-suggestions-heading">
        {suggestions.map((s) => {
          const usable = s.recorded || live;
          return (
            <li key={s.question}>
              <button
                type="button"
                className={`chat-suggestion ${s.recorded ? "is-recorded" : ""}`}
                disabled={disabled || !usable}
                onClick={() => onAsk(s.question)}
              >
                <span>{s.question}</span>
                <small>
                  {s.recorded
                    ? "Recorded answer · no model call"
                    : live
                      ? "Live model call"
                      : "Not recorded yet"}
                </small>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function ChatFailureNotice({
  failure,
  pending,
  onRetry,
}: {
  failure: ChatFailure;
  pending: boolean;
  onRetry: () => void;
}) {
  if (failure.code === "needs_api_key" || failure.code === "replay_only") {
    const replayOnly = failure.code === "replay_only";
    return (
      <div className="chat-notice" role="status">
        <KeyRound size={14} aria-hidden="true" />
        <p>
          <strong>
            {replayOnly ? "Replay-only mode." : "Needs an API key."}
          </strong>{" "}
          {failure.message ||
            (replayOnly
              ? "This deployment answers only recorded questions."
              : "This answer has not been recorded, and live questions need an API key on the server.")}
        </p>
      </div>
    );
  }
  return (
    <div className="chat-error" role="alert">
      <span>{failure.message}</span>
      <button type="button" onClick={onRetry} disabled={pending}>
        <RotateCw size={14} aria-hidden="true" /> Retry
      </button>
    </div>
  );
}

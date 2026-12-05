import { ArrowUp, List, MessageSquareText } from "lucide-react";
import { useId, useState, type CSSProperties } from "react";
import { queueQuestion } from "./chat-handoff";
import { useCaseChat } from "./useCaseChat";
import "./chat-panel.css";
import "./ask-widget.css";

/** Queues the question for the chat tab and asks the host to open it. Returns whether it was submitted. */
export function submitToChat(
  caseId: string,
  text: string,
  available: boolean,
  live: boolean,
  recordedSuggestion = false,
  onAsk: () => void,
) {
  const question = text.trim();
  if (!question || !available || (!live && !recordedSuggestion)) return false;
  queueQuestion(caseId, question);
  onAsk();
  return true;
}

/**
 * Small "Ask a question" box on the mind map. It renders no answers: submitting opens the chat tab, which asks the
 * question and plays the answer there. Sits above the minimap and zoom controls, clear of the legend. Suggested
 * questions stay hidden until the box is hovered or focused, then rise above it without moving it.
 */
export function AskWidget({
  caseId,
  enabled = true,
  onAsk,
}: {
  caseId: string;
  enabled?: boolean;
  /** Called after the question is queued; the host navigates to the chat tab. */
  onAsk: () => void;
}) {
  const chat = useCaseChat(caseId, { enabled });
  const [draft, setDraft] = useState("");
  const [showRecorded, setShowRecorded] = useState(false);
  const suggestionsId = useId();
  const available = enabled && chat.status?.available === true;
  const freeFormEnabled = available && chat.live;
  const replayOnly =
    chat.status?.reason?.toLowerCase().includes("replay-only") ?? false;
  const recorded = (chat.status?.suggestions ?? []).filter(
    (s) => s.recorded || chat.live,
  );

  const submit = (text: string, recordedSuggestion = false) => {
    if (
      submitToChat(
        caseId,
        text,
        available,
        chat.live,
        recordedSuggestion,
        onAsk,
      )
    )
      setDraft("");
  };

  return (
    <form
      className="ask-widget"
      aria-label="Ask a question"
      onSubmit={(event) => {
        event.preventDefault();
        submit(draft);
      }}
    >
      {available && recorded.length > 0 && (
        <ul
          id={suggestionsId}
          className="ask-chips"
          aria-label="Suggested questions"
          hidden={!chat.live && !showRecorded}
          data-open={!chat.live && showRecorded}
        >
          {recorded.slice(0, 3).map((s, i, all) => (
            // Nearest the box rises first.
            <li
              key={s.question}
              style={
                {
                  "--chip-delay": `${(all.length - 1 - i) * 45}ms`,
                } as CSSProperties
              }
            >
              <button
                type="button"
                className="ask-chip"
                title={s.question}
                onClick={() => submit(s.question, s.recorded)}
              >
                {s.question}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="ask-box">
        <MessageSquareText size={16} aria-hidden="true" />
        <label className="sr-only" htmlFor="ask-widget-input">
          Ask a question
        </label>
        <input
          id="ask-widget-input"
          value={draft}
          maxLength={1000}
          onChange={(event) => setDraft(event.target.value)}
          disabled={!freeFormEnabled}
          placeholder={
            !available
              ? "Chat is unavailable"
              : chat.live
                ? "Ask about the evidence…"
                : replayOnly
                  ? "Live questions are disabled on this server"
                  : "Typing needs an API key on the server"
          }
        />
        {!chat.live && available && recorded.length > 0 && (
          <button
            type="button"
            className="ask-recorded-toggle"
            aria-label="Recorded questions"
            aria-expanded={showRecorded}
            aria-controls={suggestionsId}
            onClick={() => setShowRecorded((open) => !open)}
          >
            <List size={16} aria-hidden="true" />
          </button>
        )}
        <button
          type="submit"
          className="ask-send"
          aria-label="Send question"
          disabled={!draft.trim() || !freeFormEnabled}
        >
          <ArrowUp size={15} />
        </button>
      </div>
      {available && !chat.live && (
        <p className="ask-note">
          {replayOnly
            ? "Replay-only: choose a recorded question to hear its answer."
            : "Only recorded answers are available without a server API key."}
        </p>
      )}
    </form>
  );
}

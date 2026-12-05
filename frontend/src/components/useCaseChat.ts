import { useCallback, useEffect, useRef, useState } from "react";
import {
  chatApi,
  ChatRequestError,
  type ChatMessage,
  type ChatStatus,
  type ChatStep,
} from "../api/chat";
import { subscribeQueue, takeQueuedQuestion } from "./chat-handoff";

/** How an answer was produced: replayed from the recorded cache, or a live (billed) model call. */
export type ChatEntry = ChatMessage & {
  origin?: "suggested" | "typed";
  replayed?: boolean;
  steps?: ChatStep[];
  /** A reply that just arrived: the thread plays its steps and types the answer once. */
  animate?: boolean;
};

export type ChatFailure = {
  message: string;
  /** `needs_api_key` or `replay_only`: not recorded, and the server will not make a live call. */
  code?: string;
};

/** Shared state for the /chat page and the board's floating "Ask a question" widget. */
export function useCaseChat(
  caseId: string,
  /** Only the chat tab asks questions queued from the mind map; the map widget must not take them. */
  {
    takeQueued = false,
    enabled = true,
  }: { takeQueued?: boolean; enabled?: boolean } = {},
) {
  const [status, setStatus] = useState<ChatStatus | null>(null);
  const [messages, setMessages] = useState<ChatEntry[]>([]);
  const [threadId, setThreadId] = useState<string>();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<ChatFailure>();
  const [statusError, setStatusError] = useState<string>();
  const [statusCheck, setStatusCheck] = useState(0);
  const activeRequest = useRef<AbortController | null>(null);
  const threadRef = useRef<string | undefined>(undefined);
  threadRef.current = threadId;

  useEffect(() => {
    if (!enabled) {
      setStatus(null);
      setStatusError(undefined);
      return;
    }
    const controller = new AbortController();
    setStatus(null);
    setStatusError(undefined);
    void chatApi
      .status(caseId, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setStatus(result);
      })
      .catch((cause) => {
        // An abort is a case change or a manual recheck replacing this request,
        // not a failed availability check.
        if (controller.signal.aborted) return;
        setStatusError(
          cause instanceof Error && cause.message.trim()
            ? cause.message
            : "Could not check chat availability.",
        );
      });
    return () => controller.abort();
  }, [caseId, statusCheck, enabled]);

  useEffect(() => {
    setMessages([]);
    setThreadId(undefined);
    setFailure(undefined);
    setPending(false);
    setStatusError(undefined);
    return () => {
      activeRequest.current?.abort();
      activeRequest.current = null;
    };
  }, [caseId]);

  const send = useCallback(
    async (text: string, origin: "suggested" | "typed") => {
      activeRequest.current?.abort();
      const controller = new AbortController();
      activeRequest.current = controller;
      setPending(true);
      setFailure(undefined);
      try {
        const reply = await chatApi.send(
          caseId,
          text,
          threadRef.current,
          controller.signal,
        );
        if (activeRequest.current !== controller) return;
        setThreadId(reply.thread_id);
        setMessages((current) => [
          ...current,
          {
            ...reply.message,
            origin: reply.suggested ? "suggested" : origin,
            replayed: reply.replayed,
            steps: reply.steps,
            animate: true,
          },
        ]);
      } catch (cause) {
        if (
          activeRequest.current === controller &&
          !(cause instanceof DOMException && cause.name === "AbortError")
        ) {
          setFailure({
            message:
              cause instanceof Error ? cause.message : "Chat request failed.",
            code: cause instanceof ChatRequestError ? cause.code : undefined,
          });
        }
      } finally {
        if (activeRequest.current === controller) {
          activeRequest.current = null;
          setPending(false);
        }
      }
    },
    [caseId],
  );

  const ask = useCallback(
    (text: string) => {
      const question = text.trim();
      if (!question || pending || !status?.available) return false;
      const origin = status.suggestions?.some((s) => s.question === question)
        ? "suggested"
        : "typed";
      setMessages((current) => [
        ...current,
        { role: "user", content: question, origin },
      ]);
      void send(question, origin);
      return true;
    },
    [pending, status, send],
  );

  // A question queued from the mind map widget is asked here, where the answer plays out.
  const [queueTick, setQueueTick] = useState(0);
  useEffect(
    () =>
      takeQueued ? subscribeQueue(() => setQueueTick((n) => n + 1)) : undefined,
    [takeQueued],
  );
  useEffect(() => {
    if (!takeQueued || !status?.available || pending) return;
    const question = takeQueuedQuestion(caseId);
    if (!question) return;
    const recorded = status.suggestions?.some(
      (s) => s.question === question && s.recorded,
    );
    if (status.live === false && !recorded) {
      const replayOnly = status.reason?.toLowerCase().includes("replay-only");
      setFailure({
        message: status.reason || "This answer has not been recorded.",
        code: replayOnly ? "replay_only" : "needs_api_key",
      });
      return;
    }
    ask(question);
  }, [takeQueued, caseId, status, pending, queueTick, ask]);

  const retry = useCallback(() => {
    const lastUser = [...messages].reverse().find((m) => m.role === "user");
    if (!lastUser || pending || !status?.available) return;
    void send(lastUser.content, lastUser.origin ?? "typed");
  }, [messages, pending, status, send]);

  const cancel = useCallback(() => {
    activeRequest.current?.abort();
    activeRequest.current = null;
    setPending(false);
  }, []);

  return {
    status,
    /** A rejected availability check: keep the pending view and offer a manual retry. */
    statusError,
    messages,
    pending,
    failure,
    ask,
    retry,
    cancel,
    recheck: () => setStatusCheck((value) => value + 1),
    /** Typed questions need a server key; without one only recorded answers replay. */
    live: status?.available === true && status.live !== false,
  };
}

import { resolveApiBase } from "./client";

/** Backend case chat contract (see frontend/CHAT.md). This adapter never supplies mock answers. */
export type ChatCitation = {
  evidence_id: string;
  locator: Record<string, unknown> | string;
  excerpt: string;
  /** Present only when the backend can resolve this citation into CaseData.sources. */
  source_id?: string;
};

export type EvidenceStatus = "supported" | "partial" | "insufficient";

/** A cited observation; `citations` index into the message's `citations`. */
export type ChatObservation = { text: string; citations: number[] };

export type ChatMessage = {
  role: "user" | "assistant";
  content: string;
  citations?: ChatCitation[];
  evidence_status?: EvidenceStatus;
  summary?: string;
  observations?: ChatObservation[];
  inference?: string;
  unknowns?: string[];
};

export type ChatSuggestion = { question: string; recorded: boolean };

export type ChatStatus = {
  available: boolean;
  case_id?: string;
  authoritative?: boolean;
  /** True when the server holds an API key and allows live chat, so typed questions call the model. */
  live?: boolean;
  mode?: "live" | "replay";
  model?: string;
  modelId?: string;
  suggestions?: ChatSuggestion[];
  reason?: string;
};

export type ChatReply = {
  thread_id: string;
  message: ChatMessage;
  /** The question matched a suggested question and was answered without thread history. */
  suggested?: boolean;
  /** Every model response came from the recorded cache: no model call was billed. */
  replayed?: boolean;
  model_calls?: number;
  /** The answer's tool loop in order (backend/TRACE.md). */
  steps?: ChatStep[];
};

export type ChatStep =
  | {
      type: "model_call";
      inputTokens: number;
      outputTokens: number;
      costUsd: number;
      costSource?: "priced" | "unpriced";
      durationMs: number;
      durationSource: "recorded" | "estimated" | "live";
    }
  | {
      type: "tool_call";
      tool: string;
      args: Record<string, unknown>;
      resultChars: number;
    };

export class ChatRequestError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "ChatRequestError";
  }
}

/**
 * Chat paths are relative to a base. Same-origin deployments use `/api` (Vite
 * and Caddy forward it to the backend). When `VITE_CHAT_API_BASE_URL` is set,
 * use it verbatim: a bare backend origin such as `http://127.0.0.1:8000`
 * reaches `/chat/status` directly, and a proxied prefix must include `/api`
 * itself. Only a trailing slash is removed, so `/api` is never doubled.
 */
export function resolveChatBase(
  configuredChat: string | undefined,
  configuredApi: string | undefined,
  mode: string,
): string {
  const configured = configuredChat?.trim();
  if (configured) return configured.replace(/\/+$/, "");
  const shared = resolveApiBase(configuredApi, mode);
  return shared ? shared.replace(/\/+$/, "") : "/api";
}

const hasChatBackend = Boolean(
  import.meta.env.VITE_CHAT_API_BASE_URL?.trim() ||
  resolveApiBase(import.meta.env.VITE_API_BASE_URL, import.meta.env.MODE),
);
const apiBase = resolveChatBase(
  import.meta.env.VITE_CHAT_API_BASE_URL,
  import.meta.env.VITE_API_BASE_URL,
  import.meta.env.MODE,
);

async function readJsonBody(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError")
      throw error;
    return undefined;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${apiBase}${path}`, {
      ...init,
      headers: { "Content-Type": "application/json", ...init?.headers },
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError")
      throw error;
    throw new ChatRequestError(
      error instanceof Error && error.message.trim()
        ? error.message
        : "The chat service is unreachable.",
      "unreachable",
    );
  }
  if (!response.ok) {
    const detail = (await readJsonBody(response)) as
      | {
          error?: { message?: unknown; code?: unknown };
          detail?: unknown;
        }
      | null
      | undefined;
    const message =
      typeof detail?.error?.message === "string" && detail.error.message.trim()
        ? detail.error.message
        : typeof detail?.detail === "string" && detail.detail.trim()
          ? detail.detail
          : `Chat service returned ${response.status}.`;
    throw new ChatRequestError(
      message,
      typeof detail?.error?.code === "string" ? detail.error.code : undefined,
      response.status,
    );
  }
  const body = await readJsonBody(response);
  if (body === undefined) {
    throw new ChatRequestError(
      "The chat service returned a response the app could not read. Try again.",
      "invalid_response",
      response.status,
    );
  }
  return body as T;
}

function validCitation(citation: ChatCitation | null | undefined) {
  return (
    !!citation &&
    typeof citation.evidence_id === "string" &&
    !!citation.evidence_id &&
    typeof citation.excerpt === "string" &&
    !!citation.locator &&
    (typeof citation.locator === "string" ||
      (typeof citation.locator === "object" &&
        !Array.isArray(citation.locator))) &&
    (citation.source_id === undefined || typeof citation.source_id === "string")
  );
}

/** Keeps only well-formed structured fields; observation citations must point at a returned citation. */
function sanitize(message: ChatMessage): ChatMessage {
  const count = message.citations?.length ?? 0;
  const observations = Array.isArray(message.observations)
    ? message.observations.filter(
        (o) =>
          o &&
          typeof o.text === "string" &&
          Array.isArray(o.citations) &&
          o.citations.length > 0 &&
          o.citations.every((i) => Number.isInteger(i) && i >= 0 && i < count),
      )
    : undefined;
  return {
    role: "assistant",
    content: message.content,
    citations: message.citations,
    evidence_status: message.evidence_status,
    summary: typeof message.summary === "string" ? message.summary : undefined,
    observations,
    inference:
      typeof message.inference === "string" ? message.inference : undefined,
    unknowns: Array.isArray(message.unknowns)
      ? message.unknowns.filter((u) => typeof u === "string")
      : undefined,
  };
}

export function citationLabel(citation: ChatCitation) {
  return `${citation.evidence_id} ${
    typeof citation.locator === "string"
      ? citation.locator
      : JSON.stringify(citation.locator)
  }`;
}

export const chatApi = {
  async status(caseId: string, signal?: AbortSignal): Promise<ChatStatus> {
    if (!hasChatBackend && import.meta.env.MODE !== "test") {
      return {
        available: false,
        reason: "Chat is unavailable for this fictional preview case.",
      };
    }
    let result: ChatStatus;
    try {
      result = await request<ChatStatus>(
        `/chat/status?case_id=${encodeURIComponent(caseId)}`,
        { signal },
      );
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError")
        throw error;
      // A fixture build has no chat service at all: keep the honest preview
      // message. A configured backend failure is transient, so the hook can
      // keep the pending view and offer a retry.
      if (!hasChatBackend) {
        return {
          available: false,
          reason: "Chat is unavailable for this fictional preview case.",
        };
      }
      throw error;
    }
    if (result.case_id !== caseId) {
      return {
        available: false,
        case_id: result.case_id,
        reason: "Chat is connected to a different case.",
      };
    }
    if (result.available && result.authoritative !== true) {
      return {
        available: false,
        case_id: result.case_id,
        reason: "Chat is not connected to an authoritative ingested case.",
      };
    }
    const suggestions = Array.isArray(result.suggestions)
      ? result.suggestions.filter(
          (s) => s && typeof s.question === "string" && s.question.trim(),
        )
      : undefined;
    return {
      ...result,
      available: result.available === true,
      ...(suggestions ? { suggestions } : {}),
    };
  },

  async send(
    caseId: string,
    message: string,
    threadId?: string,
    signal?: AbortSignal,
  ): Promise<ChatReply> {
    const reply = await request<ChatReply>(
      `/cases/${encodeURIComponent(caseId)}/chat`,
      {
        method: "POST",
        body: JSON.stringify({ message, thread_id: threadId }),
        signal,
      },
    );
    if (
      !reply ||
      typeof reply.thread_id !== "string" ||
      !reply.thread_id ||
      reply.message?.role !== "assistant" ||
      typeof reply.message.content !== "string" ||
      !reply.message.content.trim() ||
      (reply.message.evidence_status !== undefined &&
        !["supported", "partial", "insufficient"].includes(
          reply.message.evidence_status,
        )) ||
      (reply.message.citations !== undefined &&
        (!Array.isArray(reply.message.citations) ||
          !reply.message.citations.every(validCitation)))
    ) {
      throw new Error(
        "The chat service returned an invalid response. Try again.",
      );
    }
    return { ...reply, message: sanitize(reply.message) };
  },
};

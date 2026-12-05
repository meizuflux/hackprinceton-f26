import type {
  AuditChain,
  CaseApi,
  EvidenceFile,
  EvidenceView,
  RecordPage,
  CaseData,
  CaseSummary,
  TracePage,
  IngestionProgress,
  UploadOptions,
  UploadResult,
} from "./types";

/** An error returned by the backend as `{"error": {"code", "message"}}`. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export function isApiError(error: unknown, code?: string): error is ApiError {
  return (
    error instanceof ApiError && (code === undefined || error.code === code)
  );
}

/**
 * Read a JSON body without hiding a cancelled request. A response that is not
 * valid JSON resolves to `undefined`, so a successful request can report a
 * friendly error instead of leaking a parser exception to the UI.
 */
async function readJsonBody(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError")
      throw error;
    return undefined;
  }
}

/** Read the backend error body, falling back to FastAPI's `detail`. */
export async function readApiError(response: Response): Promise<ApiError> {
  const body = (await readJsonBody(response)) as
    | {
        error?: { code?: unknown; message?: unknown };
        detail?: unknown;
      }
    | null
    | undefined;
  const code =
    typeof body?.error?.code === "string" ? body.error.code : "http_error";
  const message =
    typeof body?.error?.message === "string"
      ? body.error.message
      : typeof body?.detail === "string"
        ? body.detail
        : `The server returned ${response.status}.`;
  return new ApiError(response.status, code, message);
}

/** Adapter for `backend/mapletrace_api`. The backend is authoritative for every case fact. */
export function createHttpApi(baseUrl: string): CaseApi {
  const base = baseUrl.replace(/\/$/, "");

  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${base}${path}`, init);
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError")
        throw error;
      throw new ApiError(0, "unreachable", "The case service is unreachable.");
    }
    if (!response.ok) throw await readApiError(response);
    const body = await readJsonBody(response);
    if (body === undefined) {
      throw new ApiError(
        response.status,
        "invalid_response",
        "The case service returned a response the app could not read. Try again.",
      );
    }
    return body as T;
  }

  return {
    mode: "live",

    async createUpload(
      file: File,
      options?: UploadOptions,
    ): Promise<UploadResult> {
      if (!file.name.toLowerCase().endsWith(".zip")) {
        throw new Error("Choose a .zip archive.");
      }
      if (file.size === 0) throw new Error("The ZIP archive is empty.");
      const form = new FormData();
      form.append("file", file);
      const caseName = options?.caseName?.trim();
      if (caseName) form.append("case_name", caseName);
      if (options?.analysisMode)
        form.append("analysis_mode", options.analysisMode);
      return request<UploadResult>("/upload", { method: "POST", body: form });
    },

    async getStatus(jobId: string): Promise<IngestionProgress> {
      const job = await request<Partial<IngestionProgress>>(
        `/status/${encodeURIComponent(jobId)}`,
      );
      const status =
        job.status === "ready" || job.status === "failed"
          ? job.status
          : "processing";
      return {
        status,
        progress: typeof job.progress === "number" ? job.progress : 0,
        message: job.message ?? "",
        stage: job.stage,
        caseId: job.caseId,
      };
    },

    getCase(caseId?: string): Promise<CaseData> {
      return request<CaseData>(
        caseId ? `/cases/${encodeURIComponent(caseId)}` : "/case",
      );
    },

    async openDemo(): Promise<string> {
      const result = await request<{ caseId: string }>("/demo", {
        method: "POST",
      });
      return result.caseId;
    },

    listCases(): Promise<CaseSummary[]> {
      return request<CaseSummary[]>("/cases");
    },

    async getHealth(): Promise<{ llmLive: boolean }> {
      const health = (await request<unknown>("/health")) as {
        llmLive?: unknown;
        policy?: {
          readOnly?: unknown;
          uploads?: unknown;
          liveUploads?: unknown;
        } | null;
      } | null;
      const policy =
        health?.policy && typeof health.policy === "object"
          ? health.policy
          : undefined;
      const policyAllowsLive =
        !policy ||
        (policy.readOnly !== true &&
          policy.uploads !== false &&
          policy.liveUploads !== false);
      return { llmLive: health?.llmLive === true && policyAllowsLive };
    },

    getTrace(caseId: string, after = 0): Promise<TracePage> {
      return request<TracePage>(
        `/cases/${encodeURIComponent(caseId)}/trace?after=${after}`,
      );
    },

    listFiles(caseId: string): Promise<EvidenceFile[]> {
      return request<EvidenceFile[]>(
        `/cases/${encodeURIComponent(caseId)}/files`,
      );
    },

    getRecords(caseId, query = {}): Promise<RecordPage> {
      const params = new URLSearchParams();
      if (query.evidenceId) params.set("evidenceId", query.evidenceId);
      if (query.recordType) params.set("recordType", query.recordType);
      if (query.limit !== undefined) params.set("limit", String(query.limit));
      if (query.offset !== undefined)
        params.set("offset", String(query.offset));
      const search = params.size ? `?${params}` : "";
      return request<RecordPage>(
        `/cases/${encodeURIComponent(caseId)}/records${search}`,
      );
    },

    getAuditChain(caseId: string): Promise<AuditChain> {
      return request<AuditChain>(
        `/cases/${encodeURIComponent(caseId)}/audit-chain`,
      );
    },

    viewEvidence(caseId, evidenceId, query = {}): Promise<EvidenceView> {
      const params = new URLSearchParams();
      if (query.locator) params.set("locator", query.locator);
      if (query.offset !== undefined)
        params.set("offset", String(query.offset));
      if (query.limit !== undefined) params.set("limit", String(query.limit));
      const search = params.size ? `?${params}` : "";
      return request<EvidenceView>(
        `/cases/${encodeURIComponent(caseId)}/evidence/${encodeURIComponent(evidenceId)}/view${search}`,
      );
    },

    evidenceFileUrl(caseId: string, evidenceId: string, options = {}) {
      return `${base}/cases/${encodeURIComponent(caseId)}/evidence/${encodeURIComponent(evidenceId)}${options.inline ? "?inline=true" : ""}`;
    },
  };
}

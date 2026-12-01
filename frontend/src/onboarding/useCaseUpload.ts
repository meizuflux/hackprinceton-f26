import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client";
import { isApiError } from "../api/http";
import type { SessionProject } from "./Onboarding";
import type { AnalysisMode } from "./UploadConfirm";

/** The draft and upload job live at the app level, even when the upload dialog is closed. */
export function useCaseUpload({
  open,
  onClose,
  onLiveUpload,
}: {
  open: boolean;
  onClose: () => void;
  onLiveUpload: (project: SessionProject) => void;
}) {
  const [projectName, setProjectName] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [uploading, setUploading] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [uploadedCaseId, setUploadedCaseId] = useState<string | null>(null);
  const healthQuery = useQuery({
    queryKey: ["health"],
    queryFn: () => api.getHealth?.() ?? Promise.resolve({ llmLive: false }),
    enabled: open && api.mode === "live",
    staleTime: 30_000,
    retry: false,
  });
  const statusQuery = useQuery({
    queryKey: ["upload", jobId],
    queryFn: () => api.getStatus(jobId!),
    enabled: !!jobId,
    refetchInterval: (q) =>
      q.state.data?.status === "ready" || q.state.data?.status === "failed"
        ? false
        : 650,
  });

  async function upload(analysisMode?: AnalysisMode) {
    if (!file) return;
    setError("");
    setUploading(true);
    try {
      const result = await api.createUpload(file, {
        caseName: projectName,
        analysisMode,
      });
      setConfirmOpen(false);
      if (api.mode === "live" && result.caseId) {
        // Go straight to the empty map; the run is shown as it happens.
        const caseId = result.caseId;
        const name = projectName.trim() || file.name.replace(/\.zip$/i, "");
        setProjectName("");
        setFile(null);
        setUploading(false);
        onLiveUpload({ caseId, name });
        return;
      }
      setJobId(result.jobId);
      setUploadedCaseId(result.caseId ?? null);
    } catch (e) {
      setError(
        isApiError(e, "needs_api_key")
          ? "Live analysis needs an Anthropic API key on the server. Choose the free replay instead, or ask the server owner to configure a key."
          : e instanceof Error
            ? e.message
            : "Upload failed. Try again.",
      );
      setUploading(false);
    }
  }

  function closeUpload() {
    if (open) onClose();
    setProjectName("");
    setJobId(null);
    setUploadedCaseId(null);
    setUploading(false);
    setFile(null);
    setError("");
    setConfirmOpen(false);
  }

  return {
    projectName,
    error,
    setError,
    closeUpload,
    modalProps: {
      projectName,
      file,
      error,
      uploading,
      confirmOpen,
      llmLive: healthQuery.data?.llmLive === true,
      progress: statusQuery.data,
      statusError: statusQuery.isError,
      readyCaseId: statusQuery.data?.caseId ?? uploadedCaseId ?? undefined,
      onRetryStatus: () => void statusQuery.refetch(),
      onProjectNameChange: setProjectName,
      onFileChange: (next: File | null) => {
        setFile(next);
        setError("");
      },
      onShowConfirm: (show: boolean) => {
        setConfirmOpen(show);
        setError("");
      },
      onUpload: (mode?: AnalysisMode) => void upload(mode),
      onClose: closeUpload,
    },
  };
}

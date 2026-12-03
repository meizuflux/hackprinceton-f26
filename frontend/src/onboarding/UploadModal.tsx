import {
  ArrowRight,
  ArrowUpRight,
  Check,
  FileArchive,
  LoaderCircle,
  Upload,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type { IngestionProgress } from "../api/types";
import { UPLOADS_ENABLED, UPLOADS_OFF_REASON } from "../config";
import { UploadConfirm, type AnalysisMode } from "./UploadConfirm";

export function UploadModal({
  projectName,
  file,
  error,
  uploading,
  confirmOpen,
  llmLive,
  progress,
  statusError,
  readyCaseId,
  openingCase,
  onOpenCase,
  onClose,
  onRetryStatus,
  onProjectNameChange,
  onFileChange,
  onShowConfirm,
  onUpload,
}: {
  projectName: string;
  file: File | null;
  error: string;
  uploading: boolean;
  confirmOpen: boolean;
  llmLive: boolean;
  progress: IngestionProgress | undefined;
  statusError: boolean;
  readyCaseId: string | undefined;
  openingCase: boolean;
  onOpenCase: (caseId?: string) => void;
  onClose: () => void;
  onRetryStatus: () => void;
  onProjectNameChange: (name: string) => void;
  onFileChange: (file: File | null) => void;
  onShowConfirm: (show: boolean) => void;
  onUpload: (mode?: AnalysisMode) => void;
}) {
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const ready = progress?.status === "ready";
  const uploadFailed = statusError || progress?.status === "failed";
  const uploadGuard = useRef({
    openingCase,
    uploading,
    ready,
    failed: uploadFailed,
    onClose,
  });
  uploadGuard.current = {
    openingCase,
    uploading,
    ready,
    failed: uploadFailed,
    onClose,
  };
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const dialog = dialogRef.current;
    const focusable = () =>
      Array.from(
        dialog?.querySelectorAll<HTMLElement>(
          'button:not(:disabled), input:not([hidden]):not(:disabled), [tabindex="0"]',
        ) ?? [],
      );
    (focusable()[0] ?? dialog)?.focus();
    const handleKey = (event: KeyboardEvent) => {
      // The confirmation dialog handles its own Escape and Tab.
      if (document.querySelector(".confirm-modal")) return;
      const guard = uploadGuard.current;
      if (
        event.key === "Escape" &&
        !guard.openingCase &&
        (!guard.uploading || guard.ready || guard.failed)
      ) {
        event.preventDefault();
        guard.onClose();
      }
      if (event.key === "Tab") {
        const items = focusable();
        if (items.length === 0) {
          event.preventDefault();
          dialog?.focus();
          return;
        }
        const first = items[0];
        const last = items.at(-1);
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("keydown", handleKey);
      previous?.focus();
    };
  }, []);
  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (
          e.target === e.currentTarget &&
          !openingCase &&
          (!uploading || ready || uploadFailed)
        )
          onClose();
      }}
    >
      <section
        className="upload-modal"
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="upload-title"
      >
        <button
          className="icon-button modal-close"
          disabled={openingCase || (uploading && !ready && !uploadFailed)}
          onClick={onClose}
          aria-label="Close upload"
        >
          <X size={20} />
        </button>
        <div className="upload-icon">
          <Upload size={24} />
        </div>
        <h2 id="upload-title">Add a new project</h2>
        <p>
          {UPLOADS_ENABLED
            ? "Name your project and select a ZIP archive."
            : `${UPLOADS_OFF_REASON} Open the fictional Kestrel case instead.`}
        </p>
        <label className="project-name-field" hidden={!UPLOADS_ENABLED}>
          Project name <span>(optional)</span>
          <input
            maxLength={80}
            placeholder="e.g. Inventory review"
            value={projectName}
            disabled={uploading || !UPLOADS_ENABLED}
            onChange={(e) => onProjectNameChange(e.target.value)}
          />
        </label>
        <div
          className={`dropzone ${dragging ? "dragging" : ""} ${UPLOADS_ENABLED ? "" : "is-off"}`}
          aria-disabled={UPLOADS_ENABLED ? undefined : true}
          onDragOver={(e) => {
            e.preventDefault();
            if (UPLOADS_ENABLED) setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            if (!uploading && UPLOADS_ENABLED) {
              onFileChange(e.dataTransfer.files[0] ?? null);
            }
          }}
        >
          <FileArchive size={30} />
          <strong>
            {file
              ? file.name
              : !UPLOADS_ENABLED
                ? "ZIP uploads are off"
                : api.mode === "live"
                  ? "Choose a ZIP of case evidence"
                  : "Choose a ZIP to preview the workspace"}
          </strong>
          <span>
            {file
              ? `${(file.size / 1024 / 1024).toFixed(2)} MB`
              : UPLOADS_ENABLED
                ? "ZIP archive"
                : "The demo case shows a finished analysis."}
          </span>
          <button
            disabled={uploading || !UPLOADS_ENABLED}
            hidden={!UPLOADS_ENABLED}
            className="text-button"
            onClick={() => inputRef.current?.click()}
          >
            {file ? "Choose another file" : "or browse files"}{" "}
            <ArrowUpRight size={13} />
          </button>
          <input
            ref={inputRef}
            type="file"
            accept=".zip,application/zip"
            hidden
            onChange={(e) => {
              onFileChange(e.target.files?.[0] ?? null);
            }}
          />
        </div>
        {error && (
          <p className="error-message" role="alert">
            {error}
          </p>
        )}
        {uploading && (
          <div className="upload-progress" aria-live="polite">
            <div>
              <span>
                {statusError
                  ? "Processing interrupted"
                  : progress?.status === "failed"
                    ? "Analysis failed"
                    : (progress?.message ?? "Preparing workspace preview…")}
              </span>
              <span>{progress?.progress ?? 0}%</span>
            </div>
            <progress max={100} value={progress?.progress ?? 0} />
            {statusError && (
              <button onClick={onRetryStatus}>Retry status</button>
            )}
            {progress?.status === "failed" && (
              <p className="error-message" role="alert">
                {progress.message ||
                  "The case service could not process this archive."}
              </p>
            )}
          </div>
        )}
        <button
          className="button button-primary full-width"
          disabled={
            UPLOADS_ENABLED
              ? !file || (uploading && !ready) || openingCase
              : openingCase
          }
          onClick={
            !UPLOADS_ENABLED
              ? () => onOpenCase()
              : ready
                ? () => onOpenCase(readyCaseId)
                : api.mode === "live"
                  ? () => onShowConfirm(true)
                  : () => onUpload()
          }
        >
          {openingCase ? (
            <>
              <LoaderCircle size={16} className="spin" /> Opening evidence board
            </>
          ) : !UPLOADS_ENABLED ? (
            <>
              Explore the demo case <ArrowRight size={16} />
            </>
          ) : ready ? (
            <>
              <Check size={16} /> Open evidence board
            </>
          ) : uploading ? (
            <>
              <LoaderCircle size={16} className="spin" /> Preparing workspace
            </>
          ) : api.mode === "live" ? (
            <>
              Upload and analyse <ArrowRight size={16} />
            </>
          ) : (
            <>
              Preview workspace <ArrowRight size={16} />
            </>
          )}
        </button>
        {!UPLOADS_ENABLED && api.mode === "live" ? null : api.mode ===
          "live" ? (
          <p className="upload-disclosure">
            The ZIP is uploaded to the case service, which hashes every file and
            keeps read-only copies. Evidence is never modified. Limit 100 MB.
          </p>
        ) : (
          <p className="upload-disclosure">
            Prototype: ZIP contents are not read or uploaded. This preview uses
            fictional case data and simulated progress.
          </p>
        )}
      </section>
      {confirmOpen && file && (
        <UploadConfirm
          fileName={file.name}
          llmLive={llmLive}
          busy={uploading}
          error={error}
          onCancel={() => onShowConfirm(false)}
          onConfirm={onUpload}
        />
      )}
    </div>
  );
}

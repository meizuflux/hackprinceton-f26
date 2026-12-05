"""Mapletrace HTTP API (FastAPI).

Run:  uvicorn mapletrace_api.app:app --reload --port 8000      (from backend/)

    POST /upload                         ZIP -> new case; returns {jobId, caseId}
    GET  /status/{jobId}                 {status: processing|ready|failed, progress, message, stage, caseId}
    GET  /cases                          list cases
    GET  /case                           latest ready case as CaseData (matches the frontend's getCase())
    GET  /cases/{caseId}                 CaseData for one case (board.json)
    GET  /cases/{caseId}/{section}       graph | gaps | insights | suggestions | contradictions | explanations |
                                         timeline | audit | changes | sources | signals
    GET  /cases/{caseId}/source?id=...   one cited record in full (source inspector)
    GET  /cases/{caseId}/evidence/{evidenceId}   original evidence file (read-only copy; ?inline=true renders media)
    GET  /cases/{caseId}/evidence/{evidenceId}/view?locator=&offset=&limit=   viewable file + cited position
    GET  /cases/{caseId}/files           evidence inventory from the latest ingestion (hash, format, parse status, ...)
    GET  /cases/{caseId}/records?evidenceId=&limit=&offset=   normalized ingestion records, read-only, with citations
    GET  /cases/{caseId}/trace?after=N   run trace events (ingestion + analysis, replay clock), readable while processing
    GET  /cases/{caseId}/audit-chain     ingestion + analysis audit entries with hashes, re-verified
    POST /cases/{caseId}/evidence        add a ZIP of new evidence -> new version, compared with the previous one
    POST /demo                           install the committed Kestrel demo snapshot (instant, no model calls) -> {caseId}
    GET  /chat/status?case_id=...        case chat availability and suggested questions
    POST /cases/{caseId}/chat            {message, thread_id?} -> cited answer (see mapletrace_api/chat.py)
    GET  /cases/{caseId}/overrides       investigator corrections
    POST /cases/{caseId}/overrides       record a correction -> re-analysis job

Case data lives under $MAPLETRACE_DATA (default backend/data/cases/<caseId>/). Evidence is never modified.
Public deployments are replay-only with MAPLETRACE_ALLOW_UPLOADS=0 and MAPLETRACE_ALLOW_LIVE=0 (backend/README.md).
"""

from __future__ import annotations

import copy
import hashlib
import hmac
import json
import logging
import os
import re
import shutil
import sqlite3
import tarfile
import tempfile
import threading
import time
import uuid
import zipfile
from collections import OrderedDict, deque
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from functools import lru_cache
from pathlib import Path
from typing import Optional

from fastapi import BackgroundTasks, FastAPI, File, Form, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.routing import APIRoute
from mapletrace_api.storage import atomic_destination, seed_cache
from mapletrace_ingest.intake import ExtractionBudget, Limits, archive_member_path, copy_zip_member
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel
from starlette.exceptions import HTTPException as StarletteHTTPException

from mapletrace_api.chat import ChatError, ChatService
from mapletrace_ingest.verify import verify_run
from mapletrace_ingest.db import GENESIS_HASH, verify_audit_chain
from mapletrace_ingest.pipeline import ingest_zip
from mapletrace_ingest.trace import TraceWriter
from mapletrace_reason import history, models
from mapletrace_reason.llm_cache import cache_path
from mapletrace_reason.pipeline import analyze
from mapletrace_reason.store import PROTECTED_KEYS, citation_id, unique_labels

from mapletrace_api import viewer

DATA = Path(os.environ.get("MAPLETRACE_DATA", Path(__file__).resolve().parents[1] / "data"))


def _upload_limit() -> int:
    try:
        value = int(os.environ.get("MAPLETRACE_MAX_UPLOAD_MB", "100"))
        if value <= 0:
            raise ValueError
        return value * 1024 * 1024
    except ValueError:
        raise ValueError("MAPLETRACE_MAX_UPLOAD_MB must be a positive integer") from None


MAX_UPLOAD = _upload_limit()
PUBLIC_JOB_FAILURE = "Analysis failed. Check the server logs for details."

SECTIONS = {"graph", "gaps", "insights", "suggestions", "contradictions", "explanations", "timeline", "audit", "changes",
            "sources", "nodes", "edges", "uncertainTimes", "missingPeriods", "sourceGroups", "signals"}
CASE_ID_RE = re.compile(r"[a-z0-9-]{1,64}")
_lock = threading.Lock()


def _env_flag(name: str, default: bool) -> bool:
    raw = os.environ.get(name)
    if raw is None or not raw.strip():
        return default
    return raw.strip().lower() not in ("0", "false", "no", "off")


def _env_limit(name: str, default: int) -> int:
    raw = (os.environ.get(name) or "").strip()
    try:
        return max(0, int(raw)) if raw else max(0, int(default))
    except ValueError:
        return max(0, int(default))


# Public deployments must set MAPLETRACE_READ_ONLY=1: it rejects every analyst mutation (new uploads, added
# evidence and investigator overrides), hides the API docs and makes chat replay-only, while leaving /demo,
# every GET and recorded answers public. The narrower allow flags below can also close uploads or billed
# model work on their own; scripts/compose.vultr.yaml sets all three for defense in depth.
READ_ONLY = _env_flag("MAPLETRACE_READ_ONLY", False)
ALLOW_LIVE = _env_flag("MAPLETRACE_ALLOW_LIVE", True)
ALLOW_UPLOADS = _env_flag("MAPLETRACE_ALLOW_UPLOADS", True)
# Optional bearer token for mutating endpoints. /demo stays public so the demo entry point keeps working.
API_TOKEN = (os.environ.get("MAPLETRACE_API_TOKEN") or "").strip()
# Caddy appends the client address to X-Forwarded-For; trust the last hop only behind a known proxy.
TRUST_PROXY = _env_flag("MAPLETRACE_TRUST_PROXY", False)
CHAT_LIMIT = _env_limit("MAPLETRACE_CHAT_RATE_LIMIT_PER_MIN", 60)
UPLOAD_LIMIT = _env_limit("MAPLETRACE_UPLOAD_RATE_LIMIT_PER_MIN", 30)
DEMO_LIMIT = _env_limit("MAPLETRACE_DEMO_RATE_LIMIT_PER_MIN", 12)
_log = logging.getLogger("mapletrace.api")


class _RateLimiter:
    """In-process sliding-window limit per client, so one deployment cannot be billed without bound.

    The app runs as a single process (uvicorn, one container); limits reset on restart and are not shared
    between replicas. 0 disables the limit, which is useful for local development and tests.
    """

    def __init__(self, per_minute: int):
        self.per_minute = max(0, int(per_minute))
        self._hits: dict[str, deque] = {}
        self._lock = threading.Lock()

    def allow(self, key: str) -> bool:
        if not self.per_minute:
            return True
        now = time.monotonic()
        with self._lock:
            q = self._hits.setdefault(key, deque())
            while q and now - q[0] >= 60:
                q.popleft()
            if len(q) >= self.per_minute:
                return False
            q.append(now)
            if len(self._hits) > 4096:  # bound memory when many clients appear
                self._hits = {k: v for k, v in self._hits.items() if v and now - v[-1] < 60}
            return True


CHAT_LIMITER = _RateLimiter(CHAT_LIMIT)
UPLOAD_LIMITER = _RateLimiter(UPLOAD_LIMIT)
DEMO_LIMITER = _RateLimiter(DEMO_LIMIT)
AUDIT_LIMITER = _RateLimiter(_env_limit("MAPLETRACE_AUDIT_RATE_LIMIT_PER_MIN", 6))


def _client_key(request: Request) -> str:
    if TRUST_PROXY:
        forwarded = request.headers.get("x-forwarded-for", "")
        hops = [h.strip() for h in forwarded.split(",") if h.strip()]
        if hops:
            return hops[-1]  # the proxy appends the address it observed; earlier entries are client supplied
    return request.client.host if request.client else "unknown"


def _guard(request: Request, limiter: _RateLimiter, *, require_token: bool = True) -> None:
    """Reject unauthenticated or over-limit writes before any billed or storage-heavy work starts."""
    if getattr(request.state, "policy_checked", False):
        return
    if require_token and API_TOKEN:
        supplied = request.headers.get("authorization", "")
        if not hmac.compare_digest(supplied, f"Bearer {API_TOKEN}"):
            raise ApiError(401, "unauthorized", "a valid bearer token is required")
    if not limiter.allow(_client_key(request)):
        _log.warning("request rate limited: %s %s", request.method, request.url.path)
        raise ApiError(429, "rate_limited", "too many requests; try again later")
    request.state.policy_checked = True
# Import-time analysis (investigator and verifier) and image descriptions; see mapletrace_reason/models.py.
INVESTIGATOR = models.resolve("investigator")
VISION = models.resolve("vision")
LLM_MODEL = INVESTIGATOR.label  # "claude-sonnet-5-5" by default: the string in cache keys, audit and agent labels
REPO = Path(__file__).resolve().parents[2]
DEMO_SNAPSHOT = Path(__file__).resolve().parents[1] / "demo" / "kestrel.tar.gz"
DEMO_ARCHIVE = REPO / "cases" / "kestrel" / "kestrel_case_upload.zip"
DEMO_CASE_ID = "kestrel-demo"

# The docs routes do not exist at all in read-only mode, so /docs, /redoc and /openapi.json fall through to
# the ordinary unknown-route handler and leave no trace of the schema.
@asynccontextmanager
async def _lifespan(app):
    for role in models.ROLES:
        try:
            models.resolve(role)
        except ValueError as exc:
            raise ValueError(f"invalid model configuration for {role}: {exc}") from exc
    _log.info("startup policy read_only=%s uploads=%s live=%s token_required=%s readiness=%s",
              READ_ONLY, ALLOW_UPLOADS and not READ_ONLY, ALLOW_LIVE and not READ_ONLY,
              bool(API_TOKEN), _readiness())
    yield


app = FastAPI(lifespan=_lifespan, title="Mapletrace API", version="0.1.0",
              docs_url=None if READ_ONLY else "/docs", redoc_url=None if READ_ONLY else "/redoc",
              openapi_url=None if READ_ONLY else "/openapi.json")
app.add_middleware(CORSMiddleware, allow_methods=["*"], allow_headers=["*"],
                   allow_origins=[origin.strip() for origin in os.environ.get(
                       "MAPLETRACE_CORS", "http://localhost:5173,http://127.0.0.1:5173").split(",") if origin.strip()])


class PolicyRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()

        async def guarded(request: Request):
            if request.method == "POST":
                path = self.path
                if path == "/demo":
                    _guard(request, DEMO_LIMITER, require_token=False)
                elif path in ("/upload", "/cases/{case_id}/evidence", "/cases/{case_id}/overrides",
                              "/cases/{case_id}/chat"):
                    _guard(request, CHAT_LIMITER if path.endswith("/chat") else UPLOAD_LIMITER)
                    if not path.endswith("/chat"):
                        _read_only_guard()
                        if path == "/upload" or path.endswith("/evidence"):
                            if not ALLOW_UPLOADS:
                                raise ApiError(403, "uploads_disabled",
                                               "this deployment does not accept new uploads; open the demo case instead or set MAPLETRACE_ALLOW_UPLOADS=1")
                        if "case_id" in request.path_params:
                            meta = _read_json(_case_dir(request.path_params["case_id"]) / "case.json")
                            _analysis_policy(meta)
            return await handler(request)
        return guarded


app.router.route_class = PolicyRoute
chat_service = ChatService()
_case_chat_services: OrderedDict[str, ChatService] = OrderedDict()
MAX_CASE_SERVICES = 16


def _case_chat_service(case_id: str) -> ChatService:
    if chat_service.cache_dir is not None:  # injected services and offline recording callers
        return chat_service
    with _lock:
        service = _case_chat_services.get(case_id)
        if service is None:
            service = _case_chat_services[case_id] = ChatService(cache_dir=_case_dir(case_id) / "llm_cache")
        _case_chat_services.move_to_end(case_id)
        while len(_case_chat_services) > MAX_CASE_SERVICES:
            _case_chat_services.popitem(last=False)
        return service



class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str):
        self.status, self.code, self.message = status, code, message


def _read_only_guard() -> None:
    """Strict public-demo mode: no analyst writes. /demo and replay chat remain available by design."""
    if READ_ONLY:
        raise ApiError(403, "read_only", "this deployment is read-only: uploads, added evidence, investigator "
                                         "overrides and live analysis are disabled; the demo, recorded chat and every "
                                         "read keep working")


def _error_body(code: str, message: str) -> dict:
    return {"error": {"code": code, "message": message}}


@app.exception_handler(ApiError)
async def _api_error(_: Request, exc: ApiError):
    return JSONResponse(status_code=exc.status, content=_error_body(exc.code, exc.message))


@app.exception_handler(StarletteHTTPException)
async def _http_error(_: Request, exc: StarletteHTTPException):
    """Framework 404s and 405s, and any HTTPException a dependency raises, use the documented envelope."""
    code = "not_found" if exc.status_code == 404 else "method_not_allowed" if exc.status_code == 405 else "http_error"
    message = exc.detail if isinstance(exc.detail, str) else "request failed"
    return JSONResponse(status_code=exc.status_code, content=_error_body(code, message))


@app.exception_handler(RequestValidationError)
async def _validation_error(_: Request, exc: RequestValidationError):
    """Keep request validation actionable without echoing the input back to the client."""
    parts = []
    for err in exc.errors()[:5]:
        loc = ".".join(str(p) for p in err.get("loc", ()) if p not in ("body", "query", "path"))
        parts.append(f"{loc}: {err.get('msg', 'invalid value')}" if loc else str(err.get("msg", "invalid value")))
    return JSONResponse(status_code=422, content=_error_body("validation_error",
                                                             "invalid request: " + ("; ".join(parts) or "malformed body")))


@app.exception_handler(Exception)
async def _unexpected_error(_: Request, exc: Exception):
    """A generic 500: never return a traceback, filesystem path or internals to the client."""
    _log.exception("unhandled API error", exc_info=exc)
    return JSONResponse(status_code=500, content=_error_body("internal", "internal server error"))


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _cases() -> Path:
    (DATA / "cases").mkdir(parents=True, exist_ok=True)
    return DATA / "cases"


def _jobs() -> Path:
    (DATA / "jobs").mkdir(parents=True, exist_ok=True)
    return DATA / "jobs"


def _case_dir(case_id: str) -> Path:
    if not CASE_ID_RE.fullmatch(case_id):
        raise ApiError(400, "bad_case_id", "invalid case id")
    d = _cases() / case_id
    if not (d / "case.json").exists():
        raise ApiError(404, "case_not_found", f"no case {case_id}")
    return d


def _read_json(p: Path) -> dict:
    return json.loads(p.read_text(encoding="utf-8"))


def _write_json(p: Path, obj) -> None:
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(obj, indent=1, default=str), encoding="utf-8")
    tmp.replace(p)


def _job(job_id: str, **update) -> dict:
    p = _jobs() / f"{job_id}.json"
    with _lock:
        job = _read_json(p) if p.exists() else {"jobId": job_id}
        job.update(update, updated=_now())
        _write_json(p, job)
    return job


async def _save_upload(file: UploadFile, dest: Path) -> dict:
    if not (file.filename or "").lower().endswith(".zip"):
        raise ApiError(400, "not_a_zip", "upload a .zip file")
    dest.parent.mkdir(parents=True, exist_ok=True)
    sha, size = hashlib.sha256(), 0
    with open(dest, "wb") as out:
        while chunk := await file.read(1 << 20):
            size += len(chunk)
            if size > MAX_UPLOAD:
                out.close()
                dest.unlink(missing_ok=True)
                raise ApiError(413, "too_large", f"upload exceeds {MAX_UPLOAD // (1024 * 1024)} MB")
            sha.update(chunk)
            out.write(chunk)
    if not zipfile.is_zipfile(dest):
        dest.unlink(missing_ok=True)
        raise ApiError(400, "not_a_zip", "the file is not a valid zip archive")
    return {"filename": file.filename, "sha256": sha.hexdigest(), "bytes": size, "time": _now()}


def _allocate_version(meta: dict) -> int:
    """Next evidence version. Caller holds `_lock`; the reservation keeps concurrent uploads distinct."""
    used = [int(v.get("version") or 0) for v in meta.get("versions", [])]
    used.append(int(meta.get("reserved_version") or 0))
    version = max(used, default=0) + 1
    meta["reserved_version"] = version
    return version


def _public_summary(summary: dict) -> dict:
    """Job JSON is returned by GET /status: drop server filesystem paths before it is stored."""
    return {k: v for k, v in summary.items() if k != "out_dir"}


def _combined_zip(case_dir: Path, uploads: list[dict], version: int) -> Path:
    """Evidence version N = every upload so far, each under its own folder (originals stay untouched)."""
    if len(uploads) == 1:
        return case_dir / "uploads" / uploads[0]["stored"]
    out = case_dir / "uploads" / f"combined_v{version}.zip"
    budget = ExtractionBudget(Limits())
    with atomic_destination(out) as temporary:
        with zipfile.ZipFile(temporary, "w", zipfile.ZIP_DEFLATED) as z:
            for u in uploads:
                prefix = Path(u["stored"]).stem
                with zipfile.ZipFile(case_dir / "uploads" / u["stored"]) as src:
                    for info in src.infolist():
                        if not info.is_dir():
                            budget.reserve(info)
                            relpath, _ = archive_member_path(info)
                            if relpath is None:
                                continue
                            with z.open(f"{prefix}/{info.filename}", "w", force_zip64=True) as target:
                                copy_zip_member(src, info, target)
    return out


def _models_cfg() -> dict:
    return {"model": LLM_MODEL, "verifier_model": LLM_MODEL, "vision_model": VISION.label}


def _analysis_policy(meta: dict) -> None:
    if (READ_ONLY or not ALLOW_LIVE) and (meta.get("analysis_mode") == "live" or meta.get("llm") or
                           meta.get("vision_record") or meta.get("label_record")):
        raise ApiError(403, "live_disabled", "billed analysis is disabled; ask the operator to set MAPLETRACE_ALLOW_LIVE=1")


def _llm_config(meta: dict, case_dir: Optional[Path] = None) -> Optional[dict]:
    """LLM settings for a case. An upload whose archive has recorded responses (`backend/llm_cache/`) replays them for
    free, without calling the API; an explicit LLM request records responses it does not have yet (billed).
    `analysis_mode: live` makes real calls and neither reads nor writes the committed cache: its responses go to a
    case-local cache (`<case>/llm_cache/`), which only a re-analysis of that same case replays."""
    _analysis_policy(meta)
    if meta.get("analysis_mode") == "live" and case_dir is not None:
        return {**_models_cfg(), "cache_mode": "record", "cache_dir": str(case_dir / "llm_cache")}
    sha = meta["uploads"][0]["sha256"] if len(meta.get("uploads", [])) == 1 else None
    cached = bool(sha) and cache_path(sha).exists()
    if meta.get("vision_record") and cached:  # make backend-vision-record: replay the analysis, record only images
        return {**_models_cfg(), "cache_mode": "replay", "vision_mode": "record"}
    if meta.get("label_record") and cached:  # make backend-label-record: replay the analysis, record only labels
        return {**_models_cfg(), "cache_mode": "replay", "label_mode": "record"}
    if meta.get("llm"):
        mode = "record"
    elif cached:
        mode = "replay"
    else:
        return None
    config = {**_models_cfg(), "cache_mode": mode}
    if mode == "record" and not meta.get("record_committed"):
        if case_dir is None:
            raise ValueError("recording analysis requires a case directory")
        root = case_dir / "llm_cache"
        # Seed only the matching committed recording, preserving its exact bytes and request keys.
        with _lock:
            if cached:
                root.mkdir(parents=True, exist_ok=True)
                for source in cache_path(sha).parent.glob(f"*{sha}.jsonl"):
                    target = root / source.name
                    if not target.exists():
                        seed_cache(source, target)
        config["cache_dir"] = str(root)
    return config


def _run_version(job_id: str, case_id: str, version: int, previous: Optional[str], reingest: bool = True,
                 uploads: Optional[list[dict]] = None) -> None:
    case_dir = _cases() / case_id
    meta = _read_json(case_dir / "case.json")
    trace = None
    try:
        ingest_dir = case_dir / "ingest" / f"v{version}"
        llm = _llm_config(meta, case_dir)
        trace = TraceWriter(ingest_dir / "trace.jsonl",
                            {"mode": "live" if meta.get("analysis_mode") == "live" else "replay", "llm": bool(llm),
                             "model": LLM_MODEL if llm else None,
                             **({"models": {"investigator": INVESTIGATOR.id, "vision": VISION.id}} if llm else {})})
        if reingest:
            _job(job_id, status="processing", progress=5, stage="ingest", message="Hashing and reading evidence")
            src = _combined_zip(case_dir, uploads if uploads is not None else meta.get("uploads", []), version)
            ingest_zip(src, ingest_dir, timezone=meta.get("timezone") or "UTC", case_name=meta.get("title"), overwrite=True,
                       trace=trace)
        _job(job_id, status="processing", progress=40, stage="analysis", message="Analysing evidence")

        def progress(stage, pct):
            _job(job_id, status="processing", progress=40 + int(pct * 0.58), stage=stage, message=stage.replace("_", " "))
        summary = analyze(ingest_dir, None, previous, case_dir / "overrides.jsonl", llm, progress, trace)
        with _lock:
            meta = _read_json(case_dir / "case.json")
            meta.setdefault("versions", []).append({"version": version, "ingest_dir": str(ingest_dir.relative_to(case_dir)),
                                                    "analysis_dir": str(Path(summary["out_dir"]).resolve().relative_to(case_dir.resolve())),
                                                    "created": _now(), "changes": summary["changes"]})
            meta["latest"] = history.latest_version_index(meta["versions"])
            _write_json(case_dir / "case.json", meta)
        trace.finish("ready")  # after case.json lists the version, so a client that sees "ready" can load the case
        _job(job_id, status="ready", progress=100, stage="done", message="Analysis ready",
             summary=_public_summary(summary))
    except Exception:  # noqa: BLE001 - report the failure to the client
        if trace is not None:
            trace.finish("failed")
        _log.exception("background analysis failed job=%s", job_id)
        _job(job_id, status="failed", progress=100, stage="failed", message=PUBLIC_JOB_FAILURE)


@lru_cache(maxsize=32)
def _parsed_board(path: Path, identity: tuple) -> dict:
    return _read_json(path)


def _board_data(path: Path, section: str | None = None):
    stat = path.stat()
    board = _parsed_board(path.resolve(), (stat.st_ino, stat.st_size, stat.st_mtime_ns))
    # Never hand a shared mutable object to a response builder.
    return copy.deepcopy(board if section is None else board.get(section, []))


def _board(case_id: str) -> dict:
    case_dir = _case_dir(case_id)
    meta = _read_json(case_dir / "case.json")
    if meta.get("latest") is None:
        raise ApiError(409, "not_ready", "the case has no finished analysis yet")
    v = meta["versions"][meta["latest"]]
    board = _board_data(case_dir / v["analysis_dir"] / "board.json")
    board["id"] = case_id
    return board


def _latest_dirs(case_id: str) -> tuple[Path, Path]:
    """(ingest run dir, analysis dir) of the latest finished version."""
    case_dir = _case_dir(case_id)
    meta = _read_json(case_dir / "case.json")
    if meta.get("latest") is None:
        raise ApiError(409, "not_ready", "the case has no finished analysis yet")
    v = meta["versions"][meta["latest"]]
    return case_dir / v["ingest_dir"], case_dir / v["analysis_dir"]


def _ro(db: Path) -> sqlite3.Connection:
    """Read-only connection: the API never writes to case.db or analysis.db."""
    if not db.exists():
        raise ApiError(404, "db_not_found", f"{db.name} is missing for this case")
    con = sqlite3.connect(f"file:{db.as_posix()}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    return con


def _evidence_id(row) -> str:
    return row["external_id"] or f"FILE-{row['file_id']}"


def _scalar(v) -> bool:
    return v is None or isinstance(v, (str, int, float, bool))


def _readiness() -> dict:
    data_ok = snapshot_ok = False
    try:
        DATA.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryFile(dir=DATA) as probe:
            probe.write(b"ready")
            probe.seek(0)
            data_ok = probe.read() == b"ready"
    except OSError:
        pass
    try:
        stat = DEMO_SNAPSHOT.stat()
        snapshot_ok = _snapshot_valid(DEMO_SNAPSHOT, (stat.st_ino, stat.st_size, stat.st_mtime_ns))
    except OSError:
        pass
    return {"dataAccessible": data_ok, "demoSnapshot": snapshot_ok}


@lru_cache(maxsize=4)
def _snapshot_valid(path: Path, identity: tuple) -> bool:
    try:
        return tarfile.is_tarfile(path)
    except (OSError, tarfile.TarError):
        return False


# --------------------------------------------------------------------------- routes
@app.get("/health")
def health():
    # llmLive: a key is configured *and* this server allows billed live uploads.
    # models: the resolved provider:model per role (never keys), and whether each could call its provider live.
    # policy: effective abuse controls, so operators and clients can see why writes or live work are refused.
    readiness = _readiness()
    body = {"ok": all(readiness.values()), "readiness": readiness, "time": _now(),
            "llmLive": INVESTIGATOR.live() and ALLOW_LIVE and not READ_ONLY, "models": models.summary(),
            "policy": {"readOnly": READ_ONLY, "uploads": ALLOW_UPLOADS and not READ_ONLY,
                       "liveUploads": ALLOW_LIVE and not READ_ONLY,
                       "liveChat": not READ_ONLY and ALLOW_LIVE and chat_service.live(),
                       "tokenRequired": bool(API_TOKEN),
                       "chatRateLimitPerMinute": CHAT_LIMITER.per_minute,
                       "uploadRateLimitPerMinute": UPLOAD_LIMITER.per_minute}}
    return JSONResponse(status_code=200 if body["ok"] else 503, content=body)


@app.post("/upload")
async def upload(request: Request, background: BackgroundTasks, file: UploadFile = File(...),
                 case_name: Optional[str] = Form(None), timezone_name: Optional[str] = Form(None, alias="timezone"),
                 llm: bool = Form(False), analysis_mode: str = Form("replay")):
    _guard(request, UPLOAD_LIMITER)
    _read_only_guard()
    # the /docs form pre-fills optional fields with the placeholder "string"; treat that as empty
    case_name = None if (case_name or "").strip() in ("", "string") else case_name
    timezone_name = None if (timezone_name or "").strip() in ("", "string") else (timezone_name or "").strip()
    analysis_mode = (analysis_mode or "").strip().lower() or "replay"
    if analysis_mode not in ("replay", "live"):
        raise ApiError(400, "bad_analysis_mode", "analysis_mode must be 'replay' or 'live'")
    if not ALLOW_UPLOADS:
        raise ApiError(403, "uploads_disabled", "this deployment does not accept new uploads; open the demo case "
                                                "instead, or ask the operator to set MAPLETRACE_ALLOW_UPLOADS=1")
    if (analysis_mode == "live" or llm) and not ALLOW_LIVE:
        raise ApiError(403, "live_disabled", "live (billed) analysis is disabled on this server; use "
                                             "analysis_mode=replay, or ask the operator to set MAPLETRACE_ALLOW_LIVE=1")
    if analysis_mode == "live" and not INVESTIGATOR.live():
        raise ApiError(400, "needs_api_key", f"live analysis makes billed model calls with {INVESTIGATOR.id} and needs "
                                             f"{INVESTIGATOR.key_hint()} on the server; use analysis_mode=replay")
    if timezone_name:
        from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
        try:
            ZoneInfo(timezone_name)
        except (ZoneInfoNotFoundError, ValueError):
            raise ApiError(400, "bad_timezone", f"unknown time zone {timezone_name!r}; use an IANA name such as "
                                                "America/Los_Angeles, or leave it empty")
    case_id = (re.sub(r"[^a-z0-9]+", "-", (case_name or Path(file.filename or "case").stem).lower()).strip("-")[:40] or "case")
    case_id = f"{case_id}-{uuid.uuid4().hex[:6]}"
    case_dir = _cases() / case_id
    try:
        info = await _save_upload(file, case_dir / "uploads" / "upload_1.zip")
    except ApiError:
        shutil.rmtree(case_dir, ignore_errors=True)  # a rejected upload leaves no empty case behind
        raise
    uploads = [{**info, "stored": "upload_1.zip"}]
    job_id = uuid.uuid4().hex
    meta = {"caseId": case_id, "title": case_name or Path(file.filename or "case").stem, "created": _now(),
            "timezone": timezone_name, "llm": bool(llm), "analysis_mode": analysis_mode, "uploads": uploads,
            "versions": [], "latest": None, "jobId": job_id, "trace_job": {"id": job_id, "version": 1}}
    _write_json(case_dir / "case.json", meta)
    _job(job_id, status="processing", progress=0, stage="queued", message="Queued", caseId=case_id)
    background.add_task(_run_version, job_id, case_id, 1, None, uploads=list(uploads))
    return {"jobId": job_id, "caseId": case_id}


DEMO_STAMP = "demo_snapshot.sha256"  # in the installed demo case dir: the snapshot it was installed from
_snapshot_sha: dict[tuple, str] = {}


def _demo_snapshot_sha256() -> str:
    st = DEMO_SNAPSHOT.stat()
    memo = (st.st_mtime_ns, st.st_size)
    if memo not in _snapshot_sha:
        _snapshot_sha.clear()
        _snapshot_sha[memo] = hashlib.sha256(DEMO_SNAPSHOT.read_bytes()).hexdigest()
    return _snapshot_sha[memo]


def _demo_current(case_dir: Path, snapshot_sha: str) -> bool:
    """The installed demo came from this snapshot and has its run trace (installs from before the trace existed, or
    from an older snapshot, are stale: their replay would never play or would show an old board)."""
    stamp = case_dir / DEMO_STAMP
    if not (case_dir / "case.json").exists() or not stamp.exists():
        return False
    if stamp.read_text(encoding="utf-8").strip() != snapshot_sha:
        return False
    meta = _read_json(case_dir / "case.json")
    ingest_dirs = {v["ingest_dir"] for v in meta.get("versions", [])}
    return bool(ingest_dirs) and all((case_dir / d / "trace.jsonl").exists() for d in ingest_dirs)


def install_demo(background: BackgroundTasks) -> dict:
    """Install the committed Kestrel snapshot (ingestion + analysis with recorded LLM results), then reuse it until the
    snapshot changes. A stale install (other snapshot, or no run trace) is replaced; its investigator overrides
    (`overrides.jsonl`) are kept and re-applied by a re-analysis job (`jobId` in the reply).

    Request-independent so the offline chat CLI can bootstrap a temporary data directory without constructing an HTTP
    Request; `open_demo` keeps the HTTP access guard around it."""
    case_dir = _cases() / DEMO_CASE_ID
    if not DEMO_SNAPSHOT.exists():
        if (case_dir / "case.json").exists():
            return {"caseId": DEMO_CASE_ID}
        raise ApiError(404, "no_demo_snapshot", "no demo snapshot; build it with make backend-demo-snapshot")
    snapshot_sha = _demo_snapshot_sha256()
    if _demo_current(case_dir, snapshot_sha):
        return {"caseId": DEMO_CASE_ID}
    reapply = False
    with _lock:
        if not _demo_current(case_dir, snapshot_sha):
            tmp = Path(tempfile.mkdtemp(dir=_cases(), prefix=".demo-"))
            old = _cases() / f".demo-old-{uuid.uuid4().hex[:8]}"
            try:
                with tarfile.open(DEMO_SNAPSHOT) as t:
                    t.extractall(tmp, filter="data")
                meta = _read_json(tmp / "case.json")
                # the uploaded archive is not in the snapshot; it is the repository's Kestrel ZIP (checked by hash)
                upload = meta["uploads"][0]
                if DEMO_ARCHIVE.exists() and hashlib.sha256(DEMO_ARCHIVE.read_bytes()).hexdigest() == upload["sha256"]:
                    (tmp / "uploads").mkdir(exist_ok=True)
                    shutil.copyfile(DEMO_ARCHIVE, tmp / "uploads" / upload["stored"])
                (tmp / DEMO_STAMP).write_text(snapshot_sha, encoding="utf-8")
                overrides = case_dir / "overrides.jsonl"
                if overrides.exists() and overrides.stat().st_size:
                    shutil.copyfile(overrides, tmp / "overrides.jsonl")  # never lose an investigator's corrections
                    reapply = True
                if case_dir.exists():
                    case_dir.rename(old)
                try:
                    tmp.rename(case_dir)
                except OSError:
                    if old.exists():
                        old.rename(case_dir)  # keep the previous install rather than none
                    raise
            finally:
                shutil.rmtree(tmp, ignore_errors=True)
                shutil.rmtree(old, ignore_errors=True)
            chat_service.forget(DEMO_CASE_ID)
            _case_chat_services.pop(DEMO_CASE_ID, None)
    if reapply:
        meta = _read_json(case_dir / "case.json")
        job_id = uuid.uuid4().hex
        _job(job_id, status="processing", progress=0, stage="queued", message="Re-applying analysis",
             caseId=DEMO_CASE_ID)
        background.add_task(_reanalyse, job_id, DEMO_CASE_ID, meta["versions"][meta["latest"]])
        return {"caseId": DEMO_CASE_ID, "jobId": job_id}
    return {"caseId": DEMO_CASE_ID}


@app.post("/demo")
def open_demo(request: Request, background: BackgroundTasks):
    """Install or reuse the demo snapshot. The demo entry point stays reachable without a token so the public page
    keeps working; the rate limit still applies."""
    _guard(request, DEMO_LIMITER, require_token=False)
    return install_demo(background)


@app.get("/status/{job_id}")
def status(job_id: str):
    if not re.fullmatch(r"[a-f0-9]{32}", job_id):
        raise ApiError(400, "bad_job_id", "invalid job id")
    p = _jobs() / f"{job_id}.json"
    if not p.exists():
        raise ApiError(404, "job_not_found", f"no job {job_id}")
    job = _read_json(p)
    job.pop("trace", None)
    if job.get("status") == "failed":
        job["message"] = PUBLIC_JOB_FAILURE
    if isinstance(job.get("summary"), dict):
        job["summary"] = _public_summary(job["summary"])  # jobs written before the path was stripped
    return job


@app.get("/cases")
def list_cases():
    out = []
    for d in sorted(_cases().iterdir()):
        # Hidden temp dirs (.demo-*, left by an interrupted install) and malformed case.json files are not
        # projects: _case_dir rejects their names, so listing them would advertise unopenable duplicates.
        if not d.is_dir() or not CASE_ID_RE.fullmatch(d.name):
            continue
        try:
            m = _read_json(d / "case.json")
            if m.get("caseId") != d.name:
                continue
            out.append({"caseId": m["caseId"], "title": m["title"], "created": m["created"],
                        "versions": len(m["versions"]), "ready": m.get("latest") is not None})
        except (OSError, ValueError, KeyError, TypeError):
            continue  # an interrupted write must not break the project list
    return out


@app.get("/case")
def latest_case():
    ready = [c for c in list_cases() if c["ready"]]
    if not ready:
        hint = "open the demo case" if READ_ONLY or not ALLOW_UPLOADS else "upload a case or open the demo"
        raise ApiError(404, "no_cases", f"no analysed case yet; {hint}")
    return _board(sorted(ready, key=lambda c: c["created"])[-1]["caseId"])


@app.get("/cases/{case_id}")
def get_case(case_id: str):
    return _board(case_id)


@app.get("/cases/{case_id}/source")
def get_source(case_id: str, id: str):
    board = _board(case_id)
    src = next((s for s in board["sources"] if s["id"] == id), None)
    if not src:
        raise ApiError(404, "source_not_found", f"no cited source {id}")
    return src


# --------------------------------------------------------------------------- evidence files and viewer (read-only)
def _evidence_row(con: sqlite3.Connection, evidence_id: str) -> sqlite3.Row:
    row = con.execute("SELECT * FROM evidence_files WHERE external_id=? OR 'FILE-' || file_id = ?",
                      (evidence_id, evidence_id)).fetchone()
    if not row:
        raise ApiError(404, "evidence_not_found", f"no evidence {evidence_id}")
    return row


@app.get("/cases/{case_id}/evidence/{evidence_id}")
def get_evidence(case_id: str, evidence_id: str, inline: bool = False):
    """The read-only copy. `inline=true` lets the browser render images, video, audio and PDF in place; every other
    format is always an attachment, and nothing is content-sniffed into HTML."""
    ingest_dir, _ = _latest_dirs(case_id)
    con = _ro(ingest_dir / "case.db")
    try:
        row = _evidence_row(con, evidence_id)
    finally:
        con.close()
    try:
        path = viewer.stored_file(ingest_dir, row["stored_path"])
    except viewer.ViewError as exc:
        raise ApiError(exc.status, exc.code, exc.message)
    mime = viewer.media_type((row["sniffed_format"] or "").lower())
    show = bool(inline and mime)
    return FileResponse(path, filename=Path(row["original_path"].split("::")[-1]).name,
                        media_type=mime if show else "application/octet-stream",
                        content_disposition_type="inline" if show else "attachment",
                        # Chrome's PDF viewer refuses sandboxed documents; every other response is sandboxed
                        headers={"X-Content-Type-Options": "nosniff",
                                 **({} if show and mime == "application/pdf" else {"Content-Security-Policy": "sandbox"})})


@app.get("/cases/{case_id}/evidence/{evidence_id}/view")
def view_evidence(case_id: str, evidence_id: str, locator: Optional[str] = None, offset: Optional[int] = None,
                  limit: int = viewer.DEFAULT_LIMIT):
    """One evidence file in a viewable form (table, numbered lines, pretty JSON, inline media or metadata only), with
    the citation `locator` (the label after `EV-xxx:` in a source ID) resolved to rows or lines to highlight."""
    if limit < 1 or limit > viewer.MAX_LIMIT or (offset is not None and offset < 0):
        raise ApiError(400, "bad_paging", f"limit must be 1-{viewer.MAX_LIMIT} and offset >= 0")
    if locator is not None and len(locator) > 500:
        raise ApiError(400, "bad_locator", "locator is too long")
    ingest_dir, analysis_dir = _latest_dirs(case_id)
    con = _ro(ingest_dir / "case.db")
    try:
        row = _evidence_row(con, evidence_id)
        excerpt = None
        if locator and (analysis_dir / "board.json").exists():
            sid = citation_id(_evidence_id(row), locator)
            excerpt = next((s.get("excerpt") for s in _board_data(analysis_dir / "board.json", "sources")
                            if s.get("id") == sid), None)
        return viewer.build_view(con, ingest_dir, row, locator or None, offset, limit, excerpt)
    except viewer.ViewError as exc:
        raise ApiError(exc.status, exc.code, exc.message)
    finally:
        con.close()
# --------------------------------------------------------------------------- end evidence files and viewer


@app.get("/cases/{case_id}/files")
def get_files(case_id: str):
    ingest_dir, _ = _latest_dirs(case_id)
    con = _ro(ingest_dir / "case.db")
    try:
        counts = dict(con.execute("SELECT file_id, COUNT(*) FROM records GROUP BY file_id").fetchall())
        out = []
        for f in con.execute("SELECT * FROM evidence_files ORDER BY file_id"):
            m = json.loads(f["manifest_json"]) if f["manifest_json"] else {}
            listed = (m.get("sha256") or "").lower()
            ext = (f["extension"] or "").lstrip(".")
            out.append({"evidenceId": _evidence_id(f), "fileId": f["file_id"], "path": f["original_path"],
                        "filename": Path(f["original_path"].split("::")[-1]).name, "sha256": f["sha256"],
                        "bytes": f["size_bytes"], "format": m.get("format") or ext or f["sniffed_format"] or "",
                        "sniffedFormat": f["sniffed_format"], "evidenceType": f["evidence_type"],
                        "parseStatus": f["parse_status"], "recordCount": counts.get(f["file_id"], 0),
                        "manifestMatch": (listed == f["sha256"]) if listed else None, "origin": f["origin"],
                        "title": m.get("title")})
    finally:
        con.close()
    return out


_RECORD_FIELDS = ("ts_utc", "ts_start_utc", "ts_end_utc", "ts_raw", "ts_precision", "actor", "target", "lat", "lon",
                  "content", "reliability", "duplicate_of")


@app.get("/cases/{case_id}/records")
def get_records(case_id: str, evidenceId: Optional[str] = None, limit: int = 100, offset: int = 0,  # noqa: N803
                recordType: Optional[str] = None):  # noqa: N803
    if limit < 1 or limit > 500 or offset < 0:
        raise ApiError(400, "bad_paging", "limit must be 1-500 and offset >= 0")
    ingest_dir, analysis_dir = _latest_dirs(case_id)
    source_ids = {source["id"] for source in _board_data(analysis_dir / "board.json", "sources")}
    con = _ro(ingest_dir / "case.db")
    try:
        where, args = "", []
        if evidenceId:
            f = con.execute("SELECT file_id FROM evidence_files WHERE external_id=? OR 'FILE-' || file_id = ?",
                            (evidenceId, evidenceId)).fetchone()
            if not f:
                raise ApiError(404, "evidence_not_found", f"no evidence {evidenceId}")
            where, args = " WHERE r.file_id = ?", [f["file_id"]]
        # record types (with counts) within the file filter, so the UI can offer a type filter
        types = dict(con.execute(f"SELECT r.record_type, COUNT(*) FROM records r{where} GROUP BY r.record_type "
                                 f"ORDER BY COUNT(*) DESC", args).fetchall())
        if recordType:
            where, args = (where + " AND" if where else " WHERE") + " r.record_type = ?", args + [recordType]
        total = con.execute(f"SELECT COUNT(*) FROM records r{where}", args).fetchone()[0]
        rows = con.execute(f"SELECT r.*, f.external_id FROM records r JOIN evidence_files f ON f.file_id = r.file_id"
                           f"{where} ORDER BY r.record_id LIMIT ? OFFSET ?", args + [limit, offset]).fetchall()
        def attrs_of(raw):
            return {k: v for k, v in json.loads(raw or "{}").items() if not PROTECTED_KEYS.search(k)}
        file_ids = sorted({r["file_id"] for r in rows})
        labels = unique_labels(
            (x["record_id"], x["file_id"], json.loads(x["locator_json"] or "{}"), attrs_of(x["attributes_json"]))
            for x in con.execute(f"SELECT record_id, file_id, locator_json, attributes_json FROM records "
                                 f"WHERE file_id IN ({','.join('?' * len(file_ids))})", file_ids)) if file_ids else {}
        items = []
        for r in rows:
            attrs = attrs_of(r["attributes_json"])
            fields = {k: r[k] for k in _RECORD_FIELDS if r[k] is not None}
            flags = json.loads(r["ts_flags"] or "[]")
            if flags:
                fields["ts_flags"] = ", ".join(flags)
            fields.update({k: v for k, v in attrs.items() if _scalar(v) and v is not None and k not in fields})
            ev = r["external_id"] or f"FILE-{r['file_id']}"
            label = labels[r["record_id"]]
            cit = {"evidenceId": ev, "locator": label}
            if citation_id(ev, label) in source_ids:
                cit["sourceId"] = citation_id(ev, label)
            items.append({"id": r["record_id"], "recordType": r["record_type"], "fields": fields, "citations": [cit]})
    finally:
        con.close()
    return {"total": total, "limit": limit, "offset": offset, "types": types, "items": items}


@app.get("/cases/{case_id}/audit-chain")
def get_audit_chain(case_id: str, request: Request):
    _guard(request, AUDIT_LIMITER, require_token=False)
    ingest_dir, analysis_dir = _latest_dirs(case_id)
    checks = []
    try:
        ingest = verify_run(ingest_dir)
        checks += [{"source": "ingest", **c} for c in ingest["checks"]]
        ingest_head = ingest["head"]
    except (OSError, KeyError, ValueError, TypeError, sqlite3.Error):
        checks.append({"source": "ingest", "ok": False, "message": "ingestion run could not be verified"})
        ingest_head = GENESIS_HASH

    def rows(db: Path, source: str) -> tuple[list[dict], Optional[str]]:
        """Read the audit entries; a corrupt or schema-less database is a failed check, not an API fault."""
        try:
            con = _ro(db)
            try:
                return [{"seq": r["seq"], "time": r["ts_utc"], "stage": r["stage"], "action": r["action"],
                         "fileId": r["file_id"], "detail": json.loads(r["detail_json"] or "{}"), "hash": r["entry_hash"],
                         "prevHash": r["prev_hash"], "source": source}
                        for r in con.execute("SELECT seq, ts_utc, stage, action, file_id, detail_json, prev_hash, "
                                             "entry_hash FROM audit_log ORDER BY seq")], None
            finally:
                con.close()
        except (sqlite3.Error, ApiError, ValueError, TypeError):
            return [], f"{source} audit log could not be read"

    entries, ingest_read_error = rows(ingest_dir / "case.db", "ingest")
    if ingest_read_error:
        checks.append({"source": "ingest", "ok": False, "message": ingest_read_error})
    if (analysis_dir / "analysis.db").exists():
        try:
            con = _ro(analysis_dir / "analysis.db")
            try:
                ok, msg = verify_audit_chain(con, start=ingest_head)
            finally:
                con.close()
        except (sqlite3.Error, ApiError):
            ok, msg = False, "analysis audit log could not be verified"
        checks.append({"source": "analysis", "ok": ok, "message": "analysis audit log: " + msg})
        analysis, analysis_read_error = rows(analysis_dir / "analysis.db", "analysis")
        if analysis_read_error:
            checks.append({"source": "analysis", "ok": False, "message": analysis_read_error})
        written = next((e for e in reversed(analysis) if e["action"] == "outputs_written"), None)
        required = {"analysis.json", "board.json", "graph.json"}
        detail = written["detail"] if written else None
        valid = isinstance(detail, dict) and set(detail) == required
        checks.append({"source": "analysis", "ok": valid,
                       "message": "required output hash manifest is present" if valid else
                                  "required output hash manifest is missing or invalid"})
        if valid:
            for name in sorted(required):
                sha = detail[name]
                path = analysis_dir / name
                same = False
                if isinstance(sha, str) and re.fullmatch(r"[a-f0-9]{64}", sha) and not path.is_symlink():
                    try:
                        digest = hashlib.sha256()
                        with path.open("rb") as source:
                            for chunk in iter(lambda: source.read(1 << 20), b""):
                                digest.update(chunk)
                        same = digest.hexdigest() == sha
                    except OSError:
                        pass
                checks.append({"source": "analysis", "ok": same,
                               "message": f"{name} matches the hash in the audit log" if same else
                                          f"{name} does not match the hash in the audit log"})
        entries += analysis
    else:
        checks.append({"source": "analysis", "ok": False, "message": "analysis.db is missing"})
    return {"verified": all(c["ok"] for c in checks), "head": entries[-1]["hash"] if entries else GENESIS_HASH,
            "checks": checks, "entries": entries}


class ChatIn(BaseModel):
    message: str
    thread_id: Optional[str] = None


@app.get("/chat/status")
def chat_status(case_id: str):
    try:
        ingest_dir, analysis_dir = _latest_dirs(case_id)
    except ApiError as exc:
        return {"available": False, "case_id": case_id, "reason": exc.message}
    service = _case_chat_service(case_id)
    return service.status(case_id, service.case_chat(case_id, ingest_dir, analysis_dir))


@app.post("/cases/{case_id}/chat")
def chat(case_id: str, body: ChatIn, request: Request):
    _guard(request, CHAT_LIMITER)  # an uncached answer can call a billed model; bound anonymous use
    ingest_dir, analysis_dir = _latest_dirs(case_id)
    try:
        service = _case_chat_service(case_id)
        return service.ask(case_id, service.case_chat(case_id, ingest_dir, analysis_dir), body.message,
                                body.thread_id)
    except ChatError as exc:
        raise ApiError(exc.status, exc.code, exc.message) from None


@app.get("/cases/{case_id}/overrides")
def get_overrides(case_id: str):
    return history.load_overrides(_case_dir(case_id) / "overrides.jsonl")


class OverrideIn(BaseModel):
    target_key: str
    action: str
    value: Optional[str] = None
    note: str = ""
    investigator: str = "investigator"


@app.post("/cases/{case_id}/overrides")
def add_override(case_id: str, body: OverrideIn, request: Request, background: BackgroundTasks):
    _guard(request, UPLOAD_LIMITER)
    _read_only_guard()
    case_dir = _case_dir(case_id)
    if body.action not in history.ACTIONS:
        raise ApiError(400, "bad_action", f"action must be one of {sorted(history.ACTIONS)}")
    meta = _read_json(case_dir / "case.json")
    if not ALLOW_LIVE and (meta.get("analysis_mode") == "live" or meta.get("llm")):
        # Re-analysis of a live case records fresh model responses: billed work the public policy forbids.
        raise ApiError(403, "live_disabled", "this deployment does not re-analyse live cases; overrides are disabled "
                                             "for them")
    entry = history.append_override(case_dir / "overrides.jsonl", body.target_key, body.action, body.value, body.note,
                                    body.investigator)
    job_id = None
    if meta.get("latest") is not None:
        v = meta["versions"][meta["latest"]]
        job_id = uuid.uuid4().hex
        _job(job_id, status="processing", progress=0, stage="queued", message="Re-applying analysis", caseId=case_id)
        background.add_task(_reanalyse, job_id, case_id, v)
    return {"override": entry, "jobId": job_id}


def _reanalyse(job_id: str, case_id: str, v: dict) -> None:
    case_dir = _cases() / case_id
    ingest_dir = case_dir / v["ingest_dir"]
    try:
        meta = _read_json(case_dir / "case.json")
        summary = analyze(ingest_dir, None, case_dir / v["analysis_dir"], case_dir / "overrides.jsonl", _llm_config(meta, case_dir))
        with _lock:
            meta = _read_json(case_dir / "case.json")
            meta["versions"].append({**v, "analysis_dir": str(Path(summary["out_dir"]).resolve().relative_to(case_dir.resolve())),
                                     "created": _now(), "changes": summary["changes"], "reason": "override"})
            meta["latest"] = history.latest_version_index(meta["versions"])
            _write_json(case_dir / "case.json", meta)
        _job(job_id, status="ready", progress=100, stage="done", message="Analysis ready",
             summary=_public_summary(summary))
    except Exception:  # noqa: BLE001
        _log.exception("background reanalysis failed job=%s", job_id)
        _job(job_id, status="failed", progress=100, stage="failed", message=PUBLIC_JOB_FAILURE)


@app.post("/cases/{case_id}/evidence")
async def add_evidence(case_id: str, request: Request, background: BackgroundTasks, file: UploadFile = File(...)):
    _guard(request, UPLOAD_LIMITER)
    _read_only_guard()
    if not ALLOW_UPLOADS:
        raise ApiError(403, "uploads_disabled", "this deployment does not accept new evidence; open the demo case "
                                                "instead")
    case_dir = _case_dir(case_id)
    meta = _read_json(case_dir / "case.json")
    if not ALLOW_LIVE and (meta.get("analysis_mode") == "live" or meta.get("llm")):
        # Adding evidence re-analyses the case, which for a live case records new model responses.
        raise ApiError(403, "live_disabled", "this deployment does not re-analyse live cases; added evidence is "
                                             "disabled for them")
    # A unique stored name means concurrent requests cannot overwrite each other's evidence. The number is not
    # needed for display: _combined_zip uses the stem only as the folder prefix inside the combined archive.
    stored = f"upload_{uuid.uuid4().hex[:12]}.zip"
    info = await _save_upload(file, case_dir / "uploads" / stored)
    job_id = uuid.uuid4().hex
    with _lock:
        meta = _read_json(case_dir / "case.json")  # re-read: another request may have added evidence meanwhile
        previous = (str(case_dir / meta["versions"][meta["latest"]]["analysis_dir"])
                    if meta.get("latest") is not None else None)
        version = _allocate_version(meta)
        meta["uploads"].append({**info, "stored": stored})
        meta["trace_job"] = {"id": job_id, "version": version}
        _write_json(case_dir / "case.json", meta)
        uploads = list(meta["uploads"])
    _job(job_id, status="processing", progress=0, stage="queued", message="Queued", caseId=case_id)
    background.add_task(_run_version, job_id, case_id, version, previous, uploads=uploads)
    return {"jobId": job_id, "caseId": case_id, "version": version}


def _trace_events(path: Path) -> list[dict]:
    events = []
    for line in path.read_text(encoding="utf-8").splitlines():
        try:
            events.append(json.loads(line))
        except ValueError:
            break  # a line still being written
    return events


@app.get("/cases/{case_id}/trace")
def get_trace(case_id: str, after: str = "0"):
    """Run trace events with seq > `after` (backend/TRACE.md). Works while the job is still processing."""
    case_dir = _case_dir(case_id)
    try:
        after_n = int(after)
        if after_n < 0:
            raise ValueError
    except ValueError:
        raise ApiError(400, "bad_after", "after must be a non-negative integer")
    meta = _read_json(case_dir / "case.json")
    latest = meta.get("latest")
    trace_job = meta.get("trace_job")
    if trace_job is None and latest is None and meta.get("jobId"):
        trace_job = {"id": meta["jobId"], "version": 1}
    job = None
    if trace_job:
        job_path = _jobs() / f"{trace_job['id']}.json"
        try:
            job = _read_json(job_path)
        except FileNotFoundError:
            job = {}
    if trace_job and job is not None and (latest is None or job.get("status") != "ready"):
        path = case_dir / "ingest" / f"v{trace_job['version']}" / "trace.jsonl"
    elif latest is not None:
        version = meta["versions"][meta["latest"]]
        path = case_dir / version["ingest_dir"] / "trace.jsonl"
    else:
        path = None
    try:
        events = _trace_events(path) if path else []
    except FileNotFoundError:
        events = []
    failed = bool(job and job.get("status") == "failed")
    if not events:
        if latest is not None and (job is None or job.get("status") == "ready"):
            raise ApiError(404, "not_found", "this case has no run trace")
    finished = next((e for e in reversed(events) if e["type"] == "run_finished"), None)
    started = next((e for e in events if e["type"] == "run_started"), {})
    if started.get("mode") == "live":
        timing = "live"
    else:
        timing = "estimated" if any(e["type"] == "llm_call" and e.get("replayed") and e.get("durationSource") == "estimated"
                                    for e in events) else "recorded"
    fresh = [e for e in events if e["seq"] > after_n]
    run_status = "failed" if failed else finished["status"] if finished else "processing"
    result = {"status": run_status, "timing": timing, "events": fresh,
              "next": fresh[-1]["seq"] if fresh else after_n}
    if run_status == "failed":
        result["message"] = PUBLIC_JOB_FAILURE
    return result


@app.get("/cases/{case_id}/{section}")
def get_section(case_id: str, section: str):
    if section not in SECTIONS:
        raise ApiError(404, "unknown_section", f"unknown section {section}")
    board = _board(case_id)
    if section == "graph":
        return {"nodes": board["nodes"], "edges": board["edges"]}
    return board.get(section, [])

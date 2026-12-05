"""Case chat service behind `GET /chat/status` and `POST /cases/{caseId}/chat` (see `mapletrace_reason/chat.py`).

Cost control:
- Every model response is stored in `backend/llm_cache/chat-<archive sha256>.jsonl`, keyed by the full request, so
  the same question in the same thread state replays for free.
- Suggested questions are always answered without the thread's history, so their recorded answers replay in any
  thread. `python -m mapletrace_api.chat record` (make backend-chat-record) records them for the Kestrel demo; billed.
- With the chat model provider's API key (ANTHROPIC_API_KEY for the default) the cache records (a miss calls the
  model, billed). Without it the cache only replays: a miss raises before any request is sent and the API answers
  `needs_api_key`. A server that sets `MAPLETRACE_ALLOW_LIVE=0` is replay-only even when a key is present: a miss
  raises before any request and the API answers `replay_only`.
- The chat model is its own role (`MAPLETRACE_CHAT_MODEL`, see `mapletrace_reason/models.py`) and may differ from
  the model that analysed the case. The cache key contains the model class and name, so answers recorded with one
  model never replay as another's.

Conversation memory is per thread in server memory, bounded (`MAX_THREADS`, `HISTORY_TURNS`), and lost on restart.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import threading
import uuid
from collections import OrderedDict, deque
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Optional

from langchain_core.caches import BaseCache

from mapletrace_api.storage import seed_cache
from mapletrace_reason.chat import HISTORY_TURNS, CaseChat
from mapletrace_reason import models
from mapletrace_reason.llm_cache import CACHE_DIR, CacheMiss, ReplayCache

CHAT = models.resolve("chat")  # MAPLETRACE_CHAT_MODEL, else the investigator's model
CHAT_MODEL = CHAT.label         # "claude-sonnet-5-5" by default
CHAT_REASONING_EFFORT = "medium"
MAX_THREADS = 200
MAX_MESSAGE = 1000
MAX_CASE_CHATS = 16
MAX_CACHES = 16
MAX_PROBES = 128
MAX_RECORD_IDS = 2000


def _allow_live() -> bool:
    """Billed live chat is a server policy decision as well as a key question.

    `MAPLETRACE_READ_ONLY` is the strict public-demo switch and always wins; otherwise
    `MAPLETRACE_ALLOW_LIVE` decides. Read at call time so a policy change and the tests that exercise it
    cannot leave a stale module global.
    """
    read_only = (os.environ.get("MAPLETRACE_READ_ONLY", "") or "").strip().lower()
    if read_only and read_only not in ("0", "false", "no", "off"):
        return False
    raw = os.environ.get("MAPLETRACE_ALLOW_LIVE")
    if raw is None or not raw.strip():
        return True
    return raw.strip().lower() not in ("0", "false", "no", "off")


class ChatError(Exception):
    def __init__(self, status: int, code: str, message: str):
        self.status, self.code, self.message = status, code, message


def chat_cache_path(archive_sha256: str, root: Path | None = None) -> Path:
    return Path(root or CACHE_DIR) / f"chat-{archive_sha256}.jsonl"


def _norm(q: str) -> str:
    return " ".join(q.split()).casefold()


class RequestCache(BaseCache):
    """Request-local counters over the shared cache; keys and stored responses are unchanged."""

    def __init__(self, shared: ReplayCache):
        self.shared = shared
        self.misses = 0

    def lookup(self, prompt: str, llm_string: str):
        try:
            result = self.shared.lookup(prompt, llm_string)
        except CacheMiss:
            self.misses += 1
            raise
        if result is None:
            self.misses += 1
        return result

    def update(self, prompt: str, llm_string: str, return_val):
        self.shared.update(prompt, llm_string, return_val)

    def clear(self, **kwargs):
        self.shared.clear(**kwargs)


class ManagedCaseChat(CaseChat):
    """Serialize lazy case loading and release SQLite handles after every answer."""

    def __init__(self, ingest_dir: Path, analysis_dir: Path):
        super().__init__(ingest_dir, analysis_dir)
        self.generation = str(analysis_dir.resolve())
        self._answer_lock = threading.Lock()

    def answer(self, *args, **kwargs):
        with self._answer_lock:
            try:
                return super().answer(*args, **kwargs)
            finally:
                if self._case is not None:
                    self._case.conn.close()
                    self._case = None


def _bound(mapping: OrderedDict, limit: int) -> None:
    while len(mapping) > limit:
        mapping.popitem(last=False)


@dataclass
class Thread:
    case_id: str
    generation: str = ""
    retired: bool = False
    history: list[tuple[str, str]] = field(default_factory=list)
    record_ids: set[int] = field(default_factory=set)
    lock: threading.Lock = field(default_factory=threading.Lock)
    users: int = 0
    record_turns: deque[set[int]] = field(default_factory=lambda: deque(maxlen=HISTORY_TURNS))


class ChatService:
    def __init__(self, cache_dir: Path | None = None, model_factory: Optional[Callable] = None):
        self.cache_dir = cache_dir
        self.model_factory = model_factory  # tests inject a fake: factory(cache) -> chat model
        self._chats: OrderedDict[tuple[str, str], CaseChat] = OrderedDict()
        self._threads: OrderedDict[str, Thread] = OrderedDict()
        self._caches: OrderedDict[Path, ReplayCache] = OrderedDict()
        self._probes: OrderedDict[tuple[str, str], tuple[tuple[int, int, int], bool]] = OrderedDict()
        self._lock = threading.Lock()

    # ------------------------------------------------------------------ setup
    @staticmethod
    def live() -> bool:
        return _allow_live() and CHAT.live()

    def case_chat(self, case_id: str, ingest_dir: Path, analysis_dir: Path) -> CaseChat:
        key = (case_id, str(analysis_dir))
        with self._lock:
            chat = self._chats.get(key)
            if chat is None:
                for k in [k for k in self._chats if k[0] == case_id]:
                    del self._chats[k]  # an older analysis version of this case
                chat = self._chats[key] = ManagedCaseChat(ingest_dir, analysis_dir)
            self._chats.move_to_end(key)
            _bound(self._chats, MAX_CASE_CHATS)
        return chat

    def forget(self, case_id: str) -> None:
        """Drop the loaded analysis of a case whose files were replaced in place (a reinstalled demo)."""
        with self._lock:
            for k in [k for k in self._chats if k[0] == case_id]:
                del self._chats[k]
            self._probes.clear()
            for key, thread in list(self._threads.items()):
                if thread.case_id == case_id:
                    thread.retired = True
                    if not thread.users:
                        del self._threads[key]

    def cache(self, sha: str) -> ReplayCache:
        """The shared cache for answering: records with a key, replays without one."""
        path = chat_cache_path(sha, self.cache_dir)
        mode = "record" if self.live() else "replay"
        fallback = chat_cache_path(sha)
        with self._lock:
            if self.cache_dir is not None and not path.exists() and fallback.exists():
                if mode == "record":
                    path.parent.mkdir(parents=True, exist_ok=True)
                    seed_cache(fallback, path)
                else:
                    path = fallback
            c = self._caches.get(path)
            if c is None or c.mode != mode:
                c = self._caches[path] = ReplayCache(path, mode)
            self._caches.move_to_end(path)
            _bound(self._caches, MAX_CACHES)
        return c

    def model(self, cache: BaseCache):
        if self.model_factory is not None:
            return self.model_factory(cache)
        from mapletrace_reason.llm import make_chat_model
        return make_chat_model(CHAT_MODEL, cache, CHAT_REASONING_EFFORT)

    # ------------------------------------------------------------------ status
    def recorded(self, chat: CaseChat, question: str) -> bool:
        """Whether a suggested question replays completely from the cache. Checked by replaying it (no API call,
        replay-only cache); remembered until the cache file changes."""
        path = chat_cache_path(chat.archive_sha256, self.cache_dir)
        if not path.exists() and self.cache_dir is not None:
            path = chat_cache_path(chat.archive_sha256)
        if not path.exists():
            return False
        stat = path.stat()
        size = (stat.st_ino, stat.st_size, stat.st_mtime_ns)
        with self._lock:
            memo = self._probes.get((str(path), question))
        if memo and memo[0] == size:
            return memo[1]
        try:
            chat.answer(question, [], self.model(ReplayCache(path, "replay")))
            ok = True
        except CacheMiss:
            ok = False
        except Exception:  # noqa: BLE001 - a broken recording counts as not recorded
            ok = False
        with self._lock:
            self._probes[(str(path), question)] = (size, ok)
            self._probes.move_to_end((str(path), question))
            _bound(self._probes, MAX_PROBES)
        return ok

    def status(self, case_id: str, chat: CaseChat) -> dict:
        live = self.live()
        suggestions = [{"question": q, "recorded": self.recorded(chat, q)} for q in chat.suggestions]
        out = {"available": True, "authoritative": True, "case_id": case_id, "live": live,
               "mode": "live" if live else "replay", "model": CHAT_MODEL, "modelId": CHAT.id,
               "suggestions": suggestions}
        if not live:
            if not _allow_live():
                out["reason"] = ("This deployment is replay-only: recorded answers to suggested questions still "
                                 "replay, and live questions are disabled by the server.")
            else:
                out["reason"] = (f"Live questions need an API key ({CHAT.key_hint()}) for {CHAT.id} on the server. "
                                 "Recorded answers to suggested questions still replay.")
        return out

    # ------------------------------------------------------------------ answering
    @contextmanager
    def _thread(self, case_id: str, thread_id: Optional[str], generation: str = ""):
        with self._lock:
            key = thread_id or ""
            t = self._threads.get(key)
            if t is None or t.case_id != case_id or t.generation != generation or t.retired:
                while len(self._threads) >= MAX_THREADS:
                    idle = next((name for name, value in self._threads.items() if not value.users), None)
                    if idle is None:
                        raise ChatError(429, "chat_busy", "All chat slots are busy. Try again later.")
                    del self._threads[idle]
                key, t = uuid.uuid4().hex, Thread(case_id, generation=generation)
                self._threads[key] = t
            self._threads.move_to_end(key)
            t.users += 1
        try:
            with t.lock:
                yield key, t
        finally:
            with self._lock:
                t.users -= 1
                if t.retired and not t.users:
                    self._threads.pop(key, None)

    def ask(self, case_id: str, chat: CaseChat, message: str, thread_id: Optional[str] = None) -> dict:
        question = " ".join((message or "").split())
        if not question:
            raise ChatError(400, "empty_message", "Type a question.")
        if len(question) > MAX_MESSAGE:
            raise ChatError(400, "message_too_long", f"Keep questions under {MAX_MESSAGE} characters.")
        suggested = next((q for q in chat.suggestions if _norm(q) == _norm(question)), None)
        cache = RequestCache(self.cache(chat.archive_sha256))
        with self._thread(case_id, thread_id, getattr(chat, "generation", "")) as (thread_id, t):
            before = cache.misses
            try:
                if suggested:  # standalone, so the recorded answer replays in any thread
                    ans = chat.answer(suggested, [], self.model(cache))
                else:
                    ans = chat.answer(question, t.history, self.model(cache), t.record_ids)
            except CacheMiss:
                if not _allow_live():
                    raise ChatError(403, "replay_only",
                                    "This deployment answers only recorded questions. Suggested questions replay once "
                                    "their answers are recorded; live questions are disabled by the server.") from None
                raise ChatError(503, "needs_api_key",
                                f"This answer has not been recorded, and live questions need an API key "
                                f"({CHAT.key_hint()}) on the server. Suggested questions replay once their answers "
                                "are recorded.") from None
            except ChatError:
                raise
            except Exception as exc:  # noqa: BLE001 - report model and network failures without a stack trace
                raise ChatError(502, "model_error", "The model call failed. Try again.") from None
            t.history = (t.history + [(question, ans.content)])[-HISTORY_TURNS:]
            t.record_turns.append(set(sorted(ans.record_ids)[-MAX_RECORD_IDS:]))
            t.record_ids = set().union(*t.record_turns)
        return {"thread_id": thread_id, "message": ans.message(), "suggested": bool(suggested),
                "replayed": cache.misses == before, "model_calls": ans.model_calls,
                "steps": ans.steps}


# ---------------------------------------------------------------------- recording
def record(argv=None) -> int:
    """Record answers to the Kestrel demo's suggested questions (billed: needs the chat model's API key)."""
    p = argparse.ArgumentParser(prog="mapletrace_api.chat")
    p.add_argument("command", choices=["record", "suggestions"])
    args = p.parse_args(argv)
    if args.command == "record" and not CHAT.live():
        raise SystemExit(f"recording calls the API: set {CHAT.key_hint()} for {CHAT.id} (billed)")
    import shutil
    import tempfile
    data = tempfile.mkdtemp(prefix="mapletrace-chat-")
    previous = os.environ.get("MAPLETRACE_DATA")
    os.environ["MAPLETRACE_DATA"] = data
    try:
        return _record(args.command)
    finally:
        shutil.rmtree(data, ignore_errors=True)
        if previous is None:
            os.environ.pop("MAPLETRACE_DATA", None)
        else:
            os.environ["MAPLETRACE_DATA"] = previous


def _record(command: str) -> int:
    from mapletrace_api import app as api  # imported after MAPLETRACE_DATA is set

    from fastapi import BackgroundTasks
    case_id = api.install_demo(BackgroundTasks())["caseId"]  # fresh data dir: clean install, no re-analysis job
    ingest_dir, analysis_dir = api._latest_dirs(case_id)
    service = ChatService()
    chat = service.case_chat(case_id, ingest_dir, analysis_dir)
    if command == "suggestions":
        print(json.dumps(service.status(case_id, chat), indent=1))
        return 0
    for q in chat.suggestions:
        try:
            out = service.ask(case_id, chat, q)
        except ChatError as exc:
            print(f"- {q}\n  failed: {exc.message}")
            continue
        m = out["message"]
        print(f"- {q}\n  {m['evidence_status']}, {len(m['citations'])} citations, {out['model_calls']} model calls, "
              f"{'replayed' if out['replayed'] else 'recorded'}")
    stats = service.cache(chat.archive_sha256).stats()
    print(f"Recorded {stats['recorded']} responses into backend/llm_cache/{stats['file']}")
    return 0


if __name__ == "__main__":
    sys.exit(record())

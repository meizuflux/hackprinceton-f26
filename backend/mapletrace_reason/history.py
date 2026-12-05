"""Updates and investigator overrides.

* Versions: each analysis run is a numbered version. When new evidence arrives, the case is re-ingested
  and re-analysed with `previous=`; every gap, explanation, contradiction and insight is matched by its
  stable key, and the change log records what changed and why. Gaps are marked resolved, partially
  resolved or still open.
* Overrides: investigator corrections live in `overrides.jsonl` next to the case. They are applied on
  every run, never deleted, and the original machine result is kept alongside the override.
"""

from __future__ import annotations

import json
import os
import sys
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import BinaryIO, Generator, Literal

from .model import plural

ACTIONS = {"dismiss", "confirm", "set_status", "set_label", "note", "reject_link"}


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


# --------------------------------------------------------------------------- overrides
@contextmanager
def _locked_overrides(path: Path, mode: Literal["rb", "a+b"]) -> Generator[BinaryIO, None, None]:
    with path.open(mode) as fh:
        if sys.platform == "win32":
            import msvcrt

            fh.seek(0)
            msvcrt.locking(fh.fileno(), msvcrt.LK_LOCK, 1)
        else:
            import fcntl

            fcntl.flock(fh.fileno(), fcntl.LOCK_SH if mode == "rb" else fcntl.LOCK_EX)
        # Closing the handle releases the operating-system lock, including on failure.
        yield fh


def load_overrides(path: str | Path | None) -> list[dict]:
    if path is None:
        return []
    out = []
    try:
        with _locked_overrides(Path(path), "rb") as fh:
            for line in fh:
                try:
                    entry = json.loads(line)
                except (json.JSONDecodeError, UnicodeDecodeError):
                    continue
                if not isinstance(entry, dict):
                    continue
                action = entry.get("action")
                if isinstance(entry.get("target_key"), str) and isinstance(action, str) and action in ACTIONS:
                    out.append(entry)
    except FileNotFoundError:
        return []
    return out


def append_override(path: str | Path, target_key: str, action: str, value=None, note: str = "", investigator: str = "investigator") -> dict:
    if action not in ACTIONS:
        raise ValueError(f"action must be one of {sorted(ACTIONS)}")
    entry = {"id": str(uuid.uuid4()), "time": now(), "investigator": investigator, "target_key": target_key,
             "action": action, "value": value, "note": note}
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with _locked_overrides(path, "a+b") as fh:
        if fh.seek(0, os.SEEK_END):
            fh.seek(-1, os.SEEK_END)
            if fh.read(1) != b"\n":
                fh.write(b"\n")
        fh.write((json.dumps(entry) + "\n").encode("utf-8"))
        fh.flush()
        os.fsync(fh.fileno())
    return entry


def apply_overrides(results, overrides: list[dict]) -> list[dict]:
    """Annotate items; never remove them. Returns the overrides that matched an item."""
    by_key = {it.key: it for bucket in results.items.values() for it in bucket}
    applied = []
    for o in overrides:
        it = by_key.get(o["target_key"])
        if not it:
            o = {**o, "matched": False}
            applied.append(o)
            continue
        it.data.setdefault("overrides", []).append(o)
        it.data.setdefault("machine_status", it.status)
        if o["action"] == "dismiss":
            it.status = "dismissed"
        elif o["action"] == "confirm":
            it.status = "confirmed"
        elif o["action"] == "set_status" and o.get("value"):
            it.status = str(o["value"])
        elif o["action"] == "set_label" and o.get("value"):
            it.data.setdefault("machine_label", it.data.get("label"))
            it.data["label"] = str(o["value"])
        elif o["action"] == "reject_link":
            it.status = "rejected"
        applied.append({**o, "matched": True, "item": it.title})
    return applied


# --------------------------------------------------------------------------- versions
def next_version_dir(analysis_root: Path) -> tuple[int, Path]:
    """Reserve the next analysis version directory.

    Concurrent analyses (two overrides, or an analysis plus a re-analysis) can compute the same number, so
    claim it with a non-recursive mkdir and retry: `mkdir()` already fails atomically when another run won.
    """
    analysis_root.mkdir(parents=True, exist_ok=True)
    while True:
        nums = [int(p.name[1:]) for p in analysis_root.glob("v*") if p.name[1:].isdigit()]
        n = max(nums, default=0) + 1
        d = analysis_root / f"v{n}"
        try:
            d.mkdir()
        except FileExistsError:
            continue  # another run claimed v{n}; recompute from the directory that now exists
        return n, d


def version_number(value) -> int:
    """`3`, `"3"` and `"v3"` all compare as 3; anything else sorts before the first real version."""
    if isinstance(value, int):
        return value
    text = str(value or "").strip()
    if text[:1].lower() == "v":
        text = text[1:]
    try:
        return int(text)
    except ValueError:
        return 0


def latest_version_index(versions: list[dict] | None) -> int | None:
    """Index of the entry the API should serve as latest.

    Entries are appended when an analysis completes, so completion order is not evidence order. Pick the highest
    evidence version; a re-analysis keeps its evidence version, so the later entry wins that tie. Nothing is removed,
    which keeps earlier analyses and the override history addressable.
    """
    entries = list(versions or [])
    if not entries:
        return None
    return max(range(len(entries)), key=lambda i: (version_number(entries[i].get("version")), i))


def load_previous(path: str | Path | None) -> dict | None:
    if not path:
        return None
    p = Path(path)
    if p.is_dir():
        latest = p / "LATEST"
        if latest.exists():
            p = p / latest.read_text().strip() / "analysis.json"
        elif (p / "analysis.json").exists():
            p = p / "analysis.json"
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else None


def compare(prev: dict | None, results, evidence: dict) -> list[dict]:
    """What changed since the previous version, and why."""
    if not prev:
        return []
    changes = []
    prev_files = {f["sha256"]: f["path"] for f in prev.get("evidence", {}).get("files", [])}
    cur_files = {f["sha256"]: f["path"] for f in evidence.get("files", [])}
    added = [cur_files[h] for h in cur_files if h not in prev_files]
    removed = [prev_files[h] for h in prev_files if h not in cur_files]
    if added or removed:
        changes.append({"kind": "evidence", "change": "evidence updated", "title": "Evidence set changed",
                        "detail": f"{len(added)} file(s) added, {len(removed)} removed", "added": added, "removed": removed})
    prev_items = {i["key"]: i for kind in ("gap", "hypothesis", "contradiction", "insight") for i in prev.get(plural(kind), [])}
    cur_items = {it.key: it for kind in ("gap", "hypothesis", "contradiction", "insight") for it in results.get(kind)}
    for key, p in prev_items.items():
        c = cur_items.get(key)
        if p["kind"] == "gap":
            if c is None:
                changes.append({"kind": "gap", "key": key, "change": "resolved", "title": p["title"],
                                "detail": "the question no longer arises or is now answered by the evidence"})
            elif c.status != p.get("status"):
                change = {"partially_resolved": "partially resolved", "resolved": "resolved", "open": "reopened"}.get(c.status, c.status)
                changes.append({"kind": "gap", "key": key, "change": change, "title": c.title,
                                "detail": f"status {p.get('status')} → {c.status}" + (f"; {c.data.get('answer')}" if c.data.get("answer") else "")})
            elif c.data.get("gap_type") != p["data"].get("gap_type"):
                changes.append({"kind": "gap", "key": key, "change": "changed type", "title": c.title,
                                "detail": f"{p['data'].get('gap_type')} → {c.data.get('gap_type')}"})
            if c is not None:
                c.data["previous_status"] = p.get("status")
        elif p["kind"] == "hypothesis" and c is not None and c.data.get("label") != p["data"].get("label"):
            changes.append({"kind": "hypothesis", "key": key, "change": "re-ranked", "title": c.title,
                            "detail": f"{p['data'].get('label')} → {c.data.get('label')} (score {p['data'].get('points')} → "
                                      f"{c.data.get('points')}); new supporting or contradicting evidence"})
        elif p["kind"] in ("contradiction", "insight"):
            if c is None:
                changes.append({"kind": p["kind"], "key": key, "change": "no longer supported", "title": p["title"],
                                "detail": "re-evaluation with the current evidence did not reproduce it"})
            elif p["kind"] == "insight" and c.data.get("confidence") != p["data"].get("confidence"):
                changes.append({"kind": "insight", "key": key, "change": "confidence changed", "title": c.title,
                                "detail": f"{p['data'].get('confidence')} → {c.data.get('confidence')}"})
    for key, c in cur_items.items():
        if key not in prev_items:
            changes.append({"kind": c.kind, "key": key, "change": "new", "title": c.title, "detail": "appeared in this version"})
    for g in results.get("gap"):
        g.data.setdefault("previous_status", None)
    return changes

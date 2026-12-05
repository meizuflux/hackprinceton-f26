"""Manifest integrity regressions: unique citation prefixes across bundles and malformed rows.

These tests build tiny archives; they do not run the generator, the demo snapshot or any model.
"""

from __future__ import annotations

import hashlib
import json
import sqlite3
import sys
import zipfile
from collections.abc import Mapping
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from mapletrace_ingest.pipeline import ingest_zip  # noqa: E402


def _sha(data: bytes | str) -> str:
    return hashlib.sha256(data.encode() if isinstance(data, str) else data).hexdigest()


def _manifest(rows: list[str]) -> str:
    return "evidence_id,path,sha256\n" + "\n".join(rows) + "\n"


def _write_zip(path: Path, files: Mapping[str, bytes | str]) -> Path:
    with zipfile.ZipFile(path, "w") as zf:
        for name, data in files.items():
            zf.writestr(name, data)
    return path


def _ingest(tmp_path: Path, files: Mapping[str, bytes | str]) -> tuple[sqlite3.Connection, dict]:
    z = _write_zip(tmp_path / "case.zip", files)
    report = ingest_zip(z, tmp_path / "run")
    return sqlite3.connect(tmp_path / "run" / "case.db"), report


# ------------------------------------------------------------------ manifest IDs
def test_duplicate_ids_across_bundles_become_deterministic_and_unique(tmp_path):
    a, b, c, d, e = b"alpha", b"bravo", b"charlie", b"delta", b"echo"
    files = {
        "bundle_a/MANIFEST.csv": _manifest([f"EV-001,a.txt,{_sha(a)}",
                                            f"EV-002,b.txt,{_sha(b)}",
                                            f"EV-002,b.txt,{_sha(b)}"]),  # repeated row is idempotent
        "bundle_a/a.txt": a,
        "bundle_a/b.txt": b,
        "bundle_b/MANIFEST.csv": _manifest([f"EV-001,c.txt,{_sha(c)}",
                                            f"FILE-999,d.txt,{_sha(d)}"]),  # reserved fallback namespace
        "bundle_b/c.txt": c,
        "bundle_b/d.txt": d,
        "bundle_b/e.txt": e,  # no manifest ID: uses the FILE-<id> fallback
    }
    con, report = _ingest(tmp_path, files)
    ids = dict(con.execute("SELECT original_path, external_id FROM evidence_files"))
    assert ids["bundle_a/a.txt"] == "EV-001"
    assert ids["bundle_a/b.txt"] == "EV-002"
    assert ids["bundle_b/c.txt"] == "EV-001-2"
    assert ids["bundle_b/d.txt"] == "FILE-999-2", "a manifest may not take another file's fallback namespace"
    assert ids["bundle_b/e.txt"] is None

    # Every citation prefix a client can see identifies exactly one file.
    prefixes = [ev or f"FILE-{fid}" for fid, ev in con.execute("SELECT file_id, external_id FROM evidence_files")]
    assert len(prefixes) == len(set(prefixes))

    check = report["manifest_check"]
    assert check["matched"] == 4
    assert check["repeated_rows"] == 1
    assert check["evidence_id_renames"] == 2
    assert check["manifests"] == 2


def test_valid_manifest_keeps_the_original_audit_payload(tmp_path):
    a = b"alpha"
    con, _report = _ingest(tmp_path, {"MANIFEST.csv": _manifest([f"EV-001,a.txt,{_sha(a)}"]), "a.txt": a})
    detail = json.loads(con.execute(
        "SELECT detail_json FROM audit_log WHERE action='manifest_hashes_checked'").fetchone()[0])
    assert set(detail) == {"matched", "mismatched", "listed_but_missing"}


def test_manifest_id_with_citation_delimiter_falls_back_to_file_id(tmp_path):
    a, b = b"alpha", b"bravo"
    files = {
        "MANIFEST.csv": _manifest([f"EV:001,a.txt,{_sha(a)}", f"EV-002,b.txt,{_sha(b)}"]),
        "a.txt": a,
        "b.txt": b,
    }
    con, report = _ingest(tmp_path, files)
    ids = dict(con.execute("SELECT original_path, external_id FROM evidence_files"))
    assert ids["a.txt"] is None, "a colon would break the frontend's first-colon citation split"
    assert ids["b.txt"] == "EV-002"
    prefixes = [ev or f"FILE-{fid}" for fid, ev in con.execute("SELECT file_id, external_id FROM evidence_files")]
    assert len(prefixes) == len(set(prefixes))
    raw = json.loads(con.execute("SELECT manifest_json FROM evidence_files WHERE original_path='a.txt'").fetchone()[0])
    assert raw["evidence_id"] == "EV:001", "the rejected raw value is still preserved"
    actions = {r[0] for r in con.execute("SELECT action FROM audit_log")}
    assert "manifest_evidence_id_invalid" in actions
    assert report["manifest_check"]["invalid_evidence_ids"] == 1


def test_missing_hash_is_not_reported_as_matched(tmp_path):
    a, b = b"alpha", b"bravo"
    files = {
        "MANIFEST.csv": _manifest([f"EV-001,a.txt,{_sha(a)}",
                                   "EV-002,b.txt",       # short row: the hash cell is absent
                                   "EV-003,"]),          # short row: no path
        "a.txt": a,
        "b.txt": b,
    }
    con, report = _ingest(tmp_path, files)
    check = report["manifest_check"]
    assert check["matched"] == 1
    assert check["unhashed"] == ["b.txt"]
    assert check["invalid_rows"] == 1
    assert dict(con.execute("SELECT original_path, external_id FROM evidence_files"))["b.txt"] == "EV-002"
    manifest = json.loads(con.execute("SELECT manifest_json FROM evidence_files WHERE original_path='b.txt'").fetchone()[0])
    assert manifest["sha256"] is None, "the raw manifest row is preserved"
    actions = {r[0] for r in con.execute("SELECT action FROM audit_log")}
    assert {"manifest_hash_missing", "manifest_row_invalid"} <= actions


def test_malformed_json_manifest_is_audited_and_does_not_stop_ingest(tmp_path):
    files = {
        "case_manifest.json": '["not", "an", "object"]',
        "bundle/case_manifest.json": json.dumps({"timezone": 17, "case_name": ["bad"], "files": ["bad"]}),
        "notes/readme.txt": "A short note used only to exercise ingestion.",
    }
    _con, report = _ingest(tmp_path, files)
    assert all(f["status"] != "failed" for f in report["files"])
    assert report["case"]["assumed_timezone"] == "UTC", "invalid metadata is ignored, not applied"
    con = sqlite3.connect(tmp_path / "run" / "case.db")
    actions = {r[0] for r in con.execute("SELECT action FROM audit_log")}
    assert "manifest_invalid" in actions
    assert "manifest_metadata_invalid" in actions
    statuses = {f["path"]: f["status"] for f in report["files"]}
    assert statuses["case_manifest.json"] == "partial"
    assert statuses["bundle/case_manifest.json"] == "parsed"

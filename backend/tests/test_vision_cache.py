"""VisionCache storage: damaged replay lines, partial tails and concurrent recorders.

The committed Kestrel cache is never rewritten here: these are small generated JSONL fixtures and replay-only runs.
"""

import json
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from mapletrace_reason import vision  # noqa: E402

MODEL = "m"


def _row(key: str, text: str = "A neutral description.") -> dict:
    return {"key": key, "evidence_id": "EV-001", "evidence_sha256": "a" * 64, "frameS": None, "model": MODEL,
            "prompt_sha256": "b" * 64, "result": {"text": text, "observations": ["a visible object"]},
            "usage": {"input_tokens": 1, "output_tokens": 2}, "latency_ms": 3}


def _record_many(path: str, rows: list[dict]) -> int:
    cache = vision.VisionCache(Path(path), "record")
    for row in rows:
        cache.put(row)
    return cache.recorded


def test_replay_keeps_every_intact_row_and_skips_damaged_lines(tmp_path):
    path = tmp_path / "vision-damaged.jsonl"
    first, second = _row("first", "First kept."), _row("second", "Second kept.")
    path.write_bytes(
        (json.dumps(first) + "\n").encode()
        + b'{"key": "cut"\n'                       # truncated JSON
        + b'{"key": "missing-result"}\n'           # wrong shape
        + b'["not", "an", "object"]\n'             # not an object
        + b'\xff\xfe\n'                            # invalid UTF-8
        + (json.dumps(second) + "\n").encode()
        + b'{"key": "truncated tail"'              # a crash left the last line unfinished
    )

    cache = vision.VisionCache(path, "replay")

    assert set(cache.entries) == {"first", "second"}
    assert cache.corrupt == 5
    first_row, second_row = cache.get("first"), cache.get("second")
    assert first_row is not None and first_row["result"]["text"] == "First kept."
    assert second_row is not None and second_row["result"]["text"] == "Second kept."
    assert cache.get("truncated tail") is None
    assert cache.hits == 2


def test_put_starts_a_fresh_line_after_a_partial_tail(tmp_path):
    path = tmp_path / "vision-partial.jsonl"
    path.write_bytes((json.dumps(_row("existing")) + "\n").encode())

    cache = vision.VisionCache(path, "record")
    with path.open("ab") as another_writer:  # a crashed process, after this cache loaded
        another_writer.write(b'{"key": "partial"')
    cache.put(_row("new"))
    assert cache.recorded == 1

    lines = path.read_bytes().split(b"\n")
    assert json.loads(lines[0])["key"] == "existing"
    assert lines[1] == b'{"key": "partial"'
    assert json.loads(lines[2])["key"] == "new"
    reloaded = vision.VisionCache(path, "replay")
    assert set(reloaded.entries) == {"existing", "new"}
    assert reloaded.corrupt == 1


def test_concurrent_recorders_keep_every_row(tmp_path):
    path = tmp_path / "vision-concurrent.jsonl"
    rows = [_row(f"key-{i}", f"Text {i}.") for i in range(40)]
    groups = [rows[i::4] for i in range(4)]

    with ProcessPoolExecutor(max_workers=4) as pool:
        recorded = list(pool.map(_record_many, [str(path)] * 4, groups))

    assert sum(recorded) == len(rows)
    cache = vision.VisionCache(path, "replay")
    assert cache.corrupt == 0
    assert {key: row["result"] for key, row in cache.entries.items()} == {
        row["key"]: row["result"] for row in rows}


def test_replay_run_reads_intact_rows_around_damaged_lines(tmp_path, monkeypatch):
    archive, evidence_sha = "c" * 64, "d" * 64
    key = vision.request_key(evidence_sha, None, vision.prompt_for(None), MODEL)
    row = {**_row(key), "evidence_sha256": evidence_sha,
           "result": {"text": "A kept description.", "observations": ["a door"]}}
    path = vision.cache_path(archive, tmp_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(row) + "\n" + '{"key": "broken"\n' + '{"key": "tail"', encoding="utf-8")

    media = [{"evidence_id": "EV-001", "sha256": evidence_sha, "media_kind": "photo"}]
    monkeypatch.setattr(vision, "media_rows", lambda case: media)
    case = SimpleNamespace(info={"source_archive_sha256": archive})

    out, summary = vision.run(case, {"vision_model": MODEL, "cache_mode": "replay",
                                     "vision_cache_dir": str(tmp_path)})

    assert summary["mode"] == "replay" and summary["recorded"] == 0
    assert summary["misses"] == 0 and summary["skipped"] == 0
    assert out == {"EV-001": {"text": "A kept description.", "observations": [{"text": "a door", "frameS": None}],
                              "model": MODEL, "origin": "llm", "certainty": "inferred"}}

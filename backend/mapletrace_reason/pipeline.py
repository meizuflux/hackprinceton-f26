"""Logical reasoning pipeline (post-ingestion).

    case.db ──► ML signals (Stage 0: clustering + classification, see ml.py)
            ──► connections, findings (Stage A) ──► key events ──► source independence ──► timeline
            ──► claims ──► contradictions ──► competing explanations ──► gaps ──► next steps ──► insights
            ──► [optional LLM: more claims + deep-agent investigator] ──► verification ──► overrides
            ──► comparison with the previous version ──► board.json / analysis.json / graph.json

case.db is opened read-only. Every step is written to a hash-chained audit log in analysis.db that
starts from the ingestion audit head, so the chain runs unbroken from upload to board.
"""

from __future__ import annotations

import hashlib
import json
import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

from mapletrace_ingest.db import AuditLog, canonical_json

from . import analytics, board as board_mod, claims as claims_mod, contradictions as contra_mod, gaps as gaps_mod
from . import history, hypotheses as hyp_mod, insights as insights_mod, ml, recommend, sources, timeline as tl
from .model import Results, plural
from .store import Case
from .verify import Verifier

VERSION = "0.1.0"
_CLASS_OF_TYPE = {"video": "video", "photo": "video", "call_log": "carrier", "messages": "device", "location": "device",
                  "statement": "testimonial", "interview": "testimonial", "records": "system", "dna": "lab",
                  "email": "device", "calendar": "system", "contacts": "device"}


def _hash(obj) -> str:
    return hashlib.sha256(canonical_json(obj).encode()).hexdigest()


def analyze(run_dir: str | Path, out_root: str | Path | None = None, previous: str | Path | None = None,
            overrides_path: str | Path | None = None, llm: dict | None = None, progress=None, trace=None) -> dict:
    run_dir = Path(run_dir)
    out_root = Path(out_root) if out_root else run_dir / "analysis"
    version, out = history.next_version_dir(out_root)
    say = progress or (lambda stage, pct: None)
    with closing(sqlite3.connect(out / "analysis.db", check_same_thread=False)) as adb:
        case = Case(run_dir)
        with closing(case.conn):
            summary = _analyze(case, adb, run_dir, out, version, previous, overrides_path, llm, say, trace)
    (out_root / "LATEST").write_text(f"v{version}", encoding="utf-8")
    (out / "summary.json").write_text(json.dumps(summary, indent=1), encoding="utf-8")
    return summary


def _analyze(case: Case, adb: sqlite3.Connection, run_dir: Path, out: Path, version: int,
             previous: str | Path | None, overrides_path: str | Path | None, llm: dict | None, say, trace) -> dict:
    adb.executescript("""
        CREATE TABLE audit_log (seq INTEGER PRIMARY KEY, ts_utc TEXT NOT NULL, stage TEXT NOT NULL, action TEXT NOT NULL,
            file_id INTEGER, detail_json TEXT, prev_hash TEXT NOT NULL, entry_hash TEXT NOT NULL);
        CREATE TABLE items (item_id TEXT, kind TEXT, stable_key TEXT, status TEXT, certainty TEXT, score REAL,
            payload_json TEXT, PRIMARY KEY (kind, stable_key));
    """)
    audit = AuditLog(adb)
    ingest_manifest = json.loads((run_dir / "run_manifest.json").read_text(encoding="utf-8")) \
        if (run_dir / "run_manifest.json").exists() else {}
    if ingest_manifest.get("audit_head_hash"):
        audit.head = ingest_manifest["audit_head_hash"]  # continue the ingestion chain
    audit.write("analysis", "started", {"version": version, "pipeline_version": VERSION, "case_db_sha256":
                                        ingest_manifest.get("database_sha256"), "previous": str(previous) if previous else None,
                                        "llm": bool(llm)})
    R = Results()
    ctx = analytics.Context(case, R)

    last = [trace.now_ms() if trace else 0]

    def stage(name, items, pct):
        for it in items:
            R.add(it)
        if trace:
            _trace_stage(trace, name, items, last[0])
            last[0] = trace.now_ms()
        audit.write("analysis", name, {"items": len(items), "output_sha256": _hash([i.to_dict() for i in items])})
        say(name, pct)
        return items

    # Stage 0: ML signals are leads for the board and the investigator agent. They are their own kind and are not
    # passed to the later stages, so findings, explanations, gaps and next steps stay exactly as rules compute them.
    if trace:
        trace.phase("ml", "Traditional ML signals")
    stage("ml_signals", ml.run(ctx), 5)
    if trace:
        trace.phase("rules", "Connections, findings and key events")
    stage("connections", analytics.credential_and_alias_links(ctx), 10)
    findings = stage("findings", analytics.colocation(ctx) + analytics.access_anomalies(ctx) + analytics.concurrent_presence(ctx)
                     + analytics.communication_patterns(ctx), 25)
    episodes = stage("key_events", analytics.key_episodes(ctx, findings), 30)
    ind = sources.Independence(case)
    stage("source_independence", ind.items, 35)
    stage("uncertain_times", tl.uncertain_times(ctx, episodes), 40)
    missing = sorted(tl.missing_periods(ctx, episodes), key=lambda m: (m.data["kind"] != "unaccounted_person", -m.score))[:15]
    stage("missing_periods", missing, 45)
    claims = claims_mod.extract_claims(ctx, episodes)
    llm_run = None
    if llm and trace:
        llm = {**llm, "trace": trace}
        trace.phase("llm", "Extracting claims with the language model")
    if llm:
        from . import llm as llm_mod
        llm_run = llm_mod.LLMRun(case, ctx, llm, audit)
        claims += llm_run.extract_claims(episodes, existing=claims)
    stage("claims", claims, 55)
    if trace:
        trace.phase("rules", "Contradictions, explanations, gaps and next steps")
    contradictions = stage("contradictions", contra_mod.claim_conflicts(ctx, claims)
                           + contra_mod.record_conflicts(ctx, findings, ind.items), 62)
    hyps, verdicts = hyp_mod.explanations(ctx, episodes, findings, contradictions, ind)
    stage("explanations", hyps, 70)
    gap_items = stage("gaps", gaps_mod.find_gaps(ctx, episodes, findings, contradictions, hyps, verdicts, missing), 78)
    present = {_CLASS_OF_TYPE.get(f["evidence_type"], "other") for f in case.files.values()}
    stage("next_steps", recommend.rank(case, gap_items, verdicts, present), 84)
    stage("insights", insights_mod.build(ctx, ind, findings, contradictions, hyps, verdicts, episodes), 88)
    if llm_run:
        if trace:
            trace.phase("agent", "Investigator agent")
        stage("agent_insights", llm_run.investigate(R, verdicts), 92)
    # Image descriptions: attached to media cards only; never read by any stage above or below.
    vision, vision_summary = {}, None
    if llm:
        from . import vision as vision_mod
        try:
            vision, vision_summary = vision_mod.run(case, llm, trace, audit)
        except Exception as exc:  # noqa: BLE001 - optional stage; the analysis carries on without descriptions
            vision_summary = {"enabled": True, "error": str(exc)[:300]}
            audit.write("llm", "media_vision_failed", {"error": str(exc)[:300]})

    if trace:
        trace.phase("output", "Verifying and writing the board")
    for kind in list(R.items):
        R.renumber(kind, lambda i: -i.score)
    verification = Verifier(case).check(R)
    audit.write("analysis", "verified", verification)
    applied = history.apply_overrides(R, history.load_overrides(Path(overrides_path) if overrides_path else None))
    if applied:
        audit.write("analysis", "overrides_applied", {"overrides": applied})
    evidence = {"files": [{"path": f["original_path"], "sha256": f["sha256"], "evidence_id": f["external_id"]}
                          for f in case.files.values()],
                "source_archive_sha256": case.info.get("source_archive_sha256")}
    changes = history.compare(history.load_previous(previous), R, evidence)
    if changes:
        audit.write("analysis", "compared_with_previous", {"changes": len(changes)})

    conflicts: dict[int, list[str]] = {}
    for x in R.get("contradiction"):
        for rid in x.data.get("conflicting_records", []) + ([x.data["statement_record"]] if x.data.get("statement_record") else []):
            conflicts.setdefault(rid, []).append(x.id)
    rids = set(conflicts)
    for it in R.get("episode") + R.get("finding") + R.get("claim"):
        rids |= set(it.data.get("record_ids", [])[:40]) | ({it.data["record_id"]} if it.data.get("record_id") else set())
    timeline = tl.timeline_entries(ctx, rids, conflicts)

    analysed_at = datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    adb.executemany("INSERT OR REPLACE INTO items VALUES (?,?,?,?,?,?,?)",
                    [(it.id, it.kind, it.key, it.status, it.certainty, it.score, canonical_json(it.to_dict()))
                     for b in R.items.values() for it in b])
    llm_summary: dict[str, object] = {**llm_run.summary(), **({"vision": vision_summary} if vision_summary else {})} \
        if llm_run else {"enabled": False}
    analysis: dict = {"version": version, "pipeline_version": VERSION, "analysed_at": analysed_at, "case": case.info,
                "evidence": evidence, "verdicts": verdicts, "timeline": timeline, "changes": changes, "overrides": applied,
                "verification": verification, "coverage": tl.source_coverage(ctx),
                "llm": llm_summary}
    for kind, b in R.items.items():
        analysis[plural(kind)] = [it.to_dict() for it in b]
    audit_rows = [{"id": f"A-{r[0]}", "time": r[1], "title": f"{r[2]}: {r[3].replace('_', ' ')}",
                   "description": r[4][:300], "citations": []}
                  for r in adb.execute("SELECT seq, ts_utc, stage, action, detail_json FROM audit_log ORDER BY seq")]
    media_started = trace.now_ms() if trace else 0
    extras = {"analysed_at": analysed_at, "audit": audit_rows, "vision": vision}
    brd = board_mod.build_board(case, ctx, R, verdicts, timeline, changes, applied, extras)
    if trace:
        trace.stage_finished("media_links", "Media cards and links", extras["media_stats"], media_started)
    # Optional LLM display labels: card titles only (labelOrigin "llm"); never read by any stage. Skipped silently
    # without a recorded cache (label_llm.py).
    if llm:
        from . import label_llm
        try:
            label_summary = label_llm.run(case, brd, llm, trace, audit)
        except Exception as exc:  # noqa: BLE001 - optional presentation stage
            label_summary = {"enabled": True, "error": str(exc)[:300]}
            audit.write("llm", "display_labels_failed", {"error": str(exc)[:300]})
        if label_summary and llm_run:
            llm_summary["labels"] = label_summary
    graph = {"nodes": brd["nodes"], "edges": brd["edges"]}
    if trace:
        trace.totals.update({"records": len(case.records), "nodes": len(brd["nodes"]), "edges": len(brd["edges"]),
                             "gaps": len(brd["gaps"]), "insights": len(brd["insights"]),
                             "signals": len(brd["signals"])})
    outputs = {"analysis.json": analysis, "board.json": brd, "graph.json": graph}
    for name, obj in outputs.items():
        (out / name).write_text(json.dumps(obj, indent=1, default=str, ensure_ascii=False), encoding="utf-8")
    audit.write("analysis", "outputs_written", {name: hashlib.sha256((out / name).read_bytes()).hexdigest() for name in outputs})
    adb.commit()
    return {"version": version, "out_dir": str(out), "audit_head": audit.head,
               "counts": {k: len(v) for k, v in R.items.items()}, "changes": len(changes),
               "dropped_by_verifier": len(verification["items_dropped"]), "llm": analysis["llm"]}


_STAGE_LABELS = {"ml_signals": "ML signals", "connections": "Identity connections", "findings": "Findings",
                 "key_events": "Key events", "source_independence": "Source independence",
                 "uncertain_times": "Uncertain times", "missing_periods": "Missing periods", "claims": "Claims",
                 "contradictions": "Contradictions", "explanations": "Competing explanations", "gaps": "Gaps",
                 "next_steps": "Suggested evidence", "insights": "Insights", "agent_insights": "Agent insights",
                 "media_vision": "Image descriptions", "media_links": "Media cards and links",
                 "display_labels": "Display labels"}


def _trace_stage(trace, name: str, items, started_ms: int) -> None:
    """Telemetry for one finished stage. ML signals get their final `ML-xx` ids (the same -score order the
    renumbering at the end of the run uses), so the trace matches the board."""
    if name == "ml_signals":
        for n, it in enumerate(sorted(items, key=lambda i: -i.score), 1):
            trace.emit("ml", "ml_signal", id=f"ML-{n:02d}", signalType=it.data.get("signal_type"), title=it.title,
                       method=(it.data.get("method") or {}).get("name"))
    counts: dict[str, int] = {}
    for it in items:
        counts[it.kind] = counts.get(it.kind, 0) + 1
    trace.stage_finished(name, _STAGE_LABELS.get(name, name), counts or {"items": 0}, started_ms)

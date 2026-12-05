"""API control-plane regressions: error envelope, billed-work policy, case listing, write races, status paths.

Every model is absent or a scripted fake; these tests never call a provider. They reload the API module with a
temporary data root, as the other API tests do, so they cannot touch backend/data.
"""

import importlib
import json
import sqlite3
import sys
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


@pytest.fixture()
def api(tmp_path, monkeypatch):
    """A fresh API module with an isolated data root and no policy overrides from the developer shell."""
    from fastapi.testclient import TestClient

    monkeypatch.setenv("MAPLETRACE_DATA", str(tmp_path / "data"))
    for name in ("MAPLETRACE_ALLOW_UPLOADS", "MAPLETRACE_ALLOW_LIVE", "MAPLETRACE_API_TOKEN",
                 "MAPLETRACE_TRUST_PROXY", "MAPLETRACE_CHAT_RATE_LIMIT_PER_MIN",
                 "MAPLETRACE_UPLOAD_RATE_LIMIT_PER_MIN", "MAPLETRACE_DEMO_RATE_LIMIT_PER_MIN",
                 "MAPLETRACE_AUDIT_RATE_LIMIT_PER_MIN"):
        monkeypatch.delenv(name, raising=False)
    import mapletrace_api.app as appmod
    importlib.reload(appmod)
    return appmod, TestClient(appmod.app)


@pytest.fixture()
def read_only_api(tmp_path, monkeypatch):
    """The public Vultr posture: MAPLETRACE_READ_ONLY on, every other policy flag at its default."""
    from fastapi.testclient import TestClient

    monkeypatch.setenv("MAPLETRACE_DATA", str(tmp_path / "data"))
    monkeypatch.setenv("MAPLETRACE_READ_ONLY", "1")
    for name in ("MAPLETRACE_ALLOW_UPLOADS", "MAPLETRACE_ALLOW_LIVE", "MAPLETRACE_API_TOKEN",
                 "MAPLETRACE_TRUST_PROXY", "MAPLETRACE_CHAT_RATE_LIMIT_PER_MIN",
                 "MAPLETRACE_UPLOAD_RATE_LIMIT_PER_MIN", "MAPLETRACE_DEMO_RATE_LIMIT_PER_MIN",
                 "MAPLETRACE_AUDIT_RATE_LIMIT_PER_MIN"):
        monkeypatch.delenv(name, raising=False)
    import mapletrace_api.app as appmod
    importlib.reload(appmod)
    return appmod, TestClient(appmod.app)


@pytest.fixture(scope="module")
def sample_zip(tmp_path_factory):
    from examples.make_sample_case import build
    return build(tmp_path_factory.mktemp("api-controls") / "case.zip")


@pytest.fixture()
def uploaded(api, sample_zip):
    appmod, client = api
    with open(sample_zip, "rb") as fh:
        r = client.post("/upload", files={"file": ("harbor.zip", fh, "application/zip")})
    assert r.status_code == 200, r.text
    case_id = r.json()["caseId"]
    assert client.get(f"/status/{r.json()['jobId']}").json()["status"] == "ready"
    return appmod, client, case_id


# --------------------------------------------------------------------- finding 6: one error envelope
def _assert_envelope(response, status, code):
    assert response.status_code == status, response.text
    body = response.json()
    assert set(body) == {"error"}
    assert set(body["error"]) == {"code", "message"}
    assert body["error"]["code"] == code
    assert isinstance(body["error"]["message"], str) and body["error"]["message"]


def test_unknown_route_uses_the_error_envelope(api):
    _, client = api
    _assert_envelope(client.get("/nope"), 404, "not_found")


def test_invalid_chat_body_uses_the_error_envelope(api):
    _, client = api
    r = client.post("/cases/x/chat", json={})
    _assert_envelope(r, 422, "validation_error")
    assert "message" in r.json()["error"]["message"], "the field name stays actionable"
    assert "detail" not in r.json(), "FastAPI's default shape is replaced, not duplicated"


def test_unexpected_exception_uses_a_generic_envelope(api, monkeypatch):
    from fastapi.testclient import TestClient

    appmod, _ = api

    def boom(case_id):
        raise RuntimeError("private path /var/lib/mapletrace/cases/x")

    monkeypatch.setattr(appmod, "_board", boom)
    # TestClient re-raises server errors by default; the handler runs in the real server path.
    client = TestClient(appmod.app, raise_server_exceptions=False)
    r = client.get("/cases/any-case")
    _assert_envelope(r, 500, "internal")
    assert "private path" not in r.json()["error"]["message"]
    assert "Traceback" not in r.text


# --------------------------------------------------------------------- finding 2: billed work is gated
def test_live_upload_is_refused_when_the_server_disables_it(api):
    appmod, client = api
    # No key: the key check would fire first, so this also shows the policy check is independent.
    r = client.post("/upload", data={"analysis_mode": "live"}, files={"file": ("a.zip", b"PK", "application/zip")})
    assert r.status_code == 400 and r.json()["error"]["code"] == "needs_api_key"

    appmod.ALLOW_LIVE = False
    r = client.post("/upload", data={"analysis_mode": "live"}, files={"file": ("a.zip", b"PK", "application/zip")})
    _assert_envelope(r, 403, "live_disabled")
    assert "MAPLETRACE_ALLOW_LIVE" in r.json()["error"]["message"]
    _assert_envelope(client.post("/upload", data={"analysis_mode": "turbo"},
                                 files={"file": ("a.zip", b"PK", "application/zip")}), 400, "bad_analysis_mode")


def test_public_replay_only_gate_rejects_every_new_upload(api):
    appmod, client = api
    appmod.ALLOW_UPLOADS = False
    for mode in ("replay", "live"):
        r = client.post("/upload", data={"analysis_mode": mode},
                        files={"file": ("a.zip", b"PK", "application/zip")})
        _assert_envelope(r, 403, "uploads_disabled")
    assert "MAPLETRACE_ALLOW_UPLOADS" in r.json()["error"]["message"]
    _assert_envelope(client.post("/upload", data={"analysis_mode": "turbo"},
                                 files={"file": ("a.zip", b"PK", "application/zip")}), 403, "uploads_disabled")
    assert not list(appmod._cases().iterdir()), "a refused upload leaves no case directory"


def test_public_replay_only_gate_rejects_added_evidence(uploaded):
    appmod, client, case_id = uploaded
    before = appmod._read_json(appmod._cases() / case_id / "case.json")["uploads"]
    appmod.ALLOW_UPLOADS = False
    r = client.post(f"/cases/{case_id}/evidence", files={"file": ("more.zip", b"PK", "application/zip")})
    _assert_envelope(r, 403, "uploads_disabled")
    after = appmod._read_json(appmod._cases() / case_id / "case.json")["uploads"]
    assert [u["stored"] for u in after] == [u["stored"] for u in before]


def test_live_disabled_blocks_evidence_on_a_live_case(api):
    appmod, client = api
    appmod.ALLOW_LIVE = False  # uploads stay enabled; only recorded model work is refused
    case_dir = appmod._cases() / "live-case"
    case_dir.mkdir(parents=True)
    appmod._write_json(case_dir / "case.json", {"caseId": "live-case", "title": "Live", "created": "2026-01-01T00:00:00Z",
                                                "timezone": None, "llm": False, "analysis_mode": "live",
                                                "uploads": [], "versions": [], "latest": None})
    r = client.post("/cases/live-case/evidence", files={"file": ("more.zip", b"PK", "application/zip")})
    _assert_envelope(r, 403, "live_disabled")
    assert not (case_dir / "uploads").exists() and not (case_dir / "overrides.jsonl").exists()


def test_health_reports_the_effective_policy_without_keys(api, monkeypatch):
    appmod, client = api
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-test-not-used")
    appmod.ALLOW_LIVE = False
    appmod.ALLOW_UPLOADS = False
    h = client.get("/health").json()
    assert h["llmLive"] is False and h["policy"]["liveUploads"] is False
    assert h["policy"]["uploads"] is False and h["policy"]["liveChat"] is False
    assert h["policy"]["readOnly"] is False
    appmod.ALLOW_LIVE = True
    appmod.ALLOW_UPLOADS = True
    h = client.get("/health").json()
    assert h["llmLive"] is True and h["policy"]["liveUploads"] is True
    assert h["policy"]["uploads"] is True and h["policy"]["liveChat"] is True
    assert "sk-test" not in json.dumps(h)


def test_demo_stays_reachable_with_a_token_and_replay_only_policy(api):
    appmod, client = api
    appmod.ALLOW_UPLOADS = False
    appmod.ALLOW_LIVE = False
    appmod.API_TOKEN = "deployment-token"
    r = client.post("/demo")
    assert r.status_code == 200 and r.json()["caseId"] == "kestrel-demo"


def test_demo_http_guard_still_rate_limits_while_the_cli_helper_does_not(api):
    from fastapi import BackgroundTasks

    appmod, client = api
    appmod.DEMO_LIMITER = appmod._RateLimiter(1)
    assert client.post("/demo").json()["caseId"] == "kestrel-demo"
    _assert_envelope(client.post("/demo"), 429, "rate_limited")
    # The request-independent install helper has no Request to guard; the HTTP handler keeps the guard.
    assert appmod.install_demo(BackgroundTasks())["caseId"] == "kestrel-demo"


def test_bearer_token_protects_mutating_endpoints(api):
    appmod, client = api
    appmod.API_TOKEN = "deployment-token"
    _assert_envelope(client.post("/cases/x/chat", json={"message": "hi"}), 401, "unauthorized")
    r = client.post("/cases/x/chat", json={"message": "hi"}, headers={"Authorization": "Bearer deployment-token"})
    assert r.status_code == 404 and r.json()["error"]["code"] == "case_not_found"


def test_chat_rate_limit_returns_the_error_envelope(api):
    appmod, client = api
    appmod.CHAT_LIMITER = appmod._RateLimiter(2)
    for _ in range(2):
        assert client.post("/cases/x/chat", json={"message": "hi"}).status_code == 404
    _assert_envelope(client.post("/cases/x/chat", json={"message": "hi"}), 429, "rate_limited")


def test_replay_only_chat_refuses_uncached_questions_even_with_a_key(uploaded, monkeypatch):
    appmod, client, case_id = uploaded
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-test-not-used")
    monkeypatch.setenv("MAPLETRACE_ALLOW_LIVE", "0")

    st = client.get("/chat/status", params={"case_id": case_id}).json()
    assert st["available"] is True and st["live"] is False and st["mode"] == "replay"
    assert "replay-only" in st["reason"].lower()
    _assert_envelope(client.post(f"/cases/{case_id}/chat", json={"message": "Who opened the door?"}),
                     403, "replay_only")
    assert client.get("/health").json()["policy"]["liveChat"] is False


def test_demo_replays_recorded_answers_when_the_server_is_replay_only(api, monkeypatch):
    appmod, client = api
    appmod.ALLOW_UPLOADS = False
    appmod.ALLOW_LIVE = False
    # A key must not turn the public gate back on: the recorded answer still replays without a model call.
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-test-not-used")
    monkeypatch.setenv("MAPLETRACE_ALLOW_LIVE", "0")

    assert client.post("/demo").json()["caseId"] == "kestrel-demo"
    st = client.get("/chat/status", params={"case_id": "kestrel-demo"}).json()
    assert st["mode"] == "replay" and st["live"] is False
    recorded = [s for s in st["suggestions"] if s["recorded"]]
    assert recorded, "the committed Kestrel chat cache must serve at least one suggested question"
    r = client.post("/cases/kestrel-demo/chat", json={"message": recorded[0]["question"]})
    assert r.status_code == 200, r.text
    assert r.json()["replayed"] is True and r.json()["message"]["content"]


def test_read_only_rejects_analyst_mutations_and_hides_the_docs(read_only_api):
    appmod, client = read_only_api
    h = client.get("/health").json()
    assert h["policy"]["readOnly"] is True
    assert h["policy"]["uploads"] is False and h["policy"]["liveUploads"] is False
    assert h["policy"]["liveChat"] is False

    for mode in ("replay", "live"):
        _assert_envelope(client.post("/upload", data={"analysis_mode": mode},
                                     files={"file": ("a.zip", b"PK", "application/zip")}), 403, "read_only")
    _assert_envelope(client.post("/cases/no-such-case/evidence", files={"file": ("more.zip", b"PK", "application/zip")}),
                     403, "read_only")
    _assert_envelope(client.post("/cases/no-such-case/overrides",
                                 json={"target_key": "k", "action": "dismiss"}), 403, "read_only")
    assert not list(appmod._cases().iterdir())

    unknown = client.get("/nope")
    for path in ("/docs", "/docs/oauth2-redirect", "/redoc", "/openapi.json"):
        r = client.get(path)
        assert r.status_code == 404 and r.json() == unknown.json(), "the docs leave no trace of their own"
    assert client.get("/cases").status_code == 200 and client.get("/health").status_code == 200


def test_read_only_serves_the_demo_and_recorded_answers_with_a_key(read_only_api, monkeypatch):
    _, client = read_only_api
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-test-not-used")

    assert client.post("/demo").json()["caseId"] == "kestrel-demo"
    assert client.get("/cases/kestrel-demo").status_code == 200
    st = client.get("/chat/status", params={"case_id": "kestrel-demo"}).json()
    assert st["mode"] == "replay" and st["live"] is False
    recorded = [s for s in st["suggestions"] if s["recorded"]]
    assert recorded
    r = client.post("/cases/kestrel-demo/chat", json={"message": recorded[0]["question"]})
    assert r.status_code == 200 and r.json()["replayed"] is True
    _assert_envelope(client.post("/cases/kestrel-demo/chat", json={"message": "Who opened the door?"}),
                     403, "replay_only")
    assert client.get("/health").json()["policy"]["liveChat"] is False, "a key cannot re-open public billing"


def test_committed_kestrel_snapshot_chat_replay_smoke(read_only_api, monkeypatch):
    """Install the committed snapshot in an isolated read-only API and replay every suggested answer offline."""
    appmod, client = read_only_api
    for name in ("ANTHROPIC_API_KEY", "GOOGLE_API_KEY", "GEMINI_API_KEY"):
        monkeypatch.delenv(name, raising=False)

    assert client.post("/demo").json() == {"caseId": "kestrel-demo"}
    audit = client.get("/cases/kestrel-demo/audit-chain")
    assert audit.status_code == 200 and audit.json()["verified"] is True
    trace = client.get("/cases/kestrel-demo/trace")
    assert trace.status_code == 200
    assert any(event["type"] == "run_finished" for event in trace.json()["events"])

    status = client.get("/chat/status", params={"case_id": "kestrel-demo"})
    assert status.status_code == 200
    suggestions = status.json()["suggestions"]
    assert len(suggestions) == 4 and all(item["recorded"] for item in suggestions)
    archive_sha = appmod._read_json(appmod._latest_dirs("kestrel-demo")[1] / "analysis.json")["case"][
        "source_archive_sha256"]
    cache = appmod._case_chat_service("kestrel-demo").cache(archive_sha)
    assert cache.mode == "replay"

    for index, suggestion in enumerate(suggestions):
        response = client.post("/cases/kestrel-demo/chat", json={"message": suggestion["question"]})
        assert response.status_code == 200, response.text
        result = response.json()
        assert result["replayed"] is True
        unknowns = result["message"]["unknowns"]
        assert isinstance(unknowns, list)
        assert all(isinstance(value, str) and len(value.strip()) > 1 for value in unknowns)
        if index == 3:
            assert unknowns, "the fourth recorded answer should retain its unknowns"
    assert cache.stats()["misses"] == 0


def test_local_development_keeps_the_docs_and_mutations(api):
    _, client = api
    assert client.get("/docs").status_code == 200
    assert client.get("/openapi.json").status_code == 200
    bad = client.post("/upload", files={"file": ("a.zip", b"not a zip", "application/zip")})
    _assert_envelope(bad, 400, "not_a_zip")
    _assert_envelope(client.post("/cases/no-such-case/overrides",
                                 json={"target_key": "k", "action": "dismiss"}), 404, "case_not_found")
    _assert_envelope(client.post("/cases/no-such-case/evidence",
                                 files={"file": ("more.zip", b"PK", "application/zip")}), 404, "case_not_found")


def test_proxy_mode_uses_the_last_forwarded_hop(api, monkeypatch):
    from starlette.requests import Request

    appmod, _ = api
    scope = {"type": "http", "headers": [(b"x-forwarded-for", b"198.51.100.7, 203.0.113.9")],
             "client": ("10.0.0.2", 5000)}
    monkeypatch.setattr(appmod, "TRUST_PROXY", False)
    assert appmod._client_key(Request(scope)) == "10.0.0.2"
    monkeypatch.setattr(appmod, "TRUST_PROXY", True)
    assert appmod._client_key(Request(scope)) == "203.0.113.9", "Caddy appends the observed address last"


@pytest.mark.parametrize("value,expected", [("1", True), ("0", False), ("false", False), ("OFF", False),
                                            ("", True), (None, True)])
def test_allow_live_flag_parsing(api, monkeypatch, value, expected):
    appmod, _ = api
    if value is None:
        monkeypatch.delenv("MAPLETRACE_ALLOW_LIVE", raising=False)
    else:
        monkeypatch.setenv("MAPLETRACE_ALLOW_LIVE", value)
    assert appmod._env_flag("MAPLETRACE_ALLOW_LIVE", True) is expected


# --------------------------------------------------------------------- finding 8: hidden temp dirs
def test_list_cases_ignores_hidden_stale_and_malformed_directories(api):
    appmod, client = api
    cases = appmod._cases()
    for name, payload in ((".demo-old-abcd", {"caseId": "kestrel-demo", "title": "ghost", "created": "x",
                                             "versions": [], "latest": 0}),
                          (".demo-tmp1234", {"caseId": "ghost", "title": "ghost", "created": "x",
                                            "versions": [], "latest": 0}),
                          ("Bad_Name", {"caseId": "bad", "title": "bad", "created": "x", "versions": [], "latest": 0}),
                          ("mismatch", {"caseId": "different", "title": "mismatch", "created": "x",
                                        "versions": [], "latest": 0})):
        (cases / name).mkdir(parents=True)
        (cases / name / "case.json").write_text(json.dumps(payload), encoding="utf-8")
    (cases / "broken").mkdir()
    (cases / "broken" / "case.json").write_text("{not json", encoding="utf-8")
    (cases / "real-case").mkdir()
    (cases / "real-case" / "case.json").write_text(json.dumps(
        {"caseId": "real-case", "title": "Real", "created": "2026-01-01T00:00:00Z", "versions": [], "latest": None}),
        encoding="utf-8")

    assert client.get("/cases").json() == [
        {"caseId": "real-case", "title": "Real", "created": "2026-01-01T00:00:00Z", "versions": 0, "ready": False}]


# --------------------------------------------------------------------- finding 9: concurrent writes
def test_concurrent_evidence_uploads_get_distinct_files_and_versions(api, sample_zip, monkeypatch):
    appmod, client = api
    with open(sample_zip, "rb") as fh:
        first = client.post("/upload", files={"file": ("harbor.zip", fh, "application/zip")})
    case_id = first.json()["caseId"]
    assert client.get(f"/status/{first.json()['jobId']}").json()["status"] == "ready"

    # Force the normal concurrent API jobs to finish out of order: v3 completes before v2 even starts analysis.
    real_analyze, real_write_json = appmod.analyze, appmod._write_json
    v3_analysis_done = threading.Event()
    v3_metadata_saved = threading.Event()

    def ordered_analyze(*args, **kwargs):
        version = int(Path(args[0]).name[1:])
        if version == 2:
            assert v3_analysis_done.wait(timeout=60), "v3 analysis did not complete"
            assert v3_metadata_saved.wait(timeout=60), "v3 metadata was not saved"
        result = real_analyze(*args, **kwargs)
        if version == 3:
            v3_analysis_done.set()
        return result

    def ordered_write_json(path, obj):
        real_write_json(path, obj)
        if Path(path).name == "case.json" and any(v.get("version") == 3 for v in obj.get("versions", [])):
            v3_metadata_saved.set()

    monkeypatch.setattr(appmod, "analyze", ordered_analyze)
    monkeypatch.setattr(appmod, "_write_json", ordered_write_json)

    def add(_):
        # A separate client per thread (each owns its event loop) and a fresh read of the same archive.
        from fastapi.testclient import TestClient
        own = TestClient(appmod.app)
        with open(sample_zip, "rb") as fh:
            return own.post(f"/cases/{case_id}/evidence", files={"file": ("more.zip", fh, "application/zip")})

    with ThreadPoolExecutor(max_workers=2) as pool:
        replies = list(pool.map(add, range(2)))
    assert [r.status_code for r in replies] == [200, 200], [r.text for r in replies]
    versions = sorted(r.json()["version"] for r in replies)
    assert versions == [2, 3], "the first upload is v1; both additions must reserve distinct versions"

    case = appmod._cases() / case_id
    meta = appmod._read_json(case / "case.json")
    stored = [u["stored"] for u in meta["uploads"]]
    assert len(stored) == 3 and len(set(stored)) == 3, "no evidence file was overwritten"
    for version in versions:
        assert (case / "ingest" / f"v{version}" / "case.db").exists()
        assert (case / "ingest" / f"v{version}" / "analysis" / "v1" / "board.json").exists()
    for r in replies:
        assert client.get(f"/status/{r.json()['jobId']}").json()["status"] == "ready"
    assert [v["version"] for v in meta["versions"]] == [1, 3, 2], "v3 finished before v2"
    assert meta["versions"][meta["latest"]]["version"] == 3, "latest stays on the highest completed evidence version"


def test_concurrent_override_reanalyses_claim_distinct_analysis_dirs(uploaded):
    appmod, client, case_id = uploaded

    def add(i):
        from fastapi.testclient import TestClient
        own = TestClient(appmod.app)
        return own.post(f"/cases/{case_id}/overrides",
                        json={"target_key": f"gap-{i}", "action": "note", "note": "regression"})

    with ThreadPoolExecutor(max_workers=2) as pool:
        replies = list(pool.map(add, range(2)))
    assert [r.status_code for r in replies] == [200, 200], [r.text for r in replies]
    job_ids = [r.json()["jobId"] for r in replies]
    assert all(job_ids)
    for job_id in job_ids:
        job = client.get(f"/status/{job_id}").json()
        assert job["status"] == "ready", job.get("message")

    meta = appmod._read_json(appmod._cases() / case_id / "case.json")
    dirs = [v["analysis_dir"] for v in meta["versions"]]
    assert len(dirs) == len(set(dirs)), "each re-analysis wrote to its own version directory"


def test_next_analysis_version_directories_are_unique_under_threads(tmp_path):
    from mapletrace_reason import history

    with ThreadPoolExecutor(max_workers=8) as pool:
        got = list(pool.map(lambda _: history.next_version_dir(tmp_path / "analysis"), range(8)))
    assert sorted(n for n, _ in got) == list(range(1, 9))
    assert len({d.name for _, d in got}) == 8
    assert all((tmp_path / "analysis" / d.name).is_dir() for _, d in got)


# --------------------------------------------------------------------- audit verification of damaged databases
def _chain(client, case_id):
    r = client.get(f"/cases/{case_id}/audit-chain")
    assert r.status_code == 200, r.text
    return r.json()


def test_audit_chain_reports_a_corrupt_ingest_database_as_failed(uploaded):
    appmod, client, case_id = uploaded
    ingest_dir, _ = appmod._latest_dirs(case_id)
    (ingest_dir / "case.db").write_bytes(b"this is not a sqlite database")

    body = _chain(client, case_id)
    assert body["verified"] is False
    assert any(c["source"] == "ingest" and not c["ok"] for c in body["checks"])
    assert all(e["source"] == "analysis" for e in body["entries"]), "readable analysis entries are still returned"


def test_audit_chain_reports_schema_less_databases_as_failed(uploaded):
    appmod, client, case_id = uploaded
    ingest_dir, analysis_dir = appmod._latest_dirs(case_id)
    for db in (ingest_dir / "case.db", analysis_dir / "analysis.db"):
        db.write_bytes(b"")  # a valid empty SQLite file with no audit_log table

    body = _chain(client, case_id)
    assert body["verified"] is False and body["entries"] == []
    failed = {c["source"] for c in body["checks"] if not c["ok"]}
    assert {"ingest", "analysis"} <= failed


def test_audit_chain_reports_a_corrupt_analysis_database_as_failed(uploaded):
    appmod, client, case_id = uploaded
    _, analysis_dir = appmod._latest_dirs(case_id)
    (analysis_dir / "analysis.db").write_bytes(b"this is not a sqlite database")

    body = _chain(client, case_id)
    assert body["verified"] is False
    assert any(c["source"] == "analysis" and not c["ok"] for c in body["checks"])
    assert all(e["source"] == "ingest" for e in body["entries"])


def test_audit_chain_reports_a_partial_empty_audit_schema_as_failed(uploaded):
    """A table with missing columns must fail even when it has no rows to index into."""
    appmod, client, case_id = uploaded
    ingest_dir, analysis_dir = appmod._latest_dirs(case_id)
    for db in (ingest_dir / "case.db", analysis_dir / "analysis.db"):
        con = sqlite3.connect(db)
        con.execute("DROP TABLE audit_log")
        con.execute("CREATE TABLE audit_log (seq INTEGER PRIMARY KEY, ts_utc TEXT)")
        con.commit()
        con.close()

    body = _chain(client, case_id)
    assert body["verified"] is False and body["entries"] == []
    failed = {c["source"] for c in body["checks"] if not c["ok"]}
    assert {"ingest", "analysis"} <= failed


def test_audit_chain_treats_an_analysis_db_open_error_as_a_failed_check(uploaded, monkeypatch):
    appmod, client, case_id = uploaded
    _, analysis_dir = appmod._latest_dirs(case_id)
    target = (analysis_dir / "analysis.db").resolve()
    real_ro = appmod._ro

    def ro(db):
        if Path(db).resolve() == target:
            raise appmod.ApiError(404, "db_not_found", "analysis db vanished")
        return real_ro(db)

    monkeypatch.setattr(appmod, "_ro", ro)
    body = _chain(client, case_id)
    assert body["verified"] is False
    assert any(c["source"] == "analysis" and not c["ok"] and "could not be" in c["message"] for c in body["checks"])


# --------------------------------------------------------------------- finding 17: status paths
def test_status_never_exposes_the_server_output_directory(uploaded):
    appmod, client, case_id = uploaded
    case = appmod._cases() / case_id
    job_id = appmod._read_json(case / "case.json")["jobId"]

    job = client.get(f"/status/{job_id}").json()
    assert job["status"] == "ready" and job["summary"]
    assert "out_dir" not in job["summary"]
    assert str(appmod.DATA) not in json.dumps(job), "no absolute server path in the job body"

    # A job file written before this fix is sanitised when it is served.
    p = appmod._jobs() / f"{job_id}.json"
    old = appmod._read_json(p)
    old["summary"]["out_dir"] = "/var/lib/mapletrace/cases/secret"
    appmod._write_json(p, old)
    again = client.get(f"/status/{job_id}").json()
    assert "out_dir" not in again["summary"] and not any(str(appmod.DATA) in json.dumps(v)
                                                         for v in again["summary"].values())

"""The public-deployment gates: MAPLETRACE_READ_ONLY and MAPLETRACE_RATE_LIMIT.

Both flags are read from the environment per request, so each test toggles them around one shared
app. The defaults (flag off, limit 0) leave the API exactly as it was: docs stay up, every POST
reaches its handler, and nothing is counted."""

import importlib
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


@pytest.fixture(scope="module")
def api(tmp_path_factory):
    from fastapi.testclient import TestClient
    tmp = tmp_path_factory.mktemp("readonly")
    mp = pytest.MonkeyPatch()
    mp.setenv("MAPLETRACE_DATA", str(tmp / "data"))
    mp.delenv("MAPLETRACE_READ_ONLY", raising=False)
    mp.delenv("MAPLETRACE_RATE_LIMIT", raising=False)
    import mapletrace_api.app as appmod
    importlib.reload(appmod)
    yield appmod, TestClient(appmod.app)
    mp.undo()


def _err(response):
    """The repo's error envelope, checked in full; returns the code."""
    assert response.headers["content-type"].startswith("application/json")
    body = response.json()
    assert set(body) == {"error"} and set(body["error"]) == {"code", "message"}
    return body["error"]["code"]


def test_read_only_blocks_the_mutating_posts(api, monkeypatch):
    appmod, client = api
    monkeypatch.setenv("MAPLETRACE_READ_ONLY", "true")
    upload = client.post("/upload", files={"file": ("case.zip", b"PK\x03\x04blocked", "application/zip")})
    assert upload.status_code == 403 and _err(upload) == "read_only"
    evidence = client.post("/cases/kestrel-demo/evidence", files={"file": ("more.zip", b"x", "application/zip")})
    assert evidence.status_code == 403 and _err(evidence) == "read_only"
    overrides = client.post("/cases/kestrel-demo/overrides", json={"target_key": "k", "action": "dismiss"})
    assert overrides.status_code == 403 and _err(overrides) == "read_only"
    # the gate runs before routing: a case that does not exist is still read-only, not 404
    assert client.post("/cases/no-such-case/evidence", files={"file": ("more.zip", b"x")}).status_code == 403


@pytest.mark.parametrize("value", ["true", "TRUE", "1", "yes", "Yes", " true "])
def test_read_only_accepts_truthy_values(api, monkeypatch, value):
    _, client = api
    monkeypatch.setenv("MAPLETRACE_READ_ONLY", value)
    assert client.post("/upload", files={"file": ("case.zip", b"x", "application/zip")}).status_code == 403


@pytest.mark.parametrize("value", ["", "0", "false", "no", "off"])
def test_falsy_values_leave_the_api_open(api, monkeypatch, value):
    _, client = api
    monkeypatch.setenv("MAPLETRACE_READ_ONLY", value)
    # not 403 read_only: the request reaches the handler, which rejects the invalid zip
    assert client.post("/upload", files={"file": ("case.zip", b"not a zip", "application/zip")}).status_code == 400


def test_read_only_keeps_gets_demo_and_chat(api, monkeypatch):
    appmod, client = api
    monkeypatch.setenv("MAPLETRACE_READ_ONLY", "yes")
    # reads keep working, and a gated response still leaves through CORS with its Allow-Origin header
    cors = next(m for m in appmod.app.user_middleware if m.cls.__name__ == "CORSMiddleware")
    origin = cors.kwargs["allow_origins"][0]
    blocked = client.post("/upload", files={"file": ("case.zip", b"x", "application/zip")}, headers={"Origin": origin})
    assert blocked.status_code == 403 and blocked.headers.get("access-control-allow-origin") == origin
    assert client.get("/health").status_code == 200
    assert client.get("/cases").status_code == 200
    # the demo is the product's entry point: allowed, and it installs the committed snapshot
    demo = client.post("/demo")
    assert demo.status_code == 200 and demo.json()["caseId"] == "kestrel-demo"
    assert client.get("/cases/kestrel-demo").status_code == 200
    # chat replays recorded answers without a key: allowed, so a missing case is a 404, not a 403
    chat = client.post("/cases/no-such-case/chat", json={"message": "hello"})
    assert chat.status_code == 404 and _err(chat) == "case_not_found"


def test_read_only_hides_the_docs(api, monkeypatch):
    _, client = api
    monkeypatch.setenv("MAPLETRACE_READ_ONLY", "true")
    for path in ("/docs", "/docs/oauth2-redirect", "/redoc", "/openapi.json"):
        r = client.get(path)
        # byte-for-byte what an unknown path returns, so the docs leave no trace
        assert r.status_code == 404 and _err(r) == "http_error"


def test_flag_off_keeps_docs_and_posting(api, monkeypatch):
    _, client = api  # the fixture unset both flags: this is the default
    for path in ("/docs", "/redoc", "/openapi.json"):
        assert client.get(path).status_code == 200
    # the three docs-gated POSTs reach their handlers instead of the gate:
    bad_zip = client.post("/upload", files={"file": ("case.zip", b"not a zip", "application/zip")})
    assert bad_zip.status_code == 400 and _err(bad_zip) == "not_a_zip"
    overrides = client.post("/cases/no-such-case/overrides", json={"target_key": "k", "action": "dismiss"})
    assert overrides.status_code == 404 and _err(overrides) == "case_not_found"
    evidence = client.post("/cases/no-such-case/evidence", files={"file": ("more.zip", b"x", "application/zip")})
    assert evidence.status_code == 404 and _err(evidence) == "case_not_found"
    # the flag is read per request: toggling the environment changes the answer, no rebuild
    monkeypatch.setenv("MAPLETRACE_READ_ONLY", "true")
    assert client.post("/upload", files={"file": ("case.zip", b"x", "application/zip")}).status_code == 403
    assert client.get("/docs").status_code == 404
    monkeypatch.delenv("MAPLETRACE_READ_ONLY")
    assert client.post("/upload", files={"file": ("case.zip", b"not a zip", "application/zip")}).status_code == 400
    assert client.get("/docs").status_code == 200


def test_rate_limit_counts_posts_per_client_ip(api, monkeypatch):
    appmod, client = api
    appmod._rate_hits.clear()
    monkeypatch.setenv("MAPLETRACE_RATE_LIMIT", "3")

    def post(headers=None):
        # a case that does not exist: a POST inside the budget falls through to the handler (404)
        return client.post("/cases/no-such-case/chat", json={"message": "hello"}, headers=headers or {})

    assert [post().status_code for _ in range(3)] == [404, 404, 404]
    over = post()
    assert over.status_code == 429 and _err(over) == "rate_limited"
    # behind Caddy the client is the rightmost X-Forwarded-For entry (the proxy appends the peer):
    # another address gets its own budget, and once that budget is gone a caller-supplied entry to
    # its left cannot reopen it
    fwd = {"X-Forwarded-For": "203.0.113.7"}
    assert [post(fwd).status_code for _ in range(3)] == [404, 404, 404]
    assert post(fwd).status_code == 429
    spoofed = {"X-Forwarded-For": "198.51.100.9, 203.0.113.7"}
    assert post(spoofed).status_code == 429, "the rightmost entry wins"
    assert client.get("/health").status_code == 200, "GETs are never limited"
    # the default (0) never limits, whatever came before
    monkeypatch.delenv("MAPLETRACE_RATE_LIMIT")
    assert [post().status_code for _ in range(5)] == [404] * 5
    # an unusable value is treated as off rather than as an outage
    monkeypatch.setenv("MAPLETRACE_RATE_LIMIT", "many")
    assert post().status_code == 404


def test_rate_limiter_slides_and_stays_bounded(api):
    appmod, _ = api
    appmod._rate_hits.clear()
    try:
        assert appmod._post_within_limit("10.0.0.1", 2, 0.0) is True
        assert appmod._post_within_limit("10.0.0.1", 2, 1.5) is True
        assert appmod._post_within_limit("10.0.0.1", 2, 30.0) is False, "still inside the minute"
        assert appmod._post_within_limit("10.0.0.1", 2, 60.0) is True, "the window slides"
        assert appmod._post_within_limit("never-seen", 0, 61.0) is True, "limit 0 records nothing"
        assert "never-seen" not in appmod._rate_hits
        for i in range(appmod._RATE_MAX_CLIENTS + 50):
            appmod._post_within_limit(f"10.1.{i // 250}.{i % 250}", 5, 1000.0)
        assert len(appmod._rate_hits) <= appmod._RATE_MAX_CLIENTS, "the table stays bounded"
        assert "10.0.0.1" not in appmod._rate_hits, "idle clients are evicted as new ones arrive"
    finally:
        appmod._rate_hits.clear()
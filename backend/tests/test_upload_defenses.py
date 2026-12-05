"""Harmless fixtures and mocked ZIP metadata exercise intake and pre-parser gates."""

import io
import zipfile
from unittest.mock import Mock

import pytest

from test_api_controls import api, _assert_envelope
from mapletrace_ingest.intake import ExtractionBudget, IntakeError, Limits, archive_member_path, copy_zip_member, extract_zip


@pytest.mark.parametrize("policy,route,status,code", [
    ("READ_ONLY", "/upload", 403, "read_only"),
    ("READ_ONLY", "/cases/x/evidence", 403, "read_only"),
    ("ALLOW_UPLOADS", "/upload", 403, "uploads_disabled"),
    ("ALLOW_UPLOADS", "/cases/x/evidence", 403, "uploads_disabled"),
    ("API_TOKEN", "/upload", 401, "unauthorized"),
    ("RATE", "/upload", 429, "rate_limited"),
])
def test_policy_precedes_multipart(api, monkeypatch, policy, route, status, code):
    from starlette.requests import Request

    appmod, client = api
    parser = Mock(side_effect=AssertionError("multipart parser must not run"))
    monkeypatch.setattr(Request, "_get_form", parser)
    if policy == "RATE":
        monkeypatch.setattr(appmod.UPLOAD_LIMITER, "allow", lambda key: False)
    else:
        monkeypatch.setattr(appmod, policy, {"READ_ONLY": True, "ALLOW_UPLOADS": False,
                                          "API_TOKEN": "secret"}[policy])
    _assert_envelope(client.post(route, files={"file": ("tiny.zip", b"PK")}), status, code)
    parser.assert_not_called()


def test_replay_llm_request_is_billed_work(api, monkeypatch):
    appmod, client = api
    appmod.ALLOW_LIVE = False
    parser = Mock(side_effect=AssertionError("ZIP intake must not run"))
    monkeypatch.setattr(appmod, "_save_upload", parser)
    _assert_envelope(client.post("/upload", data={"llm": "true"},
                                 files={"file": ("tiny.zip", b"PK")}), 403, "live_disabled")
    parser.assert_not_called()
    with pytest.raises(appmod.ApiError) as error:
        appmod._llm_config({"llm": True})
    assert error.value.code == "live_disabled"


@pytest.mark.parametrize("route", ["evidence", "overrides"])
def test_llm_mutation_rejected_before_parser(api, monkeypatch, route):
    from starlette.requests import Request

    appmod, client = api
    appmod.ALLOW_LIVE = False
    case_dir = appmod._cases() / "local"
    case_dir.mkdir()
    appmod._write_json(case_dir / "case.json", {"llm": True, "analysis_mode": "replay"})
    parser = Mock(side_effect=AssertionError("body parser must not run"))
    monkeypatch.setattr(Request, "_get_form", parser)
    monkeypatch.setattr(Request, "json", parser)
    _assert_envelope(client.post(f"/cases/local/{route}", files={"file": ("tiny.zip", b"PK")}),
                     403, "live_disabled")
    parser.assert_not_called()


@pytest.mark.parametrize("size,compressed,encrypted", [(-1, 1, False), (1, -1, False),
                                                       (1, 0, False), (1, 1, True)])
def test_bad_metadata_rejected_without_open(size, compressed, encrypted):
    info = zipfile.ZipInfo("tiny.txt")
    info.file_size, info.compress_size, info.flag_bits = size, compressed, int(encrypted)
    with pytest.raises(IntakeError):
        ExtractionBudget(Limits()).reserve(info)


def test_stream_checks_exact_declared_size():
    info = zipfile.ZipInfo("tiny.txt")
    info.file_size = 1
    archive = Mock()
    archive.open.return_value = io.BytesIO(b"ab")
    target = io.BytesIO()
    with pytest.raises(IntakeError, match="larger than declared"):
        copy_zip_member(archive, info, target)
    assert target.getvalue() == b""


@pytest.mark.parametrize("file_limit", [False, True])
def test_nested_archives_share_budget(tmp_path, file_limit):
    inner = io.BytesIO()
    with zipfile.ZipFile(inner, "w") as archive:
        archive.writestr("tiny.txt", b"abc")
    outer = tmp_path / "outer.zip"
    with zipfile.ZipFile(outer, "w") as archive:
        archive.writestr("inner.zip", inner.getvalue())
    limits = Limits(max_files=1) if file_limit else Limits(max_total_bytes=len(inner.getvalue()) + 2)
    budget = ExtractionBudget(limits)
    members = extract_zip(outer, tmp_path / "original", limits, Mock(), budget)
    with pytest.raises(IntakeError, match="cumulative"):
        extract_zip(members[0].stored_path, tmp_path / "nested", limits, Mock(), budget)
    assert not (tmp_path / "nested").exists()


def test_recording_uses_case_local_copy_and_replay_retains_default(api, tmp_path, monkeypatch):
    appmod, _ = api
    committed = tmp_path / "committed" / "abc.jsonl"
    committed.parent.mkdir()
    committed.write_bytes(b"exact recorded bytes\n")
    monkeypatch.setattr(appmod, "cache_path", lambda sha: committed)
    meta = {"uploads": [{"sha256": "abc"}]}
    assert "cache_dir" not in appmod._llm_config(meta, tmp_path / "case")
    config = appmod._llm_config({**meta, "llm": True}, tmp_path / "case")
    local = tmp_path / "case" / "llm_cache" / "abc.jsonl"
    assert config["cache_dir"] == str(local.parent)
    assert local.read_bytes() == committed.read_bytes()
    local.write_bytes(b"new response")
    assert committed.read_bytes() == b"exact recorded bytes\n"


def test_combining_streams_members(api, tmp_path, monkeypatch):
    appmod, _ = api
    uploads = tmp_path / "uploads"
    uploads.mkdir()
    for name in ("first.zip", "second.zip"):
        with zipfile.ZipFile(uploads / name, "w") as archive:
            archive.writestr("tiny.txt", b"hello")
    with monkeypatch.context() as patch:
        patch.setattr(zipfile.ZipFile, "read", Mock(side_effect=AssertionError("whole-member read")))
        result = appmod._combined_zip(tmp_path, [{"stored": "first.zip"}, {"stored": "second.zip"}], 2)
    with zipfile.ZipFile(result) as archive:
        assert archive.read("first/tiny.txt") == archive.read("second/tiny.txt") == b"hello"


def test_archive_member_validation_preserves_regular_paths_and_skips_link_metadata():
    import stat

    info = zipfile.ZipInfo("folder/notes.txt")
    assert str(archive_member_path(info)[0]) == "folder/notes.txt"
    info.external_attr = stat.S_IFLNK << 16
    assert archive_member_path(info) == (None, "symlink_skipped")


def test_chat_recording_is_local_with_exact_committed_fallback(tmp_path, monkeypatch):
    import mapletrace_api.chat as chatmod
    from langchain_core.messages import AIMessage
    from langchain_core.outputs import ChatGeneration
    from mapletrace_reason.llm_cache import ReplayCache

    committed = tmp_path / "committed"
    monkeypatch.setattr(chatmod, "CACHE_DIR", committed)
    original = ReplayCache(committed / "chat-abc.jsonl", "record")
    original.update("prompt", "model", [ChatGeneration(message=AIMessage(content="recorded"))])
    before = original.path.read_bytes()
    service = chatmod.ChatService(cache_dir=tmp_path / "case" / "llm_cache")
    monkeypatch.setattr(service, "live", lambda: False)
    replay = service.cache("abc")
    assert replay.path == original.path and replay.mode == "replay"
    answer = replay.lookup("prompt", "model")
    assert answer is not None and answer[0].message.content == "recorded"
    monkeypatch.setattr(service, "live", lambda: True)
    local = service.cache("abc")
    assert local.path.parent == service.cache_dir
    assert local.path.read_bytes() == before
    local.update("new", "model", [ChatGeneration(message=AIMessage(content="local"))])
    assert original.path.read_bytes() == before


def test_chat_services_are_separate_for_identical_archives(api):
    appmod, _ = api
    for case_id in ("first", "second"):
        root = appmod._cases() / case_id
        root.mkdir()
        appmod._write_json(root / "case.json", {})
    first, second = (appmod._case_chat_service(case_id) for case_id in ("first", "second"))
    assert first is not second
    assert first.cache_dir != second.cache_dir


def test_unlisted_route_still_runs_its_guard(api):
    from fastapi import Request

    appmod, client = api
    appmod.API_TOKEN = "secret"

    @appmod.app.post("/synthetic")
    def synthetic(request: Request):
        appmod._guard(request, appmod.UPLOAD_LIMITER)
        return {"ok": True}

    _assert_envelope(client.post("/synthetic"), 401, "unauthorized")


def test_interrupted_combination_never_publishes(api, tmp_path, monkeypatch):
    appmod, _ = api
    uploads = tmp_path / "uploads"
    uploads.mkdir()
    for name in ("first.zip", "second.zip"):
        with zipfile.ZipFile(uploads / name, "w") as archive:
            archive.writestr("tiny.txt", b"hello")
    original_copy = appmod.copy_zip_member
    calls = []

    def interrupted(*args):
        calls.append(1)
        if len(calls) == 2:
            raise IntakeError("interrupted")
        return original_copy(*args)

    monkeypatch.setattr(appmod, "copy_zip_member", interrupted)
    with pytest.raises(IntakeError):
        appmod._combined_zip(tmp_path, [{"stored": "first.zip"}, {"stored": "second.zip"}], 2)
    assert sorted(p.name for p in uploads.iterdir()) == ["first.zip", "second.zip"]


def test_interrupted_seed_does_not_shadow_frozen_recording(tmp_path, monkeypatch):
    from mapletrace_api import storage

    source, destination = tmp_path / "frozen.jsonl", tmp_path / "local" / "cache.jsonl"
    source.write_bytes(b"complete recording")

    def interrupted(source, destination):
        destination.write_bytes(b"partial")
        raise OSError("interrupted")

    with monkeypatch.context() as patch:
        patch.setattr(storage.shutil, "copyfile", interrupted)
        with pytest.raises(OSError):
            storage.seed_cache(source, destination)
    assert not destination.exists()
    assert not list(destination.parent.iterdir())
    storage.seed_cache(source, destination)
    assert destination.read_bytes() == source.read_bytes()

"""Scripted, provider-free checks of bounded chat state and request isolation."""

import threading
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from mapletrace_api import chat as chatmod
from mapletrace_reason.llm_cache import ReplayCache


def test_request_cache_misses_are_isolated(tmp_path):
    shared = ReplayCache(tmp_path / "cache.jsonl", "record")
    first, second = chatmod.RequestCache(shared), chatmod.RequestCache(shared)
    with ThreadPoolExecutor(max_workers=2) as pool:
        assert pool.submit(first.lookup, "missing", "model").result() is None
        assert pool.submit(second.lookup, "also missing", "model").result() is None
    assert shared.misses == 2 and first.misses == second.misses == 1


def test_managed_chat_serializes_and_closes_on_failure(monkeypatch):
    # Avoid constructing a real case: only exercise the API lifecycle boundary.
    chat = object.__new__(chatmod.ManagedCaseChat)
    chat._answer_lock = threading.Lock()
    chat._case = None
    active = 0
    closes = []
    entered = threading.Event()
    release = threading.Event()

    def answer(self, *args, **kwargs):
        nonlocal active
        active += 1
        assert active == 1
        connection = Mock()
        closes.append(connection)
        self._case = SimpleNamespace(conn=connection)
        entered.set()
        assert release.wait(5)
        active -= 1
        raise RuntimeError("fake failure")

    monkeypatch.setattr(chatmod.CaseChat, "answer", answer)
    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(chat.answer, "one", [], None)
        assert entered.wait(5)
        second = pool.submit(chat.answer, "two", [], None)
        release.set()
        for future in (first, second):
            with pytest.raises(RuntimeError, match="fake failure"):
                future.result()
    assert chat._case is None
    assert len(closes) == 2
    for connection in closes:
        connection.close.assert_called_once()


def test_active_threads_are_not_evicted(monkeypatch):
    monkeypatch.setattr(chatmod, "MAX_THREADS", 1)
    service = chatmod.ChatService()
    with service._thread("case", None) as (thread_id, thread):
        with pytest.raises(chatmod.ChatError) as error:
            with service._thread("other", None):
                pass
        assert error.value.code == "chat_busy"
        assert service._threads[thread_id] is thread
    with service._thread("other", None):
        assert thread_id not in service._threads
    assert len(service._threads) == 1


def test_cache_registry_is_bounded(tmp_path, monkeypatch):
    monkeypatch.setattr(chatmod, "MAX_CACHES", 2)
    service = chatmod.ChatService(cache_dir=tmp_path)
    monkeypatch.setattr(service, "live", lambda: False)
    for sha in ("one", "two", "three"):
        service.cache(sha)
    assert len(service._caches) == 2


def test_forget_discards_idle_threads_and_probes():
    service = chatmod.ChatService()
    with service._thread("case", None) as (thread_id, _):
        pass
    service._probes[("cache", "question")] = ((1, 2, 3), True)
    service.forget("case")
    assert thread_id not in service._threads and not service._probes

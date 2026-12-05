"""Record/replay cache for the LLM layer: replay answers from the file and never reaches the model."""

import json
import warnings
from pathlib import Path
from typing import cast

import pytest

pytest.importorskip("langchain_core")

from langchain_core.language_models.fake_chat_models import GenericFakeChatModel  # noqa: E402
from langchain_core.load import Serializable, loads  # noqa: E402
from langchain_core.messages import AIMessage, HumanMessage  # noqa: E402

from mapletrace_reason.llm_cache import CACHE_DIR, REPLAY_CLASSES, CacheMiss, ReplayCache, request_key  # noqa: E402


def _model(cache, replies):
    return GenericFakeChatModel(messages=iter([AIMessage(content=r) for r in replies]), cache=cache)


def _lookup(cache, prompt: str):
    served = cache.lookup(prompt, "model")
    assert served is not None
    return served


def test_record_then_replay(tmp_path):
    path = tmp_path / "abc.jsonl"
    rec = ReplayCache(path, "record")
    assert _model(rec, ["first answer"]).invoke("question").content == "first answer"
    assert rec.stats()["recorded"] == 1

    replay = ReplayCache(path, "replay")
    model = _model(replay, [])  # no scripted replies: any real call would fail
    assert model.invoke("question").content == "first answer"
    with pytest.raises(CacheMiss):
        model.invoke("a different question")
    assert replay.stats() == {"file": "abc.jsonl", "mode": "replay", "entries": 1, "hits": 1, "misses": 1,
                              "recorded": 0, "corrupt": 0}


def test_record_reuses_cached_responses(tmp_path):
    path = tmp_path / "abc.jsonl"
    _model(ReplayCache(path, "record"), ["one"]).invoke("q")
    again = ReplayCache(path, "record")
    assert _model(again, ["should not be used"]).invoke("q").content == "one"
    assert again.stats()["recorded"] == 0 and path.read_text().count("\n") == 1


def test_key_ignores_random_message_ids():
    from langchain_core.load import dumps

    a = dumps([HumanMessage("hi", id="11111111-aaaa"), AIMessage("yo", id="run-1")])
    b = dumps([HumanMessage("hi", id="22222222-bbbb"), AIMessage("yo", id="run-2")])
    assert request_key(a, "m") == request_key(b, "m")
    assert request_key(a, "m") != request_key(a, "other model")


def test_replayed_history_matches_the_recording(tmp_path):
    """LangChain marks cached responses with total_cost=0; a conversation that continues from a replayed response
    must still hash like the recorded one."""
    from langchain_core.load import dumps

    usage = {"input_tokens": 5, "output_tokens": 2, "total_tokens": 7}
    live = dumps([HumanMessage("q"), AIMessage("a", usage_metadata=usage), HumanMessage("next")])
    replayed = dumps([HumanMessage("q"), AIMessage("a", usage_metadata={**usage, "total_cost": 0}), HumanMessage("next")])
    assert request_key(live, "m") == request_key(replayed, "m")


def test_multi_turn_replay(tmp_path):
    path = tmp_path / "abc.jsonl"
    model = _model(ReplayCache(path, "record"), ["one", "two"])
    first = model.invoke([HumanMessage("q")])
    model.invoke([HumanMessage("q"), first, HumanMessage("more")])

    replay = _model(ReplayCache(path, "replay"), [])
    first = replay.invoke([HumanMessage("q")])  # comes back with total_cost=0
    assert replay.invoke([HumanMessage("q"), first, HumanMessage("more")]).content == "two"


def _entry(prompt: str, text: str) -> tuple[str, str]:
    from langchain_core.load import dumps
    from langchain_core.outputs import ChatGeneration

    return request_key(prompt, "model"), dumps([ChatGeneration(message=AIMessage(text))])


def test_malformed_line_is_skipped_but_valid_entries_still_replay(tmp_path):
    """One truncated line must not discard the recorded responses around it."""
    path = tmp_path / "abc.jsonl"
    first_key, first_raw = _entry("first", "one")
    second_key, second_raw = _entry("second", "two")
    path.write_text("\n".join([json.dumps({"key": first_key, "generations": first_raw}),
                               '{"key": "truncated',
                               json.dumps({"key": second_key, "generations": second_raw})]) + "\n",
                    encoding="utf-8")

    cache = ReplayCache(path, "replay")
    assert cache.stats()["entries"] == 2 and cache.stats()["corrupt"] == 1
    assert _lookup(cache, "first")[0].message.content == "one"
    assert _lookup(cache, "second")[0].message.content == "two"
    with pytest.raises(CacheMiss):
        cache.lookup("lost", "model")  # the truncated response is a strict replay miss, never a silent None


def test_recording_after_a_truncated_tail_keeps_both_entries(tmp_path):
    """Appending must start a fresh line after a truncated final line instead of swallowing the new entry."""
    path = tmp_path / "abc.jsonl"
    first_key, first_raw = _entry("first", "one")
    path.write_text(json.dumps({"key": first_key, "generations": first_raw}) + "\n" + '{"key": "cut',
                    encoding="utf-8")
    record = ReplayCache(path, "record")
    assert record.stats()["entries"] == 1 and record.stats()["corrupt"] == 1

    from langchain_core.load import dumps
    from langchain_core.outputs import ChatGeneration
    record.update("second", "model", [ChatGeneration(message=AIMessage("two"))])

    replay = ReplayCache(path, "replay")
    assert replay.stats()["entries"] == 2 and replay.stats()["corrupt"] == 1
    assert _lookup(replay, "first")[0].message.content == "one", "the original key still resolves"
    assert _lookup(replay, "second")[0].message.content == "two", "the new entry is on its own line"
    assert len(path.read_text(encoding="utf-8").splitlines()) == 3


def test_invalid_utf8_in_a_recorded_line_is_corrupt_not_mutated(tmp_path):
    """Replacing undecodable bytes would silently change a recorded answer; skip the line and keep the others."""
    path = tmp_path / "abc.jsonl"
    writer = _model(ReplayCache(path, "record"), ["MUTATE_ME", "keep me"])
    writer.invoke("first question")
    writer.invoke("second question")

    data = path.read_bytes()
    assert b"MUTATE_ME" in data
    path.write_bytes(data.replace(b"MUTATE_ME", b"mut\xffated"))

    cache = ReplayCache(path, "replay")
    assert cache.stats()["entries"] == 1 and cache.stats()["corrupt"] == 1
    assert _model(cache, []).invoke("second question").content == "keep me", "surrounding entries still replay"
    with pytest.raises(CacheMiss):
        _model(cache, []).invoke("first question")


def test_deserialization_uses_an_explicit_allowlist(tmp_path):
    """`loads` must not rely on LangChain's default allowlist, and the allowlist must cover committed recordings."""
    from langchain_core.load import dumps
    from langchain_core.outputs import ChatGeneration

    path = tmp_path / "abc.jsonl"
    key = request_key("q", "model")
    path.write_text(json.dumps({"key": key, "generations": dumps([ChatGeneration(message=AIMessage("a"))])}) + "\n")
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        served = ReplayCache(path, "replay").lookup("q", "model")
    assert served is not None and served[0].message.content == "a"
    assert not caught

    # The committed Kestrel and chat recordings deserialize under the same list.
    entries = 0
    for cache_file in sorted(CACHE_DIR.glob("*.jsonl")):
        for line in cache_file.read_text(encoding="utf-8").splitlines():
            if line.strip() and "generations" in (row := json.loads(line)):
                loads(row["generations"],
                      allowed_objects=cast(tuple[type[Serializable], ...], REPLAY_CLASSES))
                entries += 1
    assert entries >= 60, "the analysis and chat recordings should be exercised"

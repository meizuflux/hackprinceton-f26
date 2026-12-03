"""The opening story keeps one reserved slot for a cited ML lead linked to the cards it shows."""

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from mapletrace_reason.board import STORY_MAX, _story  # noqa: E402
from mapletrace_reason.model import Item, Results  # noqa: E402


def _board(neighbours: int, leads: list[tuple[str, float, str, bool]]) -> tuple[Results, dict, dict]:
    R = Results()
    R.add(Item("episode", "ep", "Key event", "", score=1.0))
    nodes = {"ev-ep": {"id": "ev-ep", "type": "event"}}
    edges = {}
    for i in range(neighbours):
        nid = f"ent-{i}"
        nodes[nid] = {"id": nid, "type": "person"}
        edges[f"e{i}"] = {"source": "ev-ep", "target": nid, "stage": "key_events"}
    for key, score, kind, linked in leads:
        signal = R.add(Item("signal", key, "ML lead", "", score=score, data={"signal_type": kind}))
        nid = f"sig-{signal.key}"
        nodes[nid] = {"id": nid, "type": "event", "origin": "ml", "key": signal.key}
        if linked:
            edges[f"lead-{signal.key}"] = {"source": nid, "target": "ent-0", "stage": "ml_signals"}
    return R, nodes, edges


def test_story_reserves_a_slot_for_the_top_linked_ml_lead():
    R, nodes, edges = _board(11, [("ml-top", 0.9, "routine_outlier", True),
                                  ("ml-next", 0.8, "place_cluster", True)])

    story = _story(R, nodes, edges, {})

    assert story is not None
    assert story["nodeIds"][0] == "ev-ep"
    assert "sig-ml-top" in story["nodeIds"]
    assert "sig-ml-next" not in story["nodeIds"]
    assert len(story["nodeIds"]) == STORY_MAX
    assert len(story["nodeIds"]) == len(set(story["nodeIds"]))
    assert "a cited ML lead" in story["reason"]


def test_story_leaves_out_an_ml_lead_that_is_not_joined_to_it():
    R, nodes, edges = _board(11, [("ml-lone", 0.9, "routine_outlier", False)])

    story = _story(R, nodes, edges, {})

    assert story is not None
    assert "sig-ml-lone" not in story["nodeIds"]
    assert len(story["nodeIds"]) == STORY_MAX
    assert "a cited ML lead" not in story["reason"]

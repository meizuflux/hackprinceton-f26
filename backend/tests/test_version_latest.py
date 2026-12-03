"""Latest-version regressions: completion order must never displace a higher completed evidence version."""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from mapletrace_reason import history  # noqa: E402


def test_latest_index_prefers_highest_evidence_version_then_latest_reanalysis():
    versions = [{"version": 3, "analysis_dir": "v3a"}, {"version": 2, "analysis_dir": "v2a"},
                {"version": 3, "analysis_dir": "v3b"}]
    assert history.latest_version_index(versions) == 2
    versions.append({"version": 3, "analysis_dir": "v3c", "reason": "override"})
    assert history.latest_version_index(versions) == 3, "the latest re-analysis of the same version wins"
    versions.append({"version": 2, "analysis_dir": "v2b", "reason": "override"})
    assert history.latest_version_index(versions) == 3, "a later lower-version re-analysis never displaces v3"
    assert len(versions) == 5, "earlier analyses and override history are kept"
    assert history.latest_version_index([]) is None

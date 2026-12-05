"""Publish complete API-owned artifacts without exposing interrupted writes."""

import shutil
import tempfile
from contextlib import contextmanager
from pathlib import Path


@contextmanager
def atomic_destination(destination: Path):
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(prefix=f".{destination.name}.", suffix=".tmp",
                                     dir=destination.parent, delete=False) as handle:
        temporary = Path(handle.name)
    try:
        yield temporary
        temporary.replace(destination)
    finally:
        temporary.unlink(missing_ok=True)


def seed_cache(source: Path, destination: Path) -> None:
    if not destination.exists():
        with atomic_destination(destination) as temporary:
            shutil.copyfile(source, temporary)

#!/usr/bin/env python3
"""Repository policy checks for frozen demo blobs and source boundaries."""
from __future__ import annotations

import hashlib
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FROZEN = {
    "backend/demo/kestrel.tar.gz": "d960b652575ade032eed661fdd415fd3466487c3bb31e085155c62700acb7961",
    "backend/llm_cache/0102a956aa860fe390a5086d8e18d46ca4941e1f8992893b2e8a589004a758e2.jsonl": "288c8af7f98b480b9bb8960157ea7f7d60239aed5aa72fc57815f391a000d146",
    "backend/llm_cache/chat-0102a956aa860fe390a5086d8e18d46ca4941e1f8992893b2e8a589004a758e2.jsonl": "bd9e0f3a9462e630f9e552a24e534aa4844686770d690f4aa0adfe22dc125275",
    "backend/llm_cache/vision-0102a956aa860fe390a5086d8e18d46ca4941e1f8992893b2e8a589004a758e2.jsonl": "68f220e529b0f9f189db198640bd70495e28fa70dda905a17af6b3765e01a0fb",
}
FROZEN_ROOTS = ("backend/demo/", "backend/llm_cache/")
# The runtime build context is deny-all followed by an ordered backend allowlist and
# a final set of local-state denials. Keep the complete active rule list exact so a
# missing default deny, a broad negation or a reordered allowlist fails loudly.
APPROVED_DOCKER_RULES = (
    "**",
    "!backend/pyproject.toml",
    "!backend/uv.lock",
    "!backend/.python-version",
    "!backend/mapletrace_api/",
    "!backend/mapletrace_ingest/",
    "!backend/mapletrace_reason/",
    "!backend/demo/",
    "!backend/llm_cache/",
    "!cases/kestrel/kestrel_case_upload.zip",
    "**/__pycache__/",
    "**/*.py[cod]",
    "**/.pytest_cache/",
    "**/.venv/",
    "**/.env",
    "**/.env.*",
)
STATIC_IMPORT = re.compile(r"""\bimport\s+(?:type\s+)?(?:[^'";]*?\s+from\s*)?['"]([^'"]+)['"]""")
EXPORT_FROM = re.compile(r"""\bexport\s+(?:type\s+)?[^'";]*?\s+from\s*['"]([^'"]+)['"]""")
DYNAMIC_IMPORT = re.compile(r"""\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)""")
REQUIRE_CALL = re.compile(r"""\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)""")


def _docker_rules(text: str) -> list[str]:
    """Return active .dockerignore rules in order, ignoring comments and blanks."""
    return [line.strip() for line in text.splitlines() if line.strip() and not line.strip().startswith("#")]


def _git_tracked(root: Path) -> tuple[list[str], str | None]:
    """Enumerate tracked files, surfacing enumeration failure instead of treating it as empty."""
    try:
        result = subprocess.run(["git", "-C", str(root), "ls-files", "-z"], check=False, capture_output=True)
    except OSError as exc:
        return [], f"git file enumeration failed: {exc}"
    if result.returncode != 0:
        detail = result.stderr.decode("utf-8", "replace").strip()
        suffix = f": {detail}" if detail else ""
        return [], f"git file enumeration failed with exit {result.returncode}{suffix}"
    return [raw.decode("utf-8", "surrogateescape") for raw in result.stdout.split(b"\0") if raw], None


def _import_specifiers(text: str) -> list[str]:
    """Find TypeScript static imports, re-exports, dynamic imports and require calls."""
    specifiers: list[str] = []
    for pattern in (STATIC_IMPORT, EXPORT_FROM, DYNAMIC_IMPORT, REQUIRE_CALL):
        specifiers.extend(match.group(1) for match in pattern.finditer(text))
    return specifiers


def _is_fixture_specifier(specifier: str) -> bool:
    return any(re.fullmatch(r"fixtures(?:\.(?:ts|tsx|js|jsx|mjs|cjs))?", part) for part in specifier.split("/"))


def violations(root: Path = ROOT) -> list[str]:
    errors: list[str] = []
    for name, expected in FROZEN.items():
        path = root / name
        if not path.is_file() or hashlib.sha256(path.read_bytes()).hexdigest() != expected:
            errors.append(f"frozen demo blob changed or missing: {name}")

    dockerignore_path = root / ".dockerignore"
    try:
        dockerignore = dockerignore_path.read_text()
    except OSError as exc:
        errors.append(f"runtime build context .dockerignore cannot be read: {exc}")
    else:
        rules = _docker_rules(dockerignore)
        if rules != list(APPROVED_DOCKER_RULES):
            errors.append(
                "runtime build context .dockerignore active rules changed; "
                f"expected {list(APPROVED_DOCKER_RULES)}, found {rules}"
            )

    tracked, enumeration_error = _git_tracked(root)
    if enumeration_error:
        errors.append(enumeration_error)
    else:
        frozen_tracked = {name for name in tracked if name.startswith(FROZEN_ROOTS)}
        for name in sorted(set(FROZEN) - frozen_tracked):
            errors.append(f"frozen tracked artifact missing: {name}")
        for name in sorted(frozen_tracked - set(FROZEN)):
            errors.append(f"unexpected tracked frozen artifact: {name}")

        for name in tracked:
            parts = name.split("/")
            leaf = parts[-1].lower()
            if leaf == ".env" or leaf.startswith(".env.") and leaf not in {".env.example", ".env.sample", ".env.template"}:
                errors.append(f"tracked environment secret file: {name}")
            if ".truth" in parts or ("truth" in parts and len(parts) > 1) or "answer-key" in leaf or "answer_key" in leaf:
                errors.append(f"tracked truth/answer-key artifact: {name}")
            if name.startswith(("backend/runs/", "backend/data/")):
                errors.append(f"tracked generated backend output: {name}")

    fixture = (root / "frontend/src/api/fixtures.ts").resolve()
    sources = list((root / "frontend/src").rglob("*.ts")) + list((root / "frontend/src").rglob("*.tsx"))
    for source in sources:
        if source.resolve() == fixture:
            continue
        text = source.read_text()
        for spec in _import_specifiers(text):
            if _is_fixture_specifier(spec):
                allowed = source.resolve() == (root / "frontend/src/api/mock.ts").resolve() or ".test." in source.name
                if not allowed:
                    errors.append(f"fixture import outside mock adapter/tests: {source.relative_to(root)}")
    return errors


def main() -> int:
    errors = violations()
    if errors:
        print("Repository policy violations:", *[f"- {e}" for e in errors], sep="\n")
        return 1
    print("Repository policy checks passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())

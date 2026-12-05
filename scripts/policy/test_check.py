import importlib.util
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

SPEC = importlib.util.spec_from_file_location("policy_check", Path(__file__).with_name("check.py"))
policy = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(policy)


class PolicyCheckTests(unittest.TestCase):
    def _check(self, root, tracked=None):
        if tracked is None:
            tracked = list(policy.FROZEN)
        with mock.patch.object(policy, "_git_tracked", return_value=(tracked, None)):
            return policy.violations(root)

    def _write_dockerignore(self, root, rules=None):
        rules = policy.APPROVED_DOCKER_RULES if rules is None else rules
        (root / ".dockerignore").write_text("\n".join(rules) + "\n")

    def test_clean_repository_passes(self):
        self.assertEqual(policy.violations(), [])

    def test_fixture_import_boundary_detects_direct_production_import(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            api = root / "frontend/src/api"
            api.mkdir(parents=True)
            (api / "fixtures.ts").write_text("export const demo = {};\n")
            (api / "mock.ts").write_text('import { demo } from "./fixtures";\n')
            (root / "frontend/src/view.ts").write_text('import { demo } from "./api/fixtures";\n')
            self._write_dockerignore(root)
            result = self._check(root)
            self.assertTrue(any("fixture import outside" in item for item in result))

    def test_fixture_import_boundary_detects_dynamic_and_reexported_imports(self):
        cases = {
            "dynamic import": 'const { demo } = await import("./api/fixtures");\n',
            "reexport": 'export { demo } from "./api/fixtures";\n',
            "side-effect import": 'import "./api/fixtures";\n',
            "require call": 'const { demo } = require("./api/fixtures");\n',
        }
        for label, source in cases.items():
            with self.subTest(label=label), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                api = root / "frontend/src/api"
                api.mkdir(parents=True)
                (api / "fixtures.ts").write_text("export const demo = {};\n")
                (root / "frontend/src/view.ts").write_text(source)
                self._write_dockerignore(root)
                result = self._check(root)
                self.assertTrue(any("fixture import outside" in item for item in result))

    def test_dynamic_fixture_import_allowed_only_in_mock_and_tests(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            api = root / "frontend/src/api"
            api.mkdir(parents=True)
            (api / "fixtures.ts").write_text("export const demo = {};\n")
            (api / "mock.ts").write_text('export const load = () => import("./fixtures");\n')
            (root / "frontend/src/contract.test.ts").write_text('export const load = () => import("./api/fixtures");\n')
            self._write_dockerignore(root)
            result = self._check(root)
            self.assertFalse(any("fixture import outside" in item for item in result))

    def test_default_deny_removal_is_detected_even_with_truth_comment(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            rules = [rule for rule in policy.APPROVED_DOCKER_RULES if rule != "**"]
            (root / ".dockerignore").write_text("# .truth/ is excluded\n" + "\n".join(rules) + "\n")
            result = self._check(root)
            self.assertTrue(any("runtime build context" in item for item in result))

    def test_broad_or_reordered_dockerignore_rules_are_detected(self):
        variants = {
            "broad negation": list(policy.APPROVED_DOCKER_RULES) + ["!**"],
            "generator negation": list(policy.APPROVED_DOCKER_RULES) + ["!generator/"],
            "runs negation": list(policy.APPROVED_DOCKER_RULES) + ["!backend/runs/"],
            "truth negation": list(policy.APPROVED_DOCKER_RULES) + ["!.truth/"],
            "reordered default deny": list(policy.APPROVED_DOCKER_RULES[1:]) + [policy.APPROVED_DOCKER_RULES[0]],
        }
        for label, rules in variants.items():
            with self.subTest(label=label), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                self._write_dockerignore(root, rules)
                result = self._check(root)
                self.assertTrue(any("runtime build context" in item for item in result))

    def test_git_enumeration_failure_is_reported(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self._write_dockerignore(root)
            failure = subprocess.CompletedProcess([], 1, stdout=b"", stderr=b"fatal: not a git repository")
            with mock.patch.object(policy.subprocess, "run", return_value=failure):
                result = policy.violations(root)
            self.assertTrue(any("git file enumeration failed" in item for item in result))
            self.assertFalse(any("frozen tracked artifact missing" in item for item in result))

    def test_frozen_tracked_set_is_exact(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self._write_dockerignore(root)
            missing = sorted(policy.FROZEN)[0]
            result = self._check(root, [name for name in policy.FROZEN if name != missing])
            self.assertTrue(any(f"frozen tracked artifact missing: {missing}" in item for item in result))

            unexpected = "backend/llm_cache/unexpected.jsonl"
            result = self._check(root, [*policy.FROZEN, unexpected])
            self.assertTrue(any(f"unexpected tracked frozen artifact: {unexpected}" in item for item in result))

    def test_changed_frozen_blob_is_detected(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for name in policy.FROZEN:
                path = root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(b"wrong")
            self._write_dockerignore(root)
            self.assertEqual(len([e for e in self._check(root) if e.startswith("frozen demo")]), len(policy.FROZEN))


if __name__ == "__main__":
    unittest.main()

"""Offline safety checks for the integrated workbench launcher."""

import json
import os
import socket
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import start
from deploy.hub.create_env import NAMES, create


class LauncherTest(unittest.TestCase):
    def test_cached_signals_cannot_silently_change_profile(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder)
            daily = path / "daily"
            daily.mkdir()
            (daily / "models.json").write_text('{"000300.SH":{}}', encoding="utf8")
            with self.assertRaisesRegex(SystemExit, "Equity models differ"):
                start.prepare(path, "example", path, signal_profile="enhanced")
            (daily / "report.json").write_text('{"package_id":"example"}', encoding="utf8")
            (daily / "manifest.json").write_text('{"files":{}}', encoding="utf8")
            rule = path / "rule"
            rule.mkdir()
            (rule / "rule.json").write_text('{"design":"excess-v1"}', encoding="utf8")
            (rule / "rule.sha256").write_text(start.digest(rule / "rule.json"), encoding="ascii")
            with self.assertRaisesRegex(SystemExit, "Risk rule differs"):
                start.prepare(path, "example", path)
            for config, profile in (("{}", "persistent"), ('{"persistence":{"threshold":0.4,"gap":3}}', "balanced")):
                (rule / "rule.json").write_text(config, encoding="utf8")
                (rule / "rule.sha256").write_text(start.digest(rule / "rule.json"), encoding="ascii")
                with self.assertRaisesRegex(SystemExit, "--alert-profile"):
                    start.prepare(path, "example", path, alert_profile=profile)
            with self.assertRaisesRegex(SystemExit, "Unknown alert profile"):
                start.prepare(path, "example", path, alert_profile="typo")
            with self.assertRaisesRegex(SystemExit, "--signal-profile enhanced"):
                start.prepare(path, "example", path, alert_profile="discovery")
            from modeling.regime.features import (
                CONTEXT_VERSION,
                EQUITIES,
                EQUITY_VERSION,
            )

            models = {code: {"input_version": EQUITY_VERSION} for code in EQUITIES}
            (daily / "models.json").write_text(json.dumps(models), encoding="utf8")
            with self.assertRaisesRegex(SystemExit, "stale equity context"):
                start.prepare(path, "example", path, signal_profile="enhanced")
            metadata = {"package_id": "example", "cn_equity": {"context_version": CONTEXT_VERSION}}
            (daily / "report.json").write_text(json.dumps(metadata), encoding="utf8")
            cfg = {"design": "excess-v1", "persistence": {"threshold": .4, "gap": 3}}
            for requested in ("discovery", "persistent"):
                (rule / "rule.json").write_text(json.dumps(cfg), encoding="utf8")
                (rule / "rule.sha256").write_text(start.digest(rule / "rule.json"), encoding="ascii")
                with self.assertRaisesRegex(SystemExit, "Risk rule differs"):
                    start.prepare(path, "example", path, signal_profile="enhanced", alert_profile=requested)
                cfg["onset"] = {"threshold": .065, "quiet": 3, "gap": 5}

    def test_locked_models_require_intact_files_and_the_same_package(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder)
            models = path / "models.json"
            models.write_text("{}", encoding="utf8")
            (path / "report.json").write_text('{"package_id":"expected"}', encoding="utf8")
            files = {name: {"sha256": start.digest(path / name)} for name in ("models.json", "report.json")}
            (path / "manifest.json").write_text(json.dumps({"files": files}), encoding="utf8")
            self.assertEqual(start.frozen_models(path, "expected"), models)
            with self.assertRaisesRegex(SystemExit, "different package"):
                start.frozen_models(path, "other")
            models.write_text('{"altered":1}', encoding="utf8")
            with self.assertRaisesRegex(SystemExit, "Invalid frozen"):
                start.frozen_models(path, "expected")

    def test_native_credentials_are_unique_and_an_existing_file_is_untouched(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / ".env"
            create(path)
            original = path.read_bytes()
            if os.name != "nt":
                self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            env = dict(line.split("=", 1) for line in path.read_text().splitlines())
            self.assertEqual(env["GUOYUAN_AUTH_ADMIN_USERNAME"], "admin")
            self.assertEqual(len({env[name] for name in NAMES}), len(NAMES))
            self.assertTrue(all(len(env[name]) == 48 for name in NAMES))
            with self.assertRaises(FileExistsError):
                create(path)
            self.assertTrue(path.read_bytes() == original)

    def test_distinguishes_an_existing_checkout_from_a_name_collision(self):
        for address in ("127.0.0.1", "0.0.0.0"):
            with self.subTest(address=address):
                published = f"{start.ROOT}\tdashboard\t{address}:18765->8080/tcp\n"
                with patch("start.subprocess.check_output", return_value=published):
                    with self.assertRaisesRegex(SystemExit, "同名工程"):
                        start.check_project("example-stream", False, {})
                    with patch("start.socket.socket", side_effect=AssertionError("Port belongs to our dashboard")):
                        start.check_project("example-stream", True, {"dashboard": 18765})
        elsewhere = f"{start.ROOT.parent}\tdashboard\t\n"
        with (
            patch("start.subprocess.check_output", return_value=elsewhere),
            self.assertRaisesRegex(SystemExit, "同名工程"),
        ):
            start.check_project("example-stream", True, {})

    def test_no_reuse_of_orphan_volumes(self):
        with (
            patch("start.subprocess.check_output", side_effect=["", b"existing-ch-volume\n"]),
            self.assertRaisesRegex(SystemExit, "同名工程"),
        ):
            start.check_project("example-stream", False, {})

    def test_port_conflict_does_not_start_services(self):
        with socket.socket() as owner, patch("start.subprocess.check_output", side_effect=["", b""]):
            owner.bind(("127.0.0.1", 0))
            owner.listen(1)
            with self.assertRaisesRegex(SystemExit, "本机端口"):
                start.check_project("example-team", False, {"frontend": owner.getsockname()[1]})

    def test_credentials_are_local_stable_and_do_not_override_environment(self):
        with tempfile.TemporaryDirectory() as folder, patch.dict(os.environ, {}, clear=True):
            root = Path(folder)
            first = start.credentials(root)
            self.assertEqual(first, start.credentials(root))
            self.assertGreaterEqual(len(first[1]), 15)
            os.environ["GUOYUAN_AUTH_ADMIN_USERNAME"] = "operator"
            with self.assertRaises(SystemExit):
                start.credentials(root)
            os.environ["GUOYUAN_AUTH_ADMIN_PASSWORD"] = "a" * 257
            with self.assertRaises(SystemExit):
                start.credentials(root)
            os.environ["GUOYUAN_AUTH_ADMIN_PASSWORD"] = "a" * 24
            self.assertEqual(start.credentials(root), ("operator", "a" * 24))
            self.assertEqual(start.load(root / "admin.json")["password"], first[1])


if __name__ == "__main__":
    unittest.main()

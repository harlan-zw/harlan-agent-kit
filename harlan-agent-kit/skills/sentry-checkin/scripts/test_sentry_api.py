#!/usr/bin/env python3

import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


class SentryHandler(BaseHTTPRequestHandler):
    writes = []

    def do_PUT(self):
        length = int(self.headers.get("Content-Length") or 0)
        payload = json.loads(self.rfile.read(length) or b"{}")
        SentryHandler.writes.append((self.path, payload))
        self.respond({"status": "resolved"})

    def do_GET(self):
        if self.path == "/api/0/organizations/test/issues/1/":
            self.respond({"shortId": "TEST-1", "status": "unresolved"})
            return
        if self.path == "/api/0/organizations/test/issues/2/":
            self.respond({"shortId": "TEST-2", "status": "resolved"})
            return
        if self.path == "/api/0/organizations/test/issues/3/":
            self.respond(
                {"shortId": "TEST-3", "status": "unresolved", "project": {"slug": "elsewhere"}}
            )
            return
        if self.path == "/api/0/organizations/test/releases/live/":
            self.respond({"version": "live", "projects": [{"slug": "site"}]})
            return
        if self.path == "/api/0/organizations/test/releases/other/":
            self.respond({"version": "other", "projects": [{"slug": "elsewhere"}]})
            return
        if self.path.startswith("/api/0/organizations/test/issues/1/events/"):
            self.respond(
                [{"eventID": "event-1"}],
                {"Link": '<http://example.test>; rel="next"; results="true"; cursor="next"'},
            )
            return
        if self.path == "/api/0/projects/test/site/events/event-1/":
            self.respond({"eventID": "event-1", "entries": []})
            return
        self.send_error(404)

    def log_message(self, _format, *_args):
        pass

    def respond(self, value, headers=None):
        body = json.dumps(value).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        for key, item in (headers or {}).items():
            self.send_header(key, item)
        self.end_headers()
        self.wfile.write(body)


class SentryApiTest(unittest.TestCase):
    def run_snapshot(self, issues, has_more=False):
        """Run `snapshot` against a fake CLI that prints `sentry issue list --json`."""
        with tempfile.TemporaryDirectory() as directory:
            argv_path = Path(directory) / "argv.json"
            fixture = Path(directory) / "fake_cli.py"
            payload = json.dumps({"data": issues, "hasMore": has_more, "hasPrev": False})
            fixture.write_text(
                "#!/usr/bin/env python3\n"
                "import json, sys\n"
                f"open({str(argv_path)!r}, 'w').write(json.dumps(sys.argv[1:]))\n"
                f"print({payload!r})\n"
            )
            output = Path(directory) / "snapshot.json"
            env = dict(os.environ)
            env["SENTRY_CLI_COMMAND"] = f"{sys.executable} {fixture}"
            result = subprocess.run(
                [
                    sys.executable,
                    str(Path(__file__).with_name("sentry_api.py")),
                    "--org",
                    "test",
                    "snapshot",
                    "--project",
                    "site",
                    "--output",
                    str(output),
                ],
                capture_output=True,
                check=False,
                env=env,
                text=True,
            )
            snapshot = json.loads(output.read_text()) if output.exists() else None
            argv = json.loads(argv_path.read_text()) if argv_path.exists() else None
            return result, snapshot, argv

    @staticmethod
    def issue(issue_id, short_id, title="Title"):
        return {
            "id": issue_id,
            "shortId": short_id,
            "title": title,
            "lastSeen": "2026-08-13T00:00:00Z",
            "level": "error",
            "status": "unresolved",
        }

    def test_snapshot_invokes_cli_and_writes_exact_ids(self):
        result, snapshot, argv = self.run_snapshot([self.issue("123", "SITE-1", "A long title kept whole")])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(argv[:3], ["issue", "list", "test/site"])
        self.assertIn("--json", argv)
        self.assertEqual([issue["id"] for issue in snapshot["issues"]], ["123"])
        self.assertEqual(snapshot["issues"][0]["title_hint"], "A long title kept whole")
        self.assertFalse(snapshot["issues"][0]["title_truncated"])

    def test_snapshot_refuses_a_truncated_listing(self):
        result, snapshot, _ = self.run_snapshot([self.issue("123", "SITE-1")], has_more=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("truncated", result.stderr)
        self.assertIsNone(snapshot)

    def test_snapshot_drops_duplicate_ids_and_reports_the_drop(self):
        result, snapshot, _ = self.run_snapshot(
            [self.issue("500", "SITE-2"), self.issue("123", "SITE-1"), self.issue("500", "SITE-2")]
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual([issue["id"] for issue in snapshot["issues"]], ["123", "500"])
        self.assertEqual(snapshot["issue_count"], 2)
        self.assertEqual(snapshot["duplicate_ids_dropped"], ["500"])

    def test_snapshot_checksum_ignores_cli_row_order(self):
        first = [self.issue("123", "SITE-1"), self.issue("500", "SITE-2")]
        digests = [self.run_snapshot(rows)[1]["issue_ids_sha256"] for rows in (first, list(reversed(first)))]
        self.assertEqual(digests[0], digests[1])

    def test_bundle_returns_requested_event_count(self):
        server = ThreadingHTTPServer(("127.0.0.1", 0), SentryHandler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        env = dict(os.environ)
        env["SENTRY_AUTH_TOKEN"] = "test-token"
        env["SENTRY_URL"] = f"http://127.0.0.1:{server.server_port}"
        script = Path(__file__).with_name("sentry_api.py")
        try:
            result = subprocess.run(
                [
                    sys.executable,
                    str(script),
                    "--org",
                    "test",
                    "bundle",
                    "--project",
                    "site",
                    "--issue",
                    "1",
                    "--events",
                    "1",
                ],
                capture_output=True,
                check=False,
                env=env,
                text=True,
            )
        finally:
            server.shutdown()
            server.server_close()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(json.loads(result.stdout)["events"]), 1)

    def test_bulk_bundle_writes_resumable_manifest(self):
        server = ThreadingHTTPServer(("127.0.0.1", 0), SentryHandler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        with tempfile.TemporaryDirectory() as directory:
            snapshot = Path(directory) / "snapshot.json"
            snapshot.write_text(
                json.dumps(
                    {
                        "org": "test",
                        "project": "site",
                        "issues": [{"id": "1", "short_id": "TEST-1"}],
                    }
                )
            )
            output = Path(directory) / "bundles"
            env = dict(os.environ)
            env["SENTRY_AUTH_TOKEN"] = "test-token"
            env["SENTRY_URL"] = f"http://127.0.0.1:{server.server_port}"
            try:
                result = subprocess.run(
                    [
                        sys.executable,
                        str(Path(__file__).with_name("sentry_api.py")),
                        "--org",
                        "test",
                        "bulk-bundles",
                        "--project",
                        "site",
                        "--snapshot",
                        str(snapshot),
                        "--output",
                        str(output),
                    ],
                    capture_output=True,
                    check=False,
                    env=env,
                    text=True,
                )
            finally:
                server.shutdown()
                server.server_close()
            self.assertEqual(result.returncode, 0, result.stderr)
            manifest = json.loads((output / "manifest.json").read_text())
            self.assertEqual(list(manifest["completed"]), ["1"])
            self.assertEqual(json.loads((output / "1.json").read_text())["project"], "site")


    def run_resolve(self, *arguments):
        SentryHandler.writes = []
        server = ThreadingHTTPServer(("127.0.0.1", 0), SentryHandler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        env = dict(os.environ)
        env["SENTRY_AUTH_TOKEN"] = "test-token"
        env["SENTRY_URL"] = f"http://127.0.0.1:{server.server_port}"
        try:
            return subprocess.run(
                [
                    sys.executable,
                    str(Path(__file__).with_name("sentry_api.py")),
                    "--org",
                    "test",
                    "resolve",
                    "--project",
                    "site",
                    *arguments,
                ],
                capture_output=True,
                check=False,
                env=env,
                text=True,
            )
        finally:
            server.shutdown()
            server.server_close()

    def test_resolve_reports_the_plan_and_writes_nothing_without_apply(self):
        result = self.run_resolve("--issue", "1", "--in-next-release")
        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)
        self.assertFalse(payload["applied"])
        self.assertEqual(payload["would_resolve"], ["1"])
        self.assertEqual(payload["mode"], "in-next-release")
        self.assertEqual(SentryHandler.writes, [])

    def test_resolve_apply_sends_in_next_release(self):
        result = self.run_resolve("--issue", "1", "--in-next-release", "--apply")
        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)
        self.assertEqual(payload["resolved"], ["1"])
        self.assertEqual(len(SentryHandler.writes), 1)
        path, body = SentryHandler.writes[0]
        self.assertIn("id=1", path)
        self.assertEqual(body["status"], "resolved")
        self.assertEqual(body["statusDetails"], {"inNextRelease": True})

    def test_resolve_apply_sends_the_named_release(self):
        result = self.run_resolve("--issue", "1", "--in-release", "live", "--apply")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(
            SentryHandler.writes[0][1]["statusDetails"], {"inRelease": "live"}
        )

    def test_resolve_rejects_a_release_the_project_does_not_hold(self):
        result = self.run_resolve("--issue", "1", "--in-release", "other", "--apply")
        self.assertEqual(result.returncode, 1)
        self.assertIn("not associated with project site", result.stderr)
        self.assertEqual(SentryHandler.writes, [])

    def test_resolve_skips_an_issue_already_resolved(self):
        result = self.run_resolve("--issue", "2", "--in-next-release", "--apply")
        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)
        self.assertEqual(payload["already_resolved"], ["2"])
        self.assertEqual(payload["would_resolve"], [])
        self.assertEqual(SentryHandler.writes, [])

    def test_resolve_rejects_an_issue_from_a_different_project(self):
        result = self.run_resolve("--issue", "3", "--in-next-release", "--apply")
        self.assertEqual(result.returncode, 1)
        self.assertIn("does not belong to project site", result.stderr)
        self.assertEqual(SentryHandler.writes, [])

    def test_resolve_rejects_a_non_numeric_issue(self):
        result = self.run_resolve("--issue", "TEST-1", "--in-next-release", "--apply")
        self.assertEqual(result.returncode, 1)
        self.assertIn("numeric issue ID", result.stderr)
        self.assertEqual(SentryHandler.writes, [])


class SentryCliCommandTest(unittest.TestCase):
    # @sentry/cli 4 ships two binaries, so pnpm dlx must name `sentry`.
    def test_fallback_runs_the_4x_sentry_binary(self):
        import importlib.util
        from unittest import mock

        spec = importlib.util.spec_from_file_location("sentry_api_under_test", Path(__file__).with_name("sentry_api.py"))
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("SENTRY_CLI_COMMAND", None)
            self.assertEqual(module.sentry_cli_command(), ["pnpm", "dlx", "--silent", "--package=@sentry/cli@4", "sentry"])


if __name__ == "__main__":
    unittest.main()

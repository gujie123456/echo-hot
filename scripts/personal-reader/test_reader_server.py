"""A bookmarked reader survives relaunch and never opens an unrelated local service."""
import contextlib
from datetime import datetime, timezone
from concurrent.futures import ThreadPoolExecutor, TimeoutError as Waiting
import errno
import fcntl
import json
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import socket
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from urllib.parse import quote

import run
import reader_server
from reader_server import ensure_reader, is_reader, reader_key, stop_reader


class UpdateHistoryTest(unittest.TestCase):
    def batch(self, checked, scored, error=False):
        return {"checkedAt": checked, "channels": [
            {"status": "error" if error else "ok", "lastAttemptAt": checked},
            {"status": "ok", "lastAttemptAt": "2026-11-20T12:00:00+08:00"},
            {"status": "ok", "refreshMode": "verified", "lastAttemptAt": checked}],
            "selection": {"checkedAt": checked, "scoredAt": scored, "stage": "complete",
                          "results": [{"status": "unscored" if error else "below_threshold"}]}}

    def record(self, data, started, observed, interrupted=None):
        run.record_update(data, datetime.fromisoformat(started), datetime.fromisoformat(observed), interrupted)
        return json.loads((run.STATE / "update-history.json").read_text())["days"]

    def test_failure_recovery_and_later_failure_keep_both_observations(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(run, "STATE", Path(tmp)):
            for hour, failed in [(10, True), (12, False), (14, True)]:
                at = f"2026-11-21T{hour}:00:00+08:00"
                done = f"2026-11-21T{hour}:05:00+08:00"
                rows = self.record(self.batch(at, done, failed), at, done)
                self.assertEqual(len(rows), 1)
                if hour == 12:
                    self.assertEqual(rows[0]["latest"]["state"], "complete")
                    self.assertEqual(rows[0]["lastIssue"]["observedAt"], "2026-11-21T10:05:00+08:00")
            day = rows[0]
            self.assertEqual(day["latest"]["state"], "source_interrupted")
            self.assertEqual(day["lastComplete"]["observedAt"], "2026-11-21T12:05:00+08:00")
            self.assertEqual(day["lastIssue"], day["latest"])
            self.assertEqual((day["latest"]["channels"], day["latest"]["readChannels"], day["latest"]["failedChannels"]), (2, 1, 1))

    def test_midnight_uses_actual_completion_day_without_refreshing_an_old_snapshot(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(run, "STATE", Path(tmp)):
            started = "2026-11-21T15:59:00+00:00"
            finished = "2026-11-21T16:01:00+00:00"
            data = self.batch(started, finished)
            rows = self.record(data, started, finished)
            self.assertEqual(rows[0]["day"], "2026-11-22")
            before = (run.STATE / "update-history.json").read_bytes()
            self.record(data, "2026-11-23T09:00:00+08:00", "2026-11-23T09:00:05+08:00")
            self.assertEqual((run.STATE / "update-history.json").read_bytes(), before)
            # A real later scoring retry can be recorded, but it did not read any source again.
            data["selection"]["scoredAt"] = "2026-11-23T09:05:00+08:00"
            rows = self.record(data, "2026-11-23T09:00:00+08:00", "2026-11-23T09:05:00+08:00")
            self.assertEqual((rows[0]["day"], rows[0]["latest"]["readChannels"]), ("2026-11-23", 0))
            self.assertEqual(rows[0]["latest"]["batchCheckedAt"], started)

    def test_collecting_and_scoring_failures_are_not_successes(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(run, "STATE", Path(tmp)):
            at = "2026-11-21T10:00:00+08:00"
            rows = self.record(None, at, at, "collection")
            self.assertEqual(rows[0]["latest"]["interrupted"], "collection")
            self.assertIsNone(rows[0]["lastComplete"])
            data = self.batch(at, at)
            data["selection"] = {"status": "failed"}
            rows = self.record(data, at, "2026-11-21T10:10:00+08:00")
            self.assertEqual(rows[0]["latest"]["state"], "scoring_incomplete")
            self.assertIsNone(rows[0]["lastComplete"])

    def test_fast_batch_does_not_round_observation_before_the_collected_material(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(run, "STATE", Path(tmp)):
            checked = "2026-11-21T10:00:00.200+08:00"
            data = self.batch(checked, "2026-11-21T10:00:00.500+08:00")
            rows = self.record(data, "2026-11-21T10:00:00.100+08:00", "2026-11-21T10:00:00.800+08:00")
            self.assertGreater(datetime.fromisoformat(rows[0]["latest"]["observedAt"]), datetime.fromisoformat(checked))

    def test_refresh_records_a_collector_failure_before_propagating_it(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(run, "STATE", Path(tmp)), \
             patch.object(run, "SNAPSHOT", Path(tmp) / "subscriptions.json"), \
             patch.object(run.subprocess, "run", side_effect=OSError("fixture collector interrupted")):
            with self.assertRaisesRegex(OSError, "fixture collector interrupted"):
                run.refresh()
            row = json.loads((Path(tmp) / "update-history.json").read_text())["days"][0]
            self.assertEqual(row["latest"]["interrupted"], "collection")
            self.assertIsNone(row["lastComplete"])

    def test_history_failure_does_not_block_the_daily_archive_or_reader_page(self):
        for failure in ("damaged", "write-failed"):
            with self.subTest(failure=failure), tempfile.TemporaryDirectory() as tmp:
                state = Path(tmp)
                history = state / "update-history.json"
                before = "damaged JSON" if failure == "damaged" else '{"version":1,"days":[]}'
                history.write_text(before)
                checked = "2026-11-21T10:00:00+08:00"
                done = "2026-11-21T10:05:00+08:00"
                payload = {"checkedAt":checked,"rules":{},"channels":[{"source":"Fixture","name":"Fixture", "items":[],
                           "status":"ok","lastAttemptAt":checked}]}
                selection = {"checkedAt":checked,"scoredAt":done,"stage":"complete","results":[]}
                original_write = run.atomic_write
                def writer(path, write):
                    if path == history and failure == "write-failed":
                        raise OSError("fixture storage failure")
                    return original_write(path, write)
                with patch.object(run,"STATE",state), patch.object(run,"SNAPSHOT",state/"subscriptions.json"), \
                     patch.object(run,"datetime",wraps=datetime) as clock, \
                     patch.object(run.subprocess,"run",return_value=SimpleNamespace(stdout=json.dumps(payload))) as process, \
                     patch.object(run,"update_selection",return_value=selection), patch.object(run,"render_snapshot") as render, \
                     patch.object(run,"atomic_write",side_effect=writer), patch("builtins.print") as output:
                    clock.now.side_effect = [datetime.fromisoformat(checked),datetime.fromisoformat(done)]
                    result = run.refresh()
                    self.assertEqual(result["selection"], selection)
                    self.assertTrue(any("retain-dailies.ts" in str(call.args[0]) for call in process.call_args_list))
                    render.assert_called_once()
                    self.assertTrue(any("每日更新记录未保存" in str(call.args[0]) for call in output.call_args_list))
                self.assertEqual(history.read_text(), before)


class ReaderServerTest(unittest.TestCase):
    def test_loopback_reader_does_not_wait_for_reverse_dns(self):
        with patch.object(socket, "getfqdn", side_effect=AssertionError("unexpected reverse lookup")):
            with reader_server.open_reader_server(0) as server:
                self.assertEqual(server.server_name, "127.0.0.1")
                self.assertEqual(server.server_port, server.socket.getsockname()[1])
                self.assertGreater(server.server_port, 0)

    def test_rebind_retries_only_a_temporarily_busy_port(self):
        busy = OSError(errno.EADDRINUSE, "busy")
        with patch.object(reader_server, "ReaderServer", side_effect=[busy, busy, "ready"]) as bind:
            self.assertEqual(reader_server.open_reader_server(18573), "ready")
            self.assertEqual(bind.call_count, 3)
            for args, _ in bind.call_args_list:
                self.assertEqual(args[0], ("127.0.0.1", 18573))
        with patch.object(reader_server, "ReaderServer", side_effect=PermissionError()) as bind:
            with self.assertRaises(PermissionError):
                reader_server.open_reader_server(18573)
            self.assertEqual(bind.call_count, 1)

    def test_private_page_can_be_reopened_after_restart(self):
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp) / "personal-reader"
            state.mkdir()
            with contextlib.closing(socket.socket()) as sock:
                sock.bind(("127.0.0.1", 0))
                port = sock.getsockname()[1]
            key = reader_key(state)
            prefix = "/private/" + key
            page = prefix + "/personal-reader/index.html"

            def get(path, headers=None):
                conn = HTTPConnection("127.0.0.1", port, timeout=2)
                try:
                    conn.request("GET", path, headers=headers or {})
                    reply = conn.getresponse()
                    return reply.status, reply.read(), reply.headers
                finally:
                    conn.close()

            proc = ensure_reader(state, port)
            try:
                self.assertTrue(is_reader(key, port))
                self.assertFalse(is_reader("1" * 32, port))
                self.assertEqual(get(page)[0], 200)
                (state / "index.html").write_bytes(b"<h1>local only</h1>")
                (state / "scores.json").write_text('{"private":true}')
                (state / "条目.csv").write_text("local sample")
                self.assertIsNone(ensure_reader(state, port))
                status, content, headers = get(page)
                self.assertEqual((status, content), (200, b"<h1>local only</h1>"))
                self.assertEqual(headers["X-Frame-Options"], "DENY")
                self.assertEqual(get(prefix + "/personal-reader/" + quote("条目.csv"))[0], 200)
                for path, extra in [(page, {"Host": "outside.example"}), (page, {"Sec-Fetch-Site": "cross-site"}),
                                    (page, {"Origin": "https://outside.example"}), ("/personal-reader/index.html", {}),
                                    (prefix + "/personal-reader/scores.json", {}), (prefix + "/personal-reader/../reader-key", {})]:
                    with self.subTest(path=path, headers=extra):
                        self.assertEqual(get(path, extra)[0], 404)
                stop_reader(state, port)
                proc.wait(timeout=3)
                self.assertFalse(is_reader(key, port))
                proc = ensure_reader(state, port)
                self.assertEqual(get(page)[1], content)
            finally:
                stop_reader(state, port)
                proc.wait(timeout=3)

    def test_relaunch_keeps_one_watcher_after_an_inflight_refresh_finishes(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(run, "STATE", Path(tmp)):
            path = run.STATE / "watch.lock"
            with path.open("a") as old, path.open("a") as new, path.open("a") as second_click:
                fcntl.flock(old, fcntl.LOCK_EX)
                run.stop_watch()
                with ThreadPoolExecutor(max_workers=1) as pool:
                    started = threading.Event()

                    def reopen():
                        with run.control_lock():
                            started.set()
                            return run.claim_watch(new)

                    waiting = pool.submit(reopen)
                    try:
                        self.assertTrue(started.wait(timeout=2))
                        with self.assertRaises(Waiting):
                            waiting.result(timeout=0.1)
                    finally:
                        fcntl.flock(old, fcntl.LOCK_UN)
                    self.assertTrue(waiting.result(timeout=3))
                self.assertFalse((run.STATE / "stop-requested").exists())
                self.assertFalse(run.claim_watch(second_click))

    def test_only_the_short_flash_directory_refreshes_hourly(self):
        checked = "2026-11-21T20:00:00+08:00"
        base = {"lastAttemptAt": checked, "status": "ok"}
        flash = dict(base, feedUrl="https://www.ebrun.com/newest/")
        self.assertEqual(run.next_source_check(flash).isoformat(), "2026-11-21T21:00:00+08:00")
        self.assertEqual(run.next_source_check(dict(base, feedUrl="https://www.ebrun.com/label/365126")).isoformat(), "2026-11-22T20:00:00+08:00")
        self.assertEqual(run.next_source_check(dict(flash, status="error")).isoformat(), "2026-11-21T20:30:00+08:00")
        self.assertEqual(run.next_source_check(dict(base, status="error")).isoformat(), "2026-11-21T20:30:00+08:00")

    def test_refresh_failures_are_visible_and_the_watcher_checks_again(self):
        self.assertIsNone(run.scoring_failure({"stage": "complete", "results": [{"status":"historical"}]}))
        self.assertIsNone(run.scoring_failure({"status":"unavailable", "reason":"模型尚未安装"}))
        self.assertEqual(run.scoring_failure({"status":"failed", "reason":"评分中断"}), "评分中断")
        self.assertIn("1 篇", run.scoring_failure({"stage":"complete", "results":[{"status":"failed"}]}))
        with tempfile.TemporaryDirectory() as tmp, patch.object(run, "STATE", Path(tmp)):
            for outcome in [OSError("暂时无法读取"), {"channels":[{"status":"ok","lastAttemptAt":datetime.now(timezone.utc).isoformat()}],
                                              "selection":{"status":"failed","reason":"评分中断"}},
                            {"channels":[{"status":"error","lastAttemptAt":datetime.now(timezone.utc).isoformat()}],
                             "selection":{"stage":"complete","results":[]}}]:
                def stop_after_schedule(_):
                    (run.STATE / "stop-requested").touch()
                with patch.object(run, "refresh", side_effect=[outcome]), patch.object(run, "show"), \
                     patch.object(run.time, "sleep", side_effect=stop_after_schedule), patch("builtins.print") as log:
                    run.watch(False)
                    next_at = next(c.args[1] for c in log.call_args_list if c.args[0] == "下次个人订阅检查：")
                    wait = (datetime.fromisoformat(next_at) - datetime.now(timezone.utc)).total_seconds()
                    self.assertTrue(1790 <= wait <= 1800)

    def test_unrelated_process_owning_port_is_preserved(self):
        class OtherService(BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b"another site")

            def log_message(self, *args):
                pass

        with tempfile.TemporaryDirectory() as tmp, ThreadingHTTPServer(("127.0.0.1", 0), OtherService) as other:
            state = Path(tmp)
            thread = threading.Thread(target=other.serve_forever, daemon=True)
            thread.start()
            try:
                with self.assertRaisesRegex(RuntimeError, "本机端口"):
                    ensure_reader(state, other.server_port)
                stop_reader(state, other.server_port)
                self.assertTrue(thread.is_alive())
            finally:
                other.shutdown()
                thread.join()

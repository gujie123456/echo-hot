"""Lifecycle tests with disposable files, no LaunchAgents or running site."""
import fcntl
from io import BytesIO
import json
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import Mock, patch
from urllib.error import HTTPError

import migrate
from open import active_project, entrypoint


class MigrationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.source = self.root / "author"
        self.support = self.root / "support"
        self.project = self.support / "project"
        self.original = self.source / ".data"
        self.target = self.project / ".data"
        for folder in (self.original, self.target):
            for name in ("personal-reader", "formal-publication", "personal-reader-model"):
                (folder / name).mkdir(parents=True)
        (self.project / ".release.json").write_text(json.dumps({"source": str(self.source)}))
        self.old_formal = self.original / "formal-publication"
        self.old_pg = self.old_formal / "pg"
        (self.old_pg / "pg_tblspc").mkdir(parents=True)
        (self.old_pg / "PG_VERSION").write_text("17")
        (self.original / "personal-reader/scores.json").write_text("retained")
        for folder in (self.original, self.target):
            (folder / "personal-reader-model/existing.gguf").write_bytes(b"model")
        old_settings = {"root": str(self.source), "database": "echo_formal_publication", "pgPort": 56813,
                        "modelPath": str(self.original / "personal-reader-model/existing.gguf"), "secret": "existing-test-secret"}
        (self.old_formal / "runtime.json").write_text(json.dumps(old_settings))
        for name in migrate.STATE_DIRS:
            (self.target / name).rmdir()

    def test_copies_data_and_reconnects_existing_launchers_without_altering_original_settings(self):
        original = json.loads((self.old_formal / "runtime.json").read_text())
        self.assertEqual(active_project(self.source, self.support), self.source)
        with patch.object(migrate, "clone_directory", side_effect=shutil.copytree):
            migrate.copy_stopped(self.source, migrate.verified_project(self.source, self.support))
        copied = json.loads((self.target / "formal-publication/runtime.json").read_text())
        self.assertEqual(copied, {**original, "root": str(self.project),
            "modelPath": str(self.target / "personal-reader-model/existing.gguf")})
        self.assertEqual((self.target / "personal-reader/scores.json").read_text(), "retained")
        with patch.object(migrate, "assert_web_ready"):
            migrate.connect(self.source, self.support, self.project)
        self.assertEqual(active_project(self.source, self.support), self.project)
        transfer = json.loads((self.support / "active.json").read_text())
        self.assertEqual(json.loads((Path(transfer["backup"]) / "formal-publication/runtime.json").read_text()), original)
        self.assertTrue((self.original / "personal-reader").is_symlink())
        self.assertIn("59255", entrypoint("web", [], self.project))
        self.assertIn("--stop", entrypoint("reader", ["--stop"], self.project))

    def test_refuses_a_live_database_or_watch_lock_without_copying_any_data(self):
        running = self.old_pg / "postmaster.pid"
        running.write_text("existing")
        with self.assertRaisesRegex(RuntimeError, "数据库仍在运行"):
            migrate.copy_stopped(self.source, self.project)
        running.unlink()
        with (self.original / "personal-reader/watch.lock").open("a") as handle:
            fcntl.flock(handle, fcntl.LOCK_EX)
            with self.assertRaisesRegex(RuntimeError, "仍在处理"):
                migrate.copy_stopped(self.source, self.project)
        self.assertFalse((self.target / "personal-reader").exists())
        self.assertFalse((self.target / "formal-publication").exists())

    def test_delivery_requires_the_expected_commit_even_when_the_readers_are_healthy(self):
        running = "1" * 40
        requested = "2" * 40
        (self.project / ".release.json").write_text(json.dumps({"source": str(self.source), "commit": running}))
        with patch.object(migrate, "assert_web_ready") as readback:
            with self.assertRaisesRegex(RuntimeError, "运行版本与待验收版本不一致"):
                migrate.verify_web(self.source, self.support, requested)
            readback.assert_not_called()
            self.assertEqual(migrate.verify_web(self.source, self.support, running), running)
            readback.assert_called_once_with(self.project, running)

    def reader_responses(self, release=None):
        (self.target / "formal-publication").mkdir()
        (self.target / "local-preview").mkdir()
        (self.target / "formal-publication/runtime.json").write_text(json.dumps({"webPort": 56815}))
        (self.target / "local-preview/current.json").write_text(json.dumps({
            "origin": "http://127.0.0.1:59255",
            "session": str(self.target / "local-preview/session"),
        }))
        private = "http://127.0.0.1:59255"
        formal = "http://127.0.0.1:56815"
        heading = '<h2 id="desk-news-heading">经营精选</h2>'
        daily = '<a href="/daily">日报</a>'
        original = '<a href="/platform-originals?range=week">原文</a>'
        retail = '<a href="/retail-desks">新闻原文</a>'
        marker = f'<meta name="aihot-release" content="{release}">' if release is not None else ""
        archive = '<a href="/daily/archive">往期日报</a>'
        pages = {
            private + "/": heading + daily + original,
            formal + "/": heading + daily,
            private + "/daily": archive + original + retail + "<h1>电商日报</h1>",
            formal + "/daily": archive + "<h1>电商日报 · 2026 年 11 月 24 日<span>电商日报</span></h1>",
            private + "/platform-originals": "<h1>平台原文</h1>",
            private + "/retail-desks": "<h1>媒体原文</h1>",
        }
        catalogs = {
            private + "/api/site/retail-desks": {"section": "retail", "items": []},
            private + "/api/site/platform-originals": {"platforms": ["京东"], "channels": [], "items": []},
        }
        health = {"ok": True, "release": release or "dev"}
        responses = {url: marker + page for url, page in pages.items()}
        responses.update(catalogs)
        responses.update({origin + "/api/health": health for origin in (private, formal)})
        return private, formal, responses

    def readback(self, responses):
        def response(url, timeout):
            body = responses.get(url, 404)
            if isinstance(body, int):
                raise HTTPError(url, body, "test response", {}, BytesIO())
            is_html = isinstance(body, str)
            content = BytesIO((body if is_html else json.dumps(body)).encode())
            content.status = 200
            content.headers = {"Content-Type": "text/html" if is_html else "application/json"}
            return content
        return patch.object(migrate.urllib.request, "build_opener", return_value=Mock(open=response))

    def test_health_checks_both_reader_pages_and_protects_the_private_routes(self):
        private, formal, responses = self.reader_responses()
        heading = '<h2 id="desk-news-heading">经营精选</h2>'
        daily = '<a href="/daily">日报</a>'
        heading_daily = "<h1>电商日报</h1>"
        original = '<a href="/platform-originals">原文</a>'
        for changed_url, changed_value, error in (
            (None, None, None),
            (formal + "/", daily, "首页缺少经营精选"),
            (private + "/", heading + daily, "个人版首页或日报缺少原文"),
            (private + "/daily", heading_daily + original, "个人版首页或日报缺少原文"),
            (formal + "/daily", heading_daily + original, "发布版首页或日报展示"),
            (formal + "/daily", responses[formal + "/"], "日报缺少正文标题"),
            (private + "/platform-originals", 404, "404"),
            (formal + "/platform-originals", "<h1>私有页面</h1>", "发布版私有入口"),
            (formal + "/api/site/platform-originals", 302, "发布版私有入口"),
            (formal + "/api/site/retail-desks", {"section": "retail", "items": []}, "发布版私有入口"),
            (private + "/api/site/retail-desks", {"ok": True}, "个人版没有接通"),
            (private + "/api/site/platform-originals", {"section": "retail", "items": []}, "个人版没有接通"),
            (private + "/api/site/platform-originals", {"platforms": ["京东"], "channels": [], "items": None}, "个人版没有接通"),
        ):
            with self.subTest(url=changed_url, value=changed_value):
                with self.readback({**responses, changed_url: changed_value}):
                    if error:
                        with self.assertRaisesRegex(RuntimeError, error):
                            migrate.assert_web_ready(self.project)
                    else:
                        migrate.assert_web_ready(self.project)

    def test_daily_accepts_pending_and_no_issue_without_archive_links(self):
        private, formal, responses = self.reader_responses()
        with self.readback({
            **responses,
            private + "/daily": '<h1>电商日报</h1><h2>还没有发布电商日报</h2>'
                                '<a href="/platform-originals">公告</a><a href="/retail-desks">原文</a>',
            formal + "/daily": '<section aria-label="本期已入选"><h1>电商日报</h1></section>',
        }):
            migrate.assert_web_ready(self.project)

    def test_verify_rejects_stale_api_or_rendered_document_in_either_mode(self):
        expected = "1" * 40
        stale = "2" * 40
        (self.project / ".release.json").write_text(json.dumps({"source": str(self.source), "commit": expected}))
        private, formal, responses = self.reader_responses(expected)
        with self.readback(responses):
            self.assertEqual(migrate.verify_web(self.source, self.support, expected), expected)
        for origin in (private, formal):
            for path, body in (
                ("/api/health", {"ok": True, "release": stale}),
                ("/api/health", {"ok": True}),
                ("/", responses[origin + "/"].replace(expected, stale)),
                ("/daily", responses[origin + "/daily"].replace('name="aihot-release"', 'name="unrelated"')),
            ):
                with self.subTest(origin=origin, path=path):
                    with self.readback({**responses, origin + path: body}):
                        with self.assertRaisesRegex(RuntimeError, "运行版本"):
                            migrate.verify_web(self.source, self.support, expected)

    def test_automatic_readback_checks_new_releases_and_allows_legacy_rollback(self):
        commit = "1" * 40
        manifest = self.project / ".release.json"
        private, formal, responses = self.reader_responses()
        legacy = {"source": str(self.source), "commit": commit}
        with self.readback(responses):
            manifest.write_text(json.dumps(legacy))
            self.assertEqual(migrate.verify_web(self.source, self.support), commit)
            manifest.write_text(json.dumps({**legacy, "readerReleaseIdentity": True}))
            with self.assertRaisesRegex(RuntimeError, "运行版本"):
                migrate.assert_web_ready(self.project)


if __name__ == "__main__":
    unittest.main()

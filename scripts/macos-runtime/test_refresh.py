"""Refresh a disposable Git fixture; never access real jobs, data, models or servers."""
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import jobs
import refresh
import release


class Services:
    def __init__(self, project):
        self.project = project
        self.events = []
        self.fail_health = False
        self.fail_start = False

    def stop(self):
        self.events.append("stop")
        for name in refresh.FLAGS:
            (self.project / ".data" / name).touch()

    def start(self):
        self.events.append("start:" + (self.project / "app.txt").read_text())
        for name in refresh.FLAGS[:2]:
            if not (self.project / ".data" / name).exists():
                raise AssertionError("scoring must remain paused during startup")
        if self.fail_start:
            self.fail_start = False
            raise RuntimeError("simulated startup failure")

    def health(self):
        self.events.append("health")
        if self.fail_health:
            self.fail_health = False
            raise RuntimeError("simulated health failure")


class RefreshTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="echo-refresh-test-")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.source = self.root / "source"
        self.support = self.root / "support"
        self.project = self.support / "project"
        self.source.mkdir()
        for command in (("init", "-q"), ("config", "user.name", "Isolated test"),
                        ("config", "user.email", "isolated@example.test")):
            self.git(*command)
        self.write_source("app.txt", "original")
        self.write_source("database/migrations/0001.sql", "original schema")
        for name in ("public-sources/local.py", "personal-reader/run.py", "local-preview/start.py"):
            self.write_source("scripts/" + name, "# test stub\n")
        self.base = self.commit()
        shutil.copytree(self.source, self.project, ignore=shutil.ignore_patterns(".git"))
        self.data = self.project / ".data"
        for name in ("formal-publication/pg", "personal-reader", "personal-reader-model"):
            (self.data / name).mkdir(parents=True)
        for name in (release.NODE, release.POSTGRES, "npm-cache"):
            tool = self.data / "tools" / name
            tool.mkdir(parents=True)
            (tool / "fixture").write_text("isolated tool")
        self.secret = self.data / "formal-publication/runtime.json"
        self.secret.write_text(json.dumps({"password": "keep-exactly", "webPort": 56815}))
        self.scores = self.data / "personal-reader/scores.json"
        self.scores.write_text('{"retained": true}')
        (self.data / "formal-publication/pg/PG_VERSION").write_text("17")
        (self.project / ".env").write_bytes(b"LOCAL_SECRET=keep-exactly\n")
        self.original_secret = self.secret.read_bytes()
        self.original_id = refresh.identity(self.data)
        self.release_metadata(self.project, self.base)
        self.configs = jobs.render(self.project, Path(sys.executable))
        self.agents = self.root / "LaunchAgents"
        self.control = Services(self.project)
        self.actions = []
        self.own_patch("snapshot_jobs", return_value=self.configs)
        clone = patch.object(release, "clone_directory", side_effect=shutil.copytree)
        clone.start()
        self.addCleanup(clone.stop)
        build = patch.object(release, "build", side_effect=self.build)
        self.build_mock = build.start()
        self.addCleanup(build.stop)

    def own_patch(self, name, **kwargs):
        mock = patch.object(refresh, name, **kwargs)
        result = mock.start()
        self.addCleanup(mock.stop)
        return result

    def git(self, *args):
        return subprocess.check_output(["/usr/bin/git", "-C", str(self.source), *args], text=True).strip()

    def write_source(self, name, content):
        path = self.source / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)

    def commit(self):
        self.git("add", ".")
        self.git("commit", "-qm", "fixture")
        return self.git("rev-parse", "HEAD")

    def release_metadata(self, project, commit):
        (project / ".release.json").write_text(json.dumps({"source": str(self.source), "commit": commit}))

    def build(self, stage):
        self.assertFalse((stage / ".env").exists())
        self.assertFalse((stage / ".data/formal-publication").exists())
        self.assertFalse((stage / ".data/personal-reader-model").exists())
        (stage / "apps/web/build/server").mkdir(parents=True)
        (stage / "apps/web/build/server/index.js").write_text("built code")
        (stage / ".data/build.log").write_text("isolated build passed")

    def new_stage(self):
        self.write_source("app.txt", "committed update")
        self.head = self.commit()
        self.write_source("app.txt", "uncommitted edit must stay private")
        return refresh.stage_release(self.source, self.support)

    def manager(self, action, configurations, agents):
        self.assertEqual(configurations, self.configs)
        self.assertEqual(agents, self.agents)
        self.actions.append(action)

    def apply(self, stage):
        return refresh.apply_release(self.source, self.support, stage, self.agents,
                                     controller=self.control, manager=self.manager)

    def assert_data_preserved(self):
        self.assertEqual(refresh.identity(self.data), self.original_id)
        self.assertEqual(self.secret.read_bytes(), self.original_secret)
        self.assertEqual(self.scores.read_text(), '{"retained": true}')
        self.assertEqual((self.project / ".env").read_bytes(), b"LOCAL_SECRET=keep-exactly\n")
        self.assertTrue((self.data / "formal-publication/pg/PG_VERSION").is_file())

    def test_stages_only_committed_head_without_live_data_or_secrets(self):
        stage = self.new_stage()
        self.assertEqual((stage / "app.txt").read_text(), "committed update")
        manifest = json.loads((stage / ".release.json").read_text())
        self.assertEqual(manifest["commit"], self.head)
        self.assertIs(manifest.get("readerReleaseIdentity"), True)
        self.assertFalse((stage / ".data").exists())
        self.assertFalse((stage / ".env").exists())
        self.assertEqual(self.actions, [])
        self.assertEqual((self.project / "app.txt").read_text(), "original")
        self.assert_data_preserved()

    def test_success_keeps_same_data_and_configurations_with_old_code_backup(self):
        original_flag = self.data / refresh.FLAGS[0]
        original_flag.write_bytes(b"previously paused\n")
        stage = self.new_stage()
        result = self.apply(stage)
        self.assertEqual(self.actions, ["uninstall", "install"])
        self.assertEqual((self.project / "app.txt").read_text(), "committed update")
        self.assertEqual((Path(result["previous"]) / "app.txt").read_text(), "original")
        self.assertFalse((Path(result["previous"]) / ".data").exists())
        self.assert_data_preserved()
        self.assertEqual(original_flag.read_bytes(), b"previously paused\n")
        self.assertFalse((self.data / refresh.FLAGS[1]).exists())
        self.assertEqual(json.loads(Path(result["record"]).read_text())["phase"], "complete")
        self.assertFalse((self.support / "refresh-pending.json").exists())

    def test_start_failure_restores_old_code_data_and_jobs(self):
        stage = self.new_stage()
        self.control.fail_start = True
        with self.assertRaisesRegex(RuntimeError, "已恢复原代码"):
            self.apply(stage)
        self.assertEqual((self.project / "app.txt").read_text(), "original")
        self.assert_data_preserved()
        self.assertIn("start:original", self.control.events)
        self.assertEqual(self.actions[-1], "install")
        self.assertFalse((self.support / "refresh-pending.json").exists())
        self.assertFalse((self.data / refresh.FLAGS[0]).exists())

    def test_health_failure_stops_new_jobs_before_restoring_old_code(self):
        stage = self.new_stage()
        self.control.fail_health = True
        with self.assertRaisesRegex(RuntimeError, "已恢复原代码"):
            self.apply(stage)
        self.assertEqual(self.actions, ["uninstall", "install", "uninstall", "install"])
        self.assertEqual((self.project / "app.txt").read_text(), "original")
        self.assert_data_preserved()

    def test_start_uses_active_controllers_and_environment_after_switch_and_rollback(self):
        formal_path = self.project / "scripts/public-sources/local.py"
        reader_path = self.project / "scripts/personal-reader/reader_server.py"
        formal_calls, reader_calls = self.data / "formal-calls", self.data / "reader-calls"
        self.secret.write_text(json.dumps({"root": str(self.project), "database": "echo_formal_publication"}))
        manifest = self.project / ".release.json"
        legacy = json.loads(manifest.read_text())

        def active_code(label, release=None):
            environment = {"from": label}
            if release:
                environment["AIHOT_RELEASE"] = release
            formal_path.write_text(
                "from pathlib import Path\n"
                f"def environment(*args): return {environment!r}\n"
                "def initialize(runtime, env, node, pg, existing):\n"
                f"    with Path({str(formal_calls)!r}).open('a') as log: print(env, file=log)\n")
            reader_path.write_text(
                "from pathlib import Path\n"
                "def ensure_reader(data):\n"
                f"    with Path({str(reader_calls)!r}).open('a') as log: print({label!r}, file=log)\n")

        active_code("legacy")
        control = refresh.Services(self.project)
        updated = "1" * 40
        active_code("updated", updated)
        manifest.write_text(json.dumps({**legacy, "commit": updated, "readerReleaseIdentity": True}))
        control.start()
        active_code("legacy")
        manifest.write_text(json.dumps(legacy))
        control.start()
        self.assertEqual(formal_calls.read_text().splitlines(), [
            str({"from": "updated", "AIHOT_RELEASE": updated}), str({"from": "legacy"}),
        ])
        self.assertEqual(reader_calls.read_text().splitlines(), ["updated", "legacy"])

    def test_delayed_initial_jobs_finish_while_pause_flags_still_exist(self):
        stage = self.new_stage()
        polls = {label: 0 for label in jobs.LABELS[:2]}

        def delayed(label):
            for name in refresh.FLAGS[:2]:
                self.assertTrue((self.data / name).exists())
            polls[label] += 1
            if polls[label] == 1:
                return "state = not running\nruns = 0\nlast exit code = (never exited)\n"
            if polls[label] == 2:
                return "state = running\nruns = 1\n"
            return "state = not running\nruns = 1\nlast exit code = 0\n"

        self.control.health = refresh.wait_paused_jobs
        with patch.object(jobs, "loaded", delayed), patch.object(refresh.time, "sleep"):
            self.apply(stage)
        self.assertTrue(all(count >= 3 for count in polls.values()))
        self.assertFalse((self.data / refresh.FLAGS[0]).exists())
        self.assertFalse((self.data / refresh.FLAGS[1]).exists())
        self.assert_data_preserved()

    def test_failed_initial_job_does_not_count_as_successful_pause(self):
        with patch.object(jobs, "loaded", return_value="state = not running\nruns = 1\nlast exit code = 1\n"):
            with self.assertRaisesRegex(RuntimeError, "未能正常暂停"):
                refresh.wait_paused_jobs()

    def test_partial_rename_failure_recovers_data_from_stage(self):
        stage = self.new_stage()
        original = Path.rename
        triggered = [False]

        def rename(path, target):
            if path == stage and Path(target) == self.project and not triggered[0]:
                triggered[0] = True
                raise OSError("simulated filesystem failure")
            return original(path, target)

        with patch.object(Path, "rename", rename), self.assertRaisesRegex(RuntimeError, "已恢复原代码"):
            self.apply(stage)
        self.assertEqual((self.project / "app.txt").read_text(), "original")
        self.assert_data_preserved()

    def test_changed_stage_or_new_base_is_refused_before_stopping(self):
        stage = self.new_stage()
        (stage / "app.txt").write_text("tampered after build")
        with self.assertRaisesRegex(RuntimeError, "暂存内容已变化"):
            self.apply(stage)
        (stage / "app.txt").write_text("committed update")
        self.release_metadata(self.project, "another-release")
        with self.assertRaisesRegex(RuntimeError, "当前运行版本不一致"):
            self.apply(stage)
        self.assertEqual(self.actions, [])
        self.assert_data_preserved()

    def test_migration_change_and_build_failure_do_not_stop_live_runtime(self):
        self.write_source("database/migrations/0002.sql", "new schema")
        self.commit()
        with self.assertRaisesRegex(RuntimeError, "数据库迁移变化"):
            refresh.stage_release(self.source, self.support)
        self.assertFalse(self.build_mock.called)
        (self.source / "database/migrations/0002.sql").unlink()
        self.commit()
        self.build_mock.side_effect = RuntimeError("isolated build failure")
        with self.assertRaisesRegex(RuntimeError, "build failure"):
            refresh.stage_release(self.source, self.support)
        self.assertEqual(self.actions, [])
        self.assert_data_preserved()

    def test_incomplete_recovery_preserves_journal_and_blocks_new_update(self):
        stage = self.new_stage()
        self.control.start = lambda: (_ for _ in ()).throw(RuntimeError("both versions cannot start"))
        with self.assertRaisesRegex(RuntimeError, "自动恢复未完成"):
            self.apply(stage)
        self.assertEqual((self.project / "app.txt").read_text(), "original")
        self.assert_data_preserved()
        pending = self.support / "refresh-pending.json"
        self.assertEqual(json.loads(pending.read_text())["phase"], "recovery-required")
        with self.assertRaisesRegex(RuntimeError, "上次更新尚未完成"):
            refresh.stage_release(self.source, self.support)


if __name__ == "__main__":
    unittest.main()

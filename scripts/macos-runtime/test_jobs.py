"""Exercise LaunchAgent ownership and lifecycle without invoking macOS services."""
import copy
import importlib.util
import json
import os
from pathlib import Path
import plistlib
import select
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location("echo_hot_jobs", Path(__file__).with_name("jobs.py"))
jobs = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(jobs)


def process_output(path, job):
    arguments = "\n".join("\t\t" + arg for arg in job["ProgramArguments"])
    return (f"gui/{os.getuid()}/{job['Label']} = {{\n"
            f"\tpath = {path}\n\tprogram = {job['ProgramArguments'][0]}\n"
            f"\targuments = {{\n{arguments}\n\t}}\n"
            f"\tworking directory = {job['WorkingDirectory']}\n}}\n")


class Launchctl:
    def __init__(self):
        self.running = {}
        self.calls = []
        self.errors = {}
        self.exit_checks = {}
        self.pending = {}

    def __call__(self, *args):
        self.calls.append(args)
        command = args[0]
        if command in self.errors:
            return subprocess.CompletedProcess(args, 5, "", self.errors[command])
        if command == "print":
            label = args[1].split("/")[-1]
            if label in self.pending:
                remaining = self.pending[label]
                if remaining == 0:
                    self.running.pop(label, None)
                    self.pending.pop(label)
                elif remaining is not None:
                    self.pending[label] -= 1
            if label in self.running:
                return subprocess.CompletedProcess(args, 0, self.running[label], "")
            return subprocess.CompletedProcess(args, 113, "", "Could not find service in domain for user gui")
        if command == "bootstrap":
            path = Path(args[2])
            job = plistlib.loads(path.read_bytes())
            self.running[job["Label"]] = process_output(path, job)
        elif command == "bootout":
            label = args[1].split("/")[-1]
            if label in self.exit_checks:
                self.pending[label] = self.exit_checks[label]
            else:
                self.running.pop(label, None)
        else:
            raise AssertionError("Unexpected launchctl command: " + repr(args))
        return subprocess.CompletedProcess(args, 0, "", "")

    def mutations(self):
        return [call for call in self.calls if call[0] != "print"]


class JobsTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="echo-hot-jobs-")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.project = self.root / "managed project"
        self.agents = self.root / "LaunchAgents"
        self.scripts = ["scripts/public-sources/local.py", "scripts/personal-reader/run.py",
                        "scripts/local-preview/start.py"]
        for relative in self.scripts:
            script = self.project / relative
            script.parent.mkdir(parents=True, exist_ok=True)
            script.write_text("# isolated test script\n")
        self.configs = jobs.render(self.project, Path(sys.executable))
        self.fake = Launchctl()
        mock = patch.object(jobs, "launchctl", self.fake)
        mock.start()
        self.addCleanup(mock.stop)

    def path(self, label):
        return self.agents / (label + ".plist")

    def write_configs(self):
        self.agents.mkdir()
        for label, config in self.configs.items():
            self.path(label).write_bytes(plistlib.dumps(config))

    def manage(self, action):
        return jobs.manage(action, self.configs, self.agents)

    def test_renders_fixed_commands_schedules_and_persistent_service_lifetimes(self):
        publication, personal, preview = self.configs.values()
        self.assertEqual(list(self.configs), ["local.echo-hot.publication", "local.echo-hot.personal-reader",
                                            "local.echo-hot.reader-web"])
        self.assertEqual(publication["StartCalendarInterval"], [{"Minute": 5}, {"Minute": 35}])
        self.assertEqual(personal["StartCalendarInterval"], [{"Minute": 2}, {"Minute": 32}])
        self.assertEqual(publication["ProgramArguments"][3:], ["cycle", "--max-minutes", "30"])
        self.assertEqual(personal["ProgramArguments"][3:], ["--scheduled-watch"])
        self.assertEqual(preview["ProgramArguments"][3:], ["--no-open", "--port", "59255"])
        self.assertFalse(publication["AbandonProcessGroup"])
        self.assertFalse(personal["AbandonProcessGroup"])
        self.assertFalse(preview["AbandonProcessGroup"])
        self.assertTrue(preview["KeepAlive"])
        for config in self.configs.values():
            self.assertEqual(config["WorkingDirectory"], str(self.project))
            self.assertTrue(config["RunAtLoad"])
            self.assertEqual(config["EnvironmentVariables"], {"TZ": "Asia/Shanghai", "PYTHONUNBUFFERED": "1"})
            self.assertEqual(Path(config["StandardOutPath"]).parent, self.project / ".data/macos-runtime")
            self.assertEqual(config["StandardOutPath"], config["StandardErrorPath"])
            self.assertTrue(all(Path(config["ProgramArguments"][i]).is_absolute() for i in (0, 2)))
        self.assertEqual(self.fake.calls, [])

    def test_rejects_relative_paths_and_outside_script_symlink(self):
        for project, python in [(Path("relative"), Path(sys.executable)), (self.project, Path("python3"))]:
            with self.assertRaises(ValueError):
                jobs.render(project, python)
        script = self.project / self.scripts[0]
        script.unlink()
        outside = self.root / "outside.py"
        outside.write_text("pass\n")
        script.symlink_to(outside)
        with self.assertRaises(ValueError):
            jobs.render(self.project, Path(sys.executable))

    def test_rejects_desktop_python_and_logs_linked_outside(self):
        desktop = self.root / "Desktop"
        desktop.mkdir()
        python = desktop / "python3"
        python.write_text("fake\n")
        python.chmod(0o700)
        with patch.object(Path, "home", return_value=self.root), self.assertRaises(ValueError):
            jobs.render(self.project, python)
        (self.project / ".data").symlink_to(self.root)
        with self.assertRaises(ValueError):
            self.manage("install")
        self.assertEqual(self.fake.calls, [])

    def test_installs_exactly_three_user_jobs_and_repeated_install_is_idle(self):
        result = self.manage("install")
        self.assertTrue(all(item["status"] == "installed" for item in result))
        domain = f"gui/{os.getuid()}"
        self.assertEqual(self.fake.mutations(), [("bootstrap", domain, str(self.path(label)))
                                                for label in self.configs])
        for label, config in self.configs.items():
            self.assertEqual(plistlib.loads(self.path(label).read_bytes()), config)
            self.assertEqual(self.path(label).stat().st_mode & 0o777, 0o600)
        self.fake.calls.clear()
        result = self.manage("install")
        self.assertTrue(all(item["status"] == "already_loaded" for item in result))
        self.assertEqual(self.fake.mutations(), [])

    def test_unrelated_same_name_last_config_prevents_all_changes(self):
        self.agents.mkdir()
        label = list(self.configs)[-1]
        unrelated = copy.deepcopy(self.configs[label])
        unrelated["ProgramArguments"] = ["/usr/bin/true"]
        original = plistlib.dumps(unrelated)
        self.path(label).write_bytes(original)
        for action in ("install", "uninstall"):
            with self.assertRaises(RuntimeError):
                self.manage(action)
        self.assertEqual(self.path(label).read_bytes(), original)
        self.assertEqual(list(self.agents.iterdir()), [self.path(label)])
        self.assertEqual(self.fake.mutations(), [])

    def test_malformed_or_symlink_plist_is_never_replaced(self):
        self.agents.mkdir()
        path = self.path(next(iter(self.configs)))
        path.write_text("not a plist")
        with self.assertRaises(RuntimeError):
            self.manage("install")
        self.assertEqual(path.read_text(), "not a plist")
        path.unlink()
        target = self.root / "unrelated.plist"
        target.write_bytes(plistlib.dumps(next(iter(self.configs.values()))))
        path.symlink_to(target)
        with self.assertRaises(RuntimeError):
            self.manage("uninstall")
        self.assertTrue(path.is_symlink())
        self.assertTrue(target.exists())
        self.assertEqual(self.fake.mutations(), [])

    def test_live_same_name_without_owned_plist_is_untouched(self):
        label = list(self.configs)[-1]
        self.fake.running[label] = "foreign job"
        for action in ("install", "uninstall"):
            with self.assertRaises(RuntimeError):
                self.manage(action)
        self.assertEqual(self.fake.running[label], "foreign job")
        self.assertEqual(list(self.agents.iterdir()), [])
        self.assertEqual(self.fake.mutations(), [])

    def test_matching_disk_does_not_allow_stopping_foreign_live_job(self):
        self.write_configs()
        label = list(self.configs)[-1]
        for changed in ("ProgramArguments", "WorkingDirectory", "plist-path", "unknown-output"):
            foreign = copy.deepcopy(self.configs[label])
            path = self.path(label)
            if changed == "ProgramArguments":
                foreign[changed] = ["/usr/bin/false"]
            elif changed == "WorkingDirectory":
                foreign[changed] = "/elsewhere"
            elif changed == "plist-path":
                path = self.root / "foreign.plist"
            self.fake.running[label] = ("unrecognized format" if changed == "unknown-output"
                                        else process_output(path, foreign))
            with self.subTest(changed=changed), self.assertRaises(RuntimeError):
                self.manage("uninstall")
        self.assertTrue(all(self.path(label).is_file() for label in self.configs))
        self.assertEqual(self.fake.mutations(), [])

    def test_uninstall_removes_only_owned_jobs_and_preserves_runtime_data(self):
        self.manage("install")
        sentinel = self.project / ".data/macos-runtime/retained-data"
        sentinel.write_text("preserve")
        self.fake.calls.clear()
        result = self.manage("uninstall")
        self.assertTrue(all(item["status"] == "uninstalled" for item in result))
        self.assertEqual(self.fake.mutations(), [("bootout", f"gui/{os.getuid()}/{label}")
                                                for label in self.configs])
        self.assertEqual(self.fake.running, {})
        self.assertEqual(list(self.agents.iterdir()), [])
        self.assertEqual(sentinel.read_text(), "preserve")
        self.fake.calls.clear()
        self.manage("uninstall")
        self.assertEqual(self.fake.mutations(), [])

    def test_launchctl_query_failure_never_authorizes_replacement(self):
        self.fake.errors["print"] = "Could not find domain for gui user: operation not permitted"
        with self.assertRaises(RuntimeError):
            self.manage("install")
        self.assertEqual(self.fake.mutations(), [])
        self.assertEqual(list(self.agents.iterdir()), [])

    def test_failed_bootstrap_removes_only_new_config(self):
        self.fake.errors["bootstrap"] = "input/output error"
        with self.assertRaises(RuntimeError):
            self.manage("install")
        self.assertEqual(list(self.agents.iterdir()), [])
        first = next(iter(self.configs))
        original = plistlib.dumps(self.configs[first])
        self.path(first).write_bytes(original)
        with self.assertRaises(RuntimeError):
            self.manage("install")
        self.assertEqual(self.path(first).read_bytes(), original)

    def test_failed_bootout_preserves_configs_and_does_not_try_other_jobs(self):
        self.manage("install")
        self.fake.calls.clear()
        self.fake.errors["bootout"] = "operation not permitted"
        with self.assertRaises(RuntimeError):
            self.manage("uninstall")
        self.assertTrue(all(self.path(label).is_file() for label in self.configs))
        self.assertEqual(len(self.fake.mutations()), 1)
        self.assertEqual(len(self.fake.running), 3)

    def test_uninstall_keeps_config_until_delayed_exit_is_confirmed(self):
        self.manage("install")
        self.fake.calls.clear()
        self.fake.exit_checks = {label: 3 for label in self.configs}

        def while_exiting(*args):
            if args[0] == "print" and args[1].split("/")[-1] in self.fake.pending:
                self.assertTrue(self.path(args[1].split("/")[-1]).is_file())
            return self.fake(*args)

        with patch.object(jobs, "launchctl", while_exiting), patch.object(jobs.time, "sleep") as sleep:
            self.manage("uninstall")
        self.assertTrue(sleep.called)
        self.assertEqual(self.fake.running, {})
        self.assertEqual(list(self.agents.iterdir()), [])
        self.fake.calls.clear()
        self.manage("install")
        self.assertEqual(len(self.fake.running), 3)

    def test_uninstall_timeout_keeps_config_and_allows_later_retry(self):
        self.manage("install")
        self.fake.calls.clear()
        first = next(iter(self.configs))
        self.fake.exit_checks[first] = None
        clock = [0.0]

        def advance(seconds):
            clock[0] += seconds

        with patch.object(jobs.time, "monotonic", lambda: clock[0]), patch.object(jobs.time, "sleep", advance):
            with self.assertRaisesRegex(RuntimeError, "已保留任务配置.*重试卸载"):
                self.manage("uninstall")
        self.assertTrue(all(self.path(label).is_file() for label in self.configs))
        self.assertEqual(self.fake.mutations(), [("bootout", f"gui/{os.getuid()}/{first}")])
        self.fake.pending[first] = 0
        self.manage("uninstall")
        self.assertEqual(self.fake.running, {})
        self.assertEqual(list(self.agents.iterdir()), [])

    def test_refuses_arbitrary_labels(self):
        config = copy.deepcopy(self.configs)
        config["other.service"] = config.pop(next(iter(config)))
        with self.assertRaises(ValueError):
            jobs.manage("install", config, self.agents)
        self.assertEqual(self.fake.calls, [])

    def test_task_group_cleanup_stops_analysis_but_retains_detached_service(self):
        # Use only disposable Python sleepers, never the site's API, database or model.
        # This models launchd's process-group cleanup when the lock-holding job exits.
        child = """
import pathlib, signal, sys, time
state = pathlib.Path(sys.argv[1])
def stop(signum, frame):
    state.with_suffix('.stopped').write_text('stopped')
    sys.exit(0)
signal.signal(signal.SIGTERM, stop)
state.with_suffix('.ready').write_text('ready')
deadline = time.monotonic() + 10
while not state.with_suffix('.finish').exists() and time.monotonic() < deadline:
    time.sleep(.01)
state.with_suffix('.finished').touch()
"""
        supervisor = """
import json, pathlib, subprocess, sys, time
child, root = sys.argv[1], pathlib.Path(sys.argv[2])
worker = subprocess.Popen([sys.executable, '-B', '-c', child, str(root / 'worker')], stdout=subprocess.DEVNULL)
service = subprocess.Popen([sys.executable, '-B', '-c', child, str(root / 'service')], stdout=subprocess.DEVNULL, start_new_session=True)
deadline = time.monotonic() + 3
while not all((root / (name + '.ready')).exists() for name in ('worker', 'service')):
    if time.monotonic() > deadline:
        raise RuntimeError('children did not become ready')
    time.sleep(.01)
print(json.dumps({'worker': worker.pid, 'service': service.pid}), flush=True)
time.sleep(10)
"""
        process = subprocess.Popen([sys.executable, "-B", "-c", supervisor, child, str(self.root)],
                                   stdout=subprocess.PIPE, text=True, start_new_session=True)
        service_pid = None
        try:
            self.assertTrue(select.select([process.stdout], [], [], 4)[0], "test children failed to start")
            children = json.loads(process.stdout.readline())
            service_pid = children["service"]
            self.assertEqual(os.getpgid(children["worker"]), process.pid)
            self.assertEqual(os.getpgid(service_pid), service_pid)
            os.killpg(process.pid, signal.SIGTERM)
            process.wait(timeout=3)
            deadline = time.monotonic() + 3
            while not (self.root / "worker.stopped").exists() and time.monotonic() < deadline:
                time.sleep(.01)
            self.assertTrue((self.root / "worker.stopped").exists())
            os.kill(service_pid, 0)
            self.assertFalse((self.root / "service.stopped").exists())
        finally:
            # End the disposable children through their private fixtures. The process group in
            # the assertion may already have exited, and macOS can reject another group signal.
            for name in ("worker", "service"):
                (self.root / (name + ".finish")).touch()
            try:
                process.terminate()
                process.wait(timeout=3)
            finally:
                process.stdout.close()
            if service_pid:
                deadline = time.monotonic() + 3
                while not (self.root / "service.finished").exists() and time.monotonic() < deadline:
                    time.sleep(.01)


if __name__ == "__main__":
    unittest.main()

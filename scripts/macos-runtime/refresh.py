"""Stage committed code, then refresh the managed runtime while retaining its data."""
import argparse
import base64
from contextlib import contextmanager, ExitStack
from datetime import datetime, timezone
import fcntl
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import sys
import tempfile
import time

import jobs
import migrate
import release

FLAGS = ("formal-publication/timer-paused", "personal-reader/stop-requested", "personal-reader/reader-stop")


def write_json(path, value):
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as output:
        json.dump(value, output, ensure_ascii=False, indent=2)
        output.write("\n")
        output.flush()
        os.fsync(output.fileno())
    Path(output.name).replace(path)


@contextmanager
def exclusive(support):
    with (support / "refresh.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise RuntimeError("已有源码更新正在进行。") from error
        if (support / "refresh-pending.json").exists():
            raise RuntimeError("上次更新尚未完成，请先核对 refresh-pending.json 中的恢复位置。")
        yield


def fingerprint(project):
    digest = hashlib.sha256()
    for folder, directories, files in os.walk(project):
        directories.sort()
        for name in sorted(files + [name for name in directories if (Path(folder) / name).is_symlink()]):
            path = Path(folder) / name
            relative = path.relative_to(project).as_posix()
            if relative == ".release.json":
                continue
            digest.update(relative.encode() + b"\0")
            if path.is_symlink():
                if project not in path.resolve().parents:
                    raise RuntimeError("暂存代码含有指向运行目录外的链接：" + relative)
                digest.update(b"link\0" + os.readlink(path).encode())
            else:
                digest.update(str(path.stat().st_mode & 0o777).encode() + b"\0")
                with path.open("rb") as source:
                    for block in iter(lambda: source.read(1024 * 1024), b""):
                        digest.update(block)
            digest.update(b"\0")
    return digest.hexdigest()


def migration_files(project):
    result = {}
    for directory in [project / "database/migrations", *(project / "modules").glob("*/migrations")]:
        for path in directory.rglob("*"):
            if path.is_symlink():
                raise RuntimeError("数据库迁移目录不能含符号链接。")
            if path.is_file():
                result[path.relative_to(project).as_posix()] = hashlib.sha256(path.read_bytes()).hexdigest()
    return result


def paths(source, support):
    source, support = Path(source).resolve(strict=True), Path(support).resolve(strict=True)
    project = migrate.verified_project(source, support)
    if project.resolve() != project or (project / ".data").is_symlink():
        raise RuntimeError("运行项目和数据必须是独立目录。")
    return source, support, project


def stage_release(source, support):
    source, support, project = paths(source, support)
    with exclusive(support):
        previous = json.loads((project / ".release.json").read_text())
        if not previous.get("commit"):
            raise RuntimeError("运行版本缺少原提交记录。")
        stage = Path(tempfile.mkdtemp(prefix="refresh-stage-", dir=support))
        commit = release.archive(source, stage)
        if (stage / ".data").exists() or any(not path.name.endswith(".example") for path in stage.glob(".env*")):
            raise RuntimeError("提交中含有本机数据或环境配置，拒绝发布。")
        if migration_files(stage) != migration_files(project):
            raise RuntimeError("本次包含数据库迁移变化，不能按普通源码刷新；需单独安排数据库升级。")
        tools = stage / ".data/tools"
        tools.mkdir(parents=True)
        for name in (release.NODE, release.POSTGRES, "npm-cache"):
            original = project / ".data/tools" / name
            if original.resolve() != original:
                raise RuntimeError("运行工具不能指向其他目录：" + name)
            release.clone_directory(original, tools / name)
        release.build(stage)
        log = stage / ".data/build.log"
        if log.is_file():
            log.rename(stage / ".refresh-build.log")
        shutil.rmtree(stage / ".data")
        metadata = {"source": str(source), "commit": commit, "baseCommit": previous["commit"],
                    "readerReleaseIdentity": True,
                    "preparedAt": datetime.now(timezone.utc).isoformat(), "artifact": fingerprint(stage)}
        write_json(stage / ".release.json", metadata)
        return stage


def snapshot_jobs(project, agents):
    first = plistlib.loads((agents / (jobs.LABELS[0] + ".plist")).read_bytes())
    args = first.get("ProgramArguments", [])
    if len(args) != 6 or args[3:5] != ["cycle", "--max-minutes"]:
        raise RuntimeError("现有正式任务不是本站支持的配置，未改动。")
    expected = jobs.render(project, Path(args[0]), int(args[5]))
    for label, job in expected.items():
        path = agents / (label + ".plist")
        if jobs.check_owned(path, job) is None:
            raise RuntimeError("缺少本站原任务配置：" + label)
        running = jobs.loaded(label)
        if running is None:
            raise RuntimeError("本站任务尚未加载，先确认原运行状态：" + label)
        jobs.check_running(path, job, running)
    return expected


def wait_paused_jobs(timeout=45):
    # bootstrap is asynchronous. Require the initial RunAtLoad invocation to have
    # actually completed, not merely a healthy web page, before removing pause flags.
    deadline = time.monotonic() + timeout
    remaining = set(jobs.LABELS[:2])
    while remaining:
        for label in tuple(remaining):
            output = jobs.loaded(label)
            if output is None:
                raise RuntimeError("重载后缺少定时任务：" + label)
            fields = {}
            for name in ("state", "runs", "last exit code"):
                match = re.search(r"^\s*" + re.escape(name) + r" = (.+)$", output, re.MULTILINE)
                fields[name] = match.group(1).strip() if match else None
            if fields["state"] == "not running" and str(fields["runs"]).isdigit() and int(fields["runs"]) > 0:
                if fields["last exit code"] != "0":
                    raise RuntimeError("重载后的定时任务未能正常暂停：" + label)
                remaining.remove(label)
        if remaining:
            if time.monotonic() >= deadline:
                raise RuntimeError("重载任务仍未确认暂停，保留暂停标记。")
            time.sleep(.25)


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class Services:
    """Stop with the active controllers and reload them after the code tree is exchanged."""
    def __init__(self, project):
        self.project = project
        self.data = project / ".data"
        self.node = self.data / "tools" / release.NODE / "bin/node"
        self.pg = self.data / "tools" / release.POSTGRES / "bin"
        self.load_active()

    def load_active(self):
        formal = load_module("refresh_formal_control", self.project / "scripts/public-sources/local.py")
        reader = load_module("refresh_reader_control", self.project / "scripts/personal-reader/reader_server.py")
        runtime = json.loads((self.data / "formal-publication/runtime.json").read_text())
        if runtime.get("root") != str(self.project) or runtime.get("database") != "echo_formal_publication":
            raise RuntimeError("现有正式数据库不属于此运行项目。")
        env = formal.environment(runtime, self.node, self.pg, "status")
        self.formal, self.reader = formal, reader
        self.runtime, self.env = runtime, env

    def stop(self):
        for relative in FLAGS[:2]:
            (self.data / relative).touch()
        with (self.data / "formal-publication/lifecycle.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            for name in ("model", "web", "api"):
                self.formal.stop_service(name)
            if self.formal.database_running(self.env, self.pg):
                self.formal.run([self.pg / "pg_ctl", "-D", self.data / "formal-publication/pg",
                                 "-m", "fast", "-w", "stop"], self.env)
        self.reader.stop_reader(self.data / "personal-reader")

    def start(self):
        # existing=True intentionally excludes migrations, collection and inference.
        self.load_active()
        with (self.data / "formal-publication/lifecycle.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self.formal.initialize(self.runtime, self.env, self.node, self.pg, existing=True)
        self.reader.ensure_reader(self.data / "personal-reader")

    def health(self):
        wait_paused_jobs()
        deadline = time.monotonic() + 180
        while True:
            try:
                migrate.assert_web_ready(self.project)
                return
            except (OSError, ValueError, KeyError, RuntimeError) as error:
                if time.monotonic() >= deadline:
                    raise RuntimeError(f"更新后的两站在 180 秒内未通过读回检查：{error}") from error
                time.sleep(1)


def identity(data):
    stat = data.stat()
    return [stat.st_dev, stat.st_ino]


def capture_flags(data):
    return {relative: base64.b64encode((data / relative).read_bytes()).decode() if (data / relative).exists() else None
            for relative in FLAGS}


def restore_flags(data, flags):
    for relative, value in flags.items():
        path = data / relative
        if value is None:
            path.unlink(missing_ok=True)
        else:
            path.write_bytes(base64.b64decode(value))


def preserve_environment(project, stage):
    for source in project.glob(".env*"):
        if source.name.endswith(".example"):
            continue
        if source.is_symlink() or not source.is_file():
            raise RuntimeError("本机环境配置不是独立文件，拒绝替换：" + source.name)
        shutil.copy2(source, stage / source.name)


def restore_code(project, stage, backup, failed, data_id):
    if not backup.exists():
        if identity(project / ".data") != data_id:
            raise RuntimeError("原数据目录身份变化，拒绝自动恢复。")
        return
    if project.exists():
        project.rename(failed)
    holders = [path for path in (backup, failed, stage) if (path / ".data").is_dir()]
    if len(holders) != 1 or identity(holders[0] / ".data") != data_id:
        raise RuntimeError("无法唯一确认原数据目录，保留全部目录供恢复。")
    if holders[0] != backup:
        (holders[0] / ".data").rename(backup / ".data")
    backup.rename(project)


def apply_release(source, support, stage, agents=None, controller=None, manager=None):
    source, support, project = paths(source, support)
    stage = Path(stage)
    if not stage.is_absolute() or stage.is_symlink() or stage.resolve().parent != support or not stage.name.startswith("refresh-stage-"):
        raise RuntimeError("只能应用本运行目录中独立准备的刷新版本。")
    agents = Path(agents) if agents else Path.home() / "Library/LaunchAgents"
    manager = manager or jobs.manage
    with exclusive(support):
        old = json.loads((project / ".release.json").read_text())
        new = json.loads((stage / ".release.json").read_text())
        if new.get("source") != str(source) or new.get("baseCommit") != old.get("commit"):
            raise RuntimeError("暂存版本与当前运行版本不一致，需重新暂存。")
        if (stage / ".data").exists() or new.get("artifact") != fingerprint(stage):
            raise RuntimeError("暂存内容已变化，需从已提交版本重新准备。")
        if migration_files(stage) != migration_files(project):
            raise RuntimeError("数据库迁移变化不能使用普通源码刷新。")
        configurations = snapshot_jobs(project, agents)
        control = controller or Services(project)
        history = support / "refresh-history"
        history.mkdir(exist_ok=True, mode=0o700)
        transaction = Path(tempfile.mkdtemp(prefix="update-", dir=history))
        backup, failed = transaction / "previous", transaction / "failed"
        data_id, flags = identity(project / ".data"), capture_flags(project / ".data")
        record = {"source": str(source), "project": str(project), "stage": str(stage),
                  "backup": str(backup), "failed": str(failed), "dataIdentity": data_id,
                  "previousCommit": old["commit"], "commit": new["commit"],
                  "jobs": configurations, "flags": flags, "phase": "prepared"}
        pending = support / "refresh-pending.json"

        def phase(value):
            record["phase"] = value
            write_json(pending, record)

        def finish(value):
            phase(value)
            pending.rename(transaction / "result.json")

        phase("stopping")
        try:
            print("正在正常下线本站任务和独立服务。", flush=True)
            manager("uninstall", configurations, agents)
            control.stop()
            with ExitStack() as stack:
                migrate.stopped(stack, project / ".data")
                if identity(project / ".data") != data_id:
                    raise RuntimeError("原数据目录身份变化，未切换代码。")
                preserve_environment(project, stage)
                phase("switching")
                project.rename(backup)
                (backup / ".data").rename(stage / ".data")
                stage.rename(project)
                phase("starting")
            control.start()
            manager("install", configurations, agents)
            control.health()
            restore_flags(project / ".data", flags)
            finish("complete")
            return {"commit": new["commit"], "previous": str(backup), "record": str(transaction / "result.json")}
        except Exception as error:
            record["failure"] = str(error)
            try:
                phase("rolling-back")
                if project.exists():
                    manager("uninstall", configurations, agents)
                    control.stop()
                    with ExitStack() as stack:
                        migrate.stopped(stack, project / ".data")
                        restore_code(project, stage, backup, failed, data_id)
                else:
                    # Renames only begin after the jobs and persistent services stopped.
                    restore_code(project, stage, backup, failed, data_id)
                control.start()
                manager("install", configurations, agents)
                control.health()
                restore_flags(project / ".data", flags)
                finish("rolled-back")
            except Exception as rollback_error:
                record["recoveryError"] = str(rollback_error)
                phase("recovery-required")
                raise RuntimeError("更新失败且自动恢复未完成；未删除数据和旧代码，请核对 " + str(pending)) from error
            raise RuntimeError("更新未通过，已恢复原代码、原数据目录和原任务配置。") from error


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("stage", "apply"))
    parser.add_argument("--source", type=Path, default=release.ROOT)
    parser.add_argument("--support", type=Path, default=release.SUPPORT)
    parser.add_argument("--stage", type=Path)
    args = parser.parse_args()
    try:
        if args.action == "apply" and args.stage is None:
            parser.error("apply 需要 --stage 指定已准备的目录")
        result = stage_release(args.source, args.support) if args.action == "stage" else apply_release(args.source, args.support, args.stage)
        print(json.dumps(str(result) if isinstance(result, Path) else result, ensure_ascii=False, indent=2))
    except (OSError, ValueError, KeyError, RuntimeError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"未能更新本机代码：{error}\n")

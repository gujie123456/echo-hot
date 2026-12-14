"""Manage the three ECHO HOT user LaunchAgents for an explicit managed project."""
import argparse
import fcntl
import json
import os
from pathlib import Path
import plistlib
import re
import subprocess
import sys
import time

LABELS = ("local.echo-hot.publication", "local.echo-hot.personal-reader", "local.echo-hot.reader-web")
LAUNCHCTL = "/bin/launchctl"


def render(project, python, max_minutes=30):
    project, python = Path(project), Path(python)
    if not project.is_absolute() or not python.is_absolute():
        raise ValueError("项目和 Python 必须使用绝对路径。")
    project, python = project.resolve(strict=True), python.resolve(strict=True)
    desktop = Path.home() / "Desktop"
    if any(path == desktop or desktop in path.parents for path in (project, python)):
        raise ValueError("后台项目和 Python 必须放在 Desktop 之外。")
    if not python.is_file() or not os.access(python, os.X_OK):
        raise ValueError("Python 路径必须指向可执行文件。")
    if not 1 <= max_minutes <= 60:
        raise ValueError("分析时限必须是 1 至 60 分钟。")
    plans = (
        (LABELS[0], "scripts/public-sources/local.py", ["cycle", "--max-minutes", str(max_minutes)], [5, 35]),
        (LABELS[1], "scripts/personal-reader/run.py", ["--scheduled-watch"], [2, 32]),
        (LABELS[2], "scripts/local-preview/start.py", ["--no-open", "--port", "59255"], None),
    )
    jobs = {}
    for label, relative, args, minutes in plans:
        script = project / relative
        if not script.is_file() or project not in script.resolve().parents:
            raise ValueError("运行项目缺少独立脚本：" + relative)
        log = project / ".data/macos-runtime" / (label + ".log")
        job = {
            "Label": label, "ProgramArguments": [str(python), "-B", str(script), *args],
            "WorkingDirectory": str(project), "RunAtLoad": True,
            "EnvironmentVariables": {"TZ": "Asia/Shanghai", "PYTHONUNBUFFERED": "1"},
            "StandardOutPath": str(log), "StandardErrorPath": str(log), "Umask": 0o077,
            # Persistent services start in their own sessions; pg_ctl also detaches
            # PostgreSQL. Keep launchd's process-group cleanup for interrupted analysis,
            # which must not outlive the supervisor that holds the shared model lock.
            "AbandonProcessGroup": False,
        }
        if minutes:
            job["StartCalendarInterval"] = [{"Minute": minute} for minute in minutes]
        else:
            job["KeepAlive"] = True
        jobs[label] = job
    return jobs


def launchctl(*args):
    return subprocess.run([LAUNCHCTL, *args], text=True, capture_output=True)


def require_success(result, action):
    if result.returncode:
        raise RuntimeError(action + "失败：" + (result.stderr or result.stdout).strip())


def loaded(label):
    result = launchctl("print", f"gui/{os.getuid()}/{label}")
    if result.returncode == 0:
        return result.stdout
    # An inaccessible GUI domain is a real failure, not permission to replace a service.
    if "Could not find service" not in result.stderr:
        require_success(result, "检查用户任务")
    return None


def wait_unloaded(label, timeout=45):
    # bootout can succeed while launchd is still retiring the process group. Keep
    # its ownership file until print confirms absence, so a reinstall stays safe.
    deadline = time.monotonic() + timeout
    while loaded(label) is not None:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise RuntimeError(f"已发送卸载请求，但 {label} 在 {timeout} 秒内仍未退出；"
                               "已保留任务配置，稍后可重试卸载。")
        time.sleep(min(.25, remaining))


def check_owned(path, expected):
    if path.is_symlink():
        raise RuntimeError("任务文件是符号链接，保留原文件：" + str(path))
    if not path.exists():
        return None
    try:
        actual = plistlib.loads(path.read_bytes())
    except (ValueError, plistlib.InvalidFileException) as error:
        raise RuntimeError("已有任务文件无法确认归属：" + str(path)) from error
    # Require the same whole configuration. A changed program, project or schedule needs
    # an explicit uninstall using its original configuration before installing a new one.
    if actual != expected:
        raise RuntimeError("同名任务配置不同，保留已有任务：" + str(path))
    return path.read_bytes()


def check_running(path, expected, output):
    if output is None:
        return
    # Refuse unknown print formats. A matching disk file does not prove the loaded job
    # came from it: launchd can still be running an older or independently loaded job.
    fields = {}
    for name in ("path", "program", "working directory"):
        match = re.search(r"^\s*" + re.escape(name) + r" = (.+)$", output, re.MULTILINE)
        fields[name] = match.group(1).strip() if match else None
    arguments = re.search(r"^\s*arguments = \{\n(.*?)^\s*\}", output, re.MULTILINE | re.DOTALL)
    actual_args = [line.strip() for line in arguments.group(1).splitlines()] if arguments else None
    if (fields != {"path": str(path), "program": expected["ProgramArguments"][0],
                   "working directory": expected["WorkingDirectory"]}
            or actual_args != expected["ProgramArguments"]):
        raise RuntimeError("同名运行任务的程序或路径不同，保留原进程：" + expected["Label"])


def manage(action, jobs, agents=None):
    if action not in ("install", "uninstall"):
        raise ValueError("未知管理动作。")
    if tuple(jobs) != LABELS:
        raise ValueError("只管理 ECHO HOT 的三个固定任务。")
    agents = Path(agents) if agents else Path.home() / "Library/LaunchAgents"
    project = Path(jobs[LABELS[0]]["WorkingDirectory"])
    logs = project / ".data/macos-runtime"
    if logs.resolve() != logs:
        raise ValueError("日志目录必须位于运行项目内，不能使用符号链接。")
    logs.mkdir(parents=True, exist_ok=True, mode=0o700)
    agents.mkdir(parents=True, exist_ok=True, mode=0o700)
    domain = f"gui/{os.getuid()}"
    with (logs / "jobs.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        states = []
        # Verify all names before mutating any task.
        for label, job in jobs.items():
            path = agents / (label + ".plist")
            original = check_owned(path, job)
            running = loaded(label)
            if running is not None and original is None:
                raise RuntimeError("同名任务已运行但没有可确认的配置，保留原进程：" + label)
            check_running(path, job, running)
            states.append((path, job, original, running is not None))
        changes = []
        for path, job, original, running in states:
            # Recheck before each mutation in case another tool changed a plist after
            # preflight. Our advisory lock only coordinates this manager's own runs.
            if check_owned(path, job) != original:
                raise RuntimeError("任务文件在检查后发生变化，保留原文件：" + str(path))
            if action == "uninstall":
                if running:
                    require_success(launchctl("bootout", domain + "/" + job["Label"]), "卸载任务")
                    wait_unloaded(job["Label"])
                if original is not None:
                    if check_owned(path, job) != original:
                        raise RuntimeError("等待卸载期间任务配置发生变化，保留原文件：" + str(path))
                    path.unlink()
                changes.append({"label": job["Label"], "status": "uninstalled"})
            elif action == "install":
                if running:
                    changes.append({"label": job["Label"], "status": "already_loaded"})
                    continue
                created = original is None
                if created:
                    # Exclusive creation prevents replacing a newly created unrelated file.
                    with path.open("xb") as out:
                        os.fchmod(out.fileno(), 0o600)
                        plistlib.dump(job, out)
                result = launchctl("bootstrap", domain, str(path))
                if result.returncode:
                    if created and path.is_file() and plistlib.loads(path.read_bytes()) == job:
                        path.unlink()
                    require_success(result, "加载任务 " + job["Label"])
                changes.append({"label": job["Label"], "status": "installed"})
        return changes


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("render", "install", "uninstall"))
    parser.add_argument("--project", required=True, type=Path)
    parser.add_argument("--python", default=sys.executable, type=Path)
    parser.add_argument("--max-minutes", type=int, default=30)
    args = parser.parse_args(argv)
    jobs = render(args.project, args.python, args.max_minutes)
    result = jobs if args.action == "render" else manage(args.action, jobs)
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, RuntimeError) as error:
        sys.exit(str(error))

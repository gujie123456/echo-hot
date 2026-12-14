"""Open the installed local site from the developer checkout's launchers."""
from pathlib import Path
import json
import os
import sys

ROOT = Path(__file__).resolve().parents[2]
SUPPORT = Path.home() / "Library/Application Support/ECHO HOT"


def active_project(source=ROOT, support=SUPPORT):
    try:
        data = json.loads((support / "active.json").read_text())
    except FileNotFoundError:
        return source
    if data.get("source") != str(source):
        return source
    project = support / "project"
    if not project.is_dir() or project.is_symlink():
        raise RuntimeError("本机运行目录缺失，请查阅发布记录。")
    return project


def entrypoint(action, args, project):
    if action == "reader":
        return ["-B", "scripts/personal-reader/run.py", "--stop"] if args and args[0] == "--stop" else [
            "-B", "scripts/personal-reader/run.py", "--launch", *args]
    if action == "publication":
        return ["-B", "scripts/public-sources/local.py", *args]
    if action not in ("web", "admin"):
        raise ValueError("未知的本机站点入口。")
    flags = ["--admin"] if action == "admin" else []
    if project != ROOT and not any(arg == "--port" or arg.startswith("--port=") for arg in args):
        flags.extend(["--port", "59255"])
    return ["-B", "scripts/local-preview/start.py", *flags, *args]


if __name__ == "__main__":
    try:
        project = active_project()
        command = entrypoint(sys.argv[1], sys.argv[2:], project)
        os.chdir(project)
        os.execv(sys.executable, [sys.executable, *command])
    except (OSError, ValueError, RuntimeError) as error:
        sys.exit(str(error))

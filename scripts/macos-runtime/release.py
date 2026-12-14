"""Prepare a self-contained macOS release in the user's Application Support directory."""
import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
SUPPORT = Path.home() / "Library/Application Support/ECHO HOT"
DEFAULT_TOOLS = ROOT / ".data/tools"
DEFAULT_MODEL = ROOT / ".data/personal-reader-model"
NODE = "node-v24.22.1-darwin-arm64"
POSTGRES = "pgsql-17.6"


def reader_release(project):
    manifest = json.loads((project / ".release.json").read_text())
    return manifest["commit"] if manifest.get("readerReleaseIdentity") is True else None


def clone_directory(source, target):
    if not source.is_dir() or target.exists():
        raise RuntimeError(f"不能准备目录 {target.name}。")
    subprocess.run(["/bin/cp", "-cRp", source, target], check=True,
                   stdout=subprocess.DEVNULL)


def relocate_postgres(tools, original):
    """The pilot's packaged clients were built with absolute libpq paths."""
    pg = tools / POSTGRES
    libraries = pg / "lib"
    targets = [(binary, "@executable_path/../lib/") for binary in (pg / "bin").iterdir()
               if binary.is_file() and not binary.is_symlink()]
    targets += [(library, "@loader_path/") for library in libraries.glob("*.dylib")
                if not library.is_symlink()]
    prefixes = (original / POSTGRES / "lib", original / "pgsql-client-17.6/lib")
    for path, location in targets:
        links = subprocess.check_output(["/usr/bin/otool", "-L", path], text=True)
        external = re.findall(r"^\s*(/[^\n]+?) \(compatibility", links, re.MULTILINE)
        changes = []
        for link in external:
            dep = Path(link)
            if dep.parent in prefixes:
                if not (libraries / dep.name).is_file():
                    raise RuntimeError(f"运行目录缺少 PostgreSQL 库 {dep.name}。")
                if path.parent == libraries and path.name == dep.name:
                    changes.extend(["-id", location + dep.name])
                else:
                    changes.extend(["-change", link, location + dep.name])
        if changes:
            subprocess.run(["/usr/bin/install_name_tool", *changes, path], check=True)
            subprocess.run(["/usr/bin/codesign", "--force", "--sign", "-", path], check=True,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def build(project):
    tools = project / ".data/tools"
    node = tools / NODE / "bin/node"
    npm = tools / NODE / "bin/npm"
    pg = tools / POSTGRES / "bin"
    with tempfile.TemporaryDirectory(prefix="echo-hot-build-") as isolated:
        env = {"PATH": os.pathsep.join(map(str, (node.parent, pg, "/usr/bin", "/bin", "/usr/sbin"))),
               "HOME": isolated, "TMPDIR": isolated, "LC_ALL": "C", "TZ": "Asia/Shanghai",
               "npm_config_cache": str(tools / "npm-cache")}
        sandbox = ["/usr/bin/sandbox-exec", "-f", project / "scripts/local-preview/loopback.sb"]
        with (project / ".data/build.log").open("w") as log:
            for args in (
                [npm, "ci", "--offline", "--no-audit", "--no-fund"],
                [npm, "run", "build", "-w", "@aihot/web"],
            ):
                subprocess.run([*sandbox, *args], cwd=project, env=env, stdout=log,
                               stderr=subprocess.STDOUT, check=True)
    if not (project / "apps/web/build/server/index.js").is_file():
        raise RuntimeError("正式网页未构建完成。")


def archive(source, project):
    commit = subprocess.check_output(["/usr/bin/git", "-C", source, "rev-parse", "HEAD"], text=True).strip()
    with tempfile.TemporaryFile() as packed:
        subprocess.run(["/usr/bin/git", "-C", source, "archive", "--format=tar", commit], stdout=packed, check=True)
        packed.seek(0)
        subprocess.run(["/usr/bin/tar", "-xf", "-", "-C", project], stdin=packed, check=True)
    return commit


def prepare(source, support, tool_bundle, model_bundle):
    support.mkdir(parents=True, exist_ok=True, mode=0o700)
    project = support / "project"
    if project.exists() or project.is_symlink():
        raise RuntimeError("本机项目已经准备，不覆盖现有发布或资料。")
    stage = Path(tempfile.mkdtemp(prefix="prepare-", dir=support))
    commit = archive(source, stage)
    tools = stage / ".data/tools"
    tools.mkdir(parents=True)
    for name in (NODE, POSTGRES, "npm-cache"):
        clone_directory(tool_bundle / name, tools / name)
    relocate_postgres(tools, tool_bundle)
    model = stage / ".data/personal-reader-model"
    model.mkdir()
    for name in ("7b", "venv"):
        clone_directory(model_bundle / name, model / name)
    subprocess.run([model / "venv/bin/python", "-B", "-c", "import llama_cpp"], cwd=stage, check=True)
    build(stage)
    (stage / ".release.json").write_text(json.dumps({
        "source": str(source), "commit": commit, "readerReleaseIdentity": True,
        "preparedAt": datetime.now(timezone.utc).isoformat(),
    }, ensure_ascii=False, indent=2) + "\n")
    stage.rename(project)
    print(project, flush=True)


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tools", type=Path, default=DEFAULT_TOOLS)
    parser.add_argument("--model", type=Path, default=DEFAULT_MODEL)
    options = parser.parse_args()
    try:
        prepare(ROOT, SUPPORT, options.tools.resolve(), options.model.resolve())
    except (OSError, RuntimeError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"未能准备本机运行目录：{error}\n")

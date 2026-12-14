"""Copy quiescent ECHO HOT data into a prepared release and connect the desktop launchers."""
import argparse
from contextlib import ExitStack
from datetime import datetime, timezone
import fcntl
from html.parser import HTMLParser
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import urllib.error
import urllib.request
from urllib.parse import urlsplit

from release import ROOT, SUPPORT, clone_directory, reader_release

STATE_DIRS = ("personal-reader", "formal-publication")


def verified_project(source, support):
    project = support / "project"
    release = json.loads((project / ".release.json").read_text())
    if project.is_symlink() or release.get("source") != str(source):
        raise RuntimeError("运行目录与当前项目不一致。")
    return project


def stopped(stack, data):
    for filename in ("formal-publication/lifecycle.lock", "personal-reader/watch.lock", "personal-reader/refresh.lock"):
        handle = stack.enter_context((data / filename).open("a"))
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise RuntimeError("本机仍在处理内容，等这一轮完成再复制。") from error
    if (data / "formal-publication/pg/postmaster.pid").exists():
        raise RuntimeError("正式数据库仍在运行，先停止本机正式站。")


def copy_stopped(source, project):
    data = source / ".data"
    dest = project / ".data"
    active = dest / "formal-publication"
    if any((dest / directory).exists() for directory in STATE_DIRS):
        raise RuntimeError("运行目录已有资料，拒绝覆盖。")
    with ExitStack() as stack:
        stopped(stack, data)
        if any((data / directory).is_symlink() for directory in STATE_DIRS):
            raise RuntimeError("已有正在使用的运行目录。")
        runtime = json.loads((data / "formal-publication/runtime.json").read_text())
        if runtime.get("root") != str(source) or runtime.get("database") != "echo_formal_publication":
            raise RuntimeError("原资料库不属于当前项目。")
        model_root = data / "personal-reader-model"
        model = Path(runtime["modelPath"]).resolve().relative_to(model_root.resolve())
        runtime["modelPath"] = str(dest / model_root.name / model)
        if not Path(runtime["modelPath"]).is_file():
            raise RuntimeError("运行目录缺少正式站登记的本机模型。")
        runtime["root"] = str(project)
        if any((data / "formal-publication/pg/pg_tblspc").iterdir()):
            raise RuntimeError("资料库含外部表空间，无法执行本机复制。")
        stage = Path(tempfile.mkdtemp(prefix="migration-", dir=dest))
        for name in STATE_DIRS:
            clone_directory(data / name, stage / name)
        reader = stage / "personal-reader"
        formal = stage / "formal-publication"
        for marker in (reader / "stop-requested", reader / "reader-stop", formal / "timer-paused"):
            marker.unlink(missing_ok=True)
        (formal / "runtime.json").write_text(json.dumps(runtime, indent=2) + "\n")
        for pid_file in formal.glob("*.pid"):
            pid_file.unlink()
        legacy_catalog = data / "real-sources/index.html"
        if legacy_catalog.is_file():
            catalog = dest / "real-sources"
            catalog.mkdir(exist_ok=True, mode=0o700)
            shutil.copy2(legacy_catalog, catalog / "index.html")
        for name in STATE_DIRS:
            (stage / name).rename(dest / name)
        stage.rmdir()
    assert active.is_dir()


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class ReaderPage(HTMLParser):
    def __init__(self, response):
        super().__init__()
        self.links = set()
        self.headings = set()
        self.titles = set()
        self.title_parts = None
        self.releases = set()
        self.feed(response.read().decode("utf-8"))
        self.close()

    def handle_starttag(self, tag, attrs):
        attributes = dict(attrs)
        href = attributes.get("href")
        if tag == "a" and href and href.startswith("/") and not href.startswith("//"):
            self.links.add(urlsplit(href).path)
        if tag in ("h1", "h2") and attributes.get("id"):
            self.headings.add(attributes["id"])
        if tag == "h1":
            self.title_parts = []
        if tag == "meta" and attributes.get("name") == "aihot-release":
            self.releases.add(attributes.get("content"))

    def handle_data(self, data):
        if self.title_parts is not None:
            self.title_parts.append(data)

    def handle_endtag(self, tag):
        if tag == "h1" and self.title_parts is not None:
            self.titles.add(" ".join("".join(self.title_parts).split()))
            self.title_parts = None


def read_page(opener, origin, path):
    try:
        with opener.open(origin + path, timeout=5) as response:
            if response.status != 200 or response.headers.get("Content-Type", "").split(";")[0].strip() != "text/html":
                raise RuntimeError(f"{origin}{path} 没有返回读者页面。")
            return ReaderPage(response)
    except urllib.error.HTTPError as error:
        with error:
            raise RuntimeError(f"{origin}{path} 无法打开，返回 {error.code}。") from error


def require_not_found(opener, origin, path):
    try:
        with opener.open(origin + path, timeout=5) as response:
            status = response.status
    except urllib.error.HTTPError as error:
        with error:
            status = error.code
    if status != 404:
        raise RuntimeError(f"发布版私有入口 {path} 应返回 404，实际为 {status}。")


def assert_web_ready(project, expected_release=None):
    if expected_release is None:
        expected_release = reader_release(project)
    data = project / ".data"
    runtime = json.loads((data / "formal-publication/runtime.json").read_text())
    web = json.loads((data / "local-preview/current.json").read_text())
    if web.get("origin") != "http://127.0.0.1:59255" or not Path(web["session"]).is_relative_to(data):
        raise RuntimeError("运行目录里的读者站未就绪。")
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    private = web["origin"]
    formal = f"http://127.0.0.1:{runtime['webPort']}"
    originals = {"/platform-originals", "/retail-desks"}
    for origin in (private, formal):
        with opener.open(origin + "/api/health", timeout=3) as response:
            health = json.load(response)
            if response.status != 200 or not isinstance(health, dict) or health.get("ok") is not True:
                raise RuntimeError(f"{origin} 站点健康检查未通过。")
            if expected_release is not None and health.get("release") != expected_release:
                raise RuntimeError(f"{origin} 接口运行版本与待验收版本不一致。")
        home = read_page(opener, origin, "/")
        if "desk-news-heading" not in home.headings or "/daily" not in home.links:
            raise RuntimeError(f"{origin} 首页缺少经营精选或日报入口。")
        daily = read_page(opener, origin, "/daily")
        if not any(title == "电商日报" or title.startswith("电商日报 · ") for title in daily.titles):
            raise RuntimeError(f"{origin} 日报缺少正文标题。")
        if expected_release is not None:
            for path, page in (("/", home), ("/daily", daily)):
                if page.releases != {expected_release}:
                    raise RuntimeError(f"{origin}{path} 页面运行版本与待验收版本不一致。")
        if origin == private:
            if "/platform-originals" not in home.links or not originals <= daily.links:
                raise RuntimeError("个人版首页或日报缺少原文入口。")
        elif originals & (home.links | daily.links):
            raise RuntimeError("发布版首页或日报展示了个人版原文入口。")
    for path in sorted(originals):
        read_page(opener, private, path)
        require_not_found(opener, formal, path)
        require_not_found(opener, formal, "/api/site" + path)
    for path, list_keys in (("/platform-originals", ("items", "platforms", "channels")),
                            ("/retail-desks", ("items",))):
        with opener.open(private + "/api/site" + path, timeout=3) as response:
            reading = json.load(response)
            if (response.status != 200 or not isinstance(reading, dict)
                    or any(not isinstance(reading.get(key), list) for key in list_keys)
                    or (path == "/retail-desks" and reading.get("section") != "retail")):
                raise RuntimeError(f"个人版没有接通原文栏目 {path}。")


def verify_web(source, support, expected_commit=None):
    project = verified_project(source, support)
    commit = json.loads((project / ".release.json").read_text())["commit"]
    if expected_commit is not None and commit != expected_commit:
        raise RuntimeError(f"运行版本与待验收版本不一致（运行 {commit}，待验收 {expected_commit}）。")
    assert_web_ready(project, expected_commit)
    return commit


def connect(source, support, project):
    active = support / "active.json"
    if active.exists():
        raise RuntimeError("启动入口已接好。")
    assert_web_ready(project)
    data = source / ".data"
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    backup = data / f"before-macos-runtime-{stamp}"
    paths = []
    with ExitStack() as stack:
        stopped(stack, data)
        backup.mkdir(mode=0o700)
        try:
            for name in STATE_DIRS:
                original = data / name
                original.rename(backup / name)
                paths.append(name)
                original.symlink_to(project / ".data" / name, target_is_directory=True)
            with tempfile.NamedTemporaryFile(mode="w", dir=support, delete=False) as pending:
                json.dump({"source": str(source), "backup": str(backup)}, pending, ensure_ascii=False)
            Path(pending.name).replace(active)
        except BaseException:
            for name in reversed(paths):
                path = data / name
                if path.is_symlink():
                    path.unlink()
                (backup / name).rename(path)
            raise
    print(backup)


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("copy-stopped", "connect", "verify-web"))
    parser.add_argument("--expect-commit", help="待验收版本的完整 Git 提交号，仅用于 verify-web")
    args = parser.parse_args()
    if args.expect_commit is not None and args.action != "verify-web":
        parser.error("--expect-commit 仅用于 verify-web")
    try:
        if args.action == "verify-web":
            commit = verify_web(ROOT, SUPPORT, args.expect_commit)
            print("当前安装记录版本 " + commit[:12])
            if args.expect_commit is not None:
                print("两版正在运行的网页与接口均回报该版本。")
            print("两版首页和日报入口正常，个人版两种原文栏目可读，发布版私有入口符合公开范围。")
        else:
            project = verified_project(ROOT, SUPPORT)
            if args.action == "copy-stopped":
                copy_stopped(ROOT, project)
            else:
                connect(ROOT, SUPPORT, project)
    except (OSError, ValueError, KeyError, RuntimeError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"未能接续本机数据：{error}\n")

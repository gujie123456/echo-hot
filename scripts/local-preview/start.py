"""Local macOS reader preview. Each fresh session owns its PostgreSQL server and web processes."""
import argparse
import contextlib
import fcntl
import hashlib
import json
import os
import re
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
TOOLS = ROOT / ".data/tools"
STATE = ROOT / ".data/local-preview"

# Only source inputs go into the disposable build. Exclude installed dependencies, generated
# assets, local settings and anything outside the project. A live session keeps its own bundle.
SOURCE_DIRS = ("assets", "apps", "packages", "modules", "industry", "site", "tests", "database", "scripts")
EXCLUDED = {"node_modules", "build", "dist", ".react-router", ".cache", ".git", ".data", "__pycache__"}
ROOT_FILES = ("package.json", "package-lock.json", "tsconfig.base.json")


def source_snapshot(destination=None):
    paths = [Path(name) for name in ROOT_FILES]
    for rel in SOURCE_DIRS:
        for folder, dirs, files in os.walk(ROOT / rel):
            dirs[:] = [d for d in dirs if d not in EXCLUDED and not d.startswith(".")]
            for name in files:
                if not name.startswith(".") and not name.endswith((".pem", ".key")):
                    paths.append((Path(folder) / name).relative_to(ROOT))
    digest = hashlib.sha256()
    for rel in sorted(paths):
        source = ROOT / rel
        if source.is_symlink():
            raise RuntimeError("演示源码快照不读取符号链接：" + str(rel))
        data = source.read_bytes()
        executable = bool(source.stat().st_mode & 0o111)
        digest.update(rel.as_posix().encode() + b"\0" + bytes([executable]) + hashlib.sha256(data).digest())
        if destination:
            target = destination / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
            target.chmod(0o700 if executable else 0o600)
    return digest.hexdigest()


def tools():
    bundled = TOOLS / "node-v24.22.1-darwin-arm64/bin"
    node = bundled / "node" if (bundled / "node").is_file() else shutil.which("node")
    npm = bundled / "npm" if (bundled / "npm").is_file() else shutil.which("npm")
    pg = TOOLS / "pgsql-17.6/bin"
    if not (pg / "pg_ctl").is_file():
        pg_config = shutil.which("pg_config")
        if pg_config:
            pg = Path(subprocess.check_output([pg_config, "--bindir"], text=True).strip())
    if not node or not npm or not all((pg / name).is_file() for name in ("postgres", "initdb", "psql", "createdb")):
        raise RuntimeError("需要 Node 24、npm 和 PostgreSQL 17；请按 docs/product/本机演示.md 准备本机工具。")
    version = subprocess.check_output([node, "--version"], text=True).strip()
    match = re.fullmatch(r"v(\d+)\.(\d+)\.(\d+)", version)
    if not match or int(match[1]) != 24 or tuple(map(int, match.groups())) < (24, 22, 1):
        raise RuntimeError("演示要求 Node 24.22.1 或更新的 24.x，实际为 " + version)
    pg_version = subprocess.check_output([pg / "postgres", "--version"], text=True).strip()
    if not re.search(r"\b17(?:\.|\s|$)", pg_version):
        raise RuntimeError("演示要求 PostgreSQL 17，实际为 " + pg_version)
    cache = Path(os.environ.get("ECHO_PREVIEW_NPM_CACHE") or (TOOLS / "npm-cache" if (TOOLS / "npm-cache").is_dir() else Path.home() / ".npm"))
    return Path(node), Path(npm), pg, cache.resolve()


class LocalRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if urllib.parse.urlsplit(newurl).hostname != "127.0.0.1":
            raise ValueError("演示地址不能跳到外部站点。")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}), LocalRedirects())


def fetch(url):
    if urllib.parse.urlsplit(url).hostname != "127.0.0.1":
        raise ValueError("演示仅访问本机。")
    with HTTP.open(url, timeout=2) as response:
        return response.read().decode("utf-8")


def live(info_file, version, release):
    try:
        info = json.loads(info_file.read_text())
        if info.get("sourceDigest") != version or info.get("release") != release:
            return None
        for key in ("supervisor", "apiPid", "webPid"):
            os.kill(info[key], 0)
        origin = info["origin"]
        if isinstance(json.loads(fetch(origin + "/api/site/timeline")).get("cards"), list) and "只看未读" in fetch(origin + "/"):
            return info
    except (OSError, ValueError, TypeError, KeyError, urllib.error.URLError):
        pass
    return None


def show(info, open_browser, admin=False):
    if admin:
        url = info["origin"] + "/admin/local-reader"
        print("本机真实信源与评分：" + url, flush=True)
        print("本次管理员密码文件：" + str(Path(info["session"]) / "admin-password.txt"), flush=True)
        if open_browser:
            subprocess.run(["/usr/bin/open", url], check=True)
        return
    url = info["origin"]
    print("本机资讯首页：" + url, flush=True)
    if open_browser:
        subprocess.run(["/usr/bin/open", url], check=False)


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def wait_for(check, process):
    for _ in range(250):
        if process.poll() is not None:
            raise RuntimeError("本机服务启动失败，请查看本次日志。")
        try:
            if check():
                return
        except (OSError, urllib.error.URLError):
            pass
        time.sleep(0.1)
    raise RuntimeError("等待本机服务超时。")


def launch(state=STATE, open_browser=True, admin=False, web_port_hint=0):
    state.mkdir(parents=True, exist_ok=True, mode=0o700)
    current = state / "current.json"
    with (state / "start.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        release = None
        manifest = ROOT / ".release.json"
        if manifest.is_file():
            metadata = json.loads(manifest.read_text())
            if metadata.get("readerReleaseIdentity") is True:
                release = metadata["commit"]
        version = source_snapshot()
        info = live(current, version, release)
        if info:
            print("已复用与当前源码一致的本机演示。")
            show(info, open_browser, admin)
            return
        node, npm, pg_bin, cache = tools()
        if not Path("/usr/bin/sandbox-exec").is_file():
            raise RuntimeError("缺少 macOS 回环网络沙箱工具 sandbox-exec。")

        run = Path(tempfile.mkdtemp(prefix="session-", dir=state))
        print("正在启动本机资讯网站。本次日志：" + str(run), flush=True)
        with (run / "startup.log").open("w", buffering=1) as log, contextlib.ExitStack() as cleanup:
            work = run / "workspace"
            cleanup.callback(shutil.rmtree, work, True)
            if source_snapshot(work) != version:
                raise RuntimeError("项目文件在准备时发生了变化，请重新启动。")
            preview = work / "scripts/local-preview"
            sandbox = ["/usr/bin/sandbox-exec", "-f", str(preview / "loopback.sb")]
            env = {
                "HOME": str(run), "TMPDIR": str(run), "LC_ALL": "C", "TZ": "Asia/Shanghai",
                "PATH": os.pathsep.join(map(str, [node.parent, npm.parent, pg_bin, "/usr/bin", "/bin", "/usr/sbin"])),
                "AIHOT_DATA_DIR": str(run / "data"), "AIHOT_CREDENTIALS_DIR": str(run / "empty"),
                "AIHOT_ENVIRONMENT": "local-demo", "COLLECT_ENABLED": "false", "MODEL_CALLS_ENABLED": "false",
                "FEISHU_INTERNAL_ENABLED": "false", "FEISHU_CONTENT_PUSH_ENABLED": "false",
                "FEISHU_ALERT_ENABLED": "false", "INDEXNOW_SUBMIT_ENABLED": "false",
                "SESSION_SECRET": secrets.token_hex(32), "IMG_PROXY_SIGN_SECRET": secrets.token_hex(32),
                "ADMIN_PASSWORD": secrets.token_urlsafe(24), "LLM_BASE_URL": "http://127.0.0.1:1/v1",
                "NODE_OPTIONS": '--require "' + str(preview / "loopback-bind.cjs") + '"',
                "PGHOST": "127.0.0.1", "PGPORT": str(free_port()), "PGUSER": "echo_preview",
                "PGPASSWORD": secrets.token_hex(24), "PGCONNECT_TIMEOUT": "2",
            }
            if release is not None:
                env["AIHOT_RELEASE"] = release
            def cmd(args, extra=None):
                return subprocess.run(sandbox + list(args), env={**env, **(extra or {})},
                                      cwd=work, stdout=log, stderr=subprocess.STDOUT, check=True)

            def child(args, extra=None):
                proc = subprocess.Popen(sandbox + list(args), env={**env, **(extra or {})}, cwd=work, stdout=log, stderr=subprocess.STDOUT)
                def close():
                    if proc.poll() is None:
                        proc.terminate()
                        try:
                            proc.wait(timeout=10)
                        except subprocess.TimeoutExpired:
                            proc.kill()
                            proc.wait()
                cleanup.callback(close)
                return proc

            cmd([npm, "ci", "--offline", "--no-audit", "--no-fund"], {"npm_config_cache": str(cache)})
            cmd([npm, "run", "build", "-w", "@aihot/web"])

            cluster = run / "pgdata"
            cleanup.callback(shutil.rmtree, cluster, True)
            password = run / "pg-password"
            password.write_text(env["PGPASSWORD"] + "\n")
            try:
                cmd([pg_bin / "initdb", "-D", cluster, "-U", env["PGUSER"], "-A", "scram-sha-256", "--pwfile", password,
                     "--encoding=UTF8", "--locale=C", "--no-sync"])
            finally:
                password.unlink(missing_ok=True)
            pg = child([pg_bin / "postgres", "-D", cluster, "-h", "127.0.0.1", "-p", env["PGPORT"], "-c", "unix_socket_directories="])
            def own_database():
                result = subprocess.run([pg_bin / "psql", "-XAt", "-d", "postgres", "-c", "SHOW data_directory"],
                                        env=env, capture_output=True, text=True)
                return result.returncode == 0 and Path(result.stdout.strip()).resolve() == cluster.resolve()
            wait_for(own_database, pg)
            db = "echo_local_demo_test"
            cmd([pg_bin / "createdb", db])
            env["DATABASE_URL"] = "postgres://{}:{}@127.0.0.1:{}/{}".format(env["PGUSER"], env["PGPASSWORD"], env["PGPORT"], db)
            cmd([node, "scripts/migrate.ts"])
            # The read-only runs screen counts jobs even in a preview that has no worker.
            cmd([node, "--input-type=module", "--eval",
                 "import { getBoss, stopBoss } from './packages/backend/src/jobs/queue.ts';"
                 "await getBoss(); await stopBoss();"])


            front_access = {"ECHO_LOCAL_FRONT_TOKEN": secrets.token_hex(32)}
            api_port = free_port()
            api_url = "http://127.0.0.1:" + str(api_port)
            env.update(API_HOST="127.0.0.1", WEB_HOST="127.0.0.1", API_PORT=str(api_port),
                       API_BASE_URL=api_url, WEB_PORT=str(web_port_hint), SITE_URL="http://127.0.0.1:0")

            # Let the actual web listener obtain its port first. The API and the publication jobs
            # must know that final origin before they generate even their first absolute URL.
            web = child([node, "apps/web/server.ts"], {"NODE_ENV": "production", **front_access})
            def web_port():
                for line in (run / "startup.log").read_text(errors="replace").splitlines():
                    if '"msg":"web started"' in line:
                        return json.loads(line)["port"]
                return None
            wait_for(web_port, web)
            origin = "http://127.0.0.1:" + str(web_port())
            env["SITE_URL"] = origin
            api = child([node, "apps/api/src/main.ts"], {"NODE_ENV": "production",
                        "ECHO_LOCAL_READER_DIR": str(ROOT / ".data/personal-reader"), **front_access})
            wait_for(lambda: fetch(api_url + "/api/health"), api)
            for route in ("/", "/all", "/hot", "/daily", "/weekly", "/monthly", "/daily/archive", "/topics"):
                page = fetch(origin + route)
                if "ECHO HOT" not in page or "【演练】" in page:
                    raise RuntimeError("未能从本机订阅打开读者栏目 " + route)
            if json.loads(fetch(origin + "/api/v1/items"))["items"]:
                raise RuntimeError("独立公开资料库含有非预期内容。")
            info = {"sourceDigest": version, "release": release, "supervisor": os.getpid(), "webPid": web.pid, "apiPid": api.pid,
                    "origin": origin, "session": str(run)}
            marker = run / "ready.json"
            marker.write_text(json.dumps(info, ensure_ascii=False))
            (run / "admin-password.txt").write_text(env["ADMIN_PASSWORD"] + "\n")
            marker.replace(current)
            fcntl.flock(lock, fcntl.LOCK_UN)
            show(info, open_browser, admin)
            print("本窗口保持打开即可浏览。按 Ctrl+C 停止本次演示。\n后台密码仅保存在：" + str(run / "admin-password.txt"), flush=True)
            try:
                while all(p.poll() is None for p in (pg, web, api)):
                    time.sleep(1)
            finally:
                fcntl.flock(lock, fcntl.LOCK_EX)
                with contextlib.suppress(FileNotFoundError):
                    if json.loads(current.read_text()).get("supervisor") == os.getpid():
                        current.unlink()
                (run / "admin-password.txt").unlink(missing_ok=True)


if __name__ == "__main__":
    os.umask(0o077)
    for stop in (signal.SIGTERM, signal.SIGHUP):
        signal.signal(stop, lambda signum, frame: sys.exit(0))
    try:
        cli = argparse.ArgumentParser(description="打开 ECHO HOT 本机站点")
        cli.add_argument("--no-open", action="store_true")
        cli.add_argument("--admin", action="store_true")
        cli.add_argument("--port", type=int, default=0, help="新会话使用指定的本机网页端口")
        args = cli.parse_args()
        if not 0 <= args.port <= 65535:
            cli.error("端口须在 0 到 65535 之间")
        launch(open_browser=not args.no_open, admin=args.admin, web_port_hint=args.port)
    except KeyboardInterrupt:
        pass
    except (OSError, RuntimeError, subprocess.CalledProcessError) as exc:
        print("本机演示未能启动：" + str(exc), file=sys.stderr)
        sys.exit(1)

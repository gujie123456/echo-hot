"""Operate the private local source catalogue using its own persistent PostgreSQL cluster."""
import argparse
import datetime
import fcntl
import json
import os
from pathlib import Path
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
STATE = ROOT / ".data" / "real-sources"
TOOLS = ROOT / ".data" / "tools"
DB = "echo_source_pilot"
USER = "echo_source_pilot"


def find_tool(name, bundled):
    for path in (os.environ.get("ECHO_NODE") if name == "node" else None,
                 str(Path(os.environ["ECHO_PG_BIN"]) / name) if name != "node" and "ECHO_PG_BIN" in os.environ else None,
                 str(bundled), shutil.which(name)):
        if path and os.access(path, os.X_OK):
            return Path(path).resolve()
    raise RuntimeError(f"找不到 {name}。请安装项目支持的 Node 及 PostgreSQL 工具，或指定 ECHO_NODE、ECHO_PG_BIN。")


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return str(sock.getsockname()[1])


def run(mode):
    node = find_tool("node", TOOLS / "node-v24.22.1-darwin-arm64/bin/node")
    pg = find_tool("postgres", TOOLS / "pgsql-17.6/bin/postgres").parent
    if not (ROOT / "node_modules").is_dir():
        raise RuntimeError("请先在本项目按锁文件安装依赖。")
    STATE.mkdir(mode=0o700, parents=True, exist_ok=True)
    cluster = STATE / "pgdata"
    key = STATE / "pg-password"
    with (STATE / "run.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if cluster.exists() and not key.is_file():
            raise RuntimeError("试点库已有数据但缺少本机密码文件，已停止。")
        if not key.exists():
            key.write_text(secrets.token_hex(24) + "\n")
        password = key.read_text().strip()
        port = free_port()
        isolated = STATE / "runtime"
        isolated.mkdir(mode=0o700, exist_ok=True)
        env = {"PATH": os.pathsep.join(map(str, [node.parent, pg, "/usr/bin", "/bin"])),
               "HOME": str(isolated), "LC_ALL": "C", "TZ": "Asia/Shanghai",
               "PGUSER": USER, "PGHOST": "127.0.0.1", "PGPORT": port, "PGPASSWORD": password, "PGCONNECT_TIMEOUT": "2",
               "AIHOT_DATA_DIR": str(STATE / "files"), "AIHOT_CREDENTIALS_DIR": str(isolated / "no-credentials"),
               "COLLECT_ENABLED": "false", "MODEL_CALLS_ENABLED": "false", "FEISHU_INTERNAL_ENABLED": "false",
               "FEISHU_CONTENT_PUSH_ENABLED": "false", "INDEXNOW_SUBMIT_ENABLED": "false"}
        if not cluster.exists():
            with tempfile.TemporaryDirectory(prefix="init-", dir=STATE) as temp:
                staged = Path(temp) / "database"
                subprocess.run([pg / "initdb", "-D", staged, "-U", USER, "-A", "scram-sha-256", "--pwfile", key,
                                "--encoding=UTF8", "--locale=C"], env=env, check=True, stdout=subprocess.DEVNULL)
                staged.rename(cluster)
        with (STATE / "postgres.log").open("a") as log:
            server = subprocess.Popen([pg / "postgres", "-D", cluster, "-h", "127.0.0.1", "-p", port,
                                       "-c", "unix_socket_directories="], env=env, stdout=log, stderr=log)
            try:
                for _ in range(150):
                    if server.poll() is not None:
                        raise RuntimeError("专属数据库未启动，请检查 .data/real-sources/postgres.log。")
                    p = subprocess.run([pg / "psql", "-XAt", "-d", "postgres", "-c", "SHOW data_directory"],
                                       env=env, capture_output=True, text=True)
                    if p.returncode == 0 and Path(p.stdout.strip()).resolve() == cluster.resolve():
                        break
                    time.sleep(.1)
                else:
                    raise RuntimeError("等待专属数据库启动超时。")
                db_exists = subprocess.check_output([pg / "psql", "-XAt", "-d", "postgres", "-c",
                                                    f"SELECT 1 FROM pg_database WHERE datname='{DB}'"], env=env, text=True)
                if not db_exists.strip():
                    subprocess.run([pg / "createdb", DB], env=env, check=True)
                env["DATABASE_URL"] = f"postgres://{USER}:{password}@127.0.0.1:{port}/{DB}"
                subprocess.run([node, "scripts/migrate.ts"], cwd=ROOT, env=env, check=True, stdout=subprocess.DEVNULL)
                if mode == "collect":
                    env["COLLECT_ENABLED"] = "true"
                result = subprocess.run([node, HERE / "catalog.ts", mode], cwd=ROOT, env=env)
                if (STATE / "catalog.json").is_file():
                    subprocess.run([sys.executable, HERE / "render.py", STATE / "catalog.json", STATE / "index.html"],
                                   cwd=ROOT, env=env, check=True)
                result.check_returncode()
            finally:
                if server.poll() is None:
                    server.send_signal(signal.SIGINT)
                    server.wait(timeout=45)


def due():
    now = datetime.datetime.now(datetime.timezone.utc)
    catalog = STATE / "catalog.json"
    config = HERE / "sources.json"
    refresh = not catalog.exists() or catalog.stat().st_mtime < config.stat().st_mtime
    if not refresh:
        rows = json.loads(catalog.read_text())["sources"]
        for row in rows:
            if row["permissionState"] != "approved":
                continue
            next_fetch = row["nextFetchAt"]
            expiry = datetime.datetime.fromisoformat(row["reviewUntil"].replace("Z", "+00:00"))
            if not next_fetch or datetime.datetime.fromisoformat(next_fetch.replace("Z", "+00:00")) <= now or expiry <= now:
                refresh = True
                break
    if refresh:
        run("collect")
    else:
        print("所有来源均未到抓取时间，未访问外部站点。")
    marker = STATE / "scheduled-check.json"
    temp = marker.with_suffix(".new")
    temp.write_text(json.dumps({"checkedAt": now.isoformat(), "collectionChecked": refresh}) + "\n")
    temp.replace(marker)


def watching():
    lock_file = STATE / "watch.lock"
    if not lock_file.exists():
        return False
    with lock_file.open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return True
    return False


def watch():
    STATE.mkdir(mode=0o700, parents=True, exist_ok=True)
    marker = STATE / "watch.json"
    stop = STATE / "stop-watch"
    with (STATE / "watch.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print("本机已有一个正在运行的跟踪会话。")
            return
        stop.unlink(missing_ok=True)
        try:
            while not stop.exists():
                now = datetime.datetime.now(datetime.timezone.utc)
                try:
                    due()
                except subprocess.CalledProcessError as error:
                    print("本轮没有全部成功：" + str(error), file=sys.stderr)
                next_times = []
                catalog = STATE / "catalog.json"
                if catalog.is_file():
                    for source in json.loads(catalog.read_text())["sources"]:
                        if source["permissionState"] != "approved":
                            continue
                        for timestamp in (source["nextFetchAt"], source["reviewUntil"]):
                            if timestamp:
                                event = datetime.datetime.fromisoformat(timestamp.replace("Z", "+00:00"))
                                if event > now:
                                    next_times.append(event)
                next_check = min(next_times) if next_times else now + datetime.timedelta(hours=12)
                temp = marker.with_suffix(".new")
                temp.write_text(json.dumps({"pid": os.getpid(), "lastCheckAt": now.isoformat(),
                                            "nextCheckAt": next_check.isoformat()}) + "\n")
                temp.replace(marker)
                print("下次检查：" + next_check.astimezone().isoformat(timespec="seconds") + "；Ctrl+C 停止。", flush=True)
                # Compare wall time after waking. No DB or endpoint is contacted while waiting.
                while not stop.exists():
                    remaining = (next_check - datetime.datetime.now(datetime.timezone.utc)).total_seconds()
                    if remaining <= 0:
                        break
                    time.sleep(min(5, remaining))
        finally:
            marker.unlink(missing_ok=True)
            stop.unlink(missing_ok=True)


def watcher_command(mode):
    active = watching()
    if mode == "stop":
        if active:
            (STATE / "stop-watch").touch()
        print("已请求停止当前会话。" if active else "当前没有运行中的跟踪会话。")
    else:
        print("跟踪运行中。" if active else "当前没有运行中的跟踪会话。")
        if active and (STATE / "watch.json").is_file():
            print((STATE / "watch.json").read_text().strip())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="正式采集器本机试点，不启动模型、worker 或推送。")
    parser.add_argument("mode", choices=("collect", "status", "due", "watch", "watch-status", "stop"))
    os.umask(0o077)
    for sig in (signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, lambda *_: sys.exit(1))
    try:
        mode = parser.parse_args().mode
        if mode == "watch":
            watch()
        elif mode == "due":
            due()
        elif mode in ("watch-status", "stop"):
            watcher_command(mode)
        else:
            run(mode)
    except KeyboardInterrupt:
        pass
    except (OSError, RuntimeError, subprocess.CalledProcessError) as err:
        print(str(err), file=sys.stderr)
        sys.exit(1)

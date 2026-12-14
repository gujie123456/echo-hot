"""Persistent, loopback-only publication workspace, separate from the personal reader."""
import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
import fcntl
import importlib.util
import json
import os
from pathlib import Path
import plistlib
import re
import secrets
import socket
import subprocess
import sys
import time
import urllib.request
from urllib.parse import urlencode, urlsplit

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
STATE = ROOT / ".data/formal-publication"
DATABASE = "echo_formal_publication"
MODEL_ID = "qwen2.5-7b-instruct-q4_k_m"


def find_tools(node_override=None, pg_override=None):
    if bool(node_override) != bool(pg_override):
        raise RuntimeError("自定义工具请同时提供 --node 和 --pg-bin。")
    node = pg = None
    if not node_override or not pg_override:
        spec = importlib.util.spec_from_file_location("echo_preview_tools", ROOT / "scripts/local-preview/start.py")
        preview = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(preview)
        node, _, pg, _ = preview.tools()
    node = Path(node_override).resolve() if node_override else node
    pg = Path(pg_override).resolve() if pg_override else pg
    version = subprocess.check_output([node, "--version"], text=True).strip()
    match = re.fullmatch(r"v(\d+)\.(\d+)\.(\d+)", version)
    if not match or int(match[1]) != 24 or tuple(map(int, match.groups())) < (24, 22, 1):
        raise RuntimeError("需要 Node 24.22.1 或更新的 24.x。")
    version = subprocess.check_output([pg / "postgres", "--version"], text=True)
    if not re.search(r"\b17(?:\.|\s|$)", version):
        raise RuntimeError("需要 PostgreSQL 17。")
    return node, pg


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def settings(model_override=None):
    path = STATE / "runtime.json"
    if path.exists():
        value = json.loads(path.read_text())
    else:
        ports = []
        while len(ports) < 4:
            port = free_port()
            if port not in ports and port != 59255:
                ports.append(port)
        value = {
            "database": DATABASE, "root": str(ROOT),
            **dict(zip(("pgPort", "apiPort", "webPort", "modelPort"), ports)),
            "password": secrets.token_hex(24), "adminPassword": secrets.token_urlsafe(24),
            "sessionSecret": secrets.token_hex(32), "imageSecret": secrets.token_hex(32),
            "modelKey": secrets.token_hex(24),
        }
    if value.get("database") != DATABASE or value.get("root") != str(ROOT):
        raise RuntimeError("持久目录不属于当前独立出版库，拒绝操作。")
    ports = [value[key] for key in ("pgPort", "apiPort", "webPort", "modelPort")]
    if len(set(ports)) != 4 or any(type(p) is not int or not 1 <= p <= 65535 or p == 59255 for p in ports):
        raise RuntimeError("独立端口配置无效。")
    default_model = ROOT / ".data/personal-reader-model/7b/qwen2.5-7b-instruct-q4_k_m-00001-of-00002.gguf"
    value["modelPath"] = str(Path(model_override or value.get("modelPath") or default_model).resolve())
    path.write_text(json.dumps(value, indent=2))
    path.chmod(0o600)
    password = STATE / "admin-password.txt"
    if not password.exists():
        password.write_text(value["adminPassword"])
    return value


def environment(value, node, pg, action):
    result = {
        "HOME": str(STATE), "LC_ALL": "C", "TZ": "Asia/Shanghai",
        "PATH": os.pathsep.join(map(str, (node.parent, pg, "/usr/bin", "/bin", "/usr/sbin", "/sbin"))),
        "DATABASE_URL": f"postgres://echo_formal_local:{value['password']}@127.0.0.1:{value['pgPort']}/{DATABASE}",
        "PGHOST": "127.0.0.1", "PGPORT": str(value["pgPort"]),
        "PGUSER": "echo_formal_local", "PGPASSWORD": value["password"],
        "NODE_ENV": "production", "AIHOT_ENVIRONMENT": "local-formal",
        "API_HOST": "127.0.0.1", "WEB_HOST": "127.0.0.1",
        "API_PORT": str(value["apiPort"]), "WEB_PORT": str(value["webPort"]),
        "API_BASE_URL": f"http://127.0.0.1:{value['apiPort']}",
        "SITE_URL": f"http://127.0.0.1:{value['webPort']}",
        "AIHOT_DATA_DIR": str(STATE / "data"), "AIHOT_CREDENTIALS_DIR": str(STATE / "empty-credentials"),
        "ADMIN_PASSWORD": value["adminPassword"], "SESSION_SECRET": value["sessionSecret"],
        "IMG_PROXY_SIGN_SECRET": value["imageSecret"],
        "COLLECT_ENABLED": "true" if action == "collect" else "false",
        "MODEL_CALLS_ENABLED": "true" if action in ("analyze", "check-model") else "false",
        "FEISHU_INTERNAL_ENABLED": "false", "FEISHU_CONTENT_PUSH_ENABLED": "false",
        "INDEXNOW_SUBMIT_ENABLED": "false", "LLM_BASE_URL": f"http://127.0.0.1:{value['modelPort']}/v1",
        "LLM_API_KEY": value["modelKey"], "LLM_MODEL": MODEL_ID,
        "HF_HUB_OFFLINE": "1", "TOKENIZERS_PARALLELISM": "false",
    }
    manifest = ROOT / ".release.json"
    if manifest.is_file():
        release = json.loads(manifest.read_text())
        if release.get("readerReleaseIdentity") is True:
            result["AIHOT_RELEASE"] = release["commit"]
    if action == "collect":
        result["EGRESS_SYNTHETIC_DNS_HOSTS"] = ",".join((
            "www.info.gov.hk", "www.mofcom.gov.cn", "www.gov.uk", "www.federalregister.gov",
            "docs.cloud.google.com", "github.com", "raw.githubusercontent.com", "www.cpsc.gov",
        ))
    proxies = urllib.request.getproxies()
    proxy = proxies.get("https") or proxies.get("http")
    if proxy:
        result["EGRESS_PROXY_URL"] = proxy
    return result


def run(args, env):
    with (STATE / "operations.log").open("a") as log:
        subprocess.run(list(map(str, args)), cwd=ROOT, env=env, stdout=log, stderr=subprocess.STDOUT, check=True)


def healthy(url):
    try:
        http = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with http.open(url, timeout=1) as response:
            return response.status == 200
    except OSError:
        return False


def owned_pid(name):
    path = STATE / (name + ".pid")
    if not path.exists():
        return None
    pid = int(path.read_text())
    command = subprocess.run(["ps", "-p", str(pid), "-o", "command="], capture_output=True, text=True).stdout.strip()
    marker = str(HERE / "local-model.py") if name == "model" else "echo-formal-publication-" + name
    return pid if marker in command else None


def owns_service_port(name, url):
    pid = owned_pid(name)
    if pid is None:
        return False
    result = subprocess.run(["/usr/sbin/lsof", "-nP", "-a", "-p", str(pid),
                             "-iTCP:" + str(urlsplit(url).port), "-sTCP:LISTEN", "-t"],
                            capture_output=True, text=True)
    return str(pid) in result.stdout.splitlines()


def service(name, args, env, url):
    if healthy(url):
        if not owns_service_port(name, url):
            raise RuntimeError(f"{name} 端口已被其他进程占用，未将其视作本站。")
        return
    with (STATE / (name + ".log")).open("a") as log:
        process = subprocess.Popen(list(map(str, args)), cwd=ROOT, env=env, stdin=subprocess.DEVNULL,
                                   stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
    (STATE / (name + ".pid")).write_text(str(process.pid))
    for _ in range(300):
        if process.poll() is not None:
            raise RuntimeError(name + " 启动失败，请查看该进程日志；没有停止其他服务。")
        if healthy(url):
            if not owns_service_port(name, url):
                raise RuntimeError(name + " 响应来自其他进程，未将其视作本站。")
            return
        time.sleep(.2)
    raise RuntimeError(name + " 未按时就绪，请查看日志；数据库与已有数据保留。")


def stop_service(name):
    pid = owned_pid(name)
    if pid is not None:
        os.kill(pid, 15)
        for _ in range(100):
            if owned_pid(name) is None:
                break
            time.sleep(.1)
        else:
            raise RuntimeError(name + " 尚未退出，保留进程记录以便核查。")
    (STATE / (name + ".pid")).unlink(missing_ok=True)


def database_running(env, pg):
    return subprocess.run([pg / "pg_ctl", "-D", STATE / "pg", "status"], env=env,
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0


def initialize(value, env, node, pg, existing=False):
    if not (ROOT / "apps/web/build/server/index.js").is_file():
        raise RuntimeError("先运行 npm run build -w @aihot/web；前端改动后也需重新构建并 stop → init。")
    cluster = STATE / "pg"
    if not (cluster / "PG_VERSION").exists():
        if existing:
            raise RuntimeError("定时更新需要已经初始化的正式资料库。")
        password = STATE / "init-password"
        password.write_text(value["password"])
        try:
            run([pg / "initdb", "-D", cluster, "-U", "echo_formal_local", "-A", "scram-sha-256",
                 "--pwfile", password, "--encoding=UTF8", "--locale=C"], env)
        finally:
            password.unlink(missing_ok=True)
    if not database_running(env, pg):
        run([pg / "pg_ctl", "-D", cluster, "-l", STATE / "postgres.log", "-o",
             f"-h 127.0.0.1 -p {value['pgPort']} -k ''", "-w", "start"], env)
    found = subprocess.run([pg / "psql", "-d", "postgres", "-tAc",
                            "SELECT 1 FROM pg_database WHERE datname='echo_formal_publication'"],
                           env=env, text=True, capture_output=True, check=True).stdout.strip()
    if found != "1":
        if existing:
            raise RuntimeError("现有资料库中找不到正式站。")
        run([pg / "createdb", DATABASE], env)
    if not existing:
        run([node, "scripts/migrate.ts"], env)
        run([node, HERE / "local.mts", "register"], env)
    service("api", [node, "--title=echo-formal-publication-api", "apps/api/src/main.ts"], env,
            env["API_BASE_URL"] + "/api/health")
    service("web", [node, "--title=echo-formal-publication-web", "apps/web/server.ts"], env,
            env["SITE_URL"] + "/api/health")


@contextmanager
def model_session(value, env, python):
    reader_state = ROOT / ".data/personal-reader"
    reader_state.mkdir(parents=True, exist_ok=True)
    with (reader_state / "refresh.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        try:
            service("model", ["/usr/bin/sandbox-exec", "-f", ROOT / "scripts/local-preview/loopback.sb",
                    python, "-u", HERE / "local-model.py", str(value["modelPort"]), value["modelPath"]], env,
                    f"http://127.0.0.1:{value['modelPort']}/health")
            yield
        finally:
            stop_service("model")


def cycle_stage(node, stage, env):
    with (STATE / "operations.log").open("a") as log:
        result = subprocess.run([node, HERE / "cycle.ts", stage], cwd=ROOT, env=env,
                                stdout=subprocess.PIPE, stderr=log, text=True, check=True)
        log.write(result.stdout)
    prefix = "cycle-result "
    results = [line[len(prefix):] for line in result.stdout.splitlines() if line.startswith(prefix)]
    if len(results) != 1:
        raise RuntimeError(f"{stage} 没有返回唯一的运行结果。")
    data = json.loads(results[0])
    expected = list if stage == "collect" else dict
    if not isinstance(data, expected):
        raise RuntimeError(f"{stage} 返回的运行结果格式有误。")
    return data


def analyze_stage(node, article_id, env):
    command = ["/usr/bin/caffeinate", "-i", node, HERE / "local.mts", "analyze", article_id]
    lines = []
    with (STATE / "operations.log").open("a", buffering=1) as log, \
            subprocess.Popen(command, cwd=ROOT, env=env, stdout=subprocess.PIPE,
                             stderr=subprocess.STDOUT, encoding="utf-8") as process:
        for line in process.stdout:
            log.write(line)
            lines.append(line.rstrip("\r\n"))
        returncode = process.wait()
    if returncode:
        raise subprocess.CalledProcessError(returncode, command)
    if "analysis-finished" not in lines:
        raise ValueError("分析进程缺少完成记录。")

    steps = []
    for line in lines:
        label, _, payload = line.partition(" ")
        if label == "analysis":
            decision = json.loads(payload)
            if not isinstance(decision, dict) or decision.get("id") != article_id or not isinstance(decision.get("state"), str):
                raise ValueError("文章分析结果与待处理稿件不匹配。")
            state = decision["state"]
            if state in {"failed", "unknown-receipt"}:
                status = "failed"
            else:
                status = "complete" if state in {"pass", "block", "skipped"} else "incomplete"
            step = {"phase": label, "state": state, "status": status}
        elif label in {"grouping", "digest"}:
            step = {"phase": label, "state": "finished", "status": "complete"}
        elif label in {"analysis-incomplete", "grouping-incomplete", "digest-incomplete", "analysis-paused"}:
            phase, state = label.split("-", 1)
            step = {"phase": phase, "state": state, "status": "failed" if label == "analysis-incomplete" else "incomplete"}
        else:
            continue
        steps.append(step)

    statuses = {step["status"] for step in steps}
    status = next((value for value in ("failed", "incomplete", "complete") if value in statuses), "no_work")
    return {"articleId": article_id, "state": status, "steps": steps}


def run_cycle(value, node, pg, python, minutes):
    result = {"startedAt": datetime.now(timezone.utc).isoformat(), "collections": [], "planned": 0,
              "attempted": [], "modelResults": [], "model": "idle", "errors": [], "unresolvedSources": None}
    idle = environment(value, node, pg, "status")

    def publish_editions():
        try:
            edition = cycle_stage(node, "editions", idle)
            issued = result.get("daily", {}).get("issued", [])
            result["daily"] = {**edition, "issued": sorted(set(issued + edition["issued"]))}
        except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as error:
            result["errors"].append({"phase": "report", "reason": str(error)})

    phase = "startup"
    try:
        initialize(value, idle, node, pg, existing=True)
        phase = "collect"
        result["collections"] = cycle_stage(node, "collect", environment(value, node, pg, "collect"))
        result["errors"].extend(
            {"phase": "collect", "sourceId": source["sourceId"], "reason": "信源采集失败，请查阅本机运行记录。"}
            for source in result["collections"] if source["status"] == "failed"
        )
        # A ready edition should not wait for unrelated analysis or archival material.
        publish_editions()
        phase = "plan"
        plan = cycle_stage(node, "plan", idle)
        result["planned"] = result["remaining"] = len(plan["ids"])
        if plan["ids"] and not plan["currentPrice"]:
            result["model"] = "price_expired_or_missing"
        elif plan["ids"]:
            phase = "analysis"
            env = environment(value, node, pg, "analyze")
            deadline = time.monotonic() + minutes * 60
            blocker = None
            for article_id in plan["ids"]:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    blocker = "batch_time_limit"
                    break
                env["ECHO_FORMAL_BATCH_MINUTES"] = str(max(1, int(remaining / 60)))
                try:
                    with model_session(value, env, python):
                        result["attempted"].append(article_id)
                        try:
                            outcome = analyze_stage(node, article_id, env)
                        except (OSError, ValueError, subprocess.CalledProcessError) as error:
                            with (STATE / "operations.log").open("a") as log:
                                print(f"analysis-process-error {article_id}: {error}", file=log)
                            outcome = {"articleId": article_id, "state": "failed", "steps": [
                                {"phase": "analysis", "state": "process-error", "status": "failed"}]}
                        result["modelResults"].append(outcome)
                        if outcome["state"] == "failed":
                            result["errors"].append({"phase": "analysis", "articleId": article_id,
                                                     "reason": "文章处理失败，请查阅本机运行记录。"})
                except BlockingIOError:
                    blocker = "reader_busy"
                    break
            states = {outcome["state"] for outcome in result["modelResults"]}
            result["model"] = blocker or "idle"
            if "failed" in states:
                result["model"] = "failed"
            elif "incomplete" in states:
                result["model"] = "incomplete"
            elif "complete" in states and not blocker:
                result["model"] = "ran"
            if blocker and result["model"] != blocker:
                result["modelStop"] = blocker
            if result["attempted"]:
                result["remaining"] = len(cycle_stage(node, "plan", idle)["ids"])
                if result["remaining"] and result["model"] in {"idle", "ran"}:
                    result["model"] = "incomplete"
    except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as error:
        if phase == "analysis":
            result["model"] = "failed"
        result["errors"].append({"phase": phase, "reason": str(error)})
    finally:
        if phase != "startup":
            if "daily" not in result or result["attempted"]:
                publish_editions()
            if "daily" in result:
                try:
                    periods = cycle_stage(node, "periods", idle)
                    result["weekly"], result["monthly"] = periods["weekly"], periods["monthly"]
                except (OSError, ValueError, KeyError, RuntimeError, subprocess.CalledProcessError) as error:
                    result["errors"].append({"phase": "periods", "reason": str(error)})
                try:
                    result["daily"]["hot"] = cycle_stage(node, "hot", idle)
                except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as error:
                    result["errors"].append({"phase": "hot", "reason": str(error)})
            try:
                run([node, HERE / "local.mts", "status"], idle)
                sources = json.loads((STATE / "latest-state.json").read_text())["sources"]
                result["unresolvedSources"] = [
                    {"sourceId": source["id"], "failCount": source["fail_count"],
                     "lastAttemptAt": source["last_fetch_at"], "lastOkAt": source["last_ok_at"],
                     "nextFetchAt": source["next_fetch_at"]}
                    for source in sources if source["enabled"] and source["fail_count"] > 0
                ]
            except (OSError, ValueError, KeyError, RuntimeError, subprocess.CalledProcessError) as error:
                result["errors"].append({"phase": "status", "reason": str(error)})
        result["finishedAt"] = datetime.now(timezone.utc).isoformat()
        tmp = STATE / "last-cycle.tmp"
        tmp.write_text(json.dumps(result, ensure_ascii=False, indent=2))
        tmp.replace(STATE / "last-cycle.json")
        print(json.dumps(result, ensure_ascii=False), flush=True)
    if result["errors"]:
        raise RuntimeError("正式站有未完成步骤，详见 last-cycle.json。")


def launch_plist(args):
    command = [sys.executable, "-B", str(HERE / "local.py"), "cycle", "--max-minutes", str(args.max_minutes)]
    for flag, value in [("--node", args.node), ("--pg-bin", args.pg_bin), ("--model", args.model), ("--model-python", args.model_python)]:
        if value:
            command.extend([flag, str(Path(value).resolve())])
    return plistlib.dumps({"Label": "local.echo-hot.publication", "ProgramArguments": command, "RunAtLoad": True,
                           "StartCalendarInterval": [{"Minute": 5}, {"Minute": 35}],
                           "StandardOutPath": str(STATE / "timer.log"), "StandardErrorPath": str(STATE / "timer.log")}).decode()


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("init", "register", "collect", "status", "analyze", "check-model", "preflight", "report", "repair-report", "cycle", "launch-plist", "stop"))
    parser.add_argument("args", nargs="*")
    parser.add_argument("--node", help="Node 24 可执行文件；默认复用现有本机工具查找")
    parser.add_argument("--pg-bin", help="PostgreSQL 17 bin 目录")
    parser.add_argument("--model", help="现有 Qwen2.5 7B Q4_K_M 第一分片路径")
    parser.add_argument("--model-python", help="已安装 llama-cpp-python 的 Python 可执行文件")
    parser.add_argument("--max-minutes", type=int, default=30, help="分析批次时限；只在两篇之间停止，默认 30 分钟")
    args = parser.parse_args(argv)
    if not 1 <= args.max_minutes <= 60:
        raise RuntimeError("分析批次时限必须在 1 至 60 分钟之间。")
    if args.action == "launch-plist":
        print(launch_plist(args), end="")
        return
    os.umask(0o077)
    STATE.mkdir(parents=True, exist_ok=True, mode=0o700)
    for name in ("data", "empty-credentials"):
        (STATE / name).mkdir(exist_ok=True, mode=0o700)
    node, pg = find_tools(args.node, args.pg_bin)
    with (STATE / "lifecycle.lock").open("a") as lock:
        if args.action == "cycle":
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                print("已有本机正式站任务，等下次定时检查。", flush=True)
                return
            if (STATE / "timer-paused").exists() or not (STATE / "runtime.json").is_file():
                print("正式站已停止或尚未初始化。", flush=True)
                return
        else:
            fcntl.flock(lock, fcntl.LOCK_EX)
        value = settings(args.model)
        env = environment(value, node, pg, args.action)
        env["ECHO_FORMAL_BATCH_MINUTES"] = str(args.max_minutes)
        python = args.model_python or ROOT / ".data/personal-reader-model/venv/bin/python"
        if args.action == "init":
            initialize(value, env, node, pg)
            (STATE / "timer-paused").unlink(missing_ok=True)
        elif args.action == "stop":
            (STATE / "timer-paused").touch()
            for name in ("model", "web", "api"):
                stop_service(name)
            if database_running(env, pg):
                run([pg / "pg_ctl", "-D", STATE / "pg", "-m", "fast", "-w", "stop"], env)
        elif args.action == "cycle":
            run_cycle(value, node, pg, python, args.max_minutes)
        elif args.action in ("analyze", "check-model"):
            with model_session(value, env, python):
                run([node, HERE / "local.mts", args.action, *args.args], env)
        elif args.action == "preflight":
            if not database_running(env, pg):
                raise RuntimeError("预检需要已启动的本机正式库。")
            options = urlencode({"options": "-c default_transaction_read_only=on -c statement_timeout=15000"})
            env["DATABASE_URL"] += "?" + options
            subprocess.run([node, HERE / "local.mts", "preflight", *args.args], cwd=ROOT, env=env, check=True)
        elif args.action != "status" or database_running(env, pg):
            run([node, HERE / "local.mts", args.action, *args.args], env)
        print(json.dumps({"action": args.action, "state": str(STATE), "database": DATABASE,
                          "api": env["API_BASE_URL"], "web": env["SITE_URL"], "persistent": True,
                          "running": {"database": database_running(env, pg),
                                      "api": owns_service_port("api", env["API_BASE_URL"]),
                                      "web": owns_service_port("web", env["SITE_URL"])}}, ensure_ascii=False))


if __name__ == "__main__":
    main()

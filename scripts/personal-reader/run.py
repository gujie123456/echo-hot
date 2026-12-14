"""Refresh only the personal RSS reader's rolling local snapshot."""
import argparse
from contextlib import contextmanager
import csv
import fcntl
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timedelta, timezone
from urllib.request import getproxies

from reader_server import ensure_reader, reader_url, stop_reader
from render import render
from topics import read_topics

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
STATE = ROOT / ".data" / "personal-reader"
SNAPSHOT = STATE / "subscriptions.json"
PAGE = STATE / "index.html"


def atomic_write(path, writer):
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", newline="", dir=path.parent, delete=False) as tmp:
        try:
            writer(tmp)
            tmp.flush()
            os.replace(tmp.name, path)
        finally:
            Path(tmp.name).unlink(missing_ok=True)


def record_update(data, started_at, observed_at, interrupted=None):
    """Called under refresh.lock; record observations, never reconstruct past runs."""
    def instant(value):
        try:
            parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
            return parsed if parsed.tzinfo else None
        except (AttributeError, ValueError):
            return None

    channels = [c for c in (data or {}).get("channels", []) if not c.get("refreshMode")]
    selection = (data or {}).get("selection", {})
    scored_at = instant(selection.get("scoredAt"))
    fresh = [c for c in channels if (at := instant(c.get("lastAttemptAt"))) and started_at <= at <= observed_at]
    newly_scored = scored_at and started_at.replace(microsecond=0) <= scored_at <= observed_at
    if data and not interrupted and not fresh and not newly_scored and selection.get("stage") == "complete":
        return  # Opening/reusing yesterday's completed snapshot is not a new successful update.
    failed = sum(c.get("status") != "ok" for c in channels)
    pending = sum(r.get("status") in ("failed", "unscored") for r in selection.get("results", []))
    complete = (not interrupted and selection.get("stage") == "complete" and scored_at is not None
                and scored_at <= observed_at and selection.get("checkedAt") == (data or {}).get("checkedAt") and not pending)
    state = "source_interrupted" if interrupted == "collection" or failed else "complete" if complete and channels else "scoring_incomplete"
    observation = {"observedAt": observed_at.isoformat(), "batchCheckedAt": (data or {}).get("checkedAt"),
                   "scoredAt": selection.get("scoredAt"), "state": state, "scoringComplete": bool(complete),
                   "channels": len(channels), "readChannels": len(fresh), "failedChannels": failed,
                   "pendingScores": pending, "selected": sum(r.get("status") == "selected" for r in selection.get("results", [])) if complete else None,
                   "interrupted": interrupted}
    path = STATE / "update-history.json"
    try:
        history = json.loads(path.read_text()) if path.exists() else {"version": 1, "days": []}
        if not isinstance(history, dict) or history.get("version") != 1 or not isinstance(history.get("days"), list):
            raise ValueError("每日更新记录格式无效")
        day = observed_at.astimezone(timezone(timedelta(hours=8))).date().isoformat()
        entry = next((row for row in history["days"] if row["day"] == day), None)
        if entry is None:
            entry = {"day": day, "latest": observation, "lastComplete": None, "lastIssue": None}
            history["days"].append(entry)
        entry["latest"] = observation
        entry["lastComplete" if state == "complete" else "lastIssue"] = observation
        history["days"].sort(key=lambda row: row["day"], reverse=True)
        atomic_write(path, lambda out: json.dump(history, out, ensure_ascii=False))
    except (OSError, ValueError, TypeError, KeyError):
        print("每日更新记录未保存，保留已有记录；日报处理继续。", file=sys.stderr, flush=True)


def csv_text(text):
    # Keep feed titles as plain text when opened in a spreadsheet.
    return "'" + text if text.lstrip().startswith(("=", "+", "-", "@")) else text


def write_csv(file, channels):
    file.write("\ufeff")
    writer = csv.writer(file)
    writer.writerow(["来源", "订阅栏目", "标题", "发布时间（北京时间）", "原文链接", "本轮读取状态", "原站更新时间（北京时间）", "原站所列月份"])
    for channel in channels:
        for item in channel["items"]:
            writer.writerow([channel["source"], channel["name"], csv_text(item["title"]), item.get("publicationDay") or item["publishedAt"] or "",
                             item["url"], ("浏览器核对快照" if channel.get("browserObservedAt") else "本机核对快照" if channel.get("refreshMode") else "成功")
                             if channel["status"] == "ok" else "读取失败，沿用上次结果",
                             item.get("updatedAt", ""), item.get("publicationMonth", "")])


def render_snapshot(data, selection=None):
    verified_file = STATE / "verified-rules.json"
    try:
        verified = json.loads(verified_file.read_text())
    except FileNotFoundError:
        verified = []
    except (ValueError, OSError):
        print("已跳过无法读取的规则核对记录。", file=sys.stderr)
        verified = []
    rules = verified if isinstance(verified, list) else []
    html = render({**data, "selection": selection, "readerUrl": reader_url(STATE),
                   "verifiedRules": rules, "topics": read_topics(STATE, rules, atomic_write)})
    atomic_write(PAGE, lambda out: out.write(html))


def render_cached():
    with (STATE / "refresh.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        data = json.loads(SNAPSHOT.read_text())
        cached = STATE / "scores.json"
        selection = json.loads(cached.read_text()) if cached.is_file() else {}
        if selection.get("checkedAt") != data.get("checkedAt"):
            selection = {}
        render_snapshot(data, selection)


def update_selection(data, rules):
    model_dir = ROOT / ".data" / "personal-reader-model"
    model = Path(os.environ.get("ECHO_PERSONAL_GGUF", str(model_dir / "7b" / "qwen2.5-7b-instruct-q4_k_m-00001-of-00002.gguf")))
    python = Path(os.environ.get("ECHO_PERSONAL_PYTHON", str(model_dir / "venv/bin/python")))
    scorer = HERE / "score.py"
    output = STATE / "scores.json"
    marker = STATE / "score-batch.json"
    pending = {"checkedAt": data["checkedAt"], "modelId": model.name, "results": [], "status": "pending"}
    if not python.is_file() or not model.is_file() or not scorer.is_file():
        return {**pending, "status": "unavailable", "reason": "需要安装本机模型后才能评分。"}

    # A page read never triggers inference. The worker reuses an identical, successfully scored snapshot.
    from score import model_files
    digest = hashlib.sha256()
    parts = model_files(model)
    if any(not part.is_file() for part in parts):
        return {**pending, "status": "unavailable", "reason": "本机模型分片不完整，等待补齐。"}
    weights = [(str(part.resolve()), part.stat().st_size, part.stat().st_mtime_ns) for part in parts]
    for value in (data["checkedAt"], data["channels"], rules, weights, scorer.read_text()):
        digest.update(json.dumps(value, ensure_ascii=False, sort_keys=True).encode())
    batch = digest.hexdigest()
    if output.is_file() and marker.is_file():
        saved = json.loads(marker.read_text())
        if saved.get("batch") == batch:
            raw = output.read_bytes()
            if saved.get("outputHash") == hashlib.sha256(raw).hexdigest():
                return json.loads(raw)

    render_snapshot(data, pending)
    sandbox = "/usr/bin/sandbox-exec"
    if not Path(sandbox).is_file():
        return {**pending, "status": "unavailable", "reason": "缺少本机离线推理所需的网络隔离工具。"}
    cmd = [sandbox, "-p", "(version 1)(allow default)(deny network*)", str(python), "-B", str(scorer),
           "--input", str(SNAPSHOT), "--rules", str(STATE / "score-rules.json"), "--model", str(model),
           "--output", str(output), "--model-id", model.name.split("-00001-of-")[0].removesuffix(".gguf")]
    env = {"PATH": os.defpath, "HOME": str(model_dir), "TZ": "Asia/Shanghai", "HF_HUB_OFFLINE": "1",
           "TOKENIZERS_PARALLELISM": "false", "PYTHONUNBUFFERED": "1"}
    with (STATE / "scoring.log").open("w") as log:
        proc = subprocess.run(cmd, cwd=ROOT, env=env, stdout=log, stderr=subprocess.STDOUT)
    if proc.returncode != 0 or not output.is_file():
        return {**pending, "status": "failed", "reason": "本轮本机评分未完成，运行记录见 scoring.log。"}
    selection = json.loads(output.read_text())
    if selection.get("checkedAt") != data["checkedAt"]:
        return {**pending, "status": "failed", "reason": "评分结果与当前订阅不一致，已暂停展示。"}
    if not any(row.get("status") in ("failed", "unscored") for row in selection["results"]):
        output_hash = hashlib.sha256(output.read_bytes()).hexdigest()
        atomic_write(marker, lambda out: json.dump({"batch": batch, "outputHash": output_hash}, out))
    return selection


def refresh():
    bundled = ROOT / ".data/tools/node-v24.22.1-darwin-arm64/bin/node"
    node = os.getenv("ECHO_NODE") or (str(bundled) if bundled.is_file() else shutil.which("node"))
    if not node:
        raise RuntimeError("需要 Node 24 和项目依赖来读取订阅。")
    with (STATE / "refresh.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        started_at = datetime.now(timezone.utc)
        previous = SNAPSHOT.read_text() if SNAPSHOT.is_file() else '{"channels":[]}'
        env = {"PATH": os.defpath, "HOME": str(STATE), "TZ": "Asia/Shanghai", "COLLECT_ENABLED": "false",
               "MODEL_CALLS_ENABLED": "false", "FEISHU_INTERNAL_ENABLED": "false", "FEISHU_CONTENT_PUSH_ENABLED": "false",
               "INDEXNOW_SUBMIT_ENABLED": "false", "NODE_OPTIONS": "--no-warnings"}
        # Use the same configured HTTPS proxy as other local readers when one is present.
        proxy = getproxies().get("https") or getproxies().get("http")
        if proxy:
            env["EGRESS_PROXY_URL"] = proxy
        data = None
        phase = "collection"
        try:
            result = subprocess.run([node, HERE / "read.ts"], input=previous, text=True, stdout=subprocess.PIPE,
                                    cwd=ROOT, env=env, check=True)
            data = json.loads(result.stdout)
            rules = data.pop("rules")
            atomic_write(STATE / "score-rules.json", lambda out: json.dump(rules, out, ensure_ascii=False))
            data["csvAvailable"] = True
            data["otherCatalog"] = (ROOT / ".data/real-sources/index.html").is_file()
            atomic_write(SNAPSHOT, lambda out: json.dump(data, out, ensure_ascii=False))
            atomic_write(STATE / "条目.csv", lambda out: write_csv(out, data["channels"]))
            phase = "scoring"
            data["selection"] = update_selection(data, rules)
        except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError):
            record_update(data, started_at, datetime.now(timezone.utc), phase)
            raise
        record_update(data, started_at, datetime.now(timezone.utc))
        if data["selection"].get("stage") == "complete":
            subprocess.run([node, HERE / "retain-dailies.ts", STATE], cwd=ROOT, env=env, check=True)
        render_snapshot(data, data["selection"])
        return data


def scoring_failure(selection):
    if selection.get("status") == "failed":
        return selection["reason"]
    unfinished = sum(row.get("status") in ("failed", "unscored") for row in selection.get("results", []))
    return f"本批还有 {unfinished} 篇未完成评分。" if unfinished else None


def show(data, open_page):
    for row in data["channels"]:
        print(row["name"], len(row["items"]), "条", row["status"], row.get("error", ""))
    result = data["selection"]
    if reason := scoring_failure(result) or result.get("reason"):
        print(reason, flush=True)
    print(PAGE, flush=True)
    if open_page:
        ensure_reader(STATE)
        subprocess.run(["/usr/bin/open", reader_url(STATE)], check=True)


@contextmanager
def control_lock():
    with (STATE / "reader-control.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def claim_watch(lock):
    stop = STATE / "stop-requested"
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        if not stop.exists():
            return False
        # A stopped worker may still be finishing the current refresh.
        fcntl.flock(lock, fcntl.LOCK_EX)
    stop.unlink(missing_ok=True)
    return True


def next_source_check(channel):
    minutes = 30 if channel["status"] == "error" else 60 if channel.get("feedUrl") == "https://www.ebrun.com/newest/" else 1440
    return datetime.fromisoformat(channel["lastAttemptAt"]) + timedelta(minutes=minutes)


def watch(open_page, inherited_lock=None, scheduled=False):
    lock_file = (STATE / "watch.lock").open("a") if inherited_lock is None else os.fdopen(inherited_lock, "a")
    with lock_file as lock:
        if inherited_lock is None:
            with control_lock():
                if scheduled and (STATE / "stop-requested").exists():
                    return
                if not claim_watch(lock):
                    if open_page:
                        ensure_reader(STATE)
                        subprocess.run(["/usr/bin/open", reader_url(STATE)], check=True)
                    print("已有一个个人阅读会话负责定时刷新。")
                    return
        stop = STATE / "stop-requested"
        if scheduled and not stop.exists():
            ensure_reader(STATE)
        while not stop.exists():
            try:
                data = refresh()
                show(data, open_page)
                open_page = False
                next_check = min((next_source_check(c)
                                  for c in data["channels"] if not c.get("refreshMode")),
                                 default=datetime.now(timezone.utc) + timedelta(days=1))
                if scoring_failure(data["selection"]):
                    next_check = min(next_check, datetime.now(timezone.utc) + timedelta(minutes=30))
            except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as exc:
                print("本轮刷新失败：", exc, flush=True)
                next_check = datetime.now(timezone.utc) + timedelta(minutes=30)
            print("下次个人订阅检查：", next_check.isoformat(timespec="seconds"), "；Ctrl+C 可停止。", flush=True)
            # Check the wall clock again after sleep/wake without opening a database or making network requests.
            while not stop.exists() and (seconds := (next_check - datetime.now(timezone.utc)).total_seconds()) > 0:
                time.sleep(min(seconds, 1))


def launch(open_page):
    with control_lock():
        ensure_reader(STATE)
        url = reader_url(STATE)
        print(url, flush=True)
        if open_page:
            subprocess.run(["/usr/bin/open", url], check=True)
        with (STATE / "watch.lock").open("a") as lock:
            if claim_watch(lock):
                # Keep the lock held across detached startup, including an immediate --stop.
                with (STATE / "watch.log").open("a") as log:
                    subprocess.Popen([sys.executable, "-B", "-u", str(HERE / "run.py"), "--watch", "--no-open",
                                      "--watch-fd", str(lock.fileno())], pass_fds=(lock.fileno(),), cwd=ROOT,
                                     stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)


def stop_watch():
    (STATE / "stop-requested").touch()
    with (STATE / "watch.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print("已请求停止个人订阅刷新，保留当前阅读页。")
        else:
            print("当前没有运行中的个人订阅刷新。")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--watch", action="store_true")
    mode.add_argument("--scheduled-watch", action="store_true")
    mode.add_argument("--stop", action="store_true")
    mode.add_argument("--launch", action="store_true")
    mode.add_argument("--render-cache", action="store_true")
    parser.add_argument("--no-open", action="store_true")
    parser.add_argument("--watch-fd", type=int, help=argparse.SUPPRESS)
    args = parser.parse_args()
    os.umask(0o077)
    STATE.mkdir(mode=0o700, parents=True, exist_ok=True)
    try:
        if args.stop:
            with control_lock():
                stop_watch()
                stop_reader(STATE)
        elif args.launch:
            launch(not args.no_open)
        elif args.render_cache:
            render_cached()
        elif args.watch:
            watch(not args.no_open, args.watch_fd)
        elif args.scheduled_watch:
            watch(False, scheduled=True)
        else:
            data = refresh()
            show(data, not args.no_open)
            if scoring_failure(data["selection"]):
                sys.exit(1)
    except KeyboardInterrupt:
        pass
    except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as exc:
        sys.exit("未能更新个人订阅：" + str(exc))

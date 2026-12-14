"""Local HTTP origin for the personal reader's generated files and browser marks."""
import errno
import fcntl
import hashlib
import hmac
from http.client import HTTPConnection, HTTPException
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import re
import secrets
from socketserver import TCPServer
import subprocess
import sys
import time
from urllib.parse import unquote


READER_PORT = 18573
READER_ORIGIN = f"http://127.0.0.1:{READER_PORT}"
PAGE_PATH = "/personal-reader/index.html"
FILES = {
    PAGE_PATH: ("personal-reader/index.html", "text/html; charset=utf-8"),
    "/personal-reader/条目.csv": ("personal-reader/条目.csv", "text/csv; charset=utf-8"),
    "/real-sources/index.html": ("real-sources/index.html", "text/html; charset=utf-8"),
}


def reader_key(state):
    with (state / "reader-key").open("a+") as key_file:
        os.fchmod(key_file.fileno(), 0o600)
        fcntl.flock(key_file, fcntl.LOCK_EX)
        key_file.seek(0)
        key = key_file.read().strip()
        if not key:
            key = secrets.token_hex(16)
            key_file.write(key)
        elif not re.fullmatch(r"[0-9a-f]{32}", key):
            raise ValueError("本机阅读入口标识损坏。")
        return key


def reader_url(state):
    return f"{READER_ORIGIN}/private/{reader_key(state)}{PAGE_PATH}"


def proof(key, challenge):
    return hmac.new(bytes.fromhex(key), challenge.encode("ascii"), hashlib.sha256).hexdigest().encode("ascii")


class ReaderHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        self.reply()

    def do_HEAD(self):
        self.reply()

    def log_message(self, *args):
        pass  # The private URL also stays out of request logs.

    def reply(self):
        host = f"127.0.0.1:{self.server.server_port}"
        if (self.headers.get("Host") != host or self.headers.get("Sec-Fetch-Site") == "cross-site"
                or self.headers.get("Origin") not in (None, f"http://{host}")):
            self.send_error(404)
            return
        challenge = re.fullmatch(r"/status/([0-9a-f]{32})", self.path)
        prefix = f"/private/{self.server.key}"
        route = unquote(self.path.removeprefix(prefix)) if self.path.startswith(prefix + "/") else ""
        entry = FILES.get(route)
        if challenge:
            data = proof(self.server.key, challenge[1])
            mime = "text/plain"
        elif entry:
            filename, mime = entry
            try:
                data = (self.server.state.parent / filename).read_bytes()
            except FileNotFoundError:
                if route != PAGE_PATH:
                    self.send_error(404)
                    return
                data = ("<!doctype html><html lang='zh-CN'><meta charset='utf-8'><meta name='refresh' content='10'>"
                        "<title>经营情报 · ECHO HOT</title><h1>经营情报</h1><p>首次订阅正在准备，本页会自动刷新。</p></html>").encode()
        else:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "private, no-store")
        self.send_header("Content-Security-Policy", "frame-ancestors 'none'")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Robots-Tag", "noindex, nofollow")
        self.end_headers()
        if self.command == "GET":
            self.wfile.write(data)


def is_reader(key, port):
    challenge = secrets.token_hex(16)
    conn = HTTPConnection("127.0.0.1", port, timeout=0.5)
    try:
        conn.request("GET", "/status/" + challenge)
        response = conn.getresponse()
        return response.status == 200 and hmac.compare_digest(response.read(65), proof(key, challenge))
    except (OSError, HTTPException):
        return False
    finally:
        conn.close()


class ReaderServer(ThreadingHTTPServer):
    # A bookmark must always reach a single process on this exact loopback port.
    allow_reuse_port = False

    def server_bind(self):
        # HTTPServer normally performs a reverse DNS lookup, even for 127.0.0.1.
        TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]


def open_reader_server(port):
    deadline = time.monotonic() + 1
    while True:
        try:
            return ReaderServer(("127.0.0.1", port), ReaderHandler)
        except OSError as exc:
            if exc.errno != errno.EADDRINUSE or time.monotonic() >= deadline:
                raise
            time.sleep(0.05)


def serve(state, port):
    with open_reader_server(port) as server:
        server.key = reader_key(state)
        server.state = state
        server.timeout = 0.5
        while not (state / "reader-stop").exists():
            server.handle_request()


def ensure_reader(state, port=READER_PORT):
    key = reader_key(state)
    with (state / "reader-launch.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if is_reader(key, port):
            return
        (state / "reader-stop").unlink(missing_ok=True)
        with (state / "reader-server.log").open("a") as log:
            proc = subprocess.Popen([sys.executable, "-B", __file__, str(state), str(port)],
                                    stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
        started = time.monotonic()
        while proc.poll() is None and time.monotonic() - started < 6:
            if is_reader(key, port):
                return proc
            time.sleep(0.05)
        elapsed = time.monotonic() - started
        if proc.poll() is None:
            reason = "等待启动超时"
            proc.terminate()
            proc.wait(timeout=3)
        else:
            reason = f"进程退出码 {proc.returncode}"
        raise RuntimeError(f"无法在本机端口 {port} 启动阅读页（{reason}，耗时 {elapsed:.2f} 秒），请查看 reader-server.log。")


def stop_reader(state, port=READER_PORT):
    with (state / "reader-launch.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if not (state / "reader-key").exists():
            return
        key = reader_key(state)
        if is_reader(key, port):
            (state / "reader-stop").touch()
            for _ in range(40):
                if not is_reader(key, port):
                    return
                time.sleep(0.05)
            raise RuntimeError("阅读服务正在停止，请稍后重试。")


if __name__ == "__main__":
    os.umask(0o077)
    serve(Path(sys.argv[1]), int(sys.argv[2]))

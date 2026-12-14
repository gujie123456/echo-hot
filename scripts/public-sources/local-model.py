"""Single-model, loopback-only adapter for the existing local Qwen weights."""
import hmac
import hashlib
import json
import os
from pathlib import Path
import sys
import time
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer

MODEL_ID = "qwen2.5-7b-instruct-q4_k_m"
MODEL_FILE = MODEL_ID + "-00001-of-00002.gguf"
CONTEXT_TOKENS = 32768
OUTPUT_TOKENS = 16384


def completion(model, request, formatter=None):
    if request.get("model") != MODEL_ID:
        raise ValueError("Requested model does not match this server's Qwen2.5 7B Q4_K_M weights")
    maximum = request.get("max_tokens")
    if type(maximum) is not int or not 1 <= maximum <= OUTPUT_TOKENS:
        raise ValueError("Requested output exceeds this server's supported output limit")
    if formatter is None:
        from llama_cpp.llama_chat_format import format_chatml
        formatter = format_chatml
    formatted = formatter(messages=request["messages"])
    tokens = model.tokenize(formatted.prompt.encode(), add_bos=not formatted.added_special, special=True)
    if len(tokens) + maximum > model.n_ctx():
        raise ValueError("Prompt and requested output exceed this server's context limit")
    return model.create_chat_completion(
        messages=request["messages"],
        temperature=request.get("temperature", .3),
        max_tokens=maximum,
        response_format=request.get("response_format"),
    )


def serve(model, port, key):
    class Local(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def write_json(self, status, body):
            raw = json.dumps(body, ensure_ascii=False).encode()
            self.send_response(status)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self):
            if self.path != "/health":
                return self.write_json(404, {})
            self.write_json(200, {"model": MODEL_ID, "contextTokens": CONTEXT_TOKENS, "outputTokens": OUTPUT_TOKENS})

        def do_POST(self):
            if self.path != "/v1/chat/completions":
                return self.write_json(404, {})
            if not hmac.compare_digest(self.headers.get("authorization", ""), "Bearer " + key):
                return self.write_json(403, {})
            try:
                request = json.loads(self.rfile.read(int(self.headers["content-length"])))
                started = time.monotonic()
                identity = {"startedAt": datetime.now(timezone.utc).isoformat(),
                            "requestHash": hashlib.sha256(json.dumps(request, sort_keys=True).encode()).hexdigest(),
                            "userHash": hashlib.sha256(str((request.get("messages") or [{}])[-1].get("content", "")).encode()).hexdigest()}
                print(json.dumps({"event": "request-start", **identity, "maxTokens": request.get("max_tokens")}), flush=True)
                output = completion(model, request)
                print(json.dumps({"event": "request-complete", **identity, "seconds": round(time.monotonic() - started, 3),
                                  "model": MODEL_ID, "maxTokens": request["max_tokens"], "usage": output.get("usage"),
                                  "finishReason": output["choices"][0].get("finish_reason")}), flush=True)
                self.write_json(200, output)
            except Exception as error:
                print(type(error).__name__, str(error)[:160], flush=True)
                self.write_json(400, {"error": str(error)[:150]})

    HTTPServer(("127.0.0.1", port), Local).serve_forever()


def main():
    path = Path(sys.argv[2]).resolve()
    if path.name != MODEL_FILE or not path.is_file():
        raise ValueError("Expected existing Qwen2.5 7B Instruct Q4_K_M first GGUF shard")
    from llama_cpp import Llama
    model = Llama(model_path=str(path), n_ctx=CONTEXT_TOKENS, n_batch=128, n_ubatch=128,
                  n_threads=4, n_threads_batch=4, n_gpu_layers=-1,
                  chat_format="chatml", verbose=False)
    # The filename alone is insufficient if a different weight was renamed.
    name = str(model.metadata.get("general.name", "")).lower()
    if model.metadata.get("general.architecture") != "qwen2" or not all(part in name for part in ("qwen2.5", "7b", "instruct")):
        raise ValueError("GGUF metadata does not identify Qwen2.5 7B Instruct")
    if int(model.metadata.get("general.file_type", -1)) != 15 or int(model.metadata.get("qwen2.context_length", 0)) < CONTEXT_TOKENS:
        raise ValueError("GGUF metadata does not support the configured quantization and context")
    serve(model, int(sys.argv[1]), os.environ["LLM_API_KEY"])


if __name__ == "__main__":
    main()

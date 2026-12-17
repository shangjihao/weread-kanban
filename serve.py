#!/usr/bin/env python3
"""
微信读书年度看板本地服务（零第三方依赖）
- 仅监听 127.0.0.1，托管 index.html
- 将 /api/weread 内存转发至 https://i.weread.qq.com/api/agent/gateway
- 不保存、不打印任何 API Key
"""

import argparse
import json
import os
import sys
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

WEREAD_GATEWAY_URL = "https://i.weread.qq.com/api/agent/gateway"
BASE_DIR = Path(__file__).resolve().parent


def forward_weread_request(body_bytes: bytes, auth_header: str, opener=None):
    """Forward a JSON POST request to the WeRead Agent API Gateway in memory."""
    if not auth_header or not auth_header.strip():
        err = json.dumps({"errcode": -1, "errmsg": "缺少 API 密钥，请在页面中输入后再同步"}, ensure_ascii=False).encode("utf-8")
        return 400, err, "application/json; charset=utf-8"

    req = urllib.request.Request(
        WEREAD_GATEWAY_URL,
        data=body_bytes,
        headers={
            "Authorization": auth_header.strip(),
            "Content-Type": "application/json",
            "User-Agent": "weread-kanban-local-proxy/1.0",
        },
        method="POST",
    )

    open_fn = opener or urllib.request.urlopen
    try:
        with open_fn(req, timeout=30) as resp:
            status = getattr(resp, "status", 200)
            content_type = resp.headers.get("Content-Type", "application/json; charset=utf-8")
            return status, resp.read(), content_type
    except urllib.error.HTTPError as e:
        raw = e.read() if e.fp else b""
        if not raw:
            raw = json.dumps({"errcode": e.code, "errmsg": f"微信读书网关返回错误 ({e.code})"}, ensure_ascii=False).encode("utf-8")
        return e.code, raw, "application/json; charset=utf-8"
    except Exception as e:
        err = json.dumps(
            {"errcode": -502, "errmsg": f"连接微信读书网关失败：{type(e).__name__}"},
            ensure_ascii=False,
        ).encode("utf-8")
        return 502, err, "application/json; charset=utf-8"


class WeReadKanbanHandler(BaseHTTPRequestHandler):
    def _send_cors_headers(self):
        origin = self.headers.get("Origin", "")
        if origin.startswith(("http://127.0.0.1", "http://localhost", "null")):
            self.send_header("Access-Control-Allow-Origin", origin if origin != "null" else "*")
        else:
            self.send_header("Access-Control-Allow-Origin", "http://127.0.0.1")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
        self.send_header("Cache-Control", "no-store")

    def do_OPTIONS(self):
        self.send_response(204)
        self._send_cors_headers()
        self.end_headers()

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/api/health":
            payload = json.dumps({"ok": True, "proxy": "/api/weread"}, ensure_ascii=False).encode("utf-8")
            self.send_response(200)
            self._send_cors_headers()
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            return

        if path in ("/", "/index.html"):
            index_file = BASE_DIR / "index.html"
            if not index_file.exists():
                self.send_error(404, "index.html not found")
                return
            data = index_file.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)
            return

        self.send_error(404, "Not Found")

    def do_POST(self):
        path = self.path.split("?", 1)[0]
        if path != "/api/weread":
            self.send_error(404, "Not Found")
            return

        content_length = int(self.headers.get("Content-Length", "0") or "0")
        body_bytes = self.rfile.read(content_length) if content_length > 0 else b"{}"
        auth_header = self.headers.get("Authorization", "")

        status, resp_body, content_type = forward_weread_request(body_bytes, auth_header)
        # Clear local reference promptly
        auth_header = ""

        self.send_response(status)
        self._send_cors_headers()
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(resp_body)))
        self.end_headers()
        self.wfile.write(resp_body)

    def log_message(self, format, *args):
        # Only log method/path/status; never log headers or request bodies
        sys.stderr.write(f"[weread-kanban] {self.command} {self.path.split('?', 1)[0]}\n")


def main():
    parser = argparse.ArgumentParser(description="微信读书年度看板本地服务")
    parser.add_argument(
        "--port",
        type=int,
        default=int(os.environ.get("PORT", "8787")),
        help="本地监听端口（默认 8787）",
    )
    args = parser.parse_args()

    server = ThreadingHTTPServer(("127.0.0.1", args.port), WeReadKanbanHandler)
    url = f"http://127.0.0.1:{args.port}"
    print(f"微信读书年度看板已启动：{url}")
    print("按 Ctrl+C 停止服务（密钥仅在浏览器内存转发，不落盘、不记录日志）")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n服务已停止。")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()

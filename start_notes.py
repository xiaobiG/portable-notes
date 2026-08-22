#!/usr/bin/env python
"""Portable Notes 本地启动器：仅在回环地址提供静态文件。"""

from __future__ import annotations

import argparse
import functools
import posixpath
import sys
import threading
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

HOST = "127.0.0.1"
DEFAULT_PORT = 8765
APP_FILE = "portable-notes.html"


class NotesRequestHandler(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".webmanifest": "application/manifest+json",
        ".js": "text/javascript",
        ".mjs": "text/javascript",
        ".woff2": "font/woff2",
    }

    def _allowed_path(self) -> bool:
        raw_path = unquote(urlsplit(self.path).path)
        path = posixpath.normpath("/" + raw_path.lstrip("/"))
        return path in {"/", f"/{APP_FILE}", "/manifest.webmanifest", "/sw.js"} or path.startswith("/assets/")

    def do_GET(self) -> None:  # noqa: N802 - stdlib hook name
        if not self._allowed_path():
            self.send_error(404, "Not found")
            return
        if urlsplit(self.path).path == "/":
            self.path = f"/{APP_FILE}"
        super().do_GET()

    def do_HEAD(self) -> None:  # noqa: N802 - stdlib hook name
        if not self._allowed_path():
            self.send_error(404, "Not found")
            return
        if urlsplit(self.path).path == "/":
            self.path = f"/{APP_FILE}"
        super().do_HEAD()

    def list_directory(self, path):
        self.send_error(404, "Directory listing is disabled")
        return None

    def end_headers(self) -> None:
        path = urlsplit(self.path).path
        if path.endswith((".html", ".js", ".webmanifest")) or path == "/":
            self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        super().end_headers()

    def log_message(self, format: str, *args) -> None:
        print(f"[Portable Notes] {self.address_string()} - {format % args}")


class NotesServer(ThreadingHTTPServer):
    daemon_threads = True
    # Windows 的 SO_REUSEADDR 可能允许两个进程同时绑定同一端口。
    # 固定 Origin 必须唯一，因此显式禁用地址复用。
    allow_reuse_address = False


def build_server(port: int = DEFAULT_PORT, root: Path | None = None) -> NotesServer:
    root = (root or Path(__file__).resolve().parent).resolve()
    app_path = root / APP_FILE
    if not app_path.is_file():
        raise FileNotFoundError(f"找不到应用入口：{app_path}")
    handler = functools.partial(NotesRequestHandler, directory=str(root))
    return NotesServer((HOST, port), handler)


def main() -> int:
    parser = argparse.ArgumentParser(description="启动 Portable Notes 本地 PWA")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help="固定端口，默认 8765")
    parser.add_argument("--no-browser", action="store_true", help="不自动打开浏览器")
    args = parser.parse_args()

    try:
        server = build_server(port=args.port)
    except OSError as error:
        print(f"启动失败：{HOST}:{args.port} 端口不可用。\n{error}", file=sys.stderr)
        return 1
    except FileNotFoundError as error:
        print(str(error), file=sys.stderr)
        return 1

    url = f"http://{HOST}:{args.port}/{APP_FILE}"
    print("Portable Notes 已启动")
    print(f"访问地址：{url}")
    print("仅监听本机回环地址，不会暴露到局域网。")
    print("按 Ctrl+C 停止服务。")

    if not args.no_browser:
        threading.Timer(0.35, lambda: webbrowser.open(url)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n正在停止 Portable Notes…")
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

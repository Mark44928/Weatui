"""Local static server for Weatui Web."""

from __future__ import annotations

import threading
import webbrowser
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


def find_web_root() -> Path:
    """Locate the repository root containing the web app files."""
    here = Path(__file__).resolve()
    candidates = [
        here.parent.parent,
        Path.cwd(),
    ]
    for root in candidates:
        if all((root / name).is_file() for name in ("index.html", "app.js", "style.css")):
            return root
    raise FileNotFoundError(
        "Weatui Web files not found. Run this command from the Weatui repository root."
    )


class _QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, format: str, *args: object) -> None:  # noqa: A002
        # Keep the terminal readable while serving; print only errors.
        if args and str(args[1]).startswith(("4", "5")):
            super().log_message(format, *args)


def serve_web(host: str = "127.0.0.1", port: int = 8000, open_browser: bool = True) -> int:
    try:
        root = find_web_root()
    except FileNotFoundError as exc:
        print(f"weatui: {exc}")
        return 1
    try:
        handler = partial(_QuietHandler, directory=str(root))
        httpd = ThreadingHTTPServer((host, port), handler)
    except OSError as exc:
        print(f"weatui: could not start web server on {host}:{port}: {exc}")
        return 1
    actual_port = httpd.server_address[1]
    url = f"http://{host}:{actual_port}/"
    print(f"Weatui Web running at {url}  (Ctrl-C stops)")
    if open_browser:
        threading.Timer(0.4, lambda: webbrowser.open(url)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nWeatui Web stopped.")
    finally:
        httpd.server_close()
    return 0

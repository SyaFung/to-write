# -*- coding: utf-8 -*-
"""To Write — start the local server.

    python app.py
    python app.py --workspace "D:\\我的设定" --port 8765
    python app.py --no-browser
"""
from __future__ import annotations

import argparse
import atexit
import json
import os
import secrets
import shutil
import subprocess
import sys
import urllib.request
import webbrowser
from pathlib import Path

from towrite.search import SearchIndex
from towrite.server import App, make_server
from towrite.storage import Workspace
from towrite.workspaces import WorkspaceRegistry

WINDOW_W, WINDOW_H = 1440, 900


def default_home() -> Path:
    docs = Path.home() / "Documents"
    if not docs.exists():
        docs = Path.home()
    return docs / "ToWrite" / "workspaces"


def _ping(port: int, timeout: float = 0.7) -> bool:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/ping", timeout=timeout) as r:
            data = json.loads(r.read().decode("utf-8"))
            return bool(data.get("ok")) and data.get("app") == "To Write"
    except Exception:
        return False


def open_browser(url: str, app_mode: bool = True) -> None:
    """Open a landscape app window when Edge/Chrome is available, otherwise the default browser."""
    if app_mode:
        candidates = []
        if sys.platform == "win32":
            env = os.environ
            candidates += [
                Path(env.get("PROGRAMFILES(X86)", r"C:\Program Files (x86)")) / "Microsoft/Edge/Application/msedge.exe",
                Path(env.get("PROGRAMFILES", r"C:\Program Files")) / "Microsoft/Edge/Application/msedge.exe",
                Path(env.get("PROGRAMFILES", r"C:\Program Files")) / "Google/Chrome/Application/chrome.exe",
                Path(env.get("LOCALAPPDATA", "")) / "Google/Chrome/Application/chrome.exe",
            ]
        for name in ("msedge", "chrome", "google-chrome", "chromium"):
            exe = shutil.which(name)
            if exe:
                candidates.append(Path(exe))
        for exe in candidates:
            try:
                if exe and Path(exe).is_file():
                    subprocess.Popen(
                        [str(exe), f"--app={url}", "--start-fullscreen", f"--window-size={WINDOW_W},{WINDOW_H}", "--new-window"],
                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                    )
                    return
            except Exception:
                continue
    try:
        webbrowser.open(url)
    except Exception:
        pass


def main(argv=None):
    ap = argparse.ArgumentParser(description="To Write — 离线写作与 OC 创作工作台")
    ap.add_argument("--workspace", "-w", default="", help="打开或登记一个工作区目录（默认使用工作区列表里的当前工作区）")
    ap.add_argument("--home", default="", help="工作区列表所在的根目录（默认：用户文档/ToWrite/workspaces）")
    ap.add_argument("--port", "-p", type=int, default=8765, help="本地端口（默认 8765，占用时自动向后尝试）")
    ap.add_argument("--no-browser", action="store_true", help="只启动服务，不打开浏览器")
    ap.add_argument("--no-app-window", action="store_true", help="用普通浏览器标签页打开，不使用 --app 窗口")
    ap.add_argument("--verbose", action="store_true")
    args = ap.parse_args(argv)

    home = Path(args.home).expanduser().resolve() if args.home else default_home()
    registry = WorkspaceRegistry(home)
    if args.workspace:
        item = registry.register_path(args.workspace)
    else:
        item = registry.current_item()
    root = Path(item["path"]).resolve() if item else None
    if root is not None:
        root.mkdir(parents=True, exist_ok=True)

    lock_path = home / ".lock"
    if lock_path.exists():
        try:
            info = json.loads(lock_path.read_text(encoding="utf-8"))
            old_port = int(info.get("port", 0))
            if old_port and _ping(old_port):
                url = info.get("url") or f"http://127.0.0.1:{old_port}/"
                print(f"To Write 已在这个工作区运行：{url}")
                if not args.no_browser:
                    open_browser(url, app_mode=not args.no_app_window)
                return 0
        except Exception:
            pass
        try:
            lock_path.unlink()
        except OSError:
            pass

    ws = None
    index = SearchIndex()
    if root is not None:
        ws = Workspace(root)
        ws.maybe_daily_backup()
        index.rebuild(ws)
        ws.index = index

    token = secrets.token_urlsafe(24)
    server = None
    port = args.port
    for candidate in range(args.port, args.port + 30):
        try:
            app = App(ws, index, token, candidate, verbose=args.verbose, registry=registry)
            server = make_server(app, candidate)
            port = candidate
            break
        except OSError:
            continue
    if server is None:
        print("找不到可用端口。", file=sys.stderr)
        return 1
    url = f"http://127.0.0.1:{port}/#token={token}"
    lock_path.write_text(json.dumps({"pid": os.getpid(), "port": port, "url": url}, ensure_ascii=False), encoding="utf-8")

    def _cleanup():
        try:
            if lock_path.exists():
                lock_path.unlink()
        except OSError:
            pass
    atexit.register(_cleanup)

    print("To Write 已启动")
    print(f"  地址：{url}")
    if root is not None and item:
        print(f"  工作区：{item.get('name', '')} — {root}")
    else:
        print("  工作区：尚未创建工作区（请在界面左侧创建工作区）")
    print(f"  工作区列表：{home}")
    print("  按 Ctrl+C 停止")
    if not args.no_browser:
        open_browser(url, app_mode=not args.no_app_window)
    try:
        server.serve_forever(poll_interval=0.25)
    except KeyboardInterrupt:
        pass
    finally:
        try:
            server.server_close()
        except Exception:
            pass
        _cleanup()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

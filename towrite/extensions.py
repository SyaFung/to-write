# -*- coding: utf-8 -*-
"""Extension runtime: Python subprocess RPC with host-mediated callbacks."""
from __future__ import annotations

import json
import os
import subprocess
import tempfile
import threading
from pathlib import Path

from .paths import python_runner_command
from .storage import Workspace


class ExtensionError(Exception):
    def __init__(self, message: str, code: str = "extension_error"):
        super().__init__(message)
        self.message = message
        self.code = code


def _allowed(perms: dict, key: str, tab_id: str) -> bool:
    lst = perms.get(key) or []
    if isinstance(lst, str):
        lst = [lst]
    return "*" in lst or tab_id in lst


def _handle_callback(ws: Workspace, tab: dict, method: str, params: dict):
    params = params if isinstance(params, dict) else {}
    perms = tab.get("permissions") or {}
    if method == "data.query":
        target = params.get("tab")
        if not isinstance(target, str) or not _allowed(perms, "data.read", target):
            raise ExtensionError(f"此扩展没有读取「{target}」的权限。", "permission_denied")
        return ws.list_entries(target)
    if method == "data.get":
        target = params.get("tab")
        if not isinstance(target, str) or not _allowed(perms, "data.read", target):
            raise ExtensionError(f"此扩展没有读取「{target}」的权限。", "permission_denied")
        return ws.get_entry(target, params.get("id", ""))
    if method == "data.create":
        target = params.get("tab")
        if not isinstance(target, str) or not _allowed(perms, "data.write", target):
            raise ExtensionError(f"此扩展没有修改「{target}」的权限。", "permission_denied")
        return ws.create_entry(target, params.get("values") or {})
    if method == "data.update":
        target = params.get("tab")
        if not isinstance(target, str) or not _allowed(perms, "data.write", target):
            raise ExtensionError(f"此扩展没有修改「{target}」的权限。", "permission_denied")
        return ws.update_entry(target, params.get("id", ""), params.get("patch") or {})
    if method == "data.delete":
        target = params.get("tab")
        if not isinstance(target, str) or not _allowed(perms, "data.write", target):
            raise ExtensionError(f"此扩展没有修改「{target}」的权限。", "permission_denied")
        return ws.delete_entry(target, params.get("id", ""))
    if method == "settings.get":
        return ws.get_ext_settings(tab, include_secrets=True)
    if method == "settings.set":
        ws.set_ext_settings(tab, params.get("values") or {})
        return {"ok": True}
    raise ExtensionError(f"不支持的宿主调用：{method}", "unsupported_callback")


def run_rpc(ws: Workspace, tab_id: str, method: str, params: dict | None = None, timeout_ms: int | None = None):
    tab = ws.get_tab(tab_id)
    if tab.get("kind") != "extension":
        raise ExtensionError("这不是扩展型选项卡。", "invalid_kind")
    state = ws.get_ext_state(tab_id)
    if not state.get("enabled"):
        raise ExtensionError("此扩展尚未启用。", "not_enabled")
    backend = tab.get("backend")
    if not isinstance(backend, dict) or not backend.get("entry"):
        raise ExtensionError("此扩展没有 Python 后端。", "no_backend")
    edir = ws.ext_dir / tab_id
    entry = (edir / backend["entry"]).resolve()
    try:
        entry.relative_to(edir.resolve())
    except ValueError:
        raise ExtensionError("后端入口路径不合法。", "invalid_backend")
    if not entry.is_file():
        raise ExtensionError("找不到扩展后端文件。", "no_backend")
    if not isinstance(method, str) or not method:
        raise ExtensionError("缺少方法名。", "invalid_method")
    if timeout_ms is None:
        try:
            timeout_ms = int(backend.get("timeoutMs") or 10000)
        except (TypeError, ValueError):
            timeout_ms = 10000
    timeout_ms = max(200, min(int(timeout_ms), 60000))

    tmp_cwd = tempfile.mkdtemp(prefix="tw-ext-")
    env = {
        "PYTHONIOENCODING": "utf-8",
        "PYTHONUTF8": "1",
        "SYSTEMROOT": os.environ.get("SYSTEMROOT", ""),
        "PATH": os.environ.get("PATH", ""),
    }
    try:
        cmd = python_runner_command(edir)
    except Exception as e:
        raise ExtensionError(str(e), "no_python")
    proc = subprocess.Popen(
        cmd,
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        text=True, encoding="utf-8", errors="replace", cwd=tmp_cwd, env=env,
        bufsize=1,
    )
    timed_out = {"v": False}
    stderr_lines: list[str] = []

    def _kill_on_timeout():
        timed_out["v"] = True
        try:
            proc.kill()
        except Exception:
            pass

    timer = threading.Timer(timeout_ms / 1000.0, _kill_on_timeout)
    timer.daemon = True
    timer.start()

    def _read_stderr():
        try:
            for line in proc.stderr:
                stderr_lines.append(line.rstrip("\n"))
                if len(stderr_lines) > 80:
                    del stderr_lines[:-80]
        except Exception:
            pass

    err_thread = threading.Thread(target=_read_stderr, daemon=True)
    err_thread.start()

    try:
        proc.stdin.write(json.dumps({"type": "call", "id": 1, "method": method, "params": params or {}},
                                    ensure_ascii=False) + "\n")
        proc.stdin.flush()
    except Exception:
        pass

    result = None
    error = None
    try:
        while True:
            line = proc.stdout.readline()
            if not line:
                if timed_out["v"]:
                    error = ExtensionError(f"扩展响应超时（超过 {max(1, round(timeout_ms / 1000))} 秒），已终止本次调用。", "timeout")
                else:
                    detail = "\n".join(stderr_lines[-6:])
                    error = ExtensionError("扩展进程异常退出。" + (f" {detail}" if detail else ""), "crashed")
                break
            line = line.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except Exception:
                continue
            mtype = msg.get("type")
            if mtype == "callback":
                cid = msg.get("id")
                try:
                    res = _handle_callback(ws, tab, msg.get("method", ""), msg.get("params") or {})
                    reply = {"type": "callback_result", "id": cid, "ok": True, "result": res}
                except Exception as e:
                    reply = {"type": "callback_result", "id": cid, "ok": False,
                             "error": getattr(e, "message", None) or str(e)}
                try:
                    proc.stdin.write(json.dumps(reply, ensure_ascii=False) + "\n")
                    proc.stdin.flush()
                except Exception:
                    pass
            elif mtype == "result":
                if msg.get("ok"):
                    result = msg.get("result")
                else:
                    err_text = msg.get("error") or "扩展运行出错"
                    code = "permission_denied" if "权限" in err_text else "runtime_error"
                    error = ExtensionError(err_text, code)
                break
    finally:
        timer.cancel()
        try:
            proc.stdin.close()
        except Exception:
            pass
    try:
        proc.wait(timeout=0.8)
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass
    err_thread.join(timeout=0.3)
    try:
        import shutil
        shutil.rmtree(tmp_cwd, ignore_errors=True)
    except Exception:
        pass
    if error is not None:
        raise error
    return result

# -*- coding: utf-8 -*-
"""Local HTTP server for To Write (stdlib only)."""
from __future__ import annotations

import json
import mimetypes
import os
import queue
import re
import subprocess
import sys
import threading
import traceback
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, unquote, urlparse

from . import __version__ as APP_VERSION
from . import extensions as ext_runtime
from . import fieldtypes, schema, transfer, tutorial
from .extensions import ExtensionError
from .paths import resource_root
from .search import SearchIndex
from .storage import Workspace
from .util import safe_rel_path

WEB_DIR = resource_root() / "web"


def open_folder_in_file_manager(path: Path) -> None:
    """Open a folder in the OS file manager (standard library only)."""
    target = str(path)
    if sys.platform.startswith("win"):
        os.startfile(target)  # type: ignore[attr-defined]
    elif sys.platform == "darwin":
        subprocess.Popen(["open", target], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    else:
        subprocess.Popen(["xdg-open", target], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


BRIDGE_JS = r"""
(function () {
  if (window.lb) return;
  var pending = new Map();
  var seq = 0;
  var changeSubs = new Set();
  function call(method, params) {
    return new Promise(function (resolve, reject) {
      var id = ++seq;
      pending.set(id, { resolve: resolve, reject: reject });
      parent.postMessage({ source: "tw-panel", id: id, method: method, params: params || {} }, "*");
    });
  }
  window.addEventListener("message", function (e) {
    var m = e.data;
    if (!m || typeof m !== "object") return;
    if (m.source === "tw-host" && m.id && pending.has(m.id)) {
      var p = pending.get(m.id); pending.delete(m.id);
      if (m.ok) p.resolve(m.result); else p.reject(new Error(m.error || "调用失败"));
    } else if (m.source === "tw-host" && m.event === "change") {
      changeSubs.forEach(function (fn) { try { fn(m.data); } catch (err) { console.error(err); } });
    }
  });
  window.lb = {
    ready: function () { return call("ready"); },
    data: {
      query: function (tab) { return call("data.query", { tab: tab }); },
      get: function (tab, id) { return call("data.get", { tab: tab, id: id }); },
      create: function (tab, values) { return call("data.create", { tab: tab, values: values }); },
      update: function (tab, id, patch) { return call("data.update", { tab: tab, id: id, patch: patch }); },
      "delete": function (tab, id) { return call("data.delete", { tab: tab, id: id }); },
      onChange: function (fn) { changeSubs.add(fn); return function () { changeSubs.delete(fn); }; }
    },
    assets: {
      pick: function () { return call("assets.pick", {}); },
      url: function (assetId) { return call("assets.url", { assetId: assetId }); }
    },
    ui: {
      toast: function (message) { return call("ui.toast", { message: message }); },
      confirm: function (message) { return call("ui.confirm", { message: message }); },
      openEntry: function (tab, entryId) { return call("ui.openEntry", { tab: tab, entryId: entryId }); },
      reveal: function () { return call("ui.reveal", {}); }
    },
    python: { call: function (method, params) { return call("python.call", { method: method, params: params || {} }); } },
    settings: {
      get: function () { return call("settings.get", {}); },
      set: function (values) { return call("settings.set", { values: values }); }
    }
  };
})();
""".strip()

RE_TAB = re.compile(r"^/api/tabs/([A-Za-z0-9_-]+)$")
RE_TAB_EXPORT = re.compile(r"^/api/tabs/([A-Za-z0-9_-]+)/export$")
RE_ENTRIES = re.compile(r"^/api/tabs/([A-Za-z0-9_-]+)/entries$")
RE_ENTRY_BATCH = re.compile(r"^/api/tabs/([A-Za-z0-9_-]+)/entries/batch$")
RE_ENTRIES_CLEAR = re.compile(r"^/api/tabs/([A-Za-z0-9_-]+)/entries/clear$")
RE_ENTRY = re.compile(r"^/api/tabs/([A-Za-z0-9_-]+)/entries/([A-Za-z0-9_-]+)$")
RE_HISTORY = re.compile(r"^/api/tabs/([A-Za-z0-9_-]+)/entries/([A-Za-z0-9_-]+)/history$")
RE_HISTORY_SNAP = re.compile(r"^/api/tabs/([A-Za-z0-9_-]+)/entries/([A-Za-z0-9_-]+)/history/([A-Za-z0-9_-]+)/restore$")
RE_ASSET = re.compile(r"^/api/assets/(ast_[A-Za-z0-9]+)$")
RE_NOVEL = re.compile(r"^/api/novels/(nov_[A-Za-z0-9]+)$")
RE_NOVEL_TXT = re.compile(r"^/api/novels/(nov_[A-Za-z0-9]+)/export\.txt$")
RE_NOVEL_DOCX = re.compile(r"^/api/novels/(nov_[A-Za-z0-9]+)/export\.docx$")
RE_TRASH_ITEM = re.compile(r"^/api/trash/([A-Za-z0-9_-]+)$")
RE_TRASH_ITEM_RESTORE = re.compile(r"^/api/trash/([A-Za-z0-9_-]+)/restore$")
RE_EXT_ACTION = re.compile(r"^/api/extensions/([A-Za-z0-9_-]+)/(enable|settings|rpc|reveal)$")
RE_EXT_PANEL = re.compile(r"^/ext/([A-Za-z0-9_-]+)/(.*)$")
RE_FIELD_ACTION = re.compile(r"^/api/fieldtypes/([a-z0-9][a-z0-9_-]{0,31})/(rpc)$")
RE_FIELD_ITEM = re.compile(r"^/api/fieldtypes/([a-z0-9][a-z0-9_-]{0,31})$")
RE_FIELD_PANEL = re.compile(r"^/fieldtypes/([a-z0-9][a-z0-9_-]{0,31})/(.*)$")
RE_TEMPLATE_ITEM = re.compile(r"^/api/templates/(.+)$")


class ApiError(Exception):
    def __init__(self, status: int, message: str, code: str = "error", field_id=None, details=None):
        super().__init__(message)
        self.status = status
        self.message = message
        self.code = code
        self.field_id = field_id
        self.details = details


class App:
    def __init__(self, ws: Workspace, index, token: str, port: int, verbose: bool = False, registry=None):
        self.ws = ws
        self.index = index
        self.token = token
        self.port = port
        self.verbose = verbose
        self.registry = registry
        self.web_dir = WEB_DIR
        self._switch_lock = threading.Lock()
        self._close_lock = threading.Lock()
        self.close_timer = None
        self.httpd = None

    def schedule_close(self, delay: float = 2.0):
        """Shut the server down after a grace period (cancelled if the page reloads)."""
        with self._close_lock:
            if self.close_timer is not None:
                try:
                    self.close_timer.cancel()
                except Exception:
                    pass
            def _stop():
                try:
                    if self.httpd is not None:
                        self.httpd.shutdown()
                except Exception:
                    pass
            timer = threading.Timer(delay, _stop)
            timer.daemon = True
            self.close_timer = timer
            timer.start()

    def cancel_close(self):
        with self._close_lock:
            if self.close_timer is not None:
                try:
                    self.close_timer.cancel()
                except Exception:
                    pass
                self.close_timer = None

    def switch_workspace(self, new_ws: Workspace | None):
        with self._switch_lock:
            if new_ws is None:
                self.ws = None
                self.index = SearchIndex()
                return
            new_ws.maybe_daily_backup()
            idx = SearchIndex()
            idx.rebuild(new_ws)
            new_ws.index = idx
            self.ws = new_ws
            self.index = idx


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = f"ToWrite/{APP_VERSION}"

    @property
    def app(self) -> App:
        return self.server.app

    # ------------------------------------------------------------------ plumbing
    def log_message(self, fmt, *args):
        # Windowed (PyInstaller --windowed) builds have no stderr; skip access logs safely.
        if getattr(self.server, "verbose", False) and sys.stderr is not None:
            try:
                super().log_message(fmt, *args)
            except Exception:
                pass

    def _send(self, status: int, body: bytes = b"", content_type: str = "application/octet-stream",
              headers: dict | None = None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if body:
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass

    def json(self, status: int, obj, headers: dict | None = None):
        data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self._send(status, data, "application/json; charset=utf-8", headers)

    def error(self, status: int, message: str, code: str = "error", field_id=None, details=None):
        payload = {"code": code, "message": message}
        if field_id is not None:
            payload["fieldId"] = field_id
        if details is not None:
            payload["details"] = details
        self.json(status, payload)

    def _read_body_raw(self, max_bytes: int = 120 * 1024 * 1024) -> bytes:
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length < 0 or length > max_bytes:
            raise ApiError(413, "请求体过大。", "too_large")
        if length == 0:
            return b""
        return self.rfile.read(length)

    def read_body(self, max_bytes: int = 120 * 1024 * 1024) -> bytes:
        raw = getattr(self, "_raw_body", b"")
        if len(raw) > max_bytes:
            raise ApiError(413, "请求体过大。", "too_large")
        return raw

    def read_json(self):
        raw = self.read_body(max_bytes=20 * 1024 * 1024)
        if not raw:
            return {}
        try:
            return json.loads(raw.decode("utf-8-sig"))
        except Exception as e:
            raise ApiError(400, "请求不是有效的 JSON。", "invalid_json", details=str(e))

    def _host_ok(self) -> bool:
        host = (self.headers.get("Host") or "").strip().lower()
        if host.startswith("["):
            name = host.split("]")[0] + "]"
        else:
            name = host.split(":")[0]
        return name in ("127.0.0.1", "localhost", "[::1]")

    def _origin_ok(self) -> bool:
        origin = self.headers.get("Origin")
        if not origin:
            return True
        return origin in (
            f"http://127.0.0.1:{self.app.port}", f"http://localhost:{self.app.port}",
        )

    def _query(self, qs: dict, key: str, default=None):
        v = qs.get(key)
        return v[0] if v else default

    def _token_from_query(self, qs: dict):
        return self._query(qs, "token")

    def _require_auth(self, parsed, qs):
        tok = self.headers.get("X-TW-Token") or self._token_from_query(qs)
        if not tok or tok != self.app.token:
            raise ApiError(401, "未授权：缺少或无效的本地令牌。", "unauthorized")

    def _dispatch(self, method: str):
        parsed = urlparse(self.path)
        path = parsed.path
        qs = parse_qs(parsed.query)
        self._raw_body = b""
        if method in ("POST", "PATCH", "PUT", "DELETE"):
            try:
                self._raw_body = self._read_body_raw()
            except ApiError as e:
                self.close_connection = True
                return self.error(e.status, e.message, e.code)
            except Exception:
                self.close_connection = True
                return self.error(400, "无法读取请求体。", "bad_request")
        try:
            if not self._host_ok():
                raise ApiError(403, "仅允许本机访问。", "forbidden_host")
            if method in ("POST", "PATCH", "PUT", "DELETE") and not self._origin_ok():
                raise ApiError(403, "来源不被允许。", "forbidden_origin")

            # static core
            if path == "/" or path == "/index.html":
                return self.serve_core_file(self.app.web_dir / "index.html", html=True)
            if path in ("/icon.svg", "/icon.png", "/apple-touch-icon.png") and method == "GET":
                fname = "icon.svg" if path.endswith(".svg") else "icon.png"
                return self.serve_core_file(self.app.web_dir / fname)
            if path == "/favicon.ico" and method == "GET":
                return self.serve_core_file(self.app.web_dir / "icon.png")
            if path.startswith("/css/") or path.startswith("/js/"):
                rel = path.lstrip("/")
                return self.serve_core_file(self.app.web_dir / rel)
            if path == "/api/ping" and method == "GET":
                return self.json(200, {"ok": True, "app": "To Write"})
            if path == "/tutorial" and method == "GET":
                if self._token_from_query(qs) != self.app.token:
                    raise ApiError(401, "未授权：缺少或无效的本地令牌。", "unauthorized")
                html = tutorial.render_tutorial_html()
                return self._send(200, html.encode("utf-8"), "text/html; charset=utf-8", {
                    "Cache-Control": "no-store",
                    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'",
                })
            if RE_FIELD_PANEL.match(path) and method == "GET":
                if self._token_from_query(qs) != self.app.token:
                    raise ApiError(401, "未授权：缺少或无效的本地令牌。", "unauthorized")
                m = RE_FIELD_PANEL.match(path)
                return self.serve_field_type_file(m.group(1), m.group(2))
            if RE_EXT_PANEL.match(path) and method == "GET":
                return self.serve_extension_file(RE_EXT_PANEL.match(path).group(1), RE_EXT_PANEL.match(path).group(2))

            if path.startswith("/api/"):
                self._require_auth(parsed, qs)
                return self.dispatch_api(method, path, qs)
            raise ApiError(404, "页面不存在。", "not_found")
        except ApiError as e:
            self.error(e.status, e.message, e.code, e.field_id, e.details)
        except schema.SchemaError as e:
            self.error(400, e.message, e.code, e.field_id, e.detail)
        except ExtensionError as e:
            status = 403 if e.code == "permission_denied" else (409 if e.code == "not_enabled" else 400)
            self.error(status, e.message, e.code)
        except KeyError as e:
            self.error(404, str(e).strip("'") or "不存在。", "not_found")
        except ValueError as e:
            self.error(400, str(e), "invalid")
        except Exception as e:
            if getattr(self.server, "verbose", False):
                traceback.print_exc()
            self.error(500, f"服务器内部错误：{e}", "internal_error")

    def do_GET(self):
        self._dispatch("GET")

    def do_POST(self):
        self._dispatch("POST")

    def do_PATCH(self):
        self._dispatch("PATCH")

    def do_PUT(self):
        self._dispatch("PUT")

    def do_DELETE(self):
        self._dispatch("DELETE")

    # ------------------------------------------------------------------ static files
    def _file_response(self, path: Path, ctype: str, extra_headers: dict | None = None, cache: bool = False):
        if not path.is_file():
            raise ApiError(404, "文件不存在。", "not_found")
        data = path.read_bytes()
        headers = dict(extra_headers or {})
        headers.setdefault("Cache-Control", "no-cache" if not cache else "public, max-age=60")
        self._send(200, data, ctype, headers)

    def serve_core_file(self, path: Path, html: bool = False):
        try:
            rel = path.resolve().relative_to(self.app.web_dir.resolve())
        except ValueError:
            raise ApiError(403, "禁止访问。", "forbidden")
        ctype = mimetypes.guess_type(str(path))[0] or "application/octet-stream"
        if path.suffix == ".js":
            ctype = "text/javascript; charset=utf-8"
        elif path.suffix == ".css":
            ctype = "text/css; charset=utf-8"
        elif path.suffix == ".html":
            ctype = "text/html; charset=utf-8"
        headers = {}
        if html:
            headers["Content-Security-Policy"] = (
                "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; "
                "style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; "
                "frame-src 'self'; base-uri 'none'; form-action 'self'"
            )
            headers["X-Frame-Options"] = "SAMEORIGIN"
        self._file_response(path, ctype, headers)

    def serve_extension_file(self, tab_id: str, rel: str):
        try:
            tab = self.app.ws.get_tab(tab_id)
        except KeyError:
            raise ApiError(404, "扩展不存在。", "not_found")
        if tab.get("kind") != "extension":
            raise ApiError(404, "扩展不存在。", "not_found")
        rel = unquote(rel or "").strip("/")
        if rel == "__bridge.js":
            return self._send(200, BRIDGE_JS.encode("utf-8"), "text/javascript; charset=utf-8",
                              {"Cache-Control": "no-store"})
        edir = (self.app.ws.ext_dir / tab_id).resolve()
        ui = tab.get("ui") if isinstance(tab.get("ui"), dict) else {}
        entry = (ui.get("entry") or "panel.html").replace("\\", "/").strip("/")
        if not rel:
            rel = entry
        try:
            rp = safe_rel_path(rel)
        except ValueError:
            raise ApiError(403, "禁止访问。", "forbidden")
        target = (edir / rp).resolve()
        try:
            target.relative_to(edir)
        except ValueError:
            raise ApiError(403, "禁止访问。", "forbidden")
        if target.is_dir():
            target = target / "index.html"
        is_entry_html = rp.as_posix() == entry and rp.suffix.lower() in (".html", ".htm")
        data = None
        if target.is_file():
            try:
                data = target.read_bytes()
            except OSError:
                data = None
        if data is None or (is_entry_html and not data.strip()):
            if is_entry_html:
                text = ("<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\">"
                        "<style>html,body{height:100%}body{margin:0;display:flex;align-items:center;justify-content:center;"
                        "font-family:'Microsoft YaHei',system-ui,sans-serif;background:#f6f3ec;color:#24211d}"
                        ".box{text-align:center;padding:28px}.box strong{display:block;font-size:18px;margin-bottom:14px}"
                        "button{height:38px;padding:0 18px;border:0;border-radius:10px;background:#b55239;color:#fff;"
                        "font-size:13.5px;font-weight:700;cursor:pointer}button:hover{filter:brightness(1.06)}"
                        "</style></head><body><div class=\"box\"><strong>扩展面板还没有内容</strong>"
                        "<button id=\"tw-open-ext\" type=\"button\">打开资源管理器编辑</button></div>"
                        "<script>document.getElementById('tw-open-ext').addEventListener('click',async function(){"
                        "try{await window.lb.ui.reveal();}catch(e){alert(e&&e.message?e.message:String(e));}});</script>"
                        "</body></html>")
                inject = f'<script src="/ext/{tab_id}/__bridge.js"></script>'
                text = re.sub(r"(<head[^>]*>)", lambda m: m.group(1) + "\n" + inject, text, count=1, flags=re.I)
                csp = ("default-src 'self' 'unsafe-inline' data: blob:; img-src 'self' data: blob:; "
                       "style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; "
                       "connect-src 'none'; media-src 'self' blob: data:")
                self._send(200, text.encode("utf-8"), "text/html; charset=utf-8",
                           {"Content-Security-Policy": csp, "Cache-Control": "no-store"})
                return
            raise ApiError(404, "扩展文件不存在。", "not_found")
        ctype = mimetypes.guess_type(str(target))[0] or "application/octet-stream"
        if rp.as_posix() == entry or target.suffix.lower() in (".html", ".htm"):
            text = data.decode("utf-8", errors="replace")
            inject = f'<script src="/ext/{tab_id}/__bridge.js"></script>'
            if re.search(r"<head[^>]*>", text, flags=re.I):
                text = re.sub(r"(<head[^>]*>)", lambda m: m.group(1) + "\n" + inject, text, count=1, flags=re.I)
            else:
                text = inject + "\n" + text
            data = text.encode("utf-8")
            ctype = "text/html; charset=utf-8"
            csp = ("default-src 'self' 'unsafe-inline' data: blob:; img-src 'self' data: blob:; "
                   "style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; "
                   "connect-src 'none'; media-src 'self' blob: data:")
            self._send(200, data, ctype, {"Content-Security-Policy": csp, "Cache-Control": "no-store"})
            return
        self._send(200, data, ctype, {"Cache-Control": "no-cache"})

    def serve_field_type_file(self, type_id: str, rel: str):
        ws: Workspace = self.app.ws
        data, manifest, target = fieldtypes.read_field_file(ws, type_id, unquote(rel or ""))
        ctype = mimetypes.guess_type(str(target))[0] or "application/octet-stream"
        if target.suffix.lower() in (".html", ".htm"):
            text = data.decode("utf-8", errors="replace")
            inject = "<script>\n" + fieldtypes.FIELD_BRIDGE_JS + "\n</script>"
            if re.search(r"<head[^>]*>", text, flags=re.I):
                text = re.sub(r"(<head[^>]*>)", lambda m: m.group(1) + "\n" + inject, text, count=1, flags=re.I)
            else:
                text = inject + "\n" + text
            data = text.encode("utf-8")
            ctype = "text/html; charset=utf-8"
            csp = ("default-src 'self' 'unsafe-inline' data: blob:; img-src 'self' data: blob:; "
                   "style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; "
                   "connect-src 'none'; media-src 'self' blob: data:; font-src 'self' data:")
            self._send(200, data, ctype, {"Content-Security-Policy": csp, "Cache-Control": "no-store"})
            return
        self._send(200, data, ctype, {"Cache-Control": "no-cache"})

    # ------------------------------------------------------------------ API
    def dispatch_api(self, method: str, path: str, qs: dict):
        ws: Workspace = self.app.ws

        if path == "/api/bootstrap" and method == "GET":
            self.app.cancel_close()
            if ws is None:
                return self.json(200, {
                    "app": {"name": "To Write", "version": APP_VERSION},
                    "workspace": None, "tabs": [], "extensions": {}, "fieldTypes": [],
                })
            tabs = []
            for t in ws.list_tabs():
                tt = dict(t)
                if t.get("kind") != "extension":
                    tt["_entryCount"] = len(ws.list_entries(t["id"], use_index=False))
                else:
                    tt["_entryCount"] = 0
                tabs.append(tt)
            meta = ws.meta
            return self.json(200, {
                "app": {"name": "To Write", "version": APP_VERSION},
                "workspace": {
                    "name": meta.get("name", "我的工作区"), "theme": meta.get("theme", "light"),
                    "tabOrder": meta.get("tabOrder", []), "hiddenTabs": meta.get("hiddenTabs", []),
                    "uiPrefs": meta.get("uiPrefs", {}), "lastTabId": meta.get("lastTabId"),
                },
                "tabs": tabs,
                "extensions": {t["id"]: ws.get_ext_state(t["id"]) for t in tabs if t.get("kind") == "extension"},
                "fieldTypes": fieldtypes.list_field_types(ws),
            })

        if path == "/api/window-close" and method == "POST":
            self.app.cancel_close()
            try:
                body = self.read_json()
            except Exception:
                body = {}
            saved = []
            if ws is not None and isinstance(body, dict):
                saves = body.get("saves")
                for item in (saves if isinstance(saves, list) else []):
                    if not isinstance(item, dict):
                        continue
                    kind = item.get("kind")
                    try:
                        if kind == "entry":
                            tab_id = str(item.get("tabId") or "")
                            entry_id = str(item.get("entryId") or "")
                            patch = {}
                            if isinstance(item.get("values"), dict) and item["values"]:
                                patch["values"] = item["values"]
                            if isinstance(item.get("favorite"), bool):
                                patch["favorite"] = item["favorite"]
                            if tab_id and entry_id and patch:
                                ws.update_entry(tab_id, entry_id, patch)
                                saved.append({"kind": "entry", "tabId": tab_id, "entryId": entry_id})
                        elif kind == "novel":
                            nid = str(item.get("novelId") or "")
                            doc = item.get("doc")
                            if nid and isinstance(doc, dict):
                                ws.save_novel(nid, doc)
                                saved.append({"kind": "novel", "novelId": nid})
                        elif kind == "tab":
                            tab_def = item.get("tab")
                            if isinstance(tab_def, dict):
                                if item.get("isNew"):
                                    ws.create_tab(tab_def)
                                else:
                                    tid = str(tab_def.get("id") or "")
                                    if tid:
                                        ws.update_tab(tid, tab_def)
                                saved.append({"kind": "tab"})
                    except Exception:
                        continue
            delay = 2.0
            self.app.schedule_close(delay)
            return self.json(200, {"ok": True, "saved": saved, "closingInMs": int(delay * 1000)})

        if path == "/api/page-alive" and method == "POST":
            self.app.cancel_close()
            return self.json(200, {"ok": True})

        if path == "/api/shutdown" and method == "POST":
            self.app.cancel_close()
            def _stop_later():
                try:
                    self.server.shutdown()
                except Exception:
                    pass
            threading.Timer(0.25, _stop_later).start()
            return self.json(200, {"ok": True, "message": "后端已终止"})

        if path == "/api/workspace" and method == "PATCH":
            if ws is None:
                raise ApiError(409, "还没有工作区，请先创建工作区。", "no_workspace")
            body = self.read_json()
            out = ws.update_workspace(body)
            if "name" in body and getattr(self.app, "registry", None) is not None:
                self.app.registry.rename_current(out.get("name", ""))
            return self.json(200, {"workspace": out})

        if path == "/api/workspace/clear" and method == "POST":
            if ws is None:
                raise ApiError(409, "还没有工作区，请先创建工作区。", "no_workspace")
            counts = ws.clear_workspace()
            idx = SearchIndex()
            idx.rebuild(ws)
            ws.index = idx
            self.app.index = idx
            return self.json(200, {"ok": True, "counts": counts})

        if path == "/api/workspace/reveal" and method == "POST":
            if ws is None:
                raise ApiError(409, "还没有工作区，请先创建工作区。", "no_workspace")
            if not ws.root.exists():
                raise ApiError(404, "工作区文件夹不存在。", "not_found")
            try:
                open_folder_in_file_manager(ws.root)
            except Exception as e:
                raise ApiError(500, f"无法打开工作区文件夹：{e}", "open_failed")
            return self.json(200, {"ok": True, "path": str(ws.root)})

        if path == "/api/workspaces" and method == "GET":
            reg = getattr(self.app, "registry", None)
            if reg is None:
                return self.json(200, {"workspaces": [], "current": None})
            return self.json(200, {"workspaces": reg.list(), "current": reg.current})

        if path == "/api/workspaces" and method == "POST":
            reg = getattr(self.app, "registry", None)
            if reg is None:
                raise ApiError(400, "当前未启用多工作区管理。", "no_registry")
            body = self.read_json()
            was_empty = (ws is None)
            item = reg.create(str(body.get("name") or "新工作区"))
            if was_empty:
                reg.current = item["id"]
                reg.save()
                self.app.switch_workspace(Workspace(Path(item["path"])))
            return self.json(200, {"workspace": item, "workspaces": reg.list()})

        if path == "/api/workspaces/switch" and method == "POST":
            reg = getattr(self.app, "registry", None)
            if reg is None:
                raise ApiError(400, "当前未启用多工作区管理。", "no_registry")
            body = self.read_json()
            item = reg.switch(str(body.get("id") or ""))
            new_ws = Workspace(Path(item["path"]))
            self.app.switch_workspace(new_ws)
            return self.json(200, {"ok": True, "workspace": item})

        if path == "/api/workspaces/rename" and method == "POST":
            reg = getattr(self.app, "registry", None)
            if reg is None:
                raise ApiError(400, "当前未启用多工作区管理。", "no_registry")
            body = self.read_json()
            try:
                item = reg.rename(str(body.get("id") or ""), str(body.get("name") or ""))
            except ValueError as e:
                raise ApiError(409, str(e), "duplicate_name")
            if reg.current == item["id"] and self.app.ws is not None:
                self.app.ws.meta["name"] = item["name"]
                self.app.ws.save_meta()
            return self.json(200, {"workspace": item, "workspaces": reg.list()})

        if path == "/api/workspaces/delete" and method == "POST":
            reg = getattr(self.app, "registry", None)
            if reg is None:
                raise ApiError(400, "当前未启用多工作区管理。", "no_registry")
            body = self.read_json()
            wid = str(body.get("id") or "")
            exists = any(it["id"] == wid for it in reg.items)
            if not exists:
                raise KeyError(f"找不到工作区「{wid}」。")
            was_current = reg.current == wid
            res = reg.delete(wid)
            if was_current:
                if reg.current:
                    cur_item = reg.current_item()
                    if cur_item:
                        try:
                            self.app.switch_workspace(Workspace(Path(cur_item["path"])))
                        except Exception:
                            self.app.switch_workspace(None)
                    else:
                        self.app.switch_workspace(None)
                else:
                    self.app.switch_workspace(None)
            return self.json(200, {"ok": True, "deleted": wid, "current": reg.current, "workspaces": reg.list(), "movedTo": res.get("movedTo")})

        if ws is None:
            raise ApiError(409, "还没有工作区，请先创建工作区。", "no_workspace")

        if path == "/api/templates" and method == "GET":
            return self.json(200, {"templates": transfer.list_templates(ws)})

        if path == "/api/templates/load" and method == "POST":
            body = self.read_json()
            tab = transfer.load_template(ws, str(body.get("template") or ""), str(body.get("mode") or "all"))
            return self.json(200, {"tab": tab})

        m = RE_TEMPLATE_ITEM.match(path)
        if m and method == "DELETE":
            result = transfer.delete_template(ws, unquote(m.group(1)))
            return self.json(200, {"ok": True, "result": result, "templates": transfer.list_templates(ws)})

        if path == "/api/fieldtypes" and method == "GET":
            return self.json(200, {"fieldTypes": fieldtypes.list_field_types(ws)})

        if path == "/api/fieldtypes/import" and method == "POST":
            raw = self.read_body(max_bytes=6 * 1024 * 1024)
            filename = self._query(qs, "filename", "")
            ft = fieldtypes.import_field_type(ws, raw, filename=filename)
            return self.json(200, {"fieldType": ft, "fieldTypes": fieldtypes.list_field_types(ws)})

        m = RE_FIELD_ACTION.match(path)
        if m:
            type_id, action = m.group(1), m.group(2)
            if action == "rpc" and method == "POST":
                body = self.read_json()
                result = fieldtypes.run_field_rpc(ws, type_id, body.get("method"), body.get("params") or {})
                return self.json(200, {"result": result})

        m = RE_FIELD_ITEM.match(path)
        if m and method == "DELETE":
            fieldtypes.delete_field_type(ws, m.group(1))
            return self.json(200, {"ok": True, "fieldTypes": fieldtypes.list_field_types(ws)})

        if path == "/api/tabs" and method == "POST":
            body = self.read_json()
            tab = ws.create_tab(body.get("tab") if isinstance(body.get("tab"), dict) else body)
            return self.json(200, {"tab": tab})

        if path == "/api/tabs/import" and method == "POST":
            raw = self.read_body()
            mode = self._query(qs, "mode", "all")
            filename = self._query(qs, "filename", "")
            tab = transfer.import_tab_bytes(ws, raw, filename=filename, mode=mode)
            saved_template = None
            if self._query(qs, "saveTemplate", "1") not in ("0", "false", "no"):
                try:
                    saved_template = transfer.save_imported_template(ws, tab["id"])
                except Exception:
                    saved_template = None
            return self.json(200, {"tab": tab, "savedTemplate": saved_template})

        m = RE_TAB.match(path)
        if m:
            tab_id = m.group(1)
            if method == "PATCH":
                body = self.read_json()
                tab = ws.update_tab(tab_id, body.get("tab") if isinstance(body.get("tab"), dict) else body)
                return self.json(200, {"tab": tab})
            if method == "DELETE":
                ws.delete_tab(tab_id)
                return self.json(200, {"ok": True})
            if method == "GET":
                return self.json(200, {"tab": ws.get_tab(tab_id)})

        m = RE_TAB_EXPORT.match(path)
        if m and method == "GET":
            with_data = self._query(qs, "withData", "0") in ("1", "true", "yes")
            data, filename, ctype = transfer.export_tab_bytes(ws, m.group(1), with_data=with_data)
            disp = f"attachment; filename*=UTF-8''{quote(filename)}"
            return self._send(200, data, ctype, {"Content-Disposition": disp})

        m = RE_ENTRIES.match(path)
        if m:
            tab_id = m.group(1)
            if method == "GET":
                return self.json(200, {"entries": ws.list_entries(tab_id)})
            if method == "POST":
                body = self.read_json()
                entry = ws.create_entry(tab_id, values=body.get("values") if isinstance(body.get("values"), dict) else {},
                                        entry_id=body.get("entryId"), favorite=bool(body.get("favorite", False)))
                return self.json(200, {"entry": entry})

        m = RE_ENTRY_BATCH.match(path)
        if m and method == "POST":
            tab_id = m.group(1)
            body = self.read_json()
            out = []
            for upd in body.get("updates") or []:
                if isinstance(upd, dict) and upd.get("entryId"):
                    out.append(ws.update_entry(tab_id, upd["entryId"], {"values": upd.get("values") or {}}))
            return self.json(200, {"entries": out})

        m = RE_ENTRIES_CLEAR.match(path)
        if m and method == "POST":
            count = ws.clear_entries(m.group(1))
            return self.json(200, {"ok": True, "count": count})

        m = RE_ENTRY.match(path)
        if m:
            tab_id, entry_id = m.group(1), m.group(2)
            if method == "GET":
                return self.json(200, {"entry": ws.get_entry(tab_id, entry_id)})
            if method == "PATCH":
                body = self.read_json()
                return self.json(200, {"entry": ws.update_entry(tab_id, entry_id, body)})
            if method == "DELETE":
                ws.delete_entry(tab_id, entry_id)
                return self.json(200, {"ok": True})

        m = RE_HISTORY.match(path)
        if m and method == "GET":
            return self.json(200, {"history": ws.list_history(m.group(1), m.group(2))})

        m = RE_HISTORY_SNAP.match(path)
        if m and method == "POST":
            entry = ws.restore_history(m.group(1), m.group(2), m.group(3))
            return self.json(200, {"entry": entry})

        if path == "/api/assets" and method == "POST":
            name = self._query(qs, "name", "file")
            mime = self._query(qs, "mime", None)
            raw = self.read_body(max_bytes=80 * 1024 * 1024)
            if not raw:
                raise ApiError(400, "文件是空的。", "empty_file")
            meta = ws.save_asset(raw, name, mime)
            return self.json(200, {"asset": meta})

        m = RE_ASSET.match(path)
        if m and method == "GET":
            asset_id = m.group(1)
            data, meta = ws.get_asset_bytes(asset_id)
            ctype = meta.get("mime") or mimetypes.guess_type(meta.get("storedName", ""))[0] or "application/octet-stream"
            rng = self.headers.get("Range")
            if rng and rng.startswith("bytes="):
                try:
                    spec = rng[6:].split(",")[0].strip()
                    a, b = spec.split("-", 1)
                    total = len(data)
                    if a == "":
                        start = max(0, total - int(b))
                        end = total - 1
                    else:
                        start = int(a)
                        end = int(b) if b else total - 1
                    start = max(0, min(start, total - 1))
                    end = max(start, min(end, total - 1))
                    chunk = data[start:end + 1]
                    self._send(206, chunk, ctype, {
                        "Content-Range": f"bytes {start}-{end}/{total}", "Accept-Ranges": "bytes",
                        "Cache-Control": "private, max-age=3600",
                    })
                    return
                except Exception:
                    pass
            self._send(200, data, ctype, {"Accept-Ranges": "bytes", "Cache-Control": "private, max-age=3600"})

        if path == "/api/novels" and method == "POST":
            body = self.read_json()
            novel = ws.create_novel(str(body.get("title") or "未命名小说"), body.get("novel") if isinstance(body.get("novel"), dict) else None)
            return self.json(200, {"novel": novel})

        m = RE_NOVEL_TXT.match(path)
        if m and method == "GET":
            data, title = ws.export_novel_txt(m.group(1))
            fname = (title or "未命名小说").strip() + ".txt"
            disp = f"attachment; filename*=UTF-8''{quote(fname)}"
            return self._send(200, data, "text/plain; charset=utf-8", {"Content-Disposition": disp, "Cache-Control": "no-store"})

        m = RE_NOVEL_DOCX.match(path)
        if m and method == "GET":
            data, title = ws.export_novel_docx(m.group(1))
            fname = (title or "未命名小说").strip() + ".docx"
            disp = f"attachment; filename*=UTF-8''{quote(fname)}"
            return self._send(
                200, data,
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                {"Content-Disposition": disp, "Cache-Control": "no-store"},
            )

        m = RE_NOVEL.match(path)
        if m:
            nid = m.group(1)
            if method == "GET":
                return self.json(200, {"novel": ws.get_novel(nid)})
            if method in ("PUT", "PATCH"):
                body = self.read_json()
                doc = body.get("novel") if isinstance(body.get("novel"), dict) else body
                return self.json(200, {"novel": ws.save_novel(nid, doc)})
            if method == "DELETE":
                ws.delete_novel(nid)
                return self.json(200, {"ok": True})

        if path == "/api/search" and method == "GET":
            q = self._query(qs, "q", "")
            tab_id = self._query(qs, "tab", None)
            results = self.app.index.search(q, ws.list_tabs(), tab_id=tab_id)
            return self.json(200, {"results": results, "query": q})

        if path == "/api/backlinks" and method == "GET":
            tab_id = self._query(qs, "tab", "")
            entry_id = self._query(qs, "entry", "")
            return self.json(200, {"backlinks": ws.backlinks(tab_id, entry_id)})

        if path == "/api/trash" and method == "GET":
            return self.json(200, {"items": ws.list_trash()})
        if path == "/api/trash" and method == "DELETE":
            ws.empty_trash()
            return self.json(200, {"ok": True})
        m = RE_TRASH_ITEM_RESTORE.match(path)
        if m and method == "POST":
            entry = ws.restore_trash(m.group(1))
            return self.json(200, {"entry": entry})
        m = RE_TRASH_ITEM.match(path)
        if m and method == "DELETE":
            ws.purge_trash(m.group(1))
            return self.json(200, {"ok": True})

        if path == "/api/backup" and method == "POST":
            info = ws.create_backup(daily=False)
            return self.json(200, {"backup": info})
        if path == "/api/backups" and method == "GET":
            return self.json(200, {"backups": ws.list_backups()})

        if path == "/api/workspace/export" and method == "GET":
            data = ws.export_workspace_zip()
            disp = f"attachment; filename*=UTF-8''{quote('ToWrite-workspace.zip')}"
            return self._send(200, data, "application/zip", {"Content-Disposition": disp})

        if path == "/api/events" and method == "GET":
            return self.serve_events()

        m = RE_EXT_ACTION.match(path)
        if m:
            tab_id, action = m.group(1), m.group(2)
            if action == "enable" and method == "POST":
                body = self.read_json()
                state = ws.set_ext_enabled(tab_id, bool(body.get("enabled", False)))
                return self.json(200, {"state": state})
            if action == "settings":
                tab = ws.get_tab(tab_id)
                if tab.get("kind") != "extension":
                    raise ApiError(400, "这不是扩展型选项卡。", "invalid_kind")
                if method == "GET":
                    return self.json(200, {"settings": ws.get_public_ext_settings(tab),
                                           "schema": tab.get("settings") or []})
                if method == "POST":
                    body = self.read_json()
                    out = ws.set_ext_settings(tab, body.get("values") if isinstance(body.get("values"), dict) else {})
                    return self.json(200, {"settings": out})
            if action == "rpc" and method == "POST":
                body = self.read_json()
                result = ext_runtime.run_rpc(ws, tab_id, body.get("method"), body.get("params") or {})
                return self.json(200, {"result": result})
            if action == "reveal" and method == "POST":
                tab = ws.get_tab(tab_id)
                if tab.get("kind") != "extension":
                    raise ApiError(400, "这不是扩展型选项卡。", "invalid_kind")
                edir = ws.ext_dir / tab_id
                edir.mkdir(parents=True, exist_ok=True)
                try:
                    open_folder_in_file_manager(edir)
                except Exception as e:
                    raise ApiError(500, f"无法打开扩展文件夹：{e}", "open_failed")
                return self.json(200, {"ok": True, "path": str(edir)})

        raise ApiError(404, "接口不存在。", "not_found")

    def serve_events(self):
        self.app.cancel_close()
        ws: Workspace = self.app.ws
        q = ws.subscribe()
        try:
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Connection", "close")
            self.end_headers()
            self.close_connection = True
            self.wfile.write(b": connected\n\n")
            self.wfile.flush()
            while True:
                try:
                    ev = q.get(timeout=15)
                    payload = json.dumps(ev, ensure_ascii=False)
                    self.wfile.write(f"event: change\ndata: {payload}\n\n".encode("utf-8"))
                except queue.Empty:
                    self.wfile.write(b": ping\n\n")
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
            pass
        finally:
            ws.unsubscribe(q)


class TwHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True
    verbose = False

    def __init__(self, addr, handler, app: App):
        super().__init__(addr, handler)
        self.app = app
        self.verbose = app.verbose
        app.httpd = self


def make_server(app: App, port: int) -> TwHTTPServer:
    return TwHTTPServer(("127.0.0.1", port), Handler, app)

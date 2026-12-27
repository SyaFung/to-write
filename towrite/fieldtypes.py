# -*- coding: utf-8 -*-
"""Custom field types ("拓展" fields): import, storage, panel files and optional Python backend."""
from __future__ import annotations

import copy
import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
import zipfile
from io import BytesIO
from pathlib import Path

from . import schema
from .extensions import ExtensionError
from .paths import python_runner_command
from .util import safe_rel_path, write_bytes_atomic, write_json_atomic

TYPE_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,31}$")
MAX_FIELD_TYPE_ZIP = 5 * 1024 * 1024

FIELD_BRIDGE_JS = r"""
(function () {
  const pending = new Map();
  let seq = 0;
  let value;
  let hasValue = false;
  const cbs = [];
  const params = new URLSearchParams(location.search);
  function post(msg) {
    msg.source = "tw-field";
    parent.postMessage(msg, "*");
  }
  window.addEventListener("message", function (e) {
    const d = e.data;
    if (!d || d.source !== "tw-field-host") return;
    if (d.type === "value") {
      value = d.value;
      hasValue = true;
      for (const cb of cbs.slice()) { try { cb(value); } catch (_) {} }
    } else if (d.type === "rpc-result") {
      const p = pending.get(d.id);
      if (!p) return;
      pending.delete(d.id);
      if (d.ok) p.resolve(d.result); else p.reject(new Error(d.error || "Python 调用失败"));
    }
  });
  window.twField = {
    version: 1,
    mode: params.get("mode") === "view" ? "view" : "edit",
    getValue: function () { return value; },
    setValue: function (v) { value = v; hasValue = true; post({ type: "change", value: v }); },
    onValue: function (cb) {
      if (typeof cb !== "function") return;
      cbs.push(cb);
      if (hasValue) { try { cb(value); } catch (_) {} }
    },
    ready: function () { post({ type: "ready" }); },
    resize: function (h) { post({ type: "resize", height: Number(h) || 0 }); },
    toast: function (message) { post({ type: "toast", message: String(message || "") }); },
    python: {
      call: function (method, p) {
        return new Promise(function (resolve, reject) {
          const id = ++seq;
          pending.set(id, { resolve: resolve, reject: reject });
          post({ type: "rpc", id: id, method: String(method || ""), params: p || {} });
        });
      }
    }
  };
  post({ type: "ready" });
})();
""".strip()


def _root(ws, type_id: str) -> Path:
    if not isinstance(type_id, str) or not TYPE_ID_RE.match(type_id):
        raise KeyError("字段类型不存在。")
    return ws.field_types_dir / type_id


def norm_manifest(raw: dict, fallback_id: str = "") -> dict:
    if not isinstance(raw, dict):
        raise schema.SchemaError("字段类型清单必须是一个 JSON 对象。", "invalid_field_type")
    fmt = raw.get("format", "towrite.field/v1")
    if fmt != "towrite.field/v1":
        raise schema.SchemaError(f"不支持的字段类型版本：{fmt}", "unsupported_version")
    tid = str(raw.get("id") or fallback_id or "").strip().lower()
    if not TYPE_ID_RE.match(tid):
        raise schema.SchemaError("字段类型 ID 只能使用小写字母、数字、- 和 _，且以字母或数字开头（最多 32 个字符）。", "invalid_field_type_id")
    label = str(raw.get("label") or raw.get("name") or tid).strip() or tid
    desc = str(raw.get("description") or raw.get("desc") or "").strip()
    icon = str(raw.get("icon") or "拓").strip()[:4] or "拓"
    try:
        height = int(raw.get("height", 150))
    except (TypeError, ValueError):
        height = 150
    height = max(60, min(800, height))
    try:
        span = 2 if int(raw.get("span", 1)) >= 2 else 1
    except (TypeError, ValueError):
        span = 1
    ui = raw.get("ui") if isinstance(raw.get("ui"), dict) else {}
    panel = str(ui.get("entry") or raw.get("panel") or "panel.html").replace("\\", "/").strip("/") or "panel.html"
    try:
        panel = safe_rel_path(panel).as_posix()
    except ValueError:
        raise schema.SchemaError("字段类型面板入口路径不合法。", "invalid_field_type")
    backend = raw.get("backend") if isinstance(raw.get("backend"), dict) else None
    if backend is not None:
        bentry = str(backend.get("entry") or "main.py").replace("\\", "/").strip("/") or "main.py"
        try:
            bentry = safe_rel_path(bentry).as_posix()
        except ValueError:
            raise schema.SchemaError("字段类型 Python 入口路径不合法。", "invalid_field_type")
        try:
            timeout = int(backend.get("timeoutMs") or 10000)
        except (TypeError, ValueError):
            timeout = 10000
        backend = {"entry": bentry, "timeoutMs": max(200, min(timeout, 60000))}
    out = {
        "format": "towrite.field/v1",
        "id": tid,
        "label": label,
        "description": desc,
        "icon": icon,
        "height": height,
        "span": span,
        "ui": {"entry": panel},
        "backend": backend,
    }
    if "default" in raw:
        out["default"] = copy.deepcopy(raw.get("default"))
    return out


def summary(manifest: dict) -> dict:
    return {
        "format": manifest.get("format", "towrite.field/v1"),
        "id": manifest["id"],
        "label": manifest.get("label", manifest["id"]),
        "description": manifest.get("description", ""),
        "icon": manifest.get("icon", "拓"),
        "height": manifest.get("height", 150),
        "span": manifest.get("span", 1),
        "default": manifest.get("default") if "hasDefault" in manifest else manifest.get("default") if "default" in manifest else None,
        "hasDefault": "default" in manifest,
        "ui": manifest.get("ui") or {"entry": "panel.html"},
        "backend": manifest.get("backend"),
    }


def list_field_types(ws) -> list[dict]:
    out = []
    d = ws.field_types_dir
    if not d.exists():
        return out
    for p in sorted(d.iterdir(), key=lambda x: x.name):
        if not p.is_dir():
            continue
        mp = p / "field.json"
        if not mp.exists():
            continue
        try:
            raw = json.loads(mp.read_text(encoding="utf-8"))
            m = norm_manifest(raw, fallback_id=p.name)
            m["id"] = p.name
            out.append(summary(m))
        except Exception:
            continue
    return out


def get_field_type(ws, type_id: str) -> dict:
    root = _root(ws, type_id)
    mp = root / "field.json"
    if not mp.exists():
        raise KeyError("字段类型不存在。")
    try:
        raw = json.loads(mp.read_text(encoding="utf-8"))
    except Exception:
        raise KeyError("字段类型清单损坏。")
    m = norm_manifest(raw, fallback_id=type_id)
    m["id"] = type_id
    return m


def delete_field_type(ws, type_id: str) -> None:
    root = _root(ws, type_id)
    if not root.exists():
        raise KeyError("字段类型不存在。")
    shutil.rmtree(root, ignore_errors=True)


def _write_files(ws, manifest: dict, files: dict[str, bytes]) -> dict:
    tid = manifest["id"]
    root = _root(ws, tid)
    if root.exists():
        shutil.rmtree(root, ignore_errors=True)
    root.mkdir(parents=True, exist_ok=True)
    written = set()
    for rel, blob in files.items():
        try:
            rp = safe_rel_path(rel)
        except ValueError:
            continue
        if rp.as_posix() == "field.json":
            continue
        if not isinstance(blob, (bytes, bytearray)):
            continue
        target = root / rp
        target.parent.mkdir(parents=True, exist_ok=True)
        write_bytes_atomic(target, bytes(blob), backup=False)
        written.add(rp.as_posix())
    panel_entry = manifest["ui"]["entry"]
    if panel_entry not in written:
        raise schema.SchemaError("字段类型缺少面板文件（panel.html 或清单内联 html）。", "missing_field_panel")
    if manifest.get("backend") and manifest["backend"]["entry"] not in written:
        raise schema.SchemaError("字段类型清单声明了 Python 后端，但没有对应的 main.py。", "missing_field_backend")
    write_json_atomic(root / "field.json", manifest, backup=False)
    return manifest


def _inline_html(fragment: str) -> str:
    html = fragment
    if "<html" not in html.lower():
        html = (
            "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\">"
            "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">"
            "<style>body{margin:0;padding:8px;font-family:system-ui,'Microsoft YaHei',sans-serif;color:#24211d;background:transparent}</style>"
            "</head><body>" + html + "</body></html>"
        )
    return html


def import_field_type(ws, data: bytes, filename: str = "") -> dict:
    if not data:
        raise schema.SchemaError("文件是空的。", "empty_file")
    raw = None
    files: dict[str, bytes] = {}
    if zipfile.is_zipfile(BytesIO(data)):
        try:
            zf = zipfile.ZipFile(BytesIO(data))
        except zipfile.BadZipFile:
            raise schema.SchemaError("不是有效的字段类型压缩包。", "invalid_zip")
        with zf:
            infos = [i for i in zf.infolist() if not i.is_dir()]
            if sum(i.file_size for i in infos) > MAX_FIELD_TYPE_ZIP:
                raise schema.SchemaError("字段类型压缩包过大（超过 5 MB）。", "too_large")
            names = [i.filename.replace("\\", "/") for i in infos]
            manifest_name = "field.json" if "field.json" in names else None
            if not manifest_name:
                cands = sorted((n for n in names if n.endswith("/field.json") and n.count("/") <= 2), key=lambda x: (x.count("/"), len(x)))
                if cands:
                    manifest_name = cands[0]
            if not manifest_name:
                raise schema.SchemaError("压缩包里没有 field.json。", "missing_manifest")
            prefix = manifest_name[:-len("field.json")]
            try:
                raw = json.loads(zf.read(manifest_name).decode("utf-8-sig"))
            except Exception as e:
                raise schema.SchemaError("field.json 不是有效的 JSON。", "invalid_json", detail=str(e))
            for info in infos:
                name = info.filename.replace("\\", "/")
                if name == manifest_name or (prefix and not name.startswith(prefix)):
                    continue
                rel = name[len(prefix):] if prefix else name
                try:
                    rp = safe_rel_path(rel)
                except ValueError:
                    continue
                blob = zf.read(info)
                if len(blob) > 2 * 1024 * 1024:
                    raise schema.SchemaError("字段类型单个文件过大（超过 2 MB）。", "too_large")
                files[rp.as_posix()] = blob
    else:
        try:
            raw = json.loads(data.decode("utf-8-sig"))
        except Exception as e:
            raise schema.SchemaError("不是有效的字段类型文件（需要 JSON 或含 field.json 的 zip）。", "invalid_json", detail=str(e))
    fallback = Path(filename or "").stem.lower().replace("field", "").strip("-_") or "custom"
    fallback = re.sub(r"[^a-z0-9_-]+", "-", fallback).strip("-") or "custom"
    manifest = norm_manifest(raw, fallback_id=fallback[:32])
    panel_entry = manifest["ui"]["entry"]
    if panel_entry not in files and isinstance(raw, dict) and isinstance(raw.get("html"), str) and raw["html"].strip():
        files[panel_entry] = _inline_html(raw["html"]).encode("utf-8")
    with ws.lock:
        _write_files(ws, manifest, files)
    return summary(get_field_type(ws, manifest["id"]))


def read_field_file(ws, type_id: str, rel: str | None = None) -> tuple[bytes, dict, Path]:
    manifest = get_field_type(ws, type_id)
    root = _root(ws, type_id).resolve()
    entry = manifest["ui"]["entry"]
    rel_path = (rel or "").replace("\\", "/").strip("/") or entry
    try:
        rp = safe_rel_path(rel_path)
    except ValueError:
        raise KeyError("字段类型文件不存在。")
    target = (root / rp).resolve()
    try:
        target.relative_to(root)
    except ValueError:
        raise KeyError("字段类型文件不存在。")
    if target.is_dir():
        target = target / "index.html"
    if not target.is_file():
        raise KeyError("字段类型文件不存在。")
    return target.read_bytes(), manifest, target


def run_field_rpc(ws, type_id: str, method: str, params: dict | None = None):
    manifest = get_field_type(ws, type_id)
    backend = manifest.get("backend")
    if not isinstance(backend, dict) or not backend.get("entry"):
        raise ExtensionError("这个字段类型没有 Python 后端。", "no_backend")
    root = _root(ws, type_id)
    entry = (root / backend["entry"]).resolve()
    try:
        entry.relative_to(root.resolve())
    except ValueError:
        raise ExtensionError("Python 后端路径不合法。", "invalid_backend")
    if not entry.is_file():
        raise ExtensionError("找不到字段类型的 Python 后端文件。", "no_backend")
    if not isinstance(method, str) or not method:
        raise ExtensionError("缺少方法名。", "invalid_method")
    try:
        timeout_ms = max(200, min(int(backend.get("timeoutMs") or 10000), 60000))
    except (TypeError, ValueError):
        timeout_ms = 10000
    tmp_cwd = tempfile.mkdtemp(prefix="tw-field-")
    env = {
        "PYTHONIOENCODING": "utf-8", "PYTHONUTF8": "1",
        "SYSTEMROOT": os.environ.get("SYSTEMROOT", ""), "PATH": os.environ.get("PATH", ""),
    }
    try:
        cmd = python_runner_command(root)
    except Exception as e:
        raise ExtensionError(str(e), "no_python")
    proc = subprocess.Popen(
        cmd,
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        text=True, encoding="utf-8", errors="replace", cwd=tmp_cwd, env=env, bufsize=1,
    )
    timed_out = {"v": False}
    stderr_lines: list[str] = []

    def _kill():
        timed_out["v"] = True
        try:
            proc.kill()
        except Exception:
            pass

    timer = threading.Timer(timeout_ms / 1000.0, _kill)
    timer.daemon = True
    timer.start()

    def _read_err():
        try:
            for line in proc.stderr:
                stderr_lines.append(line.rstrip("\n"))
                if len(stderr_lines) > 60:
                    del stderr_lines[:-60]
        except Exception:
            pass

    err_thread = threading.Thread(target=_read_err, daemon=True)
    err_thread.start()
    try:
        proc.stdin.write(json.dumps({"type": "call", "id": 1, "method": method, "params": params or {}}, ensure_ascii=False) + "\n")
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
                    error = ExtensionError(f"字段扩展响应超时（超过 {max(1, round(timeout_ms / 1000))} 秒），已终止本次调用。", "timeout")
                else:
                    detail = "\n".join(stderr_lines[-6:])
                    error = ExtensionError("字段扩展进程异常退出。" + (f" {detail}" if detail else ""), "crashed")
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
                reply = {"type": "callback_result", "id": cid, "ok": False, "error": "字段扩展不支持宿主数据访问。"}
                try:
                    proc.stdin.write(json.dumps(reply, ensure_ascii=False) + "\n")
                    proc.stdin.flush()
                except Exception:
                    pass
            elif mtype == "result":
                if msg.get("ok"):
                    result = msg.get("result")
                else:
                    error = ExtensionError(msg.get("error") or "字段扩展运行出错", "runtime_error")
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
    shutil.rmtree(tmp_cwd, ignore_errors=True)
    if error is not None:
        raise error
    return result

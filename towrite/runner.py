# -*- coding: utf-8 -*-
"""Extension backend runner. Executed in an isolated subprocess:

    python -I -S -u runner.py <extension_dir>

Protocol (line-delimited JSON on stdin/stdout):
  host -> runner: {"type":"call","id":1,"method":"...","params":{...}}
  runner -> host: {"type":"callback","id":N,"method":"data.query","params":{...}}
  host -> runner: {"type":"callback_result","id":N,"ok":true,"result":...}
  runner -> host: {"type":"result","id":1,"ok":true,"result":...}
All extension prints are redirected to stderr so stdout stays clean.
"""
import importlib.util
import json
import os
import sys
import traceback

# stdin/stdout are always UTF-8 JSON lines (isolated Python ignores PYTHONIOENCODING).
for _stream in (sys.stdin, sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

PROTO = sys.stdout
sys.stdout = sys.stderr


def send(obj):
    PROTO.write(json.dumps(obj, ensure_ascii=False) + "\n")
    PROTO.flush()


class HostProxy:
    def __init__(self):
        self._seq = 0

    def call(self, method, params):
        self._seq += 1
        cid = self._seq
        send({"type": "callback", "id": cid, "method": method, "params": params or {}})
        while True:
            line = sys.stdin.readline()
            if not line:
                raise RuntimeError("host closed the connection")
            try:
                msg = json.loads(line)
            except Exception:
                continue
            if msg.get("type") == "callback_result" and msg.get("id") == cid:
                if msg.get("ok"):
                    return msg.get("result")
                raise RuntimeError(msg.get("error") or "host callback failed")


class DataProxy:
    def __init__(self, host):
        self._host = host

    def query(self, tab, **opts):
        return self._host.call("data.query", {"tab": tab, **opts})

    def get(self, tab, entry_id):
        return self._host.call("data.get", {"tab": tab, "id": entry_id})

    def create(self, tab, values):
        return self._host.call("data.create", {"tab": tab, "values": values})

    def update(self, tab, entry_id, patch):
        return self._host.call("data.update", {"tab": tab, "id": entry_id, "patch": patch})

    def delete(self, tab, entry_id):
        return self._host.call("data.delete", {"tab": tab, "id": entry_id})


class SettingsProxy:
    def __init__(self, host):
        self._host = host

    def get(self):
        return self._host.call("settings.get", {})

    def set(self, values):
        return self._host.call("settings.set", {"values": values})


class Context:
    def __init__(self):
        host = HostProxy()
        self.data = DataProxy(host)
        self.settings = SettingsProxy(host)


def main():
    if len(sys.argv) < 2:
        send({"type": "result", "id": 0, "ok": False, "error": "missing extension directory"})
        return
    ext_dir = os.path.abspath(sys.argv[1])
    first = sys.stdin.readline()
    if not first:
        return
    try:
        call = json.loads(first)
    except Exception as e:
        send({"type": "result", "id": 0, "ok": False, "error": f"bad call: {e}"})
        return
    call_id = call.get("id", 1)
    method = call.get("method")
    params = call.get("params") or {}
    try:
        main_py = os.path.join(ext_dir, "main.py")
        if not os.path.isfile(main_py):
            raise FileNotFoundError("main.py not found")
        if ext_dir not in sys.path:
            sys.path.insert(0, ext_dir)
        spec = importlib.util.spec_from_file_location("tw_ext_main", main_py)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        handle = getattr(module, "handle", None)
        if not callable(handle):
            raise RuntimeError("main.py must define handle(method, params, ctx)")
        ctx = Context()
        result = handle(method, params, ctx)
        send({"type": "result", "id": call_id, "ok": True, "result": result})
    except Exception as e:
        send({
            "type": "result", "id": call_id, "ok": False,
            "error": f"{type(e).__name__}: {e}",
            "trace": traceback.format_exc(limit=8),
        })


if __name__ == "__main__":
    main()

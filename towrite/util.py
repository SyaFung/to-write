# -*- coding: utf-8 -*-
"""Small shared helpers: time, ids, atomic JSON files."""
from __future__ import annotations

import json
import os
import secrets
import shutil
import tempfile
from datetime import datetime
from pathlib import Path
from typing import Any


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def new_id(prefix: str = "", nbytes: int = 6) -> str:
    return f"{prefix}{secrets.token_hex(nbytes)}"


def stamp_ms() -> str:
    return datetime.now().strftime("%Y%m%d-%H%M%S-%f")[:-3]


def read_json(path: Path, default: Any = None) -> Any:
    """Read JSON; if the main file is broken, fall back to <file>.bak."""
    path = Path(path)
    for candidate in (path, path.with_name(path.name + ".bak")):
        if not candidate.exists():
            continue
        try:
            with candidate.open("r", encoding="utf-8") as f:
                return json.load(f)
        except (json.JSONDecodeError, OSError):
            continue
    if default is not None:
        return default
    raise FileNotFoundError(str(path))


def write_bytes_atomic(path: Path, data: bytes, backup: bool = False) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    if backup and path.exists():
        try:
            shutil.copy2(path, path.with_name(path.name + ".bak"))
        except OSError:
            pass
    fd, tmp = tempfile.mkstemp(prefix=".tmp-", dir=str(path.parent))
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            try:
                os.unlink(tmp)
            except OSError:
                pass


def write_json_atomic(path: Path, data: Any, backup: bool = True) -> None:
    text = json.dumps(data, ensure_ascii=False, indent=2)
    write_bytes_atomic(path, text.encode("utf-8"), backup=backup)


def deep_get(d: dict, *keys, default=None):
    cur = d
    for k in keys:
        if not isinstance(cur, dict) or k not in cur:
            return default
        cur = cur[k]
    return cur


def clean_filename(name: str, fallback: str = "file") -> str:
    name = (name or "").replace("\\", "/").split("/")[-1].strip()
    name = "".join(ch for ch in name if ch not in '<>:"/\\|?*' and ord(ch) >= 32)
    name = name.strip(" .")
    return name[:120] or fallback


def safe_rel_path(rel: str) -> Path:
    """Validate a zip/member relative path (no absolute paths or ..)."""
    rel = rel.replace("\\", "/").lstrip("/")
    p = Path(rel)
    if p.is_absolute() or any(part in ("..", "") for part in p.parts):
        raise ValueError(f"unsafe path: {rel}")
    if p.drive:
        raise ValueError(f"unsafe path: {rel}")
    return p

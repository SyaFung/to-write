# -*- coding: utf-8 -*-
"""Resource and bundled-interpreter path helpers (source tree and frozen PyInstaller builds)."""
from __future__ import annotations

import os
import sys
from pathlib import Path


def is_frozen() -> bool:
    return bool(getattr(sys, "frozen", False))


def resource_root() -> Path:
    """Read-only bundled resources root (web/, templates/, Tutorial.md, towrite/runner.py)."""
    if is_frozen() and getattr(sys, "_MEIPASS", None):
        return Path(sys._MEIPASS)
    return Path(__file__).resolve().parent.parent


def bundled_python() -> Path | None:
    """Locate the interpreter for extension / field-type Python backends.

    Bundled builds ship an embeddable Python runtime in py_runtime/ next to the resources.
    Source installs use the running Python interpreter; TOWRITE_PYTHON overrides both.
    """
    root = resource_root()
    exe_dir = Path(sys.executable).resolve().parent if sys.executable else Path("")
    candidates: list[Path] = []
    env_py = os.environ.get("TOWRITE_PYTHON", "").strip().strip('"')
    if env_py:
        candidates.append(Path(env_py))
    for base in (root, exe_dir, exe_dir / "_internal"):
        candidates.append(base / "py_runtime" / "python.exe")
        candidates.append(base / "py_runtime" / "pythonw.exe")
    for cand in candidates:
        try:
            if cand.is_file():
                return cand
        except OSError:
            continue
    if not is_frozen():
        exe = Path(sys.executable)
        if exe.is_file() and exe.name.lower().startswith("python"):
            return exe
    return None


def python_runner_command(ext_dir: Path) -> list[str]:
    """Command line that runs towrite/runner.py in an isolated stdlib Python subprocess."""
    py = bundled_python()
    if py is None:
        raise RuntimeError("找不到可用的 Python 解释器（请使用自带解释器的版本，或安装 Python 3.11+）。")
    runner = resource_root() / "towrite" / "runner.py"
    return [str(py), "-I", "-S", "-u", str(runner), str(ext_dir)]

# -*- coding: utf-8 -*-
"""Registry for multiple workspaces (each workspace is a self-contained folder)."""
from __future__ import annotations

import shutil
import time
from pathlib import Path

from .storage import Workspace
from .util import new_id, now_iso, read_json, write_json_atomic


class WorkspaceRegistry:
    def __init__(self, home: Path):
        self.home = Path(home).expanduser().resolve()
        self.home.mkdir(parents=True, exist_ok=True)
        self.reg_path = self.home / "workspaces.json"
        existed = self.reg_path.exists()
        data = read_json(self.reg_path, {}) if existed else {}
        if not isinstance(data, dict):
            data = {}
        self.items: list[dict] = [it for it in (data.get("items") or []) if isinstance(it, dict) and it.get("path") and it.get("id")]
        self.current: str | None = data.get("current")
        if not existed and not self.items:
            # First launch: start with a default workspace.
            self._adopt_default()
        self._ensure_current()
        self.save()

    # ------------------------------------------------------------------ internal
    def _adopt_default(self):
        if self.items:
            return
        default_path = self.home / "default"
        if (default_path / "workspace.json").exists():
            meta = read_json(default_path / "workspace.json", {}) or {}
            self.items.append({
                "id": "default", "name": meta.get("name") or "我的工作区",
                "path": str(default_path), "createdAt": meta.get("createdAt") or now_iso(),
            })
            self.current = "default"
            return
        default_path.mkdir(parents=True, exist_ok=True)
        ws = Workspace(default_path)
        ws.meta["name"] = "我的工作区"
        ws.save_meta()
        self.items.append({"id": "default", "name": "我的工作区", "path": str(default_path), "createdAt": now_iso()})
        self.current = "default"

    def _ensure_current(self):
        if not self.items:
            self.current = None
            return
        ids = {it["id"] for it in self.items}
        if self.current not in ids:
            self.current = self.items[0]["id"]

    def save(self):
        write_json_atomic(self.reg_path, {"current": self.current, "items": self.items}, backup=True)

    def _item(self, ws_id: str) -> dict:
        for it in self.items:
            if it["id"] == ws_id:
                return it
        raise KeyError(f"找不到工作区「{ws_id}」。")

    def _name_for(self, item: dict) -> str:
        try:
            meta = read_json(Path(item["path"]) / "workspace.json", {}) or {}
            if meta.get("name"):
                return str(meta["name"])
        except Exception:
            pass
        return item.get("name") or "工作区"

    def _check_name(self, name: str, exclude_id: str | None = None) -> str:
        clean = (name or "").strip()
        if not clean:
            raise ValueError("工作区名称不能为空。")
        clean = clean[:60]
        low = clean.lower()
        for it in self.items:
            if it["id"] == exclude_id:
                continue
            existing = self._name_for(it).strip()
            if existing.lower() == low:
                raise ValueError(f"已有同名工作区「{existing}」，请换一个名称。")
        return clean

    @staticmethod
    def _write_ws_name(path: Path, name: str):
        try:
            mp = Path(path) / "workspace.json"
            if not mp.exists():
                return
            meta = read_json(mp, {}) or {}
            if isinstance(meta, dict):
                meta["name"] = name
                write_json_atomic(mp, meta, backup=True)
        except Exception:
            pass

    def _is_managed_path(self, path: Path) -> bool:
        try:
            resolved = path.expanduser().resolve()
            resolved.relative_to(self.home)
            return resolved != self.home
        except Exception:
            return False

    # ------------------------------------------------------------------ public
    def list(self) -> list[dict]:
        out = []
        for it in self.items:
            p = Path(it["path"])
            out.append({
                "id": it["id"], "name": self._name_for(it), "path": str(p),
                "current": it["id"] == self.current, "exists": (p / "workspace.json").exists(),
                "createdAt": it.get("createdAt", ""),
            })
        return out

    def current_item(self) -> dict | None:
        self._ensure_current()
        if not self.items or self.current is None:
            return None
        try:
            return self._item(self.current)
        except KeyError:
            return None

    def create(self, name: str) -> dict:
        name = (name or "").strip() or "新工作区"
        # Creating from zero workspaces should also be unique; if duplicates are not allowed, fall back with suffix check
        try:
            clean = self._check_name(name)
        except ValueError:
            clean = name[:60]
        ws_id = new_id("ws-", 4)
        path = self.home / ws_id
        path.mkdir(parents=True, exist_ok=False)
        ws = Workspace(path)
        ws.meta["name"] = clean
        ws.save_meta()
        item = {"id": ws_id, "name": clean, "path": str(path), "createdAt": now_iso()}
        self.items.append(item)
        if self.current is None:
            self.current = ws_id
        self.save()
        return item

    def switch(self, ws_id: str) -> dict:
        item = self._item(ws_id)
        if not (Path(item["path"]) / "workspace.json").exists():
            raise KeyError("这个工作区文件夹已不存在。")
        self.current = ws_id
        self.save()
        return item

    def register_path(self, path: str, name: str | None = None) -> dict:
        p = Path(path).expanduser().resolve()
        p.mkdir(parents=True, exist_ok=True)
        for it in self.items:
            try:
                if Path(it["path"]).resolve() == p:
                    self.current = it["id"]
                    self.save()
                    return it
            except OSError:
                continue
        ws = Workspace(p)
        if name:
            ws.meta["name"] = name[:60]
            ws.save_meta()
        ws_id = "default" if p == (self.home / "default").resolve() else new_id("ws-", 4)
        item = {"id": ws_id, "name": ws.meta.get("name") or p.name, "path": str(p), "createdAt": ws.meta.get("createdAt") or now_iso()}
        self.items.append(item)
        self.current = ws_id
        self.save()
        return item

    def rename_current(self, name: str):
        name = (name or "").strip()
        if not name or not self.current:
            return
        it = self._item(self.current)
        it["name"] = name[:60]
        self._write_ws_name(Path(it["path"]), it["name"])
        self.save()

    def rename(self, ws_id: str, name: str) -> dict:
        it = self._item(ws_id)
        clean = self._check_name(name, exclude_id=ws_id)
        it["name"] = clean
        self._write_ws_name(Path(it["path"]), clean)
        self.save()
        return it

    def delete(self, ws_id: str) -> dict:
        it = self._item(ws_id)
        path = Path(it["path"])
        self.items = [x for x in self.items if x["id"] != ws_id]
        if self.current == ws_id:
            self.current = self.items[0]["id"] if self.items else None
        moved_to = None
        if self._is_managed_path(path) and path.exists():
            try:
                trash_dir = self.home / ".deleted_workspaces"
                trash_dir.mkdir(parents=True, exist_ok=True)
                target = trash_dir / f"{ws_id}-{int(time.time())}"
                shutil.move(str(path), str(target))
                moved_to = str(target)
            except Exception:
                moved_to = None
        self.save()
        return {"id": ws_id, "current": self.current, "movedTo": moved_to}

# -*- coding: utf-8 -*-
"""Workspace storage: tabs, entries, assets, trash, history, backups, extension state."""
from __future__ import annotations

import copy
import mimetypes
import queue
import re
import shutil
import threading
import time
import zipfile
from datetime import datetime
from io import BytesIO
from pathlib import Path

from . import schema
from .docx_export import novel_to_docx
from .util import clean_filename, new_id, now_iso, read_json, stamp_ms, write_bytes_atomic, write_json_atomic

ID_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$")
EXT_SCAFFOLD_FILES = ("panel.html", "style.css", "app.js", "main.py")
DEFAULT_META = {
    "schemaVersion": 1,
    "name": "我的工作区",
    "theme": "light",
    "tabOrder": [],
    "sidebarTree": [],
    "hiddenTabs": [],
    "extensions": {},
    "uiPrefs": {},
    "lastTabId": None,
    "hiddenTemplates": [],
    "createdAt": "",
}


class Workspace:
    def __init__(self, root: Path):
        self.root = Path(root).expanduser().resolve()
        self.tabs_dir = self.root / "tabs"
        self.data_dir = self.root / "data"
        self.assets_dir = self.root / "assets"
        self.ext_dir = self.root / "extensions"
        self.novels_dir = self.root / "novels"
        self.field_types_dir = self.root / "field_types"
        self.user_templates_dir = self.root / "user_templates"
        self.backups_dir = self.root / "backups"
        self.trash_dir = self.root / "trash"
        self.trash_entries_dir = self.trash_dir / "entries"
        self.trash_tabs_dir = self.trash_dir / "tabs"
        self.history_dir = self.root / ".history"
        self.meta_path = self.root / "workspace.json"
        self.secrets_path = self.root / "secrets.json"
        self.lock = threading.RLock()
        self.subscribers: set[queue.Queue] = set()
        self.index = None
        self._ensure_dirs()
        self.meta = self._load_meta()

    # ------------------------------------------------------------------ setup
    def _ensure_dirs(self):
        for d in (self.tabs_dir, self.data_dir, self.assets_dir, self.ext_dir, self.novels_dir,
                  self.field_types_dir, self.user_templates_dir,
                  self.backups_dir, self.trash_entries_dir, self.trash_tabs_dir, self.history_dir):
            d.mkdir(parents=True, exist_ok=True)

    def _load_meta(self) -> dict:
        if not self.meta_path.exists():
            meta = copy.deepcopy(DEFAULT_META)
            meta["createdAt"] = now_iso()
            write_json_atomic(self.meta_path, meta, backup=False)
            return meta
        meta = read_json(self.meta_path, {}) or {}
        for k, v in DEFAULT_META.items():
            meta.setdefault(k, copy.deepcopy(v))
        if not meta.get("createdAt"):
            meta["createdAt"] = now_iso()
        if not isinstance(meta.get("extensions"), dict):
            meta["extensions"] = {}
        if not isinstance(meta.get("uiPrefs"), dict):
            meta["uiPrefs"] = {}
        if not isinstance(meta.get("hiddenTemplates"), list):
            meta["hiddenTemplates"] = []
        if not isinstance(meta.get("sidebarTree"), list):
            meta["sidebarTree"] = []
        return meta

    def save_meta(self):
        write_json_atomic(self.meta_path, self.meta, backup=True)

    def clear_workspace(self) -> dict:
        """Remove all tabs/data/assets/novels/extensions/field types/user templates, keeping workspace name/theme/backups."""
        with self.lock:
            counts = {}
            for name, base in (
                ("tabs", self.tabs_dir), ("data", self.data_dir), ("assets", self.assets_dir),
                ("novels", self.novels_dir), ("extensions", self.ext_dir),
                ("field_types", self.field_types_dir), ("user_templates", self.user_templates_dir),
                ("trash_entries", self.trash_entries_dir), ("trash_tabs", self.trash_tabs_dir),
                ("history", self.history_dir),
            ):
                if base.exists():
                    n = 0
                    for child in list(base.iterdir()):
                        n += 1
                        try:
                            if child.is_dir():
                                shutil.rmtree(child, ignore_errors=True)
                            else:
                                child.unlink()
                        except OSError:
                            pass
                    counts[name] = n
            try:
                if self.secrets_path.exists():
                    self.secrets_path.unlink()
            except OSError:
                pass
            for key, default in (("tabOrder", []), ("sidebarTree", []), ("hiddenTabs", []), ("extensions", {}),
                                 ("uiPrefs", {}), ("hiddenTemplates", [])):
                self.meta[key] = copy.deepcopy(default)
            self.meta["lastTabId"] = None
            self._ensure_dirs()
            self.save_meta()
        self.broadcast("workspace.cleared", {})
        return counts

    # ------------------------------------------------------------------ events
    def subscribe(self) -> queue.Queue:
        q: queue.Queue = queue.Queue(maxsize=300)
        with self.lock:
            self.subscribers.add(q)
        return q

    def unsubscribe(self, q: queue.Queue):
        with self.lock:
            self.subscribers.discard(q)

    def broadcast(self, kind: str, data: dict | None = None):
        ev = {"type": kind, "data": data or {}, "ts": now_iso()}
        with self.lock:
            subs = list(self.subscribers)
        for q in subs:
            try:
                q.put_nowait(ev)
            except queue.Full:
                pass

    # ------------------------------------------------------------------ tabs
    def tab_path(self, tab_id: str) -> Path:
        return self.tabs_dir / f"{tab_id}.json"

    def list_tabs(self) -> list[dict]:
        tabs = []
        for p in sorted(self.tabs_dir.glob("*.json")):
            try:
                d = read_json(p)
            except Exception:
                continue
            if isinstance(d, dict) and d.get("id"):
                tabs.append(schema.migrate_tab(d))
        order = {tid: i for i, tid in enumerate(self.meta.get("tabOrder", []))}
        tabs.sort(key=lambda t: (order.get(t["id"], 10_000), t.get("name", "")))
        return tabs

    def get_tab(self, tab_id: str) -> dict:
        p = self.tab_path(tab_id)
        if not p.exists():
            raise KeyError(f"找不到选项卡「{tab_id}」")
        d = read_json(p)
        if not isinstance(d, dict):
            raise KeyError(f"选项卡「{tab_id}」已损坏")
        return schema.migrate_tab(d)

    def tab_exists(self, tab_id: str) -> bool:
        return self.tab_path(tab_id).is_file()

    def create_tab(self, defn: dict) -> dict:
        with self.lock:
            tab = schema.validate_tab(defn)
            tid = tab["id"]
            if self.tab_exists(tid):
                raise schema.SchemaError(f"选项卡 ID「{tid}」已存在。", "duplicate_tab_id")
            write_json_atomic(self.tab_path(tid), tab, backup=False)
            if tab.get("kind") == "extension":
                edir = self.ext_dir / tid
                if not edir.exists():
                    edir.mkdir(parents=True, exist_ok=True)
                    for fname in EXT_SCAFFOLD_FILES:
                        (edir / fname).write_bytes(b"")
            order = self.meta.setdefault("tabOrder", [])
            if tid not in order:
                order.append(tid)
            tree = self.meta.get("sidebarTree")
            if isinstance(tree, list) and tree:
                tree.append({"type": "tab", "tabId": tid})
            self.save_meta()
        self.broadcast("tab.created", {"tabId": tid})
        return tab

    def update_tab(self, tab_id: str, new_def: dict) -> dict:
        with self.lock:
            old = self.get_tab(tab_id)
            new_def = dict(new_def)
            new_def["id"] = tab_id
            new = schema.validate_tab(new_def)
            if new["kind"] != old.get("kind"):
                raise schema.SchemaError("不能修改选项卡形态。", "invalid_kind")
            # snapshot old tab definition
            hdir = self.history_dir / "tabs" / tab_id
            hdir.mkdir(parents=True, exist_ok=True)
            write_json_atomic(hdir / f"{stamp_ms()}.json", old, backup=False)
            for p in sorted(hdir.glob("*.json"))[:-20]:
                try:
                    p.unlink()
                except OSError:
                    pass
            if new["kind"] == "free":
                # A free tab's default form is only the base for newly created forms. Editing it
                # must never rewrite existing entries (or migrate their values). Legacy free entries
                # without an explicit form snapshot are frozen to the old default first.
                changed = []
                old_form = schema.form_from_tab(old)
                for entry in self.list_entries(tab_id, use_index=False):
                    if not isinstance(entry.get("form"), dict):
                        entry["form"] = copy.deepcopy(old_form)
                        write_json_atomic(self.entry_path(tab_id, entry["id"]), entry, backup=True)
                        changed.append(entry)
            elif new["kind"] != "extension":
                old_ids = schema.data_ids_of(old.get("fields", []))
                new_ids = schema.data_ids_of(new.get("fields", []))
                removed = [fid for fid in old_ids if fid not in set(new_ids)]
                added = [fid for fid in new_ids if fid not in set(old_ids)]
                changed = []
                for entry in self.list_entries(tab_id, use_index=False):
                    vals = entry.setdefault("values", {})
                    orphans = entry.get("_orphans") if isinstance(entry.get("_orphans"), dict) else {}
                    dirty = False
                    for fid in removed:
                        if fid in vals:
                            orphans[fid] = vals.pop(fid)
                            dirty = True
                    for fid in added:
                        if fid in orphans:
                            vals[fid] = orphans.pop(fid)
                            dirty = True
                    if orphans:
                        entry["_orphans"] = orphans
                    else:
                        entry.pop("_orphans", None)
                    if dirty:
                        self.snapshot_entry(tab_id, entry, force=True)
                        write_json_atomic(self.entry_path(tab_id, entry["id"]), entry, backup=True)
                        changed.append(entry)
            else:
                changed = []
            write_json_atomic(self.tab_path(tab_id), new, backup=True)
            if self.index is not None and new["kind"] != "extension":
                for entry in changed:
                    self.index.index_entry(new, entry)
        self.broadcast("tab.updated", {"tabId": tab_id})
        return new

    def delete_tab(self, tab_id: str):
        with self.lock:
            tab = self.get_tab(tab_id)
            deleted_at = now_iso()
            write_json_atomic(self.trash_tabs_dir / f"{tab_id}.json",
                              {"tab": tab, "deletedAt": deleted_at}, backup=False)
            for entry in self.list_entries(tab_id, use_index=False):
                self._move_entry_to_trash(tab, entry, deleted_at)
            try:
                self.tab_path(tab_id).unlink()
                bak = self.tab_path(tab_id).with_name(tab_id + ".json.bak")
                if bak.exists():
                    bak.unlink()
            except OSError:
                pass
            for key in ("tabOrder", "hiddenTabs"):
                arr = self.meta.get(key, [])
                if tab_id in arr:
                    self.meta[key] = [x for x in arr if x != tab_id]
            if isinstance(self.meta.get("sidebarTree"), list) and self.meta["sidebarTree"]:
                self.meta["sidebarTree"] = self._tree_remove_tab(self.meta["sidebarTree"], tab_id)
            self.meta.get("extensions", {}).pop(tab_id, None)
            self.meta.get("uiPrefs", {}).pop(tab_id, None)
            if self.meta.get("lastTabId") == tab_id:
                self.meta["lastTabId"] = None
            self.save_meta()
            if self.index is not None:
                self.index.remove_tab(tab_id)
        self.broadcast("tab.deleted", {"tabId": tab_id})
        self.broadcast("trash.changed", {})

    # ------------------------------------------------------------------ entries
    def entries_dir(self, tab_id: str) -> Path:
        return self.data_dir / tab_id

    def entry_path(self, tab_id: str, entry_id: str) -> Path:
        return self.entries_dir(tab_id) / f"{entry_id}.json"

    def list_entries(self, tab_id: str, use_index: bool = True) -> list[dict]:
        if not self.tab_exists(tab_id):
            raise KeyError(f"找不到选项卡「{tab_id}」")
        d = self.entries_dir(tab_id)
        if not d.exists():
            return []
        out = []
        for p in sorted(d.glob("*.json")):
            try:
                e = read_json(p)
            except Exception:
                continue
            if isinstance(e, dict) and e.get("id"):
                out.append(e)
        return out

    def get_entry(self, tab_id: str, entry_id: str) -> dict:
        p = self.entry_path(tab_id, entry_id)
        if not p.exists():
            raise KeyError(f"找不到条目「{entry_id}」")
        e = read_json(p)
        if not isinstance(e, dict):
            raise KeyError(f"条目「{entry_id}」已损坏")
        return e

    def create_entry(self, tab_id: str, values: dict | None = None, entry_id: str | None = None,
                     favorite: bool = False, form: dict | None = None) -> dict:
        with self.lock:
            tab = self.get_tab(tab_id)
            if tab.get("kind") == "extension":
                raise schema.SchemaError("扩展型选项卡不能新建条目。", "invalid_kind")
            eid = entry_id if isinstance(entry_id, str) and ID_RE.match(entry_id) else new_id("e-", 8)
            if self.entry_path(tab_id, eid).exists():
                if entry_id:
                    eid = new_id("e-", 8)
                else:
                    raise schema.SchemaError("条目 ID 冲突。", "duplicate")
            now = now_iso()
            entry = {
                "id": eid,
                "createdAt": now,
                "updatedAt": now,
                "favorite": bool(favorite),
            }
            if form is not None:
                form = schema.validate_entry_form(tab, form)
            elif tab.get("kind") == "free":
                # Free entries always keep their own form snapshot; the tab default is only a base.
                form = schema.form_from_tab(tab)
            if form is not None:
                entry["form"] = form
                entry["values"] = schema.apply_defaults({**tab, "fields": form.get("fields", [])}, values)
            else:
                entry["values"] = schema.apply_defaults(tab, values)
            write_json_atomic(self.entry_path(tab_id, eid), entry, backup=False)
            if self.index is not None:
                self.index.index_entry(tab, entry)
        self.broadcast("entry.created", {"tabId": tab_id, "entryId": eid})
        return entry

    def update_entry(self, tab_id: str, entry_id: str, patch: dict) -> dict:
        with self.lock:
            tab = self.get_tab(tab_id)
            entry = self.get_entry(tab_id, entry_id)
            is_free = tab.get("kind") == "free"
            has_form_patch = "form" in patch
            new_form = None
            if has_form_patch:
                raw_form = patch.get("form")
                if raw_form is None:
                    # For free entries, "reset" copies the current tab default into the entry
                    # instead of re-enabling live inheritance from the tab.
                    new_form = schema.form_from_tab(tab) if is_free else None
                else:
                    new_form = schema.validate_entry_form(tab, raw_form)
            self.snapshot_entry(tab_id, entry, force=False)
            if is_free and not has_form_patch and not isinstance(entry.get("form"), dict):
                # Legacy free entry: freeze it to the current default before any change.
                new_form = schema.form_from_tab(tab)
                has_form_patch = True
            if has_form_patch:
                if new_form is None:
                    entry.pop("form", None)
                else:
                    entry["form"] = new_form
            fields = tab.get("fields", [])
            if is_free and isinstance(entry.get("form"), dict) and isinstance(entry["form"].get("fields"), list):
                fields = entry["form"]["fields"]
            field_map = {f["id"]: f for f in schema.iter_value_fields(fields)}
            values_patch = patch.get("values")
            if isinstance(values_patch, dict):
                vals = entry.setdefault("values", {})
                orphans = entry.get("_orphans") if isinstance(entry.get("_orphans"), dict) else {}
                for fid, v in values_patch.items():
                    f = field_map.get(fid)
                    if not f or f["type"] in schema.LAYOUT_TYPES or f["type"] == "formula":
                        continue
                    if v is None:
                        vals.pop(fid, None)
                    else:
                        vals[fid] = copy.deepcopy(v)
                        if fid in orphans:
                            orphans.pop(fid, None)
                if orphans:
                    entry["_orphans"] = orphans
                else:
                    entry.pop("_orphans", None)
            if "favorite" in patch:
                entry["favorite"] = bool(patch["favorite"])
            if "hideTitle" in patch:
                if patch["hideTitle"]:
                    entry["hideTitle"] = True
                else:
                    entry.pop("hideTitle", None)
            entry["updatedAt"] = now_iso()
            write_json_atomic(self.entry_path(tab_id, entry_id), entry, backup=True)
            if self.index is not None:
                self.index.index_entry(tab, entry)
        self.broadcast("entry.updated", {"tabId": tab_id, "entryId": entry_id})
        return entry

    def delete_entry(self, tab_id: str, entry_id: str) -> dict:
        with self.lock:
            tab = self.get_tab(tab_id)
            entry = self.get_entry(tab_id, entry_id)
            item = self._move_entry_to_trash(tab, entry, now_iso())
            if self.index is not None:
                self.index.remove_entry(tab_id, entry_id)
        self.broadcast("entry.deleted", {"tabId": tab_id, "entryId": entry_id})
        self.broadcast("trash.changed", {})
        return item

    def clear_entries(self, tab_id: str) -> int:
        """Move every entry of a tab into the trash. Returns the count."""
        with self.lock:
            tab = self.get_tab(tab_id)
            if tab.get("kind") == "extension":
                raise schema.SchemaError("扩展型选项卡没有条目。", "invalid_kind")
            deleted_at = now_iso()
            count = 0
            for entry in self.list_entries(tab_id, use_index=False):
                self._move_entry_to_trash(tab, entry, deleted_at)
                if self.index is not None:
                    self.index.remove_entry(tab_id, entry["id"])
                count += 1
        self.broadcast("entries.changed", {"tabId": tab_id})
        self.broadcast("trash.changed", {})
        return count

    def _move_entry_to_trash(self, tab: dict, entry: dict, deleted_at: str) -> dict:
        trash_id = new_id("tr_", 8)
        item = {
            "type": "entry", "trashId": trash_id, "tabId": tab["id"], "tabName": tab.get("name", ""),
            "entryId": entry.get("id"), "entry": entry, "deletedAt": deleted_at,
        }
        write_json_atomic(self.trash_entries_dir / f"{trash_id}.json", item, backup=False)
        p = self.entry_path(tab["id"], entry["id"])
        try:
            if p.exists():
                p.unlink()
            bak = p.with_name(p.name + ".bak")
            if bak.exists():
                bak.unlink()
        except OSError:
            pass
        return item

    # ------------------------------------------------------------------ trash
    def list_trash(self) -> list[dict]:
        items = []
        for p in self.trash_entries_dir.glob("*.json"):
            try:
                it = read_json(p)
            except Exception:
                continue
            if isinstance(it, dict):
                entry = it.get("entry") or {}
                items.append({
                    "trashId": it.get("trashId"), "tabId": it.get("tabId"),
                    "tabName": it.get("tabName") or it.get("tabId"),
                    "entryId": entry.get("id"), "title": self._trash_title(it),
                    "deletedAt": it.get("deletedAt", ""),
                })
        items.sort(key=lambda x: x.get("deletedAt", ""), reverse=True)
        return items

    def _trash_title(self, item: dict) -> str:
        entry = item.get("entry") or {}
        tab_id = item.get("tabId")
        try:
            return schema.entity_title(self.get_tab(tab_id), entry)
        except Exception:
            pass
        vals = entry.get("values") or {}
        for k in ("name", "title", "summary"):
            v = vals.get(k)
            if isinstance(v, str) and v.strip():
                return v.strip()[:40]
        for k, v in vals.items():
            if isinstance(v, str) and v.strip() and not k.startswith("_"):
                return v.strip()[:40]
        return "未命名条目"

    def restore_trash(self, trash_id: str) -> dict:
        with self.lock:
            tp = self.trash_entries_dir / f"{trash_id}.json"
            if not tp.exists():
                raise KeyError("回收站条目不存在。")
            it = read_json(tp)
            tab_id = it.get("tabId")
            if not self.tab_exists(tab_id):
                ttp = self.trash_tabs_dir / f"{tab_id}.json"
                if ttp.exists():
                    wrapper = read_json(ttp)
                    tab = wrapper.get("tab")
                    if isinstance(tab, dict):
                        write_json_atomic(self.tab_path(tab_id), tab, backup=False)
                        if tab_id not in self.meta.get("tabOrder", []):
                            self.meta.setdefault("tabOrder", []).append(tab_id)
                        self.save_meta()
                        ttp.unlink()
                else:
                    raise ValueError("原选项卡已不存在，无法恢复条目。")
            entry = it["entry"]
            eid = entry.get("id") or new_id("e-", 8)
            if self.entry_path(tab_id, eid).exists():
                eid = new_id("e-", 8)
                entry["id"] = eid
            entry["updatedAt"] = now_iso()
            write_json_atomic(self.entry_path(tab_id, eid), entry, backup=False)
            tp.unlink()
            if self.index is not None:
                self.index.index_entry(self.get_tab(tab_id), entry)
                for e in self.list_entries(tab_id, use_index=False):
                    self.index.index_entry(self.get_tab(tab_id), e)
        self.broadcast("trash.changed", {})
        self.broadcast("entry.created", {"tabId": tab_id, "entryId": eid})
        return entry

    def purge_trash(self, trash_id: str):
        with self.lock:
            tp = self.trash_entries_dir / f"{trash_id}.json"
            if not tp.exists():
                raise KeyError("回收站条目不存在。")
            it = read_json(tp)
            tp.unlink()
            self._maybe_drop_trashed_tab(it.get("tabId"))
        self.broadcast("trash.changed", {})

    def _maybe_drop_trashed_tab(self, tab_id: str | None):
        if not tab_id:
            return
        for p in self.trash_entries_dir.glob("*.json"):
            try:
                if read_json(p).get("tabId") == tab_id:
                    return
            except Exception:
                continue
        ttp = self.trash_tabs_dir / f"{tab_id}.json"
        if ttp.exists():
            try:
                ttp.unlink()
            except OSError:
                pass

    def empty_trash(self):
        with self.lock:
            for d in (self.trash_entries_dir, self.trash_tabs_dir):
                for p in d.glob("*.json"):
                    try:
                        p.unlink()
                    except OSError:
                        pass
        self.broadcast("trash.changed", {})

    # ------------------------------------------------------------------ history
    def _entry_history_dir(self, tab_id: str, entry_id: str) -> Path:
        return self.history_dir / "entries" / tab_id / entry_id

    def snapshot_entry(self, tab_id: str, entry: dict, force: bool = False) -> Path | None:
        hdir = self._entry_history_dir(tab_id, entry["id"])
        hdir.mkdir(parents=True, exist_ok=True)
        existing = sorted(hdir.glob("*.json"))
        if not force and existing:
            try:
                age = time.time() - existing[-1].stat().st_mtime
                if age < 300:
                    return None
            except OSError:
                pass
        path = hdir / f"{stamp_ms()}.json"
        write_json_atomic(path, entry, backup=False)
        for p in sorted(hdir.glob("*.json"))[:-20]:
            try:
                p.unlink()
            except OSError:
                pass
        return path

    def list_history(self, tab_id: str, entry_id: str) -> list[dict]:
        hdir = self._entry_history_dir(tab_id, entry_id)
        if not hdir.exists():
            return []
        out = []
        for p in sorted(hdir.glob("*.json"), reverse=True):
            try:
                snap = read_json(p)
            except Exception:
                continue
            out.append({"snapshot": p.stem, "updatedAt": snap.get("updatedAt", ""), "createdAt": snap.get("createdAt", "")})
        return out

    def get_history_snapshot(self, tab_id: str, entry_id: str, snapshot: str) -> dict:
        if "/" in snapshot or "\\" in snapshot or ".." in snapshot:
            raise ValueError("invalid snapshot")
        p = self._entry_history_dir(tab_id, entry_id) / f"{snapshot}.json"
        if not p.exists():
            raise KeyError("历史版本不存在。")
        return read_json(p)

    def restore_history(self, tab_id: str, entry_id: str, snapshot: str) -> dict:
        with self.lock:
            snap = self.get_history_snapshot(tab_id, entry_id, snapshot)
            current = self.get_entry(tab_id, entry_id)
            self.snapshot_entry(tab_id, current, force=True)
            restored = copy.deepcopy(current)
            restored["values"] = copy.deepcopy(snap.get("values") or {})
            if snap.get("form") is not None:
                restored["form"] = copy.deepcopy(snap["form"])
            elif self.get_tab(tab_id).get("kind") == "free":
                restored["form"] = schema.form_from_tab(self.get_tab(tab_id))
            else:
                restored.pop("form", None)
            if snap.get("_orphans"):
                restored["_orphans"] = copy.deepcopy(snap["_orphans"])
            else:
                restored.pop("_orphans", None)
            restored["updatedAt"] = now_iso()
            write_json_atomic(self.entry_path(tab_id, entry_id), restored, backup=True)
            if self.index is not None:
                self.index.index_entry(self.get_tab(tab_id), restored)
        self.broadcast("entry.updated", {"tabId": tab_id, "entryId": entry_id})
        return restored

    # ------------------------------------------------------------------ novels
    NOVEL_FORMAT = "towrite.novel/v1"

    def _novel_path(self, novel_id: str) -> Path:
        if not re.match(r"^nov_[a-zA-Z0-9]+$", novel_id or ""):
            raise KeyError("小说文档不存在。")
        return self.novels_dir / f"{novel_id}.json"

    def _check_novel_id(self, novel_id: str) -> str:
        if not re.match(r"^nov_[a-zA-Z0-9]+$", novel_id or ""):
            raise KeyError("小说文档不存在。")
        return novel_id

    def create_novel(self, title: str = "", doc: dict | None = None) -> dict:
        with self.lock:
            nid = new_id("nov_", 8)
            now = now_iso()
            base = copy.deepcopy(doc) if isinstance(doc, dict) else {}
            novel = {
                "format": self.NOVEL_FORMAT,
                "id": nid,
                "title": str((base.get("title") if base.get("title") is not None else title) or "未命名小说").strip() or "未命名小说",
                "settings": self._norm_novel_settings(base.get("settings")),
                "blocks": self._norm_novel_blocks(base.get("blocks")),
                "createdAt": now,
                "updatedAt": now,
            }
            write_json_atomic(self._novel_path(nid), novel, backup=False)
            return novel

    def get_novel(self, novel_id: str) -> dict:
        self._check_novel_id(novel_id)
        p = self._novel_path(novel_id)
        if not p.exists():
            raise KeyError("小说文档不存在。")
        doc = read_json(p)
        if not isinstance(doc, dict):
            raise KeyError("小说文档已损坏。")
        doc.setdefault("format", self.NOVEL_FORMAT)
        doc.setdefault("id", novel_id)
        doc.setdefault("title", "未命名小说")
        doc["settings"] = self._norm_novel_settings(doc.get("settings"))
        doc["blocks"] = self._norm_novel_blocks(doc.get("blocks"))
        return doc

    def save_novel(self, novel_id: str, doc: dict) -> dict:
        with self.lock:
            self._check_novel_id(novel_id)
            if not isinstance(doc, dict):
                raise schema.SchemaError("小说文档格式不正确。", "invalid_novel")
            p = self._novel_path(novel_id)
            old = self.get_novel(novel_id) if p.exists() else {}
            title = str(doc.get("title") if doc.get("title") is not None else old.get("title") or "未命名小说").strip() or "未命名小说"
            now = now_iso()
            saved = {
                "format": self.NOVEL_FORMAT,
                "id": novel_id,
                "title": title,
                "settings": self._norm_novel_settings(doc.get("settings", old.get("settings"))),
                "blocks": self._norm_novel_blocks(doc.get("blocks", old.get("blocks"))),
                "createdAt": old.get("createdAt") or now,
                "updatedAt": now,
            }
            write_json_atomic(p, saved, backup=True)
        return saved

    def delete_novel(self, novel_id: str) -> None:
        with self.lock:
            self._check_novel_id(novel_id)
            p = self._novel_path(novel_id)
            if p.exists():
                p.unlink()

    @staticmethod
    def _norm_novel_settings(raw) -> dict:
        src = raw if isinstance(raw, dict) else {}
        out = {"fontSize": 17, "lineHeight": 1.9, "fontFamily": "serif",
               "autoIndent": False, "indentAll": False, "paragraphGap": 0.8, "pageWidth": 820}
        try:
            out["fontSize"] = min(96, max(8, int(round(float(src.get("fontSize", 17))))))
        except (TypeError, ValueError):
            pass
        try:
            out["lineHeight"] = round(min(4.0, max(1.0, float(src.get("lineHeight", 1.9)))), 2)
        except (TypeError, ValueError):
            pass
        ff = src.get("fontFamily")
        if ff in ("serif", "sans", "mono"):
            out["fontFamily"] = ff
        out["autoIndent"] = bool(src.get("autoIndent", False))
        out["indentAll"] = bool(src.get("indentAll", False))
        try:
            out["paragraphGap"] = round(min(3.0, max(0.0, float(src.get("paragraphGap", 0.8)))), 2)
        except (TypeError, ValueError):
            pass
        try:
            out["pageWidth"] = min(1600, max(420, int(round(float(src.get("pageWidth", 820))))))
        except (TypeError, ValueError):
            pass
        return out

    @staticmethod
    def _norm_novel_blocks(raw) -> list[dict]:
        if not isinstance(raw, list):
            return []
        out = []
        allowed_types = {"p", "h1", "h2", "h3", "quote"}
        allowed_align = {"left", "center", "right", "justify"}
        for i, b in enumerate(raw):
            if not isinstance(b, dict):
                continue
            btype = b.get("type") if b.get("type") in allowed_types else "p"
            align = b.get("align") if b.get("align") in allowed_align else "left"
            html = b.get("html")
            if not isinstance(html, str):
                html = ""
            html = html[:200000]
            bid = b.get("id") if isinstance(b.get("id"), str) and re.match(r"^[a-zA-Z0-9_-]{1,64}$", b.get("id")) else f"b{i + 1}"
            out.append({"id": bid, "type": btype, "align": align, "html": html})
        return out[:5000]

    @staticmethod
    def novel_plain_text(doc: dict) -> str:
        import html as _html
        blocks = doc.get("blocks") if isinstance(doc, dict) else []
        lines = []
        for b in blocks or []:
            if not isinstance(b, dict):
                continue
            raw = str(b.get("html") or "")
            raw = re.sub(r"(?i)<br\s*/?>", "\n", raw)
            raw = re.sub(r"(?i)</(p|div|h[1-6]|blockquote|li)>", "\n", raw)
            raw = re.sub(r"<[^>]+>", "", raw)
            text = _html.unescape(raw).strip("\n")
            if b.get("type") in ("h1", "h2", "h3"):
                text = "\n" + text + "\n"
            lines.append(text)
        body = "\n\n".join(x for x in lines if x.strip())
        title = str((doc or {}).get("title") or "").strip()
        return (title + "\n\n" + body).strip() + "\n"

    def export_novel_txt(self, novel_id: str) -> tuple[bytes, str]:
        doc = self.get_novel(novel_id)
        text = self.novel_plain_text(doc)
        return text.encode("utf-8"), doc.get("title") or "未命名小说"

    def export_novel_docx(self, novel_id: str) -> tuple[bytes, str]:
        doc = self.get_novel(novel_id)
        return novel_to_docx(doc), doc.get("title") or "未命名小说"

    # ------------------------------------------------------------------ links
    def backlinks(self, tab_id: str, entry_id: str) -> list[dict]:
        out = []
        tabs = {t["id"]: t for t in self.list_tabs()}
        for tid, tab in tabs.items():
            if tab.get("kind") == "extension":
                continue
            tab_rel_fields = [f for f in schema.iter_leaf_fields(tab.get("fields", [])) if f["type"] == "relation" and f.get("target") == tab_id]
            if not tab_rel_fields and tab.get("kind") != "free":
                continue
            for entry in self.list_entries(tid):
                fields = tab.get("fields", [])
                if tab.get("kind") == "free" and isinstance(entry.get("form"), dict) and isinstance(entry["form"].get("fields"), list):
                    fields = entry["form"]["fields"]
                rel_fields = [f for f in schema.iter_leaf_fields(fields) if f["type"] == "relation" and f.get("target") == tab_id]
                if not rel_fields:
                    continue
                vals = entry.get("values") or {}
                for f in rel_fields:
                    v = vals.get(f["id"])
                    items = v if isinstance(v, list) else ([v] if isinstance(v, dict) else [])
                    for it in items:
                        if isinstance(it, dict) and it.get("entryId") == entry_id:
                            out.append({
                                "tabId": tid, "tabName": tab.get("name", ""), "entryId": entry.get("id"),
                                "title": schema.entity_title(tab, entry), "fieldId": f["id"],
                                "fieldLabel": f.get("label", f["id"]), "label": it.get("label", ""),
                            })
        return out

    # ------------------------------------------------------------------ assets
    def save_asset(self, data: bytes, filename: str, mime: str | None = None) -> dict:
        with self.lock:
            aid = new_id("ast_", 5)
            d = self.assets_dir / aid
            d.mkdir(parents=True, exist_ok=False)
            fname = clean_filename(filename, "file.bin")
            if mime is None:
                mime = mimetypes.guess_type(fname)[0] or "application/octet-stream"
            target = d / fname
            if target.exists():
                target = d / f"file-{aid}{Path(fname).suffix}"
            write_bytes_atomic(target, data, backup=False)
            meta = {
                "assetId": aid, "name": fname, "storedName": target.name, "mime": mime,
                "size": len(data), "createdAt": now_iso(),
            }
            write_json_atomic(d / "meta.json", meta, backup=False)
            return meta

    def get_asset_meta(self, asset_id: str) -> dict:
        if not re.match(r"^ast_[a-zA-Z0-9]+$", asset_id or ""):
            raise KeyError("资源不存在。")
        p = self.assets_dir / asset_id / "meta.json"
        if not p.exists():
            raise KeyError("资源不存在。")
        return read_json(p)

    def get_asset_bytes(self, asset_id: str) -> tuple[bytes, dict]:
        meta = self.get_asset_meta(asset_id)
        p = self.assets_dir / asset_id / meta.get("storedName", meta.get("name", "file"))
        if not p.exists():
            raise KeyError("资源文件不存在。")
        return p.read_bytes(), meta

    # ------------------------------------------------------------------ trash title / backup
    def _zip_workspace_bytes(self) -> bytes:
        buf = BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
            for p in [self.meta_path]:
                if p.exists():
                    zf.write(p, "workspace.json")
            for base, arc_prefix in ((self.tabs_dir, "tabs"), (self.data_dir, "data"),
                                     (self.assets_dir, "assets"), (self.ext_dir, "extensions"),
                                     (self.novels_dir, "novels"), (self.field_types_dir, "field_types"),
                                     (self.user_templates_dir, "user_templates")):
                if not base.exists():
                    continue
                for p in base.rglob("*"):
                    if p.is_file() and not p.name.endswith(".bak") and not p.name.startswith(".tmp-"):
                        zf.write(p, f"{arc_prefix}/{p.relative_to(base).as_posix()}")
        return buf.getvalue()

    def export_workspace_zip(self) -> bytes:
        with self.lock:
            return self._zip_workspace_bytes()

    def create_backup(self, daily: bool = False) -> dict:
        with self.lock:
            today = datetime.now().strftime("%Y-%m-%d")
            if daily:
                name = f"daily_{today}.zip"
                path = self.backups_dir / name
                if path.exists():
                    return {"name": name, "size": path.stat().st_size}
            else:
                name = f"manual_{stamp_ms()}.zip"
                path = self.backups_dir / name
            write_bytes_atomic(path, self._zip_workspace_bytes(), backup=False)
            if daily:
                iso = datetime.now().isocalendar()
                week = self.backups_dir / f"weekly_{iso[0]}-W{iso[1]:02d}.zip"
                if not week.exists():
                    write_bytes_atomic(week, path.read_bytes(), backup=False)
            self._prune_backups()
            return {"name": name, "size": path.stat().st_size, "createdAt": now_iso()}

    def _prune_backups(self):
        def _prune(pattern, keep):
            files = sorted(self.backups_dir.glob(pattern), key=lambda p: p.name)
            for p in files[:-keep] if keep else []:
                try:
                    p.unlink()
                except OSError:
                    pass
        _prune("daily_*.zip", 7)
        _prune("weekly_*.zip", 4)
        _prune("manual_*.zip", 8)

    def maybe_daily_backup(self):
        try:
            self.create_backup(daily=True)
        except Exception:
            pass

    def list_backups(self) -> list[dict]:
        out = []
        for p in sorted(self.backups_dir.glob("*.zip"), key=lambda x: x.stat().st_mtime, reverse=True):
            out.append({"name": p.name, "size": p.stat().st_size, "modifiedAt": datetime.fromtimestamp(p.stat().st_mtime).astimezone().isoformat(timespec="seconds")})
        return out

    # ------------------------------------------------------------------ extensions state/settings
    def _ext_state_slot(self, tab_id: str) -> dict:
        exts = self.meta.setdefault("extensions", {})
        slot = exts.setdefault(tab_id, {"enabled": False, "settings": {}})
        slot.setdefault("enabled", False)
        slot.setdefault("settings", {})
        return slot

    def get_ext_state(self, tab_id: str) -> dict:
        slot = (self.meta.get("extensions") or {}).get(tab_id) or {}
        return {"enabled": bool(slot.get("enabled", False))}

    def set_ext_enabled(self, tab_id: str, enabled: bool) -> dict:
        with self.lock:
            tab = self.get_tab(tab_id)
            if tab.get("kind") != "extension":
                raise schema.SchemaError("这不是扩展型选项卡。", "invalid_kind")
            slot = self._ext_state_slot(tab_id)
            slot["enabled"] = bool(enabled)
            self.save_meta()
        self.broadcast("extension.updated", {"tabId": tab_id, "enabled": bool(enabled)})
        return {"enabled": bool(enabled)}

    def _load_secrets(self) -> dict:
        if self.secrets_path.exists():
            try:
                return read_json(self.secrets_path, {}) or {}
            except Exception:
                return {}
        return {}

    def _save_secrets(self, data: dict):
        write_json_atomic(self.secrets_path, data, backup=False)

    def get_ext_settings(self, tab: dict, include_secrets: bool = True) -> dict:
        tab_id = tab["id"]
        slot = self._ext_state_slot(tab_id)
        out = {}
        defaults = {}
        secret_keys = set()
        for s in tab.get("settings") or []:
            if not isinstance(s, dict) or not s.get("key"):
                continue
            key = s["key"]
            if "default" in s:
                defaults[key] = s["default"]
            if s.get("secret"):
                secret_keys.add(key)
        out.update(defaults)
        out.update(copy.copy(slot.get("settings") or {}))
        if include_secrets:
            out.update((self._load_secrets().get(tab_id) or {}))
        return out

    def get_public_ext_settings(self, tab: dict) -> dict:
        return self.get_ext_settings(tab, include_secrets=False)

    def set_ext_settings(self, tab: dict, values: dict) -> dict:
        if not isinstance(values, dict):
            raise schema.SchemaError("设置必须是对象。", "invalid")
        tab_id = tab["id"]
        secret_keys = {s.get("key") for s in (tab.get("settings") or []) if isinstance(s, dict) and s.get("secret")}
        with self.lock:
            slot = self._ext_state_slot(tab_id)
            plain = slot.setdefault("settings", {})
            secrets = self._load_secrets()
            sec_slot = secrets.setdefault(tab_id, {})
            for k, v in values.items():
                if k in secret_keys:
                    sec_slot[k] = v
                else:
                    plain[k] = v
            self.save_meta()
            self._save_secrets(secrets)
        return self.get_public_ext_settings(tab)

    # ------------------------------------------------------------------ workspace
    @staticmethod
    def _tree_tab_order(tree: list) -> list[str]:
        out: list[str] = []

        def walk(nodes):
            for n in nodes or []:
                if not isinstance(n, dict):
                    continue
                if n.get("type") == "tab" and isinstance(n.get("tabId"), str):
                    out.append(n["tabId"])
                elif n.get("type") == "group":
                    walk(n.get("children") or [])

        walk(tree)
        return out

    @staticmethod
    def _tree_remove_tab(nodes: list, tab_id: str) -> list:
        out = []
        for n in nodes or []:
            if not isinstance(n, dict):
                continue
            if n.get("type") == "tab":
                if n.get("tabId") != tab_id:
                    out.append(n)
            elif n.get("type") == "group":
                n = dict(n)
                n["children"] = Workspace._tree_remove_tab(n.get("children") or [], tab_id)
                out.append(n)
            else:
                out.append(n)
        return out

    @staticmethod
    def _sanitize_sidebar_tree(raw: list, tab_ids: list[str]) -> list:
        valid_tabs = set(tab_ids)
        seen_tabs: set[str] = set()
        seen_groups: set[str] = set()
        budget = [5000]

        def norm_group_id(gid) -> str:
            if isinstance(gid, str) and re.match(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$", gid) and gid not in seen_groups:
                return gid
            while True:
                cand = new_id("grp-", 4)
                if cand not in seen_groups:
                    return cand

        def walk(nodes, depth: int) -> list:
            out = []
            if not isinstance(nodes, list) or depth > 30:
                return out
            for node in nodes:
                if budget[0] <= 0:
                    break
                if not isinstance(node, dict):
                    continue
                typ = node.get("type")
                if typ == "tab":
                    tid = node.get("tabId")
                    if isinstance(tid, str) and tid in valid_tabs and tid not in seen_tabs:
                        seen_tabs.add(tid)
                        budget[0] -= 1
                        out.append({"type": "tab", "tabId": tid})
                elif typ == "group":
                    gid = norm_group_id(node.get("id"))
                    seen_groups.add(gid)
                    name = str(node.get("name") or "未命名分组").strip()[:80] or "未命名分组"
                    kids = node.get("children") if isinstance(node.get("children"), list) else []
                    children = walk(kids, depth + 1)
                    budget[0] -= 1
                    out.append({"type": "group", "id": gid, "name": name,
                                "collapsed": bool(node.get("collapsed", False)), "children": children})
            return out

        tree = walk(raw, 0)
        for tid in tab_ids:
            if tid not in seen_tabs:
                seen_tabs.add(tid)
                tree.append({"type": "tab", "tabId": tid})
        return tree

    def update_workspace(self, patch: dict) -> dict:
        if not isinstance(patch, dict):
            raise schema.SchemaError("请求格式不正确。", "invalid")
        sync_keys = {"name", "theme", "tabOrder", "sidebarTree", "hiddenTabs"}
        with self.lock:
            if "name" in patch:
                name = str(patch["name"]).strip()
                if name:
                    self.meta["name"] = name[:60]
            if "theme" in patch and patch["theme"] in ("light", "dark"):
                self.meta["theme"] = patch["theme"]
            if "tabOrder" in patch and isinstance(patch["tabOrder"], list):
                existing = {t["id"] for t in self.list_tabs()}
                order = [x for x in patch["tabOrder"] if x in existing]
                for t in self.list_tabs():
                    if t["id"] not in order:
                        order.append(t["id"])
                self.meta["tabOrder"] = order
            if "sidebarTree" in patch and isinstance(patch["sidebarTree"], list):
                tab_ids = [t["id"] for t in self.list_tabs()]
                tree = self._sanitize_sidebar_tree(patch["sidebarTree"], tab_ids)
                self.meta["sidebarTree"] = tree
                self.meta["tabOrder"] = self._tree_tab_order(tree)
            if "hiddenTabs" in patch and isinstance(patch["hiddenTabs"], list):
                self.meta["hiddenTabs"] = [str(x) for x in patch["hiddenTabs"]]
            if "uiPrefs" in patch and isinstance(patch["uiPrefs"], dict):
                prefs = self.meta.setdefault("uiPrefs", {})
                for tid, pv in patch["uiPrefs"].items():
                    if not isinstance(pv, dict):
                        continue
                    cur = prefs.setdefault(str(tid), {})
                    if isinstance(pv.get("view"), str):
                        cur["view"] = pv["view"]
                    if isinstance(pv.get("sort"), str):
                        cur["sort"] = pv["sort"]
                    if "favOnly" in pv:
                        cur["favOnly"] = bool(pv["favOnly"])
                    if "order" in pv and isinstance(pv["order"], list):
                        clean_order = []
                        seen_order = set()
                        for x in pv["order"]:
                            if isinstance(x, str) and x and x not in seen_order:
                                clean_order.append(x[:120])
                                seen_order.add(x[:120])
                                if len(clean_order) >= 5000:
                                    break
                        cur["order"] = clean_order
            if "lastTabId" in patch:
                v = patch["lastTabId"]
                self.meta["lastTabId"] = str(v) if isinstance(v, str) and v else None
            self.save_meta()
        # uiPrefs / lastTabId are local view state; broadcasting them would make every sort,
        # view switch or drag reorder trigger a redundant full bootstrap refresh.
        if sync_keys & set(patch.keys()):
            self.broadcast("workspace.updated", {})
        return self.meta

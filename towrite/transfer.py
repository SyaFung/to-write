# -*- coding: utf-8 -*-
"""Import / export of tab packages and templates."""
from __future__ import annotations

import copy
import json
import mimetypes
import re
import zipfile
from io import BytesIO
from pathlib import Path

from . import schema
from .paths import resource_root
from .storage import ID_RE, Workspace
from .util import new_id, now_iso, safe_rel_path, write_bytes_atomic

ASSET_ID_RE = re.compile(r"^ast_[a-zA-Z0-9]+$")
NOVEL_ID_RE = re.compile(r"^nov_[a-zA-Z0-9]+$")


# --------------------------------------------------------------------- helpers
def collect_asset_ids(value, out: set | None = None) -> set:
    if out is None:
        out = set()
    if isinstance(value, dict):
        aid = value.get("assetId")
        if isinstance(aid, str) and ASSET_ID_RE.match(aid):
            out.add(aid)
        for k, v in value.items():
            if k != "assetId":
                collect_asset_ids(v, out)
    elif isinstance(value, list):
        for item in value:
            collect_asset_ids(item, out)
    return out


def collect_novel_ids(value, out: set | None = None) -> set:
    if out is None:
        out = set()
    if isinstance(value, dict):
        nid = value.get("novelId")
        if isinstance(nid, str) and NOVEL_ID_RE.match(nid):
            out.add(nid)
        for k, v in value.items():
            if k != "novelId":
                collect_novel_ids(v, out)
    elif isinstance(value, list):
        for item in value:
            collect_novel_ids(item, out)
    return out


def remap_novel_ids(value, mapping: dict):
    if not mapping:
        return value
    if isinstance(value, dict):
        out = {}
        for k, v in value.items():
            if k == "novelId" and isinstance(v, str) and v in mapping:
                out[k] = mapping[v]
            else:
                out[k] = remap_novel_ids(v, mapping)
        return out
    if isinstance(value, list):
        return [remap_novel_ids(x, mapping) for x in value]
    return value


def _resolve_tab_id(ws: Workspace, wanted: str) -> str:
    if not ws.tab_exists(wanted):
        return wanted
    i = 2
    while ws.tab_exists(f"{wanted}-{i}"):
        i += 1
    return f"{wanted}-{i}"


def _materialize_extension(ws: Workspace, tab: dict, ext_files: dict[str, bytes] | None = None):
    """Write extension code files (from zip / folder / inline strings) into extensions/<tabId>/."""
    edir = ws.ext_dir / tab["id"]
    edir.mkdir(parents=True, exist_ok=True)
    files: dict[str, bytes] = {}
    for rel, data in (ext_files or {}).items():
        try:
            rp = safe_rel_path(rel)
        except ValueError:
            continue
        if rp.name == "tab.json":
            continue
        files[rp.as_posix()] = data
    ui = tab.get("ui") if isinstance(tab.get("ui"), dict) else {}
    # inline UI: ui.html / ui.css / ui.js
    if any(k in ui for k in ("html", "css", "js")):
        html = str(ui.get("html") or "<!doctype html><html><body></body></html>")
        css = str(ui.get("css") or "")
        js = str(ui.get("js") or "")
        if css:
            snippet = f"<style>\n{css}\n</style>"
            html = html.replace("</head>", snippet + "\n</head>") if "</head>" in html else snippet + html
        if js:
            snippet = f"<script>\n{js}\n</script>"
            html = html.replace("</body>", snippet + "\n</body>") if "</body>" in html else html + snippet
        files["panel.html"] = html.encode("utf-8")
        ui["entry"] = "panel.html"
        ui.pop("html", None)
        ui.pop("css", None)
        ui.pop("js", None)
    be = tab.get("backend") if isinstance(tab.get("backend"), dict) else None
    if isinstance(be, dict) and be.get("source"):
        files["main.py"] = str(be["source"]).encode("utf-8")
        be["entry"] = "main.py"
        be.pop("source", None)
    # default panel placeholder
    entry = (ui.get("entry") or "panel.html").replace("\\", "/").strip("/") or "panel.html"
    if entry not in files and not any(k == entry for k in files):
        if not files or entry == "panel.html":
            files["panel.html"] = (
                "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\">"
                "<style>html,body{height:100%}body{margin:0;display:flex;align-items:center;justify-content:center;"
                "font-family:'Microsoft YaHei',system-ui,sans-serif;background:#f6f3ec;color:#24211d}"
                ".box{text-align:center;padding:28px}.box strong{display:block;font-size:18px;margin-bottom:14px}"
                "button{height:38px;padding:0 18px;border:0;border-radius:10px;background:#b55239;color:#fff;"
                "font-size:13.5px;font-weight:700;cursor:pointer}button:hover{filter:brightness(1.06)}"
                "</style></head><body><div class=\"box\"><strong>扩展面板还没有内容</strong>"
                "<button id=\"tw-open-ext\" type=\"button\">打开资源管理器编辑</button></div>"
                "<script>document.getElementById('tw-open-ext').addEventListener('click',async function(){"
                "try{await window.lb.ui.reveal();}catch(e){alert(e&&e.message?e.message:String(e));}});</script>"
                "</body></html>"
            ).encode("utf-8")
            ui["entry"] = "panel.html"
    if isinstance(be, dict):
        b_entry = (be.get("entry") or "main.py").replace("\\", "/").strip("/")
        if b_entry not in files:
            tab.pop("backend", None)
    tab["ui"] = ui
    for rel, data in files.items():
        target = edir / rel
        try:
            target = edir / safe_rel_path(rel)
        except ValueError:
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)


def _write_imported_asset(ws: Workspace, asset_id: str, files: dict[str, bytes]):
    if not ASSET_ID_RE.match(asset_id):
        return
    adir = ws.assets_dir / asset_id
    if adir.exists():
        return
    adir.mkdir(parents=True, exist_ok=True)
    meta = None
    for rel, data in files.items():
        try:
            rp = safe_rel_path(rel)
        except ValueError:
            continue
        target = adir / rp
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        if rp.name == "meta.json":
            try:
                meta = json.loads(data.decode("utf-8"))
            except Exception:
                meta = None
    if not isinstance(meta, dict):
        first = next((k for k in files if Path(k).name != "meta.json"), None)
        if first:
            stored = Path(first).name
            mime = mimetypes.guess_type(stored)[0] or "application/octet-stream"
            size = len(files[first])
            meta = {"assetId": asset_id, "name": stored, "storedName": stored, "mime": mime, "size": size, "createdAt": now_iso()}
    if not meta:
        return
    meta["assetId"] = asset_id
    if not meta.get("storedName"):
        candidates = [p.name for p in adir.iterdir() if p.is_file() and p.name != "meta.json"]
        if candidates:
            meta["storedName"] = candidates[0]
    (adir / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")


def import_tab_definition(ws: Workspace, raw_def: dict, *, entries: list | None = None,
                          assets: dict[str, dict[str, bytes]] | None = None,
                          ext_files: dict[str, bytes] | None = None, mode: str = "all",
                          rename_on_conflict: bool = True) -> dict:
    sample_novels = raw_def.get("sampleNovels") if isinstance(raw_def, dict) else None
    base = schema.validate_tab(raw_def)
    old_id = base["id"]
    if ws.tab_exists(old_id):
        if rename_on_conflict:
            new_id_ = _resolve_tab_id(ws, old_id)
            base["id"] = new_id_
            base["name"] = f"{base['name']} 2" if not base["name"].endswith(" 2") else base["name"] + " 2"
            for f in schema.walk_fields(base.get("fields", [])):
                if f.get("type") == "relation" and f.get("target") == old_id:
                    f["target"] = new_id_
        else:
            raise schema.SchemaError(f"选项卡 ID「{old_id}」已存在。", "duplicate_tab_id")

    if base["kind"] == "extension":
        _materialize_extension(ws, base, ext_files)

    tab = ws.create_tab(base)
    if mode != "all":
        return tab

    # assets / novels first so entries can reference them immediately
    for aid, files in (assets or {}).items():
        _write_imported_asset(ws, aid, files)
    novel_map: dict[str, str] = {}
    if isinstance(sample_novels, dict):
        for nid, ndoc in sample_novels.items():
            if isinstance(nid, str) and NOVEL_ID_RE.match(nid) and isinstance(ndoc, dict):
                target_nid = nid
                if (ws.novels_dir / f"{nid}.json").exists():
                    # Never overwrite an existing novel document: give the imported sample a fresh ID
                    # and remap the imported entries to it, so template samples stay pristine.
                    target_nid = new_id("nov_", 8)
                try:
                    ws.save_novel(target_nid, ndoc)
                    if target_nid != nid:
                        novel_map[nid] = target_nid
                except Exception:
                    pass

    for raw_entry in entries or []:
        if not isinstance(raw_entry, dict):
            continue
        if isinstance(raw_entry.get("values"), dict):
            values = raw_entry["values"]
            favorite = bool(raw_entry.get("favorite", False))
            eid = raw_entry.get("id") if isinstance(raw_entry.get("id"), str) and ID_RE.match(raw_entry.get("id")) else None
        else:
            values = raw_entry
            favorite = False
            eid = None
        if novel_map:
            values = remap_novel_ids(copy.deepcopy(values), novel_map)
        ws.create_entry(tab["id"], values=values, entry_id=eid, favorite=favorite)
    return ws.get_tab(tab["id"])


# --------------------------------------------------------------------- import bytes
def import_tab_bytes(ws: Workspace, data: bytes, filename: str = "", mode: str = "all") -> dict:
    if not data:
        raise schema.SchemaError("文件是空的。", "empty_file")
    bio = BytesIO(data)
    if zipfile.is_zipfile(bio):
        return _import_zip(ws, data, mode)
    try:
        text = data.decode("utf-8-sig")
        raw = json.loads(text)
    except Exception as e:
        raise schema.SchemaError("不是有效的选项卡文件。", "invalid_json", detail=str(e))
    if not isinstance(raw, dict):
        raise schema.SchemaError("不是有效的选项卡文件。", "invalid_json")
    entries = raw.get("sampleEntries") or raw.get("entries") or []
    return import_tab_definition(ws, raw, entries=entries if isinstance(entries, list) else [], mode=mode)


def _import_zip(ws: Workspace, data: bytes, mode: str = "all") -> dict:
    try:
        zf = zipfile.ZipFile(BytesIO(data))
    except zipfile.BadZipFile:
        raise schema.SchemaError("不是有效的压缩包。", "invalid_zip")
    with zf:
        infos = [i for i in zf.infolist() if not i.is_dir()]
        total = sum(i.file_size for i in infos)
        if total > 300 * 1024 * 1024:
            raise schema.SchemaError("压缩包过大（超过 300 MB）。", "too_large")
        names = [i.filename.replace("\\", "/") for i in infos]
        manifest_name = None
        if "tab.json" in names:
            manifest_name = "tab.json"
        else:
            cands = sorted((n for n in names if n.endswith("/tab.json") and n.count("/") <= 2), key=lambda s: (s.count("/"), len(s)))
            if cands:
                manifest_name = cands[0]
        if not manifest_name:
            raise schema.SchemaError("压缩包里没有 tab.json。", "missing_manifest")
        prefix = manifest_name[:-len("tab.json")]
        try:
            raw = json.loads(zf.read(manifest_name).decode("utf-8-sig"))
        except Exception as e:
            raise schema.SchemaError("清单 tab.json 不是有效的 JSON。", "invalid_json", detail=str(e))
        if not isinstance(raw, dict):
            raise schema.SchemaError("清单 tab.json 格式不正确。", "invalid_json")
        kind = raw.get("kind", "collection")
        ext_files: dict[str, bytes] = {}
        entries: list = []
        assets: dict[str, dict[str, bytes]] = {}
        novels: dict[str, dict] = {}
        for info in infos:
            name = info.filename.replace("\\", "/")
            if not name.startswith(prefix) or name == manifest_name:
                continue
            rel = name[len(prefix):] if prefix else name
            try:
                rp = safe_rel_path(rel)
            except ValueError:
                continue
            rel_posix = rp.as_posix()
            blob = zf.read(info)
            if kind == "extension":
                if rel_posix.startswith("data/"):
                    continue
                ext_files[rel_posix] = blob
            else:
                if mode == "all" and rel_posix.startswith("data/") and rel_posix.endswith(".json"):
                    try:
                        e = json.loads(blob.decode("utf-8-sig"))
                        if isinstance(e, dict):
                            entries.append(e)
                    except Exception:
                        continue
                elif mode == "all" and rel_posix.startswith("assets/"):
                    parts = rel_posix.split("/", 2)
                    if len(parts) >= 3 and parts[1].startswith("ast_"):
                        assets.setdefault(parts[1], {})[parts[2]] = blob
                elif mode == "all" and rel_posix.startswith("novels/") and rel_posix.endswith(".json"):
                    nid = Path(rel_posix).stem
                    if NOVEL_ID_RE.match(nid):
                        try:
                            ndoc = json.loads(blob.decode("utf-8-sig"))
                            if isinstance(ndoc, dict):
                                novels[nid] = ndoc
                        except Exception:
                            pass
        if novels:
            raw = dict(raw)
            raw["sampleNovels"] = novels
        return import_tab_definition(ws, raw, entries=entries, assets=assets, ext_files=ext_files, mode=mode)


# --------------------------------------------------------------------- export
def export_tab_bytes(ws: Workspace, tab_id: str, with_data: bool = False) -> tuple[bytes, str, str]:
    tab = ws.get_tab(tab_id)
    clean = copy.deepcopy(tab)
    for k in ("sampleEntries", "sampleAssets", "entries"):
        clean.pop(k, None)
    if not with_data:
        data = json.dumps(clean, ensure_ascii=False, indent=2).encode("utf-8")
        return data, f"{tab_id}.json", "application/json; charset=utf-8"
    buf = BytesIO()
    used_assets: set = set()
    used_novels: set = set()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("tab.json", json.dumps(clean, ensure_ascii=False, indent=2))
        if tab.get("kind") == "extension":
            edir = ws.ext_dir / tab_id
            if edir.exists():
                for p in edir.rglob("*"):
                    if p.is_file():
                        zf.write(p, p.relative_to(edir).as_posix())
            filename = f"{tab_id}.ocpack.zip"
        else:
            for entry in ws.list_entries(tab_id, use_index=False):
                zf.writestr(f"data/{entry['id']}.json", json.dumps(entry, ensure_ascii=False, indent=2))
                collect_asset_ids(entry.get("values"), used_assets)
                collect_novel_ids(entry.get("values"), used_novels)
            for aid in sorted(used_assets):
                adir = ws.assets_dir / aid
                if not adir.exists():
                    continue
                for p in adir.rglob("*"):
                    if p.is_file():
                        zf.write(p, f"assets/{aid}/{p.relative_to(adir).as_posix()}")
            for nid in sorted(used_novels):
                np = ws.novels_dir / f"{nid}.json"
                if np.exists():
                    zf.write(np, f"novels/{nid}.json")
            filename = f"{tab_id}.towrite-tab.zip"
    return buf.getvalue(), filename, "application/zip"


# --------------------------------------------------------------------- templates
def templates_dir() -> Path:
    return resource_root() / "templates"


def _template_entry(path: Path, source: str = "builtin") -> dict | None:
    if path.is_dir():
        manifest = path / "tab.json"
        if not manifest.exists():
            return None
        try:
            raw = json.loads(manifest.read_text(encoding="utf-8"))
        except Exception:
            return None
        if not isinstance(raw, dict):
            return None
        return {
            "id": path.name, "name": raw.get("name", path.name), "description": raw.get("description", ""),
            "kind": raw.get("kind", "collection"), "extension": raw.get("kind") == "extension",
            "fieldCount": len(list(schema.iter_leaf_fields(raw.get("fields") or []))), "sampleCount": 0,
            "permissions": raw.get("permissions") or {}, "source": source,
        }
    if path.suffix.lower() == ".json":
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            return None
        if not isinstance(raw, dict):
            return None
        return {
            "id": path.name, "name": raw.get("name", path.stem), "description": raw.get("description", ""),
            "kind": raw.get("kind", "collection"), "extension": raw.get("kind") == "extension",
            "fieldCount": len(list(schema.iter_leaf_fields(raw.get("fields") or []))), "sampleCount": len(raw.get("sampleEntries") or []),
            "permissions": raw.get("permissions") or {}, "source": source,
        }
    if path.suffix.lower() == ".zip":
        try:
            with zipfile.ZipFile(path) as zf:
                names = [i.filename.replace("\\", "/") for i in zf.infolist() if not i.is_dir()]
                manifest_name = "tab.json" if "tab.json" in names else None
                if not manifest_name:
                    cands = sorted((n for n in names if n.endswith("/tab.json") and n.count("/") <= 2), key=lambda s: (s.count("/"), len(s)))
                    if cands:
                        manifest_name = cands[0]
                if not manifest_name:
                    return None
                prefix = manifest_name[:-len("tab.json")]
                raw = json.loads(zf.read(manifest_name).decode("utf-8-sig"))
                if not isinstance(raw, dict):
                    return None
                sample_count = sum(1 for n in names if n.startswith(prefix + "data/") and n.endswith(".json"))
        except Exception:
            return None
        return {
            "id": path.name, "name": raw.get("name", path.stem), "description": raw.get("description", ""),
            "kind": raw.get("kind", "collection"), "extension": raw.get("kind") == "extension",
            "fieldCount": len(list(schema.iter_leaf_fields(raw.get("fields") or []))), "sampleCount": sample_count,
            "permissions": raw.get("permissions") or {}, "source": source,
        }
    return None


def list_templates(ws: Workspace | None = None) -> list[dict]:
    td = templates_dir()
    hidden = set(ws.meta.get("hiddenTemplates", [])) if ws is not None else set()
    out = []
    if td.exists():
        for p in sorted(td.iterdir(), key=lambda x: x.name):
            if p.name.startswith("."):
                continue
            item = _template_entry(p, "builtin")
            if item and item["id"] not in hidden:
                out.append(item)
    if ws is not None:
        ud = ws.user_templates_dir
        if ud.exists():
            for p in sorted(ud.iterdir(), key=lambda x: x.name):
                if p.name.startswith(".") or p.suffix.lower() not in (".zip", ".json"):
                    continue
                item = _template_entry(p, "user")
                if item:
                    out.append(item)
    # built-in normal templates first, imported user templates, extension demos last
    out.sort(key=lambda x: (1 if x.get("extension") else 0, 0 if x.get("source") == "builtin" else 1, x["name"]))
    return out


def load_template(ws: Workspace, template_id: str, mode: str = "all") -> dict:
    td = templates_dir()
    # built-in id may be "oc.json" or "oc"
    candidates = [td / template_id, td / f"{template_id}.json"]
    target = next((p for p in candidates if p.exists() and p.resolve().parent == td.resolve()), None)
    if target is not None:
        if target.is_dir():
            manifest = target / "tab.json"
            raw = json.loads(manifest.read_text(encoding="utf-8"))
            files = {p.relative_to(target).as_posix(): p.read_bytes()
                     for p in target.rglob("*") if p.is_file() and p.name != "tab.json"}
            return import_tab_definition(ws, raw, ext_files=files, mode="schema")
        raw = json.loads(target.read_text(encoding="utf-8"))
        entries = raw.get("sampleEntries") or []
        return import_tab_definition(ws, raw, entries=entries if isinstance(entries, list) else [], mode=mode)
    # imported user templates live in <workspace>/user_templates/
    name = Path(str(template_id)).name
    utd = ws.user_templates_dir.resolve()
    utarget = (utd / name).resolve()
    if name == str(template_id) and utarget.parent == utd and utarget.is_file():
        data = utarget.read_bytes()
        if zipfile.is_zipfile(BytesIO(data)):
            return _import_zip(ws, data, mode)
        raw = json.loads(data.decode("utf-8-sig"))
        if not isinstance(raw, dict):
            raise schema.SchemaError("模板文件格式不正确。", "invalid_json")
        entries = raw.get("sampleEntries") or []
        return import_tab_definition(ws, raw, entries=entries if isinstance(entries, list) else [], mode=mode)
    raise KeyError(f"找不到模板「{template_id}」。")


def save_imported_template(ws: Workspace, tab_id: str) -> str:
    """Snapshot an imported tab (definition + data + assets + novels + extension files) as a user template."""
    data, _filename, _ctype = export_tab_bytes(ws, tab_id, with_data=True)
    safe = re.sub(r"[^a-zA-Z0-9_-]+", "-", str(tab_id)).strip("-")[:40] or "tab"
    name = f"user-{safe}.zip"
    target = ws.user_templates_dir / name
    target.parent.mkdir(parents=True, exist_ok=True)
    write_bytes_atomic(target, data, backup=False)
    return name


def delete_template(ws: Workspace, template_id: str) -> dict:
    name = Path(str(template_id)).name
    if not name or name != str(template_id):
        raise KeyError("模板不存在。")
    utd = ws.user_templates_dir.resolve()
    upath = (utd / name).resolve()
    if upath.parent == utd and upath.is_file():
        upath.unlink()
        return {"id": name, "source": "user", "deleted": True}
    td = templates_dir()
    target = next((p for p in [td / name, td / f"{name}.json"] if p.exists() and p.resolve().parent == td.resolve()), None)
    if target is None:
        raise KeyError(f"找不到模板「{template_id}」。")
    hidden = ws.meta.get("hiddenTemplates")
    if not isinstance(hidden, list):
        hidden = []
    if target.name not in hidden:
        hidden.append(target.name)
    ws.meta["hiddenTemplates"] = hidden
    ws.save_meta()
    return {"id": target.name, "source": "builtin", "hidden": True}

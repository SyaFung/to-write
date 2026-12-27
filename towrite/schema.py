# -*- coding: utf-8 -*-
"""Tab package validation / normalization (towrite.tab/v1)."""
from __future__ import annotations

import copy
import re

from .util import new_id

FORMAT_V1 = "towrite.tab/v1"
LEGACY_FORMAT = "liubai.tab/v1"

FIELD_TYPES = {
    "title", "display",
    "text", "longtext", "richtext", "novel", "number", "rating", "progress", "select", "group",
    "multiselect", "date", "boolean", "color", "link",
    "image", "gallery", "file", "audio",
    "repeater", "table", "relation", "formula", "section", "note", "box", "spacer",
}
LAYOUT_TYPES = {"section", "note", "box", "spacer"}
SINGLE_FIELD_TYPES = {"title": "标题", "display": "展示图", "group": "分组"}
VIEW_TYPES = {"gallery", "list", "board"}
KINDS = {"collection", "page", "free", "extension", "graph"}
SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
CUSTOM_TYPE_RE = re.compile(r"^x-[a-z0-9][a-z0-9_-]{0,47}$")
CUSTOM_VIEW_RE = re.compile(r"^x-[a-z0-9][a-z0-9_-]{0,47}$")

BOX_LAYOUT_DEFAULT = {
    "columns": 2,
    "gap": 16,
    "padding": 16,
    "background": "",
    "border": True,
    "radius": 12,
    "showLabel": False,
}


class SchemaError(Exception):
    def __init__(self, message: str, code: str = "invalid", field_id: str | None = None, detail: str | None = None):
        super().__init__(message)
        self.message = message
        self.code = code
        self.field_id = field_id
        self.detail = detail


def slugify(value: str, fallback_prefix: str = "tab") -> str:
    s = (value or "").strip().lower()
    s = re.sub(r"[^a-z0-9_-]+", "-", s).strip("-")
    if not s:
        return new_id(fallback_prefix + "-", 4)
    if not s[0].isalnum():
        s = fallback_prefix + "-" + s
    return s[:64]


def _is_slug(value) -> bool:
    return isinstance(value, str) and bool(SLUG_RE.match(value))


def is_valid_type(ftype) -> bool:
    return isinstance(ftype, str) and (ftype in FIELD_TYPES or bool(CUSTOM_TYPE_RE.match(ftype)))


def is_custom_type(ftype) -> bool:
    return isinstance(ftype, str) and bool(CUSTOM_TYPE_RE.match(ftype))


def walk_fields(fields):
    """Depth-first walk over top-level and nested (box) fields; yields every field dict."""
    for f in fields or []:
        if not isinstance(f, dict):
            continue
        yield f
        if f.get("type") == "box":
            yield from walk_fields(f.get("fields") or [])


def iter_leaf_fields(fields):
    """Yield fields that are not boxes (boxes are structural containers with no own value)."""
    for f in fields or []:
        if not isinstance(f, dict):
            continue
        if f.get("type") == "box":
            yield from iter_leaf_fields(f.get("fields") or [])
        else:
            yield f


def iter_value_fields(fields):
    """Yield leaf fields that store data (excludes layout helpers and computed formula values)."""
    for f in iter_leaf_fields(fields):
        if f.get("type") in LAYOUT_TYPES or f.get("type") == "formula":
            continue
        yield f


def leaf_ids_of(fields) -> list[str]:
    return [f["id"] for f in iter_leaf_fields(fields) if isinstance(f.get("id"), str)]


def data_ids_of(fields) -> list[str]:
    return [f["id"] for f in iter_value_fields(fields)]


def _norm_box_layout(raw) -> dict:
    src = raw if isinstance(raw, dict) else {}
    layout = copy.deepcopy(BOX_LAYOUT_DEFAULT)
    try:
        cols = int(src.get("columns", layout["columns"]))
    except (TypeError, ValueError):
        cols = layout["columns"]
    layout["columns"] = min(4, max(1, cols))
    for key, lo, hi in (("gap", 0, 64), ("padding", 0, 64), ("radius", 0, 48)):
        try:
            val = int(src.get(key, layout[key]))
        except (TypeError, ValueError):
            val = layout[key]
        layout[key] = min(hi, max(lo, val))
    bg = src.get("background", "")
    layout["background"] = bg.strip()[:80] if isinstance(bg, str) else ""
    layout["border"] = bool(src.get("border", layout["border"]))
    layout["showLabel"] = bool(src.get("showLabel", layout["showLabel"]))
    return layout


def _norm_field(raw, index: int, seen: set[str], depth: int = 0) -> dict:
    if not isinstance(raw, dict):
        raise SchemaError(f"第 {index + 1} 个字段不是对象。", "invalid_field")
    fid = raw.get("id")
    if not _is_slug(fid):
        raise SchemaError(f"字段 ID「{fid}」不合法（只能用小写字母、数字、- 和 _，且以字母或数字开头）。", "invalid_field_id")
    if fid in seen:
        raise SchemaError(f"字段 ID「{fid}」重复。", "duplicate_field_id", field_id=fid)
    seen.add(fid)
    ftype = raw.get("type")
    if not is_valid_type(ftype):
        raise SchemaError(f"未知字段类型「{ftype}」", "unknown_type", field_id=fid)
    field = copy.deepcopy(raw)
    field["id"] = fid
    field["label"] = str(raw.get("label") or fid).strip() or fid
    field["type"] = ftype
    if "span" in field:
        try:
            field["span"] = 2 if int(field["span"]) >= 2 else 1
        except (TypeError, ValueError):
            field["span"] = 1
    if "options" in field and not isinstance(field["options"], list):
        field["options"] = []
    if "suggestions" in field and not isinstance(field["suggestions"], list):
        field["suggestions"] = []
    if ftype == "group" and "hideInView" not in field:
        field["hideInView"] = True
    if ftype == "box":
        if depth >= 2:
            raise SchemaError(f"CSS 盒「{fid}」嵌套层级过深（最多两层）。", "box_too_deep", field_id=fid)
        child_raw = raw.get("fields")
        children = []
        if isinstance(child_raw, list):
            for i, rf in enumerate(child_raw):
                child = _norm_field(rf, i, seen, depth + 1)
                if child["type"] in ("section", "note"):
                    raise SchemaError("分区和提示块不能放进 CSS 盒。", "invalid_box_child", field_id=child["id"])
                children.append(child)
        field["fields"] = children
        field["layout"] = _norm_box_layout(raw.get("layout"))
        return field
    if ftype == "repeater":
        sub = field.get("subfields")
        if isinstance(sub, list):
            fixed = []
            sub_seen = set()
            for i, sf in enumerate(sub):
                if not isinstance(sf, dict):
                    continue
                sid = sf.get("id")
                if not _is_slug(sid) or sid in sub_seen:
                    sid = f"sub_{i + 1}"
                sub_seen.add(sid)
                if not is_valid_type(sf.get("type")) or sf.get("type") in LAYOUT_TYPES or sf.get("type") in SINGLE_FIELD_TYPES:
                    raise SchemaError(f"重复组「{fid}」的子字段类型不合法。", "invalid_subfield", field_id=fid)
                item = copy.deepcopy(sf)
                item["id"] = sid
                item["label"] = str(sf.get("label") or sid)
                fixed.append(item)
            field["subfields"] = fixed
        else:
            field["subfields"] = []
    if ftype == "table":
        cols = field.get("columns")
        if not isinstance(cols, list):
            cols = []
        field["columns"] = [str(c) for c in cols if str(c).strip()][:12]
    if ftype == "relation":
        field["multiple"] = bool(field.get("multiple", True))
        if not isinstance(field.get("target"), str) or not field.get("target"):
            field["target"] = ""
    if ftype == "spacer":
        try:
            rows = int(raw.get("rows", 1))
        except (TypeError, ValueError):
            rows = 1
        field["rows"] = max(1, min(30, rows))
    return field


def migrate_tab(defn: dict) -> dict:
    """Drop legacy removed features from an existing tab definition.

    The table view and the "remark" (表格注记) field type have been removed. Existing
    workspaces / imported definitions are silently migrated so old tabs keep loading.
    """
    if not isinstance(defn, dict):
        return copy.deepcopy(defn)
    d = copy.deepcopy(defn)
    if d.get("kind", "collection") == "extension":
        return d
    removed_ids: set[str] = set()

    def clean_fields(fields):
        out = []
        for f in fields or []:
            if not isinstance(f, dict):
                out.append(f)
                continue
            if f.get("type") == "remark":
                fid = f.get("id")
                if isinstance(fid, str) and fid:
                    removed_ids.add(fid)
                continue
            if f.get("type") == "box" and isinstance(f.get("fields"), list):
                f["fields"] = clean_fields(f["fields"])
            out.append(f)
        return out

    if isinstance(d.get("fields"), list):
        d["fields"] = clean_fields(d["fields"])
    if removed_ids:
        for sec in d.get("sections") or []:
            if isinstance(sec, dict) and isinstance(sec.get("fields"), list):
                sec["fields"] = [x for x in sec["fields"] if x not in removed_ids]
        for key in ("titleField", "coverField"):
            if d.get(key) in removed_ids:
                d[key] = None
        if isinstance(d.get("subtitleFields"), list):
            d["subtitleFields"] = [x for x in d["subtitleFields"] if x not in removed_ids]
        for v in d.get("views") or []:
            if not isinstance(v, dict):
                continue
            for key in ("titleField", "coverField", "groupBy", "thumbnailField"):
                if v.get(key) in removed_ids:
                    v[key] = None
            for key in ("subtitleFields", "cardFields", "metaFields", "columns"):
                if isinstance(v.get(key), list):
                    v[key] = [x for x in v[key] if x not in removed_ids]
    if isinstance(d.get("views"), list):
        d["views"] = [v for v in d["views"] if not (isinstance(v, dict) and v.get("type") == "table")]
        valid_ids = {v.get("id") for v in d["views"] if isinstance(v, dict)}
        if d.get("defaultView") not in valid_ids:
            d["defaultView"] = d["views"][0].get("id") if d["views"] else None

    # Board grouping now uses dedicated "group" fields. Convert legacy select fields that were
    # referenced by a board view so existing tabs keep their grouping.
    board_gb = {
        v.get("groupBy") for v in d.get("views") or []
        if isinstance(v, dict) and v.get("type") == "board" and isinstance(v.get("groupBy"), str) and v.get("groupBy")
    }
    if board_gb:
        def convert_group_fields(fields):
            for f in fields or []:
                if not isinstance(f, dict):
                    continue
                if f.get("type") == "select" and f.get("id") in board_gb:
                    f["type"] = "group"
                    if "hideInView" not in f:
                        f["hideInView"] = True
                elif f.get("type") == "box" and isinstance(f.get("fields"), list):
                    convert_group_fields(f["fields"])
        convert_group_fields(d.get("fields"))
    return d


def validate_tab(defn: dict, *, generate_id: bool = True, strict_views: bool = True) -> dict:
    if not isinstance(defn, dict):
        raise SchemaError("选项卡文件必须是一个 JSON 对象。", "invalid")
    d = migrate_tab(defn)

    fmt = d.get("format", FORMAT_V1)
    if fmt == LEGACY_FORMAT:
        fmt = FORMAT_V1
    if fmt != FORMAT_V1:
        raise SchemaError(f"不支持的文件版本：{fmt}", "unsupported_version")
    ver = d.get("version", 1)
    if not isinstance(ver, int) or ver < 1:
        raise SchemaError("version 必须是正整数。", "invalid_version")
    if ver > 1:
        raise SchemaError(f"不支持的文件版本：{ver}。请升级 To Write。", "unsupported_version")

    kind = d.get("kind", "collection")
    if kind not in KINDS:
        raise SchemaError(f"未知的选项卡形态「{kind}」。", "invalid_kind")

    raw_id = d.get("id")
    if raw_id is None and generate_id:
        raw_id = new_id("tab-", 4)
    if not _is_slug(raw_id):
        if raw_id is None:
            raw_id = new_id("tab-", 4)
        else:
            raise SchemaError(f"选项卡 ID「{raw_id}」不合法。", "invalid_tab_id")
    d["id"] = raw_id
    d["format"] = FORMAT_V1
    d["version"] = 1
    d["name"] = str(d.get("name") or "未命名选项卡").strip() or "未命名选项卡"
    d["kind"] = kind
    d["entryLabel"] = str(d.get("entryLabel") or ("面板" if kind == "extension" else ("表单" if kind == "free" else "条目")))
    title_align = d.get("titleAlign", "left")
    d["titleAlign"] = title_align if title_align in ("left", "center", "right") else "left"
    d["description"] = str(d.get("description") or "")
    d["icon"] = str(d.get("icon") or ("puzzle" if kind == "extension" else ("file" if kind == "free" else "layers")))
    d["color"] = str(d.get("color") or "#7C8F6B")
    d.pop("sampleEntries", None)
    d.pop("sampleAssets", None)
    d.pop("sampleNovels", None)

    if kind == "extension":
        d["fields"] = []
        d["sections"] = []
        d["views"] = []
        d.pop("defaultView", None)
        d.pop("titleField", None)
        d.pop("coverField", None)
        d.pop("subtitleFields", None)
        d["apiVersion"] = int(d.get("apiVersion") or 1)
        d["minAppVersion"] = str(d.get("minAppVersion") or "1.0.0")
        perms = d.get("permissions")
        if not isinstance(perms, dict):
            perms = {}
        def _list(v):
            if isinstance(v, str):
                return [v]
            return [str(x) for x in v] if isinstance(v, list) else []
        d["permissions"] = {
            "data.read": _list(perms.get("data.read")),
            "data.write": _list(perms.get("data.write")),
            "assets.read": bool(perms.get("assets.read", False)),
            "assets.write": bool(perms.get("assets.write", False)),
            "network": _list(perms.get("network")),
        }
        ui = d.get("ui")
        if not isinstance(ui, dict):
            ui = {}
        if not ui.get("entry"):
            ui["entry"] = "panel.html"
        d["ui"] = ui
        backend = d.get("backend")
        if backend is not None and not isinstance(backend, dict):
            backend = None
        if isinstance(backend, dict) and not backend.get("entry"):
            backend["entry"] = "main.py"
        if backend is not None:
            d["backend"] = backend
        settings = d.get("settings")
        d["settings"] = settings if isinstance(settings, list) else []
        return d

    raw_fields = d.get("fields")
    if raw_fields is None:
        raw_fields = []
    if not isinstance(raw_fields, list):
        raise SchemaError("fields 必须是数组。", "invalid")
    fields = []
    seen: set[str] = set()
    for i, rf in enumerate(raw_fields):
        fields.append(_norm_field(rf, i, seen))
    d["fields"] = fields

    # Boxes are structural; only leaf fields count as real fields.
    leaves = list(iter_leaf_fields(fields))
    leaf_id_list = [f["id"] for f in leaves]
    leaf_set = set(leaf_id_list)
    top_ids = [f["id"] for f in fields]
    top_set = set(top_ids)
    for special, label in SINGLE_FIELD_TYPES.items():
        specials = [f for f in leaves if f["type"] == special]
        if len(specials) > 1:
            raise SchemaError(f"每个选项卡只能设置一个“{label}”字段。", "duplicate_special_field", field_id=specials[1]["id"])

    # sections: normalize, validate refs, make sure every top-level field is placed.
    sections_raw = d.get("sections")
    sections = []
    if isinstance(sections_raw, list):
        sec_seen = set()
        for i, rs in enumerate(sections_raw):
            if not isinstance(rs, dict):
                raise SchemaError("分区格式不正确。", "invalid_section")
            sid = rs.get("id")
            if not _is_slug(sid) or sid in sec_seen:
                sid = f"sec_{i + 1}"
            sec_seen.add(sid)
            flist = rs.get("fields") if isinstance(rs.get("fields"), list) else []
            clean = []
            for fid in flist:
                if fid not in top_set:
                    if fid in leaf_set:
                        # A nested field cannot live directly in a section; it stays inside its box.
                        continue
                    raise SchemaError(f"找不到字段「{fid}」", "missing_field", field_id=fid)
                if fid not in clean:
                    clean.append(fid)
            sec_out = copy.deepcopy(rs)
            sec_out["id"] = sid
            sec_out["title"] = str(rs.get("title") or "未命名分区")
            sec_out["fields"] = clean
            sec_out.pop("hideTitle", None)
            if not rs.get("collapsed"):
                sec_out.pop("collapsed", None)
            sections.append(sec_out)
    # Sections are optional. If the definition has no "sections" key at all, put every
    # top-level field into one default section; if "sections" is explicitly a list
    # (including []), keep it exactly as given and allow unplaced fields.
    if not isinstance(sections_raw, list) and top_ids:
        sections = [{"id": "basic", "title": "基本信息", "fields": list(top_ids)}]
    d["sections"] = sections

    def _check_refs(values, label, allowed=None):
        pool = leaf_set if allowed is None else allowed
        for v in values:
            if v is None:
                continue
            if v not in pool:
                raise SchemaError(f"找不到字段「{v}」", "missing_field", field_id=str(v))

    tf = d.get("titleField")
    if tf is not None:
        _check_refs([tf], "titleField")
    if not tf:
        ded_title = next((f for f in leaves if f["type"] == "title"), None)
        if ded_title is not None:
            tf = ded_title["id"]
        else:
            tf = next((f["id"] for f in leaves if f["type"] in ("text", "longtext", "richtext")), None)
        if tf is None:
            tf = next((f["id"] for f in leaves if f["type"] not in LAYOUT_TYPES), None)
    d["titleField"] = tf

    cf = d.get("coverField")
    if cf is not None:
        _check_refs([cf], "coverField")
    if not cf:
        ded_display = next((f for f in leaves if f["type"] == "display"), None)
        cf = ded_display["id"] if ded_display is not None else None
    d["coverField"] = cf

    subs = d.get("subtitleFields")
    if subs is None:
        d["subtitleFields"] = []
    elif isinstance(subs, list):
        _check_refs(subs, "subtitleFields")
    else:
        raise SchemaError("subtitleFields 必须是数组。", "invalid")

    views_raw = d.get("views")
    views = []
    if isinstance(views_raw, list) and views_raw:
        vseen = set()
        for i, rv in enumerate(views_raw):
            if not isinstance(rv, dict):
                raise SchemaError("视图配置格式不正确。", "invalid_view")
            vtype = rv.get("type", "gallery")
            if vtype not in VIEW_TYPES and not (isinstance(vtype, str) and CUSTOM_VIEW_RE.match(vtype)):
                raise SchemaError(f"未知视图类型「{vtype}」。", "unknown_view")
            vid = rv.get("id") if _is_slug(rv.get("id")) else f"{vtype}{i + 1}"
            if vid in vseen:
                vid = f"{vid}_{i + 1}"
            vseen.add(vid)
            v = copy.deepcopy(rv)
            v["id"] = vid
            v["type"] = vtype
            v["name"] = str(rv.get("name") or {"gallery": "画廊", "list": "列表", "board": "组"}.get(vtype, vtype))
            if vtype not in VIEW_TYPES:
                for k in ("subtitleFields", "cardFields", "metaFields", "columns"):
                    if isinstance(v.get(k), list):
                        _check_refs(v[k], f"view.{k}")
                if v.get("groupBy"):
                    _check_refs([v["groupBy"]], "view.groupBy")
                if v.get("titleField") is not None:
                    _check_refs([v["titleField"]], "view.titleField")
                if v.get("coverField") is not None:
                    _check_refs([v["coverField"]], "view.coverField")
                views.append(v)
                continue
            if vtype in ("gallery", "list"):
                if v.get("titleField") is not None:
                    _check_refs([v["titleField"]], "view.titleField")
                for k in ("subtitleFields", "cardFields", "metaFields"):
                    if isinstance(v.get(k), list):
                        _check_refs(v[k], f"view.{k}")
                for k in ("coverField", "thumbnailField"):
                    if v.get(k) is not None:
                        _check_refs([v[k]], f"view.{k}")
                if vtype == "gallery":
                    v.setdefault("aspect", "3:4")
                    v.setdefault("columns", "auto")
                    v.setdefault("cardFields", [])
                    v.setdefault("subtitleFields", [])
                else:
                    v.setdefault("subtitleFields", [])
                    v.setdefault("metaFields", [])
            elif vtype == "board":
                gb = v.get("groupBy")
                if not gb:
                    gb = next((f["id"] for f in leaves if f["type"] == "group"), None)
                if gb:
                    _check_refs([gb], "view.groupBy")
                    target_field = next((f for f in leaves if f["id"] == gb), None)
                    if target_field is not None and target_field.get("type") != "group":
                        raise SchemaError("组视图的分组依据必须是“分组”。", "invalid_group_by", field_id=gb)
                v["groupBy"] = gb
                if isinstance(v.get("cardFields"), list):
                    _check_refs(v["cardFields"], "view.cardFields")
                v.setdefault("cardFields", [])
            views.append(v)
    if not views:
        views = [
            {"id": "gallery", "type": "gallery", "name": "画廊", "coverField": d.get("coverField"),
             "titleField": d.get("titleField"), "subtitleFields": list(d.get("subtitleFields") or []),
             "cardFields": [], "aspect": "3:4", "columns": "auto"},
            {"id": "list", "type": "list", "name": "列表", "titleField": d.get("titleField"),
             "subtitleFields": list(d.get("subtitleFields") or []), "metaFields": []},
        ]
    d["views"] = views
    dv = d.get("defaultView")
    if dv not in {v["id"] for v in views}:
        dv = views[0]["id"]
    d["defaultView"] = dv
    if not isinstance(d.get("presets"), dict):
        d["presets"] = {}
    return d


def form_from_tab(tab: dict) -> dict:
    """Snapshot a free tab's default form as a standalone per-entry form."""
    return {
        "fields": copy.deepcopy(tab.get("fields", [])),
        "sections": copy.deepcopy(tab.get("sections", [])),
        "titleField": tab.get("titleField"),
        "titleAlign": tab.get("titleAlign", "left"),
        "showEntryTitle": tab.get("showEntryTitle") is not False,
    }


def validate_entry_form(tab: dict, raw: dict | None) -> dict | None:
    """Validate a per-entry form override for a free-kind tab."""
    if raw is None:
        return None
    if not isinstance(raw, dict):
        raise SchemaError("条目表单格式不正确。", "invalid_form")
    if tab.get("kind") != "free":
        raise SchemaError("只有自由型选项卡的条目可以自定义表单。", "invalid_kind")
    merged = copy.deepcopy(tab)
    merged["kind"] = "free"
    merged["fields"] = copy.deepcopy(raw.get("fields")) if isinstance(raw.get("fields"), list) else []
    merged["sections"] = copy.deepcopy(raw.get("sections")) if isinstance(raw.get("sections"), list) else []
    merged["titleField"] = raw.get("titleField") if "titleField" in raw else None
    merged["titleAlign"] = raw.get("titleAlign", "left")
    merged["showEntryTitle"] = raw.get("showEntryTitle", tab.get("showEntryTitle", True))
    merged["views"] = []
    checked = validate_tab(merged)
    return {
        "fields": checked.get("fields", []),
        "sections": checked.get("sections", []),
        "titleField": checked.get("titleField"),
        "titleAlign": checked.get("titleAlign", "left"),
        "showEntryTitle": bool(checked.get("showEntryTitle", True)),
    }


def default_values(tab: dict) -> dict:
    out = {}
    for f in iter_value_fields(tab.get("fields", [])):
        if "default" in f and f["default"] is not None:
            out[f["id"]] = copy.deepcopy(f["default"])
    return out


def apply_defaults(tab: dict, values: dict | None) -> dict:
    merged = default_values(tab)
    if isinstance(values, dict):
        merged.update(copy.deepcopy(values))
    return merged


def entity_title(tab: dict, entry: dict) -> str:
    vals = entry.get("values") or {}
    form = entry.get("form") if isinstance(entry, dict) else None
    use_form = tab.get("kind") == "free" and isinstance(form, dict) and isinstance(form.get("fields"), list)
    src = form if use_form else tab
    leaves = list(iter_leaf_fields(src.get("fields", [])))
    candidates = []
    ded_title = next((f for f in leaves if f.get("type") == "title"), None)
    if ded_title is not None:
        candidates.append(ded_title["id"])
    tf = src.get("titleField")
    if tf and tf not in candidates:
        candidates.append(tf)
    for fid in candidates:
        v = vals.get(fid)
        if isinstance(v, str) and v.strip():
            return v.strip()
        if isinstance(v, (int, float)):
            return str(v)
    for f in leaves:
        if f.get("type") in ("text", "longtext", "richtext"):
            v = vals.get(f["id"])
            if isinstance(v, str) and v.strip():
                return v.strip()[:60]
    return "未命名" + str(tab.get("entryLabel") or "条目")


def is_missing_tab_version(exc: Exception) -> bool:
    return isinstance(exc, SchemaError) and getattr(exc, "code", "") == "unsupported_version"

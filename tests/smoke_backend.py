# -*- coding: utf-8 -*-
"""Backend smoke test: start a server on a temp workspace and exercise the main API paths."""
import json
import sys
import tempfile
import threading
import urllib.request
import urllib.error
from io import BytesIO
from pathlib import Path
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from towrite.search import SearchIndex
import towrite.server as server_mod
from towrite.server import App, make_server
from towrite.storage import Workspace


def main():
    tmp = Path(tempfile.mkdtemp(prefix="tw-smoke-"))
    ws = Workspace(tmp)
    idx = SearchIndex()
    idx.rebuild(ws)
    ws.index = idx
    token = "testtoken"
    app = App(ws, idx, token, 0, verbose=True)
    srv = make_server(app, 0)
    port = srv.server_address[1]
    app.port = port
    th = threading.Thread(target=srv.serve_forever, daemon=True)
    th.start()
    base = f"http://127.0.0.1:{port}"

    def call(method, path, body=None, raw=False, expect=200):
        headers = {"X-TW-Token": token}
        data = None
        if body is not None:
            if isinstance(body, (bytes, bytearray)):
                data = bytes(body)
            else:
                data = json.dumps(body).encode("utf-8")
                headers["Content-Type"] = "application/json"
        req = urllib.request.Request(base + path, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                status = r.status
                payload = r.read()
                ctype = r.headers.get("Content-Type", "")
        except urllib.error.HTTPError as e:
            status = e.code
            payload = e.read()
            ctype = e.headers.get("Content-Type", "")
        if expect is not None and status != expect:
            raise AssertionError(f"{method} {path} -> {status}: {payload[:300]!r}")
        if raw:
            return status, payload, ctype
        if "json" in ctype:
            return json.loads(payload.decode("utf-8"))
        return payload

    b = call("GET", "/api/bootstrap")
    assert b["tabs"] == [] and b["app"]["version"] == "1.0.4", b["app"]
    tpls = call("GET", "/api/templates")["templates"]
    print("templates:", [(t["id"], t["name"]) for t in tpls])

    tab = call("POST", "/api/templates/load", {"template": "oc.json", "mode": "all"})["tab"]
    assert tab["id"] == "oc-archive"
    entries = call("GET", "/api/tabs/oc-archive/entries")["entries"]
    assert len(entries) == 3, len(entries)
    print("OC entries:", [e["values"]["name"] for e in entries])

    res = call("GET", "/api/search?q=" + urllib.parse.quote("旧书修复"))["results"]
    assert any(r["entryId"] == "oc-linwu" for r in res), res
    print("search ok:", res[0]["title"], "|", res[0]["snippet"][:30])

    # create / patch / history / delete / trash / restore
    e = call("POST", "/api/tabs/oc-archive/entries", {"values": {"name": "白榆2", "hobbies": ["草药"]}})["entry"]
    eid = e["id"]
    e2 = call("PATCH", f"/api/tabs/oc-archive/entries/{eid}", {"values": {"age": 25, "hobbies": ["草药", "旅行"]}})["entry"]
    assert e2["values"]["age"] == 25
    e3 = call("PATCH", f"/api/tabs/oc-archive/entries/{eid}", {"values": {"name": "白榆·改"}})["entry"]
    hist = call("GET", f"/api/tabs/oc-archive/entries/{eid}/history")["history"]
    print("history snapshots:", len(hist))
    call("DELETE", f"/api/tabs/oc-archive/entries/{eid}")
    trash = call("GET", "/api/trash")["items"]
    assert any(t["trashId"] for t in trash)
    restored = call("POST", f"/api/trash/{trash[0]['trashId']}/restore", {})["entry"]
    assert restored["id"] == eid

    # backlinks
    bl = call("GET", "/api/backlinks?tab=oc-archive&entry=oc-linwu")["backlinks"]
    assert any(x["entryId"] == "oc-shenyan" for x in bl), bl
    print("backlinks:", [(x["tabName"], x["title"], x["fieldLabel"]) for x in bl])

    # field removal keeps orphans, re-add restores
    todays_tab = call("GET", "/api/tabs/oc-archive")["tab"]
    tab2 = json.loads(json.dumps(todays_tab))
    tab2["fields"] = [f for f in tab2["fields"] if f["id"] != "hobbies"]
    tab2["sections"] = [{"id": s["id"], "title": s["title"], "fields": [x for x in s["fields"] if x != "hobbies"]} for s in tab2["sections"]]
    for v in tab2["views"]:
        if "cardFields" in v:
            v["cardFields"] = [x for x in v["cardFields"] if x != "hobbies"]
        if "columns" in v:
            v["columns"] = [x for x in v["columns"] if x != "hobbies"]
    call("PATCH", "/api/tabs/oc-archive", {"tab": tab2})
    linwu = call("GET", "/api/tabs/oc-archive/entries/oc-linwu")["entry"]
    assert "hobbies" not in linwu["values"] and "hobbies" in linwu.get("_orphans", {}), linwu
    call("PATCH", "/api/tabs/oc-archive", {"tab": todays_tab})
    linwu = call("GET", "/api/tabs/oc-archive/entries/oc-linwu")["entry"]
    assert linwu["values"].get("hobbies") == ["观星", "旧书修复", "手冲咖啡"], linwu["values"]
    print("orphan restore ok")

    # export with data -> import copy
    source_count = len(call("GET", "/api/tabs/oc-archive/entries")["entries"])
    status, payload, ctype = call("GET", "/api/tabs/oc-archive/export?withData=1", raw=True)
    copy_tab = call("POST", "/api/tabs/import?mode=all&filename=oc.zip", payload)["tab"]
    assert copy_tab["id"] == "oc-archive-2", copy_tab["id"]
    copy_entries = call("GET", f"/api/tabs/{copy_tab['id']}/entries")["entries"]
    assert len(copy_entries) == source_count, (len(copy_entries), source_count)

    # imported external tab is automatically saved into the user's template library
    tpls_after_import = call("GET", "/api/templates")["templates"]
    user_tpl = next((t for t in tpls_after_import if t["source"] == "user" and "oc-archive-2" in t["id"]), None)
    assert user_tpl is not None, tpls_after_import
    user_copy = call("POST", "/api/templates/load", {"template": user_tpl["id"], "mode": "all"})["tab"]
    assert user_copy["id"].startswith("oc-archive-")
    call("DELETE", "/api/templates/" + urllib.parse.quote(user_tpl["id"]))
    assert all(t["id"] != user_tpl["id"] for t in call("GET", "/api/templates")["templates"])
    print("imported template library save/delete ok")

    # asset upload / download
    png = b"\x89PNG\r\n\x1a\n" + b"0" * 32
    asset = call("POST", "/api/assets?name=test.png&mime=image/png", png)["asset"]
    status, data, _ = call("GET", f"/api/assets/{asset['assetId']}", raw=True)
    assert data == png
    print("asset ok:", asset["assetId"])

    # all remaining templates load cleanly; relationship-map is a built-in graph tab, novel has 3 fields
    tpl_list = call("GET", "/api/templates")["templates"]
    rm = next((t for t in tpl_list if t["id"] == "relationship-map.json"), None)
    assert rm and rm["kind"] == "graph" and not rm["extension"], tpl_list
    for tname, tid in (("world.json", "world-building"), ("novel.json", "novel-chapters"), ("relations.json", "relationship-notes"), ("relationship-map.json", "relationship-map")):
        tt = call("POST", "/api/templates/load", {"template": tname, "mode": "all"})["tab"]
        assert tt["id"] == tid, (tname, tt["id"])
        if tid == "novel-chapters":
            assert [f["label"] for f in tt["fields"]] == ["标题", "卷选择", "小说"], tt["fields"]
            vol = next(f for f in tt["fields"] if f["id"] == "volume")
            assert vol["type"] == "group" and vol["hideInView"] is True and vol["options"] == ["第一卷", "第二卷", "第三卷"], vol
            assert [(v["type"], v["name"]) for v in tt["views"]] == [("list", "列表"), ("board", "组")], tt["views"]
            assert tt["defaultView"] == "list" and tt["views"][1]["groupBy"] == "volume", tt
            novel_entries = call("GET", "/api/tabs/novel-chapters/entries")["entries"]
            assert {e["values"].get("volume") for e in novel_entries} == {"第一卷", "第二卷"}, novel_entries
        if tid == "relationship-map":
            assert tt["kind"] == "graph" and len(call("GET", "/api/tabs/relationship-map/entries")["entries"]) == 3
        if tid == "world-building":
            wf = next(f for f in tt["fields"] if f["id"] == "type")
            assert wf["type"] == "group" and wf["hideInView"] is True, wf
        if tid == "relationship-notes":
            sf = next(f for f in tt["fields"] if f["id"] == "stage")
            assert sf["type"] == "group" and sf["hideInView"] is True, sf
    print("templates world/novel/relations/relationship-map ok")

    # tutorial page
    status, html_bytes, ctype = call("GET", f"/tutorial?token={token}", raw=True)
    assert status == 200 and "text/html" in ctype and "如何制作扩展" in html_bytes.decode("utf-8")

    # custom field types: import zip, list, panel file, Python RPC, entry value, delete
    ft_buf = BytesIO()
    with zipfile.ZipFile(ft_buf, "w") as _z:
        root_example = Path(__file__).resolve().parent.parent / "examples" / "custom-field-mood"
        for _n in ("field.json", "panel.html", "main.py"):
            _z.write(root_example / _n, _n)
    ft_res = call("POST", "/api/fieldtypes/import?filename=mood.zip", ft_buf.getvalue())
    assert ft_res["fieldType"]["id"] == "mood" and ft_res["fieldType"]["label"] == "心情"
    boot_ft = call("GET", "/api/bootstrap")
    assert any(x["id"] == "mood" for x in boot_ft["fieldTypes"])
    status, panel, ctype = call("GET", f"/fieldtypes/mood/panel.html?token={token}", raw=True)
    assert b"window.twField" in panel and b"tw-field" in panel and "text/html" in ctype
    frpc = call("POST", "/api/fieldtypes/mood/rpc", {"method": "describe", "params": {"value": {"mood": "开心"}}})
    assert "心情不错" in frpc["result"]["text"], frpc
    cf_tab = call("POST", "/api/tabs", {"tab": {
        "format": "towrite.tab/v1", "version": 1, "id": "cf-test", "name": "拓展字段测试", "kind": "collection",
        "fields": [{"id": "title", "type": "title", "label": "标题"}, {"id": "mood", "type": "x-mood", "label": "心情"}],
        "sections": [], "views": [],
    }})["tab"]
    cfe = call("POST", "/api/tabs/cf-test/entries", {"values": {"title": "今天", "mood": {"mood": "平静"}}})["entry"]
    assert cfe["values"]["mood"]["mood"] == "平静"
    call("DELETE", "/api/fieldtypes/mood")
    assert all(x["id"] != "mood" for x in call("GET", "/api/fieldtypes")["fieldTypes"])
    print("custom field types ok")

    # novel document API: read sample, save formatted blocks, export plain text, create new
    nv = call("GET", "/api/novels/nov_demo0001")["novel"]
    assert nv["format"] == "towrite.novel/v1" and len(nv["blocks"]) == 2, nv
    saved_nv = call("PUT", "/api/novels/nov_demo0001", {"novel": {
        "title": "改过的标题",
        "settings": {"fontSize": 20, "lineHeight": 2, "fontFamily": "sans"},
        "blocks": [{"id": "b1", "type": "h2", "align": "center", "html": "<b>加粗</b><u>下划线</u><span style=\"color:#c0392b;background-color:#f1e3b5;font-size:24px;font-family:'Microsoft YaHei'\">彩色</span>"}],
    }})["novel"]
    assert saved_nv["title"] == "改过的标题" and saved_nv["blocks"][0]["type"] == "h2"
    assert saved_nv["blocks"][0]["align"] == "center" and saved_nv["settings"]["fontSize"] == 20
    status, txt_bytes, ctype = call("GET", "/api/novels/nov_demo0001/export.txt", raw=True)
    txt = txt_bytes.decode("utf-8")
    assert "改过的标题" in txt and "加粗下划线" in txt and "text/plain" in ctype, (txt, ctype)
    # Word .docx export keeps block styles, inline fonts/colors/sizes and Chinese font faces
    status, docx_bytes, ctype = call("GET", "/api/novels/nov_demo0001/export.docx", raw=True)
    assert status == 200 and "wordprocessingml.document" in ctype, ctype
    zf_docx = zipfile.ZipFile(BytesIO(docx_bytes))
    assert zf_docx.testzip() is None and "word/document.xml" in zf_docx.namelist(), zf_docx.namelist()
    docxml = zf_docx.read("word/document.xml").decode("utf-8")
    for needle in ("改过的标题", "<w:b/>", '<w:u w:val="single"/>', 'w:val="center"', 'w:val="C0392B"', 'w:fill="F1E3B5"', 'w:sz w:val="36"', 'w:eastAsia="微软雅黑"', "彩色"):
        assert needle in docxml, (needle, docxml[:600])
    assert 'w:eastAsia="微软雅黑"' in zf_docx.read("word/styles.xml").decode("utf-8")
    new_nv = call("POST", "/api/novels", {"title": "新小说"})["novel"]
    assert new_nv["id"].startswith("nov_") and new_nv["blocks"] == []
    print("novel API ok:", new_nv["id"])

    # tab export/import carries novel documents
    status, payload, _ = call("GET", "/api/tabs/novel-chapters/export?withData=1", raw=True)
    zf = zipfile.ZipFile(BytesIO(payload))
    assert "novels/nov_demo0001.json" in zf.namelist(), zf.namelist()
    call("DELETE", "/api/tabs/novel-chapters")
    (tmp / "novels" / "nov_demo0001.json").unlink()
    imp_tab = call("POST", "/api/tabs/import?mode=all&filename=novel.zip", payload)["tab"]
    assert imp_tab["id"] == "novel-chapters"
    assert call("GET", "/api/novels/nov_demo0001")["novel"]["title"] == "改过的标题"
    novel_entries = call("GET", "/api/tabs/novel-chapters/entries")["entries"]
    assert any((e.get("values") or {}).get("manuscript", {}).get("novelId") == "nov_demo0001" for e in novel_entries)
    print("novel export/import ok")

    # reloading the novel template must not reuse an existing/modified sample novel document
    assert call("GET", "/api/novels/nov_demo0001")["novel"]["title"] == "改过的标题"
    fresh_tpl = call("POST", "/api/templates/load", {"template": "novel.json", "mode": "all"})["tab"]
    fresh_entries = call("GET", f"/api/tabs/{fresh_tpl['id']}/entries")["entries"]
    fresh_nid = fresh_entries[0]["values"]["manuscript"]["novelId"]
    assert fresh_nid != "nov_demo0001", fresh_nid
    fresh_nv = call("GET", f"/api/novels/{fresh_nid}")["novel"]
    assert "雨从傍晚一直下到打烊" in json.dumps(fresh_nv["blocks"], ensure_ascii=False), fresh_nv
    assert call("GET", "/api/novels/nov_demo0001")["novel"]["title"] == "改过的标题"
    print("novel template fresh sample remap ok:", fresh_nid)

    # zero fields / zero sections are allowed
    empty_tab = call("POST", "/api/tabs", {"tab": {
        "format": "towrite.tab/v1", "version": 1, "id": "empty-test", "name": "空选项卡",
        "kind": "collection", "fields": [], "sections": [], "views": [],
    }})["tab"]
    assert empty_tab["fields"] == [] and empty_tab["sections"] == [] and empty_tab["titleField"] is None
    empty_entry = call("POST", "/api/tabs/empty-test/entries", {"values": {}})["entry"]
    assert empty_entry["id"]

    # CSS boxes (nested) + custom titleField (longtext) + nested values
    box_tab = call("POST", "/api/tabs", {"tab": {
        "format": "towrite.tab/v1", "version": 1, "id": "box-test", "name": "盒测试", "kind": "collection",
        "titleField": "lt", "titleAlign": "center",
        "fields": [
            {"id": "title", "type": "title", "label": "标题"},
            {"id": "lt", "type": "longtext", "label": "长标题"},
            {"id": "box", "type": "box", "label": "外层", "span": 2,
             "layout": {"columns": 3, "gap": 12, "padding": 10, "background": "#eee", "border": True, "radius": 8, "showLabel": True},
             "fields": [
                 {"id": "a", "type": "text", "label": "甲", "showInGalleryNote": True},
                 {"id": "inner", "type": "box", "label": "内层", "fields": [
                     {"id": "b", "type": "number", "label": "乙"},
                     {"id": "nv", "type": "novel", "label": "小说"},
                 ]},
             ]},
        ],
        "sections": [{"id": "s1", "title": "分区", "fields": ["title", "box", "lt"]}],
    }})["tab"]
    assert box_tab["titleField"] == "lt" and box_tab["titleAlign"] == "center" and box_tab["fields"][2]["layout"]["columns"] == 3
    be = call("POST", "/api/tabs/box-test/entries", {"values": {"title": "T", "lt": "长标题值", "a": "A", "b": 2}})["entry"]
    be2 = call("PATCH", f"/api/tabs/box-test/entries/{be['id']}", {"values": {"b": 7, "nv": {"novelId": new_nv["id"]}}})["entry"]
    assert be2["values"]["b"] == 7 and be2["values"]["a"] == "A" and be2["values"]["lt"] == "长标题值"
    print("zero fields + CSS boxes/nested values ok")

    # custom x-* view types accepted (view extension interface)
    vtab = call("POST", "/api/tabs", {"tab": {
        "format": "towrite.tab/v1", "version": 1, "id": "view-ext-test", "name": "视图扩展测试", "kind": "collection",
        "fields": [{"id": "title", "type": "title", "label": "标题"}, {"id": "time", "type": "date", "label": "时间"}],
        "sections": [{"id": "s", "title": "内容", "fields": ["title", "time"]}],
        "views": [{"id": "timeline", "type": "x-timeline", "name": "时间线", "dateField": "time", "titleField": "title"}],
        "defaultView": "timeline",
    }})["tab"]
    assert vtab["views"][0]["type"] == "x-timeline" and vtab["views"][0]["dateField"] == "time"
    print("custom x-* view type ok")

    # per-entry hideTitle flag + section showTitle preserved
    be3 = call("PATCH", f"/api/tabs/box-test/entries/{be['id']}", {"hideTitle": True})["entry"]
    assert be3.get("hideTitle") is True
    be4 = call("PATCH", f"/api/tabs/box-test/entries/{be['id']}", {"hideTitle": False})["entry"]
    assert "hideTitle" not in be4

    # spacer layout field: rows clamped 1..30, never chosen as titleField
    sp_tab = call("POST", "/api/tabs", {"tab": {
        "format": "towrite.tab/v1", "version": 1, "id": "spacer-test", "name": "空白测试", "kind": "collection",
        "fields": [{"id": "sp", "type": "spacer", "label": "空白", "rows": 99}],
        "sections": [{"id": "s1", "title": "内容", "fields": ["sp"]}],
    }})["tab"]
    assert sp_tab["fields"][0]["rows"] == 30 and sp_tab["titleField"] is None, sp_tab
    sp_tab["fields"][0]["rows"] = 0
    sp_tab2 = call("PATCH", "/api/tabs/spacer-test", {"tab": sp_tab})["tab"]
    assert sp_tab2["fields"][0]["rows"] == 1, sp_tab2
    print("spacer field schema ok")

    # removed features (table view / remark field) are migrated away from legacy definitions
    legacy = call("POST", "/api/tabs", {"tab": {
        "format": "towrite.tab/v1", "version": 1, "id": "legacy-test", "name": "旧测试", "kind": "collection",
        "fields": [{"id": "title", "type": "title", "label": "标题"}, {"id": "oldnote", "type": "remark", "label": "表格注记"}],
        "sections": [{"id": "s", "title": "内容", "fields": ["title", "oldnote"]}],
        "views": [{"id": "table", "type": "table", "name": "表格", "columns": ["title"]}, {"id": "list", "type": "list", "name": "列表"}],
    }})["tab"]
    assert [f["id"] for f in legacy["fields"]] == ["title"], legacy["fields"]
    assert legacy["sections"][0]["fields"] == ["title"], legacy["sections"]
    assert [(v["type"], v["name"]) for v in legacy["views"]] == [("list", "列表")], legacy["views"]
    assert legacy["defaultView"] == "list"
    print("legacy table view / remark migration ok")

    # dedicated group field: legacy board select migrates to group (hidden by default);
    # normal selects stay selects; board groupBy only accepts group fields
    mig_tab = call("POST", "/api/tabs", {"tab": {
        "format": "towrite.tab/v1", "version": 1, "id": "group-migrate", "name": "分组迁移", "kind": "collection",
        "fields": [
            {"id": "title", "type": "title", "label": "标题"},
            {"id": "stage", "type": "select", "label": "阶段", "options": ["一", "二"]},
            {"id": "kind", "type": "select", "label": "种类", "options": ["A", "B"]},
        ],
        "sections": [{"id": "s", "title": "内容", "fields": ["title", "stage", "kind"]}],
        "views": [{"id": "board", "type": "board", "name": "组", "groupBy": "stage"}],
    }})["tab"]
    sf = next(f for f in mig_tab["fields"] if f["id"] == "stage")
    kf = next(f for f in mig_tab["fields"] if f["id"] == "kind")
    assert sf["type"] == "group" and sf["hideInView"] is True, sf
    assert kf["type"] == "select" and "hideInView" not in kf, kf
    grp_tab = call("POST", "/api/tabs", {"tab": {
        "format": "towrite.tab/v1", "version": 1, "id": "group-defaults", "name": "分组默认", "kind": "collection",
        "fields": [
            {"id": "title", "type": "title", "label": "标题"},
            {"id": "pick", "type": "select", "label": "单选", "options": ["a"]},
            {"id": "g", "type": "group", "label": "分组字段", "options": ["组1"]},
        ],
        "sections": [{"id": "s", "title": "内容", "fields": ["title", "pick", "g"]}],
        "views": [{"id": "board", "type": "board", "name": "组"}],
    }})["tab"]
    gf = next(f for f in grp_tab["fields"] if f["id"] == "g")
    assert gf["hideInView"] is True, gf
    assert grp_tab["views"][0]["groupBy"] == "g", grp_tab["views"]
    bad_gb = call("POST", "/api/tabs", {"tab": {
        "format": "towrite.tab/v1", "version": 1, "id": "group-bad", "name": "坏分组", "kind": "collection",
        "fields": [{"id": "title", "type": "title", "label": "标题"}, {"id": "txt", "type": "text", "label": "文本"}],
        "sections": [{"id": "s", "title": "内容", "fields": ["title", "txt"]}],
        "views": [{"id": "board", "type": "board", "name": "组", "groupBy": "txt"}],
    }}, expect=400)
    assert bad_gb["code"] == "invalid_group_by", bad_gb
    dup_group = call("POST", "/api/tabs", {"tab": {
        "format": "towrite.tab/v1", "version": 1, "id": "group-dup", "name": "双分组", "kind": "collection",
        "fields": [
            {"id": "title", "type": "title", "label": "标题"},
            {"id": "g1", "type": "group", "label": "分组", "options": ["A"]},
            {"id": "g2", "type": "group", "label": "分组", "options": ["B"]},
        ],
        "sections": [{"id": "s", "title": "内容", "fields": ["title", "g1", "g2"]}],
    }}, expect=400)
    assert dup_group["code"] == "duplicate_special_field", dup_group
    # changing a group field to another type with its board reference cleared persists as the new type
    change_tab = call("POST", "/api/tabs", {"tab": {
        "format": "towrite.tab/v1", "version": 1, "id": "group-change", "name": "改类型", "kind": "collection",
        "fields": [
            {"id": "title", "type": "title", "label": "标题"},
            {"id": "g", "type": "group", "label": "分组", "hideInView": True, "options": ["A", "B"]},
        ],
        "sections": [{"id": "s", "title": "内容", "fields": ["title", "g"]}],
        "views": [{"id": "list", "type": "list", "name": "列表", "titleField": "title"}, {"id": "board", "type": "board", "name": "组", "groupBy": "g"}],
        "defaultView": "list",
    }})["tab"]
    defn = call("GET", "/api/tabs/group-change")["tab"]
    gf_change = next(f for f in defn["fields"] if f["id"] == "g")
    gf_change["type"] = "select"
    bv = next(v for v in defn["views"] if v.get("type") == "board")
    bv["groupBy"] = None
    call("PATCH", "/api/tabs/group-change", {"tab": defn})
    changed = call("GET", "/api/tabs/group-change")["tab"]
    changed_g = next(f for f in changed["fields"] if f["id"] == "g")
    changed_bv = next(v for v in changed["views"] if v.get("type") == "board")
    assert changed_g["type"] == "select", changed_g
    assert changed_bv["groupBy"] is None, changed_bv
    print("group field defaults/migration/validation/type-change ok")

    # free-kind tab: every entry can override its own form; title/search/values/history/export follow it
    free_tab = call("POST", "/api/tabs", {"tab": {
        "format": "towrite.tab/v1", "version": 1, "id": "free-forms", "name": "自由表单", "kind": "free",
        "fields": [{"id": "title", "type": "title", "label": "标题"}, {"id": "body", "type": "longtext", "label": "正文"}],
        "sections": [{"id": "basic", "title": "基本信息", "fields": ["title", "body"]}],
        "views": [{"id": "list", "type": "list", "name": "列表"}],
    }})["tab"]
    assert free_tab["kind"] == "free" and free_tab["entryLabel"] == "表单" and free_tab["icon"] == "file", free_tab
    defer = call("POST", "/api/tabs/free-forms/entries", {"values": {"title": "默认表单一", "body": "默认正文"}})["entry"]
    # every new free entry gets its own form snapshot taken from the current tab default
    assert [f["id"] for f in defer["form"]["fields"]] == ["title", "body"], defer.get("form")
    assert defer["form"]["titleAlign"] == "left" and defer["form"]["showEntryTitle"] is True, defer["form"]
    custom_form = {
        "fields": [
            {"id": "headline", "type": "title", "label": "表单标题"},
            {"id": "score", "type": "number", "label": "评分"},
            {"id": "extra", "type": "text", "label": "补充"},
        ],
        "sections": [{"id": "sec-free", "title": "自定义区", "fields": ["headline", "score"]}],
        "titleField": "headline", "titleAlign": "center", "showEntryTitle": False,
    }
    efree = call("POST", "/api/tabs/free-forms/entries", {
        "values": {"headline": "自由标题", "score": 9, "extra": "独特关键词"},
        "form": custom_form,
    })["entry"]
    assert efree["form"]["titleAlign"] == "center" and efree["form"]["showEntryTitle"] is False
    assert [f["id"] for f in efree["form"]["fields"]] == ["headline", "score", "extra"]
    assert set(efree["values"]) == {"headline", "score", "extra"}, efree["values"]
    found = call("GET", "/api/search?q=" + urllib.parse.quote("独特关键词"))["results"]
    assert any(r["entryId"] == efree["id"] and r["title"] == "自由标题" for r in found), found
    # patch form on an existing entry, then values are accepted for fields defined by that form
    switched = call("PATCH", f"/api/tabs/free-forms/entries/{defer['id']}", {"form": custom_form})["entry"]
    assert switched["form"]["titleField"] == "headline", switched["form"]
    patched = call("PATCH", f"/api/tabs/free-forms/entries/{defer['id']}", {"values": {"score": 7, "headline": "改过的标题"}})["entry"]
    assert patched["values"]["score"] == 7 and patched["values"]["headline"] == "改过的标题", patched["values"]
    assert patched["values"]["body"] == "默认正文"  # old value kept
    # history snapshot restores the previous form too (snapshot is taken before the new form is applied)
    form_b = json.loads(json.dumps(custom_form))
    form_b["fields"][1]["label"] = "评分（新）"
    call("PATCH", f"/api/tabs/free-forms/entries/{efree['id']}", {"form": form_b})
    hist_free = call("GET", f"/api/tabs/free-forms/entries/{efree['id']}/history")["history"]
    assert hist_free, "expected a form snapshot"
    snap_id = sorted(hist_free, key=lambda h: h["snapshot"])[-1]["snapshot"]
    restored_free = call("POST", f"/api/tabs/free-forms/entries/{efree['id']}/history/{snap_id}/restore", {})["entry"]
    assert restored_free["form"]["fields"][1]["label"] == "评分", restored_free["form"]
    # editing the free tab default form never changes existing entries; it only seeds new entries.
    edefault = call("POST", "/api/tabs/free-forms/entries", {"values": {"title": "快照条目", "body": "快照正文"}})["entry"]
    old_default_form = json.loads(json.dumps(edefault["form"]))
    legacy_file = tmp / "data" / "free-forms" / "e-legacy.json"
    legacy_file.write_text(json.dumps({
        "id": "e-legacy", "createdAt": "2026-01-01T00:00:00.000Z", "updatedAt": "2026-01-01T00:00:00.000Z",
        "favorite": False, "values": {"title": "旧版条目", "body": "旧版正文"},
    }, ensure_ascii=False), encoding="utf-8")
    new_def = {
        "format": "towrite.tab/v1", "version": 1, "id": "free-forms", "name": "自由表单", "kind": "free",
        "icon": "file", "entryLabel": "表单",
        "fields": [{"id": "title", "type": "title", "label": "新标题字段"}, {"id": "note", "type": "text", "label": "新增说明"}],
        "sections": [{"id": "basic", "title": "新的基础", "fields": ["title", "note"]}],
        "titleField": "title", "coverField": None, "subtitleFields": [],
        "titleAlign": "right", "showEntryTitle": False,
        "views": [{"id": "list", "type": "list", "name": "列表", "titleField": "title", "subtitleFields": [], "metaFields": []}],
        "defaultView": "list",
    }
    updated_free_tab = call("PATCH", "/api/tabs/free-forms", {"tab": new_def})["tab"]
    assert updated_free_tab["showEntryTitle"] is False and updated_free_tab["titleAlign"] == "right", updated_free_tab
    after_default = call("GET", f"/api/tabs/free-forms/entries/{edefault['id']}")["entry"]
    assert after_default["form"] == old_default_form, after_default["form"]
    assert after_default["values"] == {"title": "快照条目", "body": "快照正文"} and "_orphans" not in after_default, after_default
    legacy_frozen = call("GET", "/api/tabs/free-forms/entries/e-legacy")["entry"]
    assert [f["id"] for f in legacy_frozen["form"]["fields"]] == ["title", "body"], legacy_frozen.get("form")
    assert legacy_frozen["values"]["body"] == "旧版正文" and "_orphans" not in legacy_frozen, legacy_frozen
    after_custom = call("GET", f"/api/tabs/free-forms/entries/{efree['id']}")["entry"]
    assert [f["id"] for f in after_custom["form"]["fields"]] == ["headline", "score", "extra"], after_custom["form"]
    assert any(r["entryId"] == edefault["id"] for r in call("GET", "/api/search?q=" + urllib.parse.quote("快照正文"))["results"])
    e_new_default = call("POST", "/api/tabs/free-forms/entries", {"values": {"title": "新默认条目", "note": "新说明"}})["entry"]
    assert [f["id"] for f in e_new_default["form"]["fields"]] == ["title", "note"], e_new_default["form"]
    assert e_new_default["form"]["titleAlign"] == "right" and e_new_default["form"]["showEntryTitle"] is False, e_new_default["form"]
    assert any(r["entryId"] == e_new_default["id"] for r in call("GET", "/api/search?q=" + urllib.parse.quote("新说明"))["results"])
    assert any(r["entryId"] == efree["id"] for r in call("GET", "/api/search?q=" + urllib.parse.quote("独特关键词"))["results"])
    print("free tab default form edit does not affect existing entries ok")
    # form override is rejected for non-free kinds
    bad = call("PATCH", "/api/tabs/oc-archive/entries/oc-linwu", {"form": custom_form}, expect=400)
    assert bad["code"] == "invalid_kind", bad
    bad_create = call("POST", "/api/tabs/oc-archive/entries", {"values": {}, "form": custom_form}, expect=400)
    assert bad_create["code"] == "invalid_kind", bad_create
    # export with data + import keeps per-entry forms
    status, payload, ctype = call("GET", "/api/tabs/free-forms/export?withData=1", raw=True)
    copy_free = call("POST", "/api/tabs/import?mode=all&filename=free.zip&saveTemplate=0", payload)["tab"]
    copy_entries = call("GET", f"/api/tabs/{copy_free['id']}/entries")["entries"]
    copy_efree = next(x for x in copy_entries if x["id"] == efree["id"])
    assert copy_efree["form"]["fields"][0]["id"] == "headline", copy_efree.get("form")
    # window-close beacon can save a pending entry-form edit
    form_c = json.loads(json.dumps(custom_form))
    form_c["titleAlign"] = "right"
    wc_form = call("POST", "/api/window-close", {"saves": [
        {"kind": "entry_form", "tabId": "free-forms", "entryId": efree["id"], "form": form_c},
    ]})
    assert wc_form["ok"] is True and len(wc_form["saved"]) == 1, wc_form
    assert call("GET", f"/api/tabs/free-forms/entries/{efree['id']}")["entry"]["form"]["titleAlign"] == "right"
    # resetting a free entry copies the CURRENT tab default into its own form (no live inheritance)
    reset_free = call("PATCH", f"/api/tabs/free-forms/entries/{efree['id']}", {"form": None})["entry"]
    assert [f["id"] for f in reset_free["form"]["fields"]] == ["title", "note"], reset_free.get("form")
    assert reset_free["form"]["titleAlign"] == "right" and reset_free["form"]["showEntryTitle"] is False, reset_free["form"]
    assert "form" in reset_free
    call("POST", "/api/page-alive", {})
    print("free-kind form overrides ok")

    # extension tab creation scaffolds four empty files; empty panel shows "打开资源管理器编辑" button
    ext_tab = call("POST", "/api/tabs", {"tab": {
        "format": "towrite.tab/v1", "version": 1, "id": "ext-scaffold", "name": "空白扩展", "kind": "extension",
        "ui": {"entry": "panel.html"}, "backend": {"entry": "main.py", "timeoutMs": 5000},
    }})["tab"]
    assert ext_tab["kind"] == "extension"
    edir = tmp / "extensions" / "ext-scaffold"
    names = sorted(p.name for p in edir.iterdir())
    assert names == sorted(["panel.html", "style.css", "app.js", "main.py"]), names
    assert all((edir / n).read_bytes() == b"" for n in names)
    status, panel_html, _ = call("GET", "/ext/ext-scaffold/panel.html", raw=True)
    ph = panel_html.decode("utf-8")
    assert status == 200 and "打开资源管理器编辑" in ph and "请在扩展目录里添加" not in ph and "__bridge.js" in ph, ph[:300]
    # reveal endpoint opens extensions/<tabId>
    opened_ext = []
    orig_open_folder = server_mod.open_folder_in_file_manager
    server_mod.open_folder_in_file_manager = lambda p: opened_ext.append(str(p))
    try:
        rv_ext = call("POST", "/api/extensions/ext-scaffold/reveal", {})
    finally:
        server_mod.open_folder_in_file_manager = orig_open_folder
    assert rv_ext["ok"] is True and opened_ext == [str(edir.resolve())], (rv_ext, opened_ext)
    # test sample package tests/example.ocpack.zip imports, materializes and runs Python backend
    example_zip = Path(__file__).resolve().parent / "example.ocpack.zip"
    imp_ext = call("POST", "/api/tabs/import?mode=all&filename=example.ocpack.zip&saveTemplate=0", example_zip.read_bytes())["tab"]
    assert imp_ext["kind"] == "extension" and imp_ext["name"] == "扩展示例", imp_ext
    idir = tmp / "extensions" / imp_ext["id"]
    for n in ("panel.html", "style.css", "app.js", "main.py"):
        assert (idir / n).is_file() and (idir / n).stat().st_size > 0, n
    call("POST", f"/api/extensions/{imp_ext['id']}/enable", {"enabled": True})
    ext_rpc = call("POST", f"/api/extensions/{imp_ext['id']}/rpc", {"method": "greet", "params": {"name": "测试"}})
    assert "测试" in ext_rpc["result"]["message"], ext_rpc
    print("extension scaffold + example ocpack ok")

    # open workspace folder endpoint (mock OS launcher in tests)
    opened_paths = []
    orig_open_folder = server_mod.open_folder_in_file_manager
    server_mod.open_folder_in_file_manager = lambda p: opened_paths.append(str(p))
    try:
        rv = call("POST", "/api/workspace/reveal", {})
    finally:
        server_mod.open_folder_in_file_manager = orig_open_folder
    assert rv["ok"] is True and opened_paths == [str(ws.root)], (rv, opened_paths, str(ws.root))
    print("workspace reveal ok")

    # deleting a built-in template hides it from this workspace's list
    call("DELETE", "/api/templates/world.json")
    assert all(t["id"] != "world.json" for t in call("GET", "/api/templates")["templates"])

    # manual view order prefs: dedupe/sanitize, persists, accepts empty list
    call("PATCH", "/api/workspace", {"uiPrefs": {"oc-archive": {"view": "list", "sort": "manual", "favOnly": False, "order": ["e1", "e2", "e1", "", 7, "x" * 200]}}})
    b_order = call("GET", "/api/bootstrap")["workspace"]["uiPrefs"]["oc-archive"]
    assert b_order["sort"] == "manual" and b_order["order"] == ["e1", "e2", "x" * 120], b_order
    call("PATCH", "/api/workspace", {"uiPrefs": {"oc-archive": {"order": []}}})
    assert call("GET", "/api/bootstrap")["workspace"]["uiPrefs"]["oc-archive"]["order"] == []
    # deleting a tab also drops its view prefs and clears lastTabId if it pointed there
    call("POST", "/api/tabs", {"tab": {"format": "towrite.tab/v1", "version": 1, "id": "prefs-del-test", "name": "临时", "kind": "collection", "fields": [], "sections": []}})
    call("PATCH", "/api/workspace", {"uiPrefs": {"prefs-del-test": {"view": "list", "sort": "manual", "order": ["a"]}}, "lastTabId": "prefs-del-test"})
    call("DELETE", "/api/tabs/prefs-del-test")
    ws_del = call("GET", "/api/bootstrap")["workspace"]
    assert "prefs-del-test" not in ws_del["uiPrefs"] and ws_del["lastTabId"] is None, ws_del
    print("uiPrefs manual order ok")

    # sidebar nested tab tree: sanitize, derive tabOrder/tab list order, create appends, delete removes
    for tid, nm in (("tree-tab-1", "树一"), ("tree-tab-2", "树二")):
        call("POST", "/api/tabs", {"tab": {"format": "towrite.tab/v1", "version": 1, "id": tid, "name": nm,
                                           "kind": "collection", "fields": [], "sections": []}})
    call("PATCH", "/api/workspace", {"sidebarTree": [
        {"type": "group", "id": "grp-a", "name": "小说分组", "collapsed": False, "children": [
            {"type": "tab", "tabId": "tree-tab-1"},
            {"type": "group", "id": "grp-b", "name": "子分组", "collapsed": True, "children": [
                {"type": "tab", "tabId": "tree-tab-2"},
                {"type": "tab", "tabId": "tree-tab-2"},
            ]},
            {"type": "tab", "tabId": "no-such-tab"},
        ]},
        {"type": "tab", "tabId": "tree-tab-1"},
    ]})
    bt = call("GET", "/api/bootstrap")
    tree = bt["workspace"]["sidebarTree"]
    assert tree[0]["type"] == "group" and tree[0]["id"] == "grp-a" and tree[0]["name"] == "小说分组", tree
    kids = tree[0]["children"]
    assert kids[0] == {"type": "tab", "tabId": "tree-tab-1"}, kids
    assert kids[1]["type"] == "group" and kids[1]["id"] == "grp-b" and kids[1]["collapsed"] is True, kids[1]
    assert kids[1]["children"] == [{"type": "tab", "tabId": "tree-tab-2"}], kids[1]["children"]
    flat = []

    def _walk(nodes):
        for n in nodes:
            if n["type"] == "tab":
                flat.append(n["tabId"])
            else:
                _walk(n["children"])

    _walk(tree)
    assert flat[:2] == ["tree-tab-1", "tree-tab-2"] and len(flat) == len(set(flat)), flat
    assert bt["workspace"]["tabOrder"] == flat, (bt["workspace"]["tabOrder"], flat)
    assert [t["id"] for t in bt["tabs"]] == flat
    # creating a tab appends it to the root of an existing tree; deleting a nested tab removes its node
    call("POST", "/api/tabs", {"tab": {"format": "towrite.tab/v1", "version": 1, "id": "tree-tab-3", "name": "树三",
                                       "kind": "collection", "fields": [], "sections": []}})
    bt2 = call("GET", "/api/bootstrap")
    assert bt2["workspace"]["sidebarTree"][-1] == {"type": "tab", "tabId": "tree-tab-3"}, bt2["workspace"]["sidebarTree"]
    assert bt2["workspace"]["tabOrder"][-1] == "tree-tab-3"
    call("DELETE", "/api/tabs/tree-tab-2")
    bt3 = call("GET", "/api/bootstrap")
    flat3 = []

    def _walk3(nodes):
        for n in nodes:
            if n["type"] == "tab":
                flat3.append(n["tabId"])
            else:
                _walk3(n["children"])

    _walk3(bt3["workspace"]["sidebarTree"])
    assert "tree-tab-2" not in flat3 and "tree-tab-1" in flat3, flat3
    assert any(n.get("id") == "grp-b" for n in bt3["workspace"]["sidebarTree"][0]["children"]), bt3["workspace"]["sidebarTree"]
    for tid in ("tree-tab-1", "tree-tab-3"):
        call("DELETE", f"/api/tabs/{tid}")
    # resetting to an empty patch array produces a flat tree for all remaining tabs
    call("PATCH", "/api/workspace", {"sidebarTree": []})
    flat_reset = call("GET", "/api/bootstrap")["workspace"]["sidebarTree"]
    assert all(n.get("type") == "tab" for n in flat_reset) and len(flat_reset) > 0, flat_reset
    print("sidebar tab tree sanitize/order/create/delete ok")

    # window close saves pending edits, schedules shutdown; page-alive cancels (reload case)
    call("PATCH", "/api/tabs/oc-archive/entries/oc-linwu", {"values": {"identity": "旧书店老板"}})
    wc = call("POST", "/api/window-close", {"saves": [
        {"kind": "entry", "tabId": "oc-archive", "entryId": "oc-linwu", "values": {"identity": "在雨夜修补旧书"}},
        {"kind": "novel", "novelId": "nov_demo0001", "doc": {"title": "关闭时保存的标题", "settings": {"fontSize": 18},
         "blocks": [{"id": "b1", "type": "p", "align": "left", "html": "关闭窗口保存"}]}},
    ]})
    assert wc["ok"] is True and len(wc["saved"]) == 2, wc
    assert call("GET", "/api/tabs/oc-archive/entries/oc-linwu")["entry"]["values"]["identity"] == "在雨夜修补旧书"
    assert call("GET", "/api/novels/nov_demo0001")["novel"]["title"] == "关闭时保存的标题"
    call("POST", "/api/page-alive", {})
    print("window-close save + cancel ok")

    # backup before clearing
    bk = call("POST", "/api/backup", {})["backup"]
    assert (tmp / "backups" / bk["name"]).exists()

    # clear workspace removes all content but keeps meta name/theme/backups
    call("PATCH", "/api/workspace", {"name": "清空测试工作区", "theme": "dark"})
    cleared = call("POST", "/api/workspace/clear", {})
    assert cleared["ok"] is True
    boot_after = call("GET", "/api/bootstrap")
    assert boot_after["tabs"] == [] and boot_after["fieldTypes"] == []
    assert boot_after["workspace"]["name"] == "清空测试工作区" and boot_after["workspace"]["theme"] == "dark"
    assert boot_after["workspace"]["sidebarTree"] == [], boot_after["workspace"]
    assert not any((tmp / "tabs").glob("*.json")) and not any((tmp / "novels").glob("*.json"))
    assert (tmp / "backups" / bk["name"]).exists()
    print("clear workspace ok")

    # WorkspaceRegistry: unique-name rename and deleting all workspaces -> current None
    from towrite.workspaces import WorkspaceRegistry
    rhome = Path(tempfile.mkdtemp(prefix="tw-reg-"))
    reg = WorkspaceRegistry(rhome)
    first = reg.current_item()
    second = reg.create("第二工作区")
    try:
        reg.rename(second["id"], first["name"])
        raise AssertionError("duplicate workspace rename should fail")
    except ValueError:
        pass
    renamed = reg.rename(second["id"], "改名后的工作区")
    assert renamed["name"] == "改名后的工作区"
    second_meta = json.loads((Path(second["path"]) / "workspace.json").read_text(encoding="utf-8"))
    assert second_meta["name"] == "改名后的工作区"
    reg.delete(second["id"])
    reg.delete(first["id"])
    assert reg.items == [] and reg.current is None and reg.current_item() is None
    # re-open registry with zero workspaces stays empty (does not recreate default)
    reg2 = WorkspaceRegistry(rhome)
    assert reg2.items == [] and reg2.current is None
    print("workspace registry rename/delete/zero ok")

    srv.shutdown()
    srv.server_close()
    print("ALL BACKEND SMOKE TESTS PASSED")


if __name__ == "__main__":
    import urllib.parse
    main()

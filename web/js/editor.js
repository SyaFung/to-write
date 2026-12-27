// Tab editor: 3-column visual builder + JSON mode.
import { api, downloadBlob } from "./api.js";
import { h, ic, clear, toast, confirmDialog, debounce } from "./ui.js";
import { store } from "./context.js";
import { refreshBootstrap } from "./data.js";
import { FIELD_TYPE_META, BASIC_TYPES, MEDIA_TYPES, ADVANCED_TYPES, BUILTIN_PRESETS, presetToField, newFieldOfType, fieldTypeMeta, isKnownFieldType, customTypeId, customFieldType } from "./presets.js";
import { renderFieldEditor } from "./fields.js";

let overlay = null;
let S = null; // editor state

const clone = (v) => JSON.parse(JSON.stringify(v));
const isLayout = (t) => t === "section" || t === "note" || t === "box" || t === "spacer";
const isBox = (t) => t === "box";
const isValueType = (t) => !["section", "note", "box", "formula", "spacer"].includes(t);
const TITLEABLE_TYPES = ["title", "text", "longtext", "richtext"];
const GALLERY_NOTE_TYPES = new Set(["text", "longtext", "richtext", "number", "rating", "progress", "select", "group", "multiselect", "date", "boolean", "color", "link", "formula", "novel"]);

function defaultBoxLayout() {
  return { columns: 2, gap: 16, padding: 16, background: "", border: true, radius: 12, showLabel: false };
}

function normalizeLayout(layout) {
  const base = defaultBoxLayout();
  const src = layout && typeof layout === "object" ? layout : {};
  const cols = Number(src.columns ?? base.columns);
  base.columns = Math.min(4, Math.max(1, Number.isFinite(cols) ? Math.round(cols) : 2));
  for (const k of ["gap", "padding", "radius"]) {
    const v = Number(src[k] ?? base[k]);
    base[k] = Number.isFinite(v) ? Math.min(k === "radius" ? 48 : 64, Math.max(0, Math.round(v))) : base[k];
  }
  base.background = typeof src.background === "string" ? src.background : "";
  base.border = src.border !== undefined ? !!src.border : true;
  base.showLabel = !!src.showLabel;
  return base;
}

function walkAll(fields, fn) {
  for (const f of fields || []) {
    if (!f || typeof f !== "object") continue;
    fn(f);
    if (f.type === "box") walkAll(f.fields || [], fn);
  }
}
function allDeepFields(fields) {
  const out = [];
  walkAll(fields, (f) => out.push(f));
  return out;
}
function leafDeepFields(fields) {
  const out = [];
  walkAll(fields, (f) => { if (f.type !== "box") out.push(f); });
  return out;
}
function findFieldDeepIn(fields, id) {
  for (const f of fields || []) {
    if (!f) continue;
    if (f.id === id) return f;
    if (f.type === "box") {
      const hit = findFieldDeepIn(f.fields || [], id);
      if (hit) return hit;
    }
  }
  return null;
}
function findFieldDeep(id) { return S ? findFieldDeepIn(S.draft.fields, id) : null; }
function containsField(box, id) {
  if (!box || box.type !== "box") return false;
  return !!findFieldDeepIn(box.fields || [], id);
}
function boxAncestorsOf(fid, fields = S.draft.fields, acc = []) {
  for (const f of fields || []) {
    if (!f) continue;
    if (f.id === fid) return acc;
    if (f.type === "box") {
      const hit = boxAncestorsOf(fid, f.fields || [], [...acc, f]);
      if (hit) return hit;
    }
  }
  return null;
}
function allBoxes(fields = S.draft.fields) {
  return allDeepFields(fields).filter((f) => f.type === "box");
}

function findFieldContext(fid, d = S.draft) {
  for (const sec of d.sections || []) {
    const ids = Array.isArray(sec.fields) ? sec.fields : [];
    for (let i = 0; i < ids.length; i++) {
      const f = d.fields.find((x) => x.id === ids[i]);
      if (!f) continue;
      if (f.id === fid) return { field: f, container: ids, index: i, kind: "section", section: sec, box: null };
      if (f.type === "box") {
        const hit = searchBox(f.fields || [], fid, sec, f);
        if (hit) return hit;
      }
    }
  }
  for (const f of d.fields || []) {
    if (!f) continue;
    if (f.id === fid) return { field: f, container: null, index: d.fields.indexOf(f), kind: "unplaced", section: null, box: null };
    // (unplaced top-level fields live only in draft.fields; up/down is disabled for them)
    if (f.type === "box") {
      const hit = searchBox(f.fields || [], fid, null, f);
      if (hit) return hit;
    }
  }
  return null;

  function searchBox(fields, targetId, section, parentBox) {
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i];
      if (!f) continue;
      if (f.id === targetId) return { field: f, container: fields, index: i, kind: "box", section, box: parentBox };
      if (f.type === "box") {
        const hit = searchBox(f.fields || [], targetId, section, f);
        if (hit) return hit;
      }
    }
    return null;
  }
}

function defaultValueFor(f) {
  if (f.default !== undefined) return clone(f.default);
  switch (f.type) {
    case "multiselect": case "gallery": case "repeater": case "relation": return [];
    case "table": return { columns: f.columns?.length ? [...f.columns] : ["列 1", "列 2"], rows: [] };
    case "boolean": return false;
    case "rating": return 0;
    case "progress": return 0;
    case "image": case "display": case "file": case "audio": return null;
    default: return "";
  }
}

function syncBoardGroupViews(d) {
  const leaves = leafDeepFields(d.fields);
  const groups = leaves.filter((f) => f.type === "group");
  const groupIds = new Set(groups.map((f) => f.id));
  const fallback = groups[0]?.id || null;
  for (const v of d.views || []) {
    if (!v || v.type !== "board") continue;
    if (!v.groupBy || !groupIds.has(v.groupBy)) v.groupBy = fallback;
  }
}

function ensurePreviewDefaults(d, pv) {
  for (const f of leafDeepFields(d.fields)) {
    if (["section", "note", "formula"].includes(f.type)) continue;
    if (pv[f.id] === undefined) pv[f.id] = defaultValueFor(f);
  }
}

function normalizeDraft(def) {
  const d = clone(def);
  d.format = "towrite.tab/v1"; d.version = 1;
  if (!["left", "center", "right"].includes(d.titleAlign)) d.titleAlign = "left";
  const rawFields = Array.isArray(d.fields) ? d.fields : [];
  const normField = (f, depth = 0) => {
    if (!f || typeof f !== "object") return null;
    if (f.type === "box") {
      f.fields = Array.isArray(f.fields) ? f.fields.map((c) => normField(c, depth + 1)).filter(Boolean) : [];
      f.layout = normalizeLayout(f.layout);
      if (f.span === undefined) f.span = 2;
    } else {
      if (!["section", "note", "formula", "spacer"].includes(f.type) && f.span === undefined) f.span = 1;
      if (f.type === "title" && f.span === undefined) f.span = 2;
      if (f.type === "spacer") {
        if (f.span === undefined) f.span = 2;
        const rr = Number(f.rows); f.rows = Number.isFinite(rr) ? Math.max(1, Math.min(30, Math.round(rr))) : 1;
      }
    }
    return f;
  };
  d.fields = rawFields.map((f) => normField(f)).filter(Boolean);
  const topIds = new Set(d.fields.map((f) => f.id));

  if (Array.isArray(d.sections)) {
    d.sections = d.sections.filter((s) => s && typeof s === "object");
  } else {
    d.sections = d.fields.length ? [{ id: "basic", title: "基本信息", fields: d.fields.map((f) => f.id) }] : [];
  }
  const usedSecIds = new Set();
  d.sections.forEach((s, i) => {
    if (!s.id || usedSecIds.has(s.id)) {
      let n = i + 1;
      while (usedSecIds.has("sec_" + n)) n++;
      s.id = "sec_" + n;
    }
    usedSecIds.add(s.id);
    s.title = s.title || "未命名分区";
    s.fields = [...new Set((Array.isArray(s.fields) ? s.fields : []).filter((x) => topIds.has(x)))];
    if (s.showTitle === undefined) s.showTitle = s.hideTitle !== undefined ? !s.hideTitle : true;
    delete s.hideTitle;
  });

  const leaves = leafDeepFields(d.fields);
  const leafIds = new Set(leaves.map((f) => f.id));
  d.views = Array.isArray(d.views) && d.views.length ? d.views : [
    { id: "gallery", type: "gallery", name: "画廊", titleField: null, coverField: null, subtitleFields: [], cardFields: [], aspect: "3:4", columns: "auto" },
    { id: "list", type: "list", name: "列表", titleField: null, subtitleFields: [], metaFields: [] },
  ];
  d.defaultView = d.defaultView && d.views.some((v) => v.id === d.defaultView) ? d.defaultView : d.views[0].id;

  const dedTitle = leaves.find((f) => f.type === "title");
  const dedDisplay = leaves.find((f) => f.type === "display");
  if (!d.titleField || !leafIds.has(d.titleField)) {
    d.titleField = dedTitle?.id || leaves.find((f) => ["text", "longtext", "richtext"].includes(f.type))?.id || null;
  }
  if (!d.coverField || !leafIds.has(d.coverField)) {
    d.coverField = dedDisplay?.id || null;
  }
  d.subtitleFields = (Array.isArray(d.subtitleFields) ? d.subtitleFields : []).filter((x) => leafIds.has(x));
  if (!d.presets || typeof d.presets !== "object") d.presets = {};
  syncBoardGroupViews(d);
  return d;
}

function uniqueId(base, taken) {
  let s = String(base || "field").toLowerCase().replace(/[^a-z0-9_-]+/g, "_").replace(/^[^a-z0-9]+/, "");
  if (!s) s = "field";
  s = s.slice(0, 48);
  if (!taken.has(s)) return s;
  let i = 2;
  while (taken.has(s + "_" + i)) i++;
  return s + "_" + i;
}

export function isEditorOpen() { return !!overlay; }

export function collectEditorClosePayload() {
  if (!S || !S.dirty || S.mode === "json") return null;
  try {
    if (S.closePayload) return S.closePayload(clone(S.draft));
    return { isNew: !!S.isNew, tab: clone(S.draft) };
  } catch (_) { return null; }
}

export function closeTabEditor(force = false) {
  if (!overlay) return;
  if (!force && S?.dirty) {
    confirmDialog({ title: "放弃未保存的修改？", message: `当前${S?.contextLabel || "选项卡"}的改动还没有保存。`, confirmText: "放弃", cancelText: "继续编辑", danger: true }).then((ok) => { if (ok) closeTabEditor(true); });
    return;
  }
  overlay.remove(); overlay = null; S = null;
}

export function openTabEditor({ draft, isNew = false, sampleValues = null, heading = "", saveLabel = "", contextLabel = "", notice = "", showViews = true, onSave = null, closePayload = null, exportName = "" }) {
  if (overlay) closeTabEditor(true);
  const d = normalizeDraft(draft);
  const pv = sampleValues ? clone(sampleValues) : {};
  ensurePreviewDefaults(d, pv);
  const firstField = d.fields[0];
  S = {
    draft: d, isNew, dirty: false,
    heading, saveLabel, contextLabel: contextLabel || "选项卡", notice, showViews, onSave, closePayload, exportName,
    selectedId: firstField?.id || null,
    addTarget: null,
    paletteTab: "basic", mode: "visual",
    previewValues: pv, jsonText: "", jsonError: "",
    multi: false, checked: new Set(), collapsedSections: new Set(),
  };
  S.addTarget = autoAddTarget();
  S.histIndex = 0;
  S.hist = [{ key: JSON.stringify(editorSnapshot()), snap: editorSnapshot(), at: 0, kind: "init" }];
  buildOverlay();
  renderAll();
}

function editorSnapshot() {
  return { draft: clone(S.draft), selectedId: S.selectedId, addTarget: S.addTarget };
}

function recordEditorHistory(kind = "edit") {
  if (!S) return;
  const snap = editorSnapshot();
  const key = JSON.stringify(snap);
  if (!Array.isArray(S.hist) || !S.hist.length) {
    S.hist = [{ key, snap, at: 0, kind: "init" }];
    S.histIndex = 0;
    return;
  }
  if (S.hist[S.histIndex] && S.hist[S.histIndex].key === key) return;
  const now = Date.now();
  const entry = { key, snap, at: now, kind };
  if (S.histIndex < S.hist.length - 1) S.hist = S.hist.slice(0, S.histIndex + 1);
  const tip = S.hist[S.histIndex];
  if (tip && S.histIndex > 0 && now - tip.at < 650) {
    entry.kind = tip.kind || kind;
    S.hist[S.histIndex] = entry;
  } else {
    S.hist.push(entry);
    if (S.hist.length > 120) S.hist.shift();
    S.histIndex = S.hist.length - 1;
  }
}

function markDirty(kind = "edit") {
  if (!S) return;
  S.dirty = true;
  recordEditorHistory(kind);
}

function applyEditorSnapshot(snap) {
  if (!S || !snap) return;
  S.draft = clone(snap.draft);
  S.selectedId = snap.selectedId;
  S.addTarget = snap.addTarget || null;
  S.dirty = true;
  S.multi = false;
  S.checked.clear();
  S.mode = "visual";
  S.jsonError = "";
  ensurePreviewDefaults(S.draft, S.previewValues);
  renderAll();
}

export function editorUndo() {
  if (!S || !overlay || S.mode === "json" || S.histIndex <= 0) return;
  S.histIndex -= 1;
  applyEditorSnapshot(S.hist[S.histIndex].snap);
}

export function editorRedo() {
  if (!S || !overlay || S.mode === "json" || !S.hist || S.histIndex >= S.hist.length - 1) return;
  S.histIndex += 1;
  applyEditorSnapshot(S.hist[S.histIndex].snap);
}

function buildOverlay() {
  overlay = h("div", { class: "editor-overlay" });
  document.body.appendChild(overlay);
  renderAll();
}

function renderAll() {
  if (!overlay || !S) return;
  clear(overlay);
  const d = S.draft;
  const ctx = S.contextLabel || "选项卡";
  const title = h("span", { class: "et-title", text: S.heading || (S.isNew ? `新建${ctx} · ${d.name || "未命名"}` : `编辑${ctx} · ${d.name || "未命名"}`) });
  const top = h("div", { class: "editor-top" },
    h("span", { class: "tab-ico", style: { width: "30px", height: "30px", borderRadius: "9px", display: "inline-flex", alignItems: "center", justifyContent: "center", background: "var(--accent-soft)", color: "var(--accent)" } }, ic(d.icon || "layers", 17)),
    title,
    h("span", { class: "badge", style: { background: "var(--success-soft)", color: "var(--success)" }, text: "实时预览" }),
    h("span", { class: "et-spacer" }),
    h("button", { class: "icon-btn", type: "button", title: "撤销 (Ctrl+Z)", "aria-label": "撤销", disabled: S.mode === "json" || S.histIndex <= 0, on: { click: () => editorUndo() } }, ic("undo", 17)),
    h("button", { class: "icon-btn", type: "button", title: "重做 (Ctrl+Y)", "aria-label": "重做", disabled: S.mode === "json" || S.histIndex >= S.hist.length - 1, on: { click: () => editorRedo() } }, ic("redo", 17)),
    h("button", { class: "btn ghost", on: { click: () => {
      if (S.mode === "json") { applyJsonAndSwitch(); }
      else { S.jsonText = JSON.stringify(S.draft, null, 2); S.jsonError = ""; S.mode = "json"; renderCenter(); }
    } } }, S.mode === "json" ? "退出 JSON" : "JSON 模式"),
    h("button", { class: "btn ghost", on: { click: () => closeTabEditor() } }, "取消"),
    h("button", { class: "btn", on: { click: exportDraft } }, ic("download", 15), "导出 JSON"),
    h("button", { class: "btn primary", on: { click: saveEditor } }, S.saveLabel || "保存"));
  const body = h("div", { class: "editor-body" });
  const leftEl = renderLeft(); leftEl.id = "ed-left";
  const rightEl = renderRight(); rightEl.id = "ed-right";
  body.append(leftEl, h("div", { class: "ed-center", id: "ed-center" }), rightEl);
  const noticeEl = S.notice ? h("div", { class: "ed-notice", role: "note" }, ic("info", 15), h("span", { text: S.notice })) : null;
  overlay.append(top, ...(noticeEl ? [noticeEl] : []), body);
  renderCenter();
}

function mountLeft() {
  const old = overlay?.querySelector("#ed-left");
  if (!old) return;
  const n = renderLeft(); n.id = "ed-left"; old.replaceWith(n);
}
function mountRight() {
  const old = overlay?.querySelector("#ed-right");
  if (!old) return;
  const n = renderRight(); n.id = "ed-right"; old.replaceWith(n);
}

/* ------------------------------------------------------------------ left structure */
function nextSectionId() {
  const ids = new Set(S.draft.sections.map((s) => s.id));
  let i = 1;
  while (ids.has("sec_" + i)) i++;
  return "sec_" + i;
}

function autoAddTarget(d = S.draft, fid = S.selectedId) {
  const ctx = fid ? findFieldContext(fid, d) : null;
  if (ctx) {
    if (ctx.kind === "box" && ctx.box) return "box:" + ctx.box.id;
    if (ctx.field.type === "box") return "box:" + ctx.field.id;
    if (ctx.section) return "section:" + ctx.section.id;
    if (d.sections.length) return "section:" + d.sections[d.sections.length - 1].id;
    return "__new__";
  }
  return d.sections.length ? "section:" + d.sections[d.sections.length - 1].id : "__new__";
}

function syncAddTarget() {
  const d = S.draft;
  const t = S.addTarget;
  if (typeof t === "string" && t.startsWith("box:")) {
    const box = findFieldDeep(t.slice(4));
    if (box && box.type === "box") return t;
  }
  if (typeof t === "string" && t.startsWith("section:")) {
    if (d.sections.some((s) => s.id === t.slice(8))) return t;
  }
  if (t === "__new__" && !d.sections.length) return t;
  S.addTarget = autoAddTarget();
  return S.addTarget;
}

function targetOptions() {
  const d = S.draft;
  const opts = d.sections.map((s) => ({ value: "section:" + s.id, label: `分区：${s.title || "未命名分区"}` }));
  for (const b of allBoxes()) {
    opts.push({ value: "box:" + b.id, label: `CSS 盒：${b.label || b.id}（${b.id}）` });
  }
  if (!opts.length) opts.push({ value: "__new__", label: "新分区（添加字段时自动创建）" });
  return opts;
}

function resolveAddTarget() {
  const d = S.draft;
  const t = syncAddTarget();
  if (t.startsWith("box:")) {
    const box = findFieldDeep(t.slice(4));
    if (box && box.type === "box") {
      if (!Array.isArray(box.fields)) box.fields = [];
      return { container: box.fields, box, section: findFieldContext(box.id)?.section || null, kind: "box" };
    }
  }
  if (t.startsWith("section:")) {
    const sec = d.sections.find((s) => s.id === t.slice(8));
    if (sec) {
      if (!Array.isArray(sec.fields)) sec.fields = [];
      return { container: sec.fields, box: null, section: sec, kind: "section" };
    }
  }
  // New section: place any unplaced top-level fields into it too
  const sec = { id: nextSectionId(), title: "基本信息", fields: d.fields.map((f) => f.id) };
  d.sections.push(sec);
  S.addTarget = "section:" + sec.id;
  return { container: sec.fields, box: null, section: sec, kind: "section" };
}

const BUILTIN_VIEW_LABELS = { gallery: "画廊", list: "列表", board: "组" };

function makeDefaultEditorView(d, type) {
  const used = new Set((d.views || []).map((v) => v.id));
  let id = type, n = 2;
  while (used.has(id)) id = `${type}${n++}`;
  if (type === "gallery") {
    return { id, type: "gallery", name: "画廊", coverField: d.coverField ?? null, titleField: d.titleField ?? null,
      subtitleFields: [...(d.subtitleFields || [])], cardFields: [], aspect: "3:4", columns: "auto" };
  }
  if (type === "list") {
    return { id, type: "list", name: "列表", titleField: d.titleField ?? null,
      subtitleFields: [...(d.subtitleFields || [])], metaFields: [] };
  }
  const gf = leafDeepFields(d.fields).find((f) => f.type === "group");
  return { id, type: "board", name: "组", groupBy: gf?.id || null, cardFields: [] };
}

function renderViewChooser(d) {
  if (!S.showViews || d.kind === "page" || d.kind === "graph") return null;
  if (!Array.isArray(d.views)) d.views = [];
  const removeViewType = (type) => {
    const remaining = d.views.filter((v) => v.type !== type);
    if (!remaining.length) { toast("至少保留一个显示视图"); mountLeft(); return; }
    d.views = remaining;
    if (!d.views.some((x) => x.id === d.defaultView)) d.defaultView = d.views[0].id;
    markDirty(); mountLeft();
  };
  const toggleBuiltin = (type, on) => {
    if (on) {
      if (!d.views.some((v) => v.type === type)) {
        const v = makeDefaultEditorView(d, type);
        d.views.push(v);
        if (!d.defaultView || !d.views.some((x) => x.id === d.defaultView)) d.defaultView = v.id;
      }
      markDirty(); mountLeft();
      return;
    }
    removeViewType(type);
  };
  const checks = [];
  for (const type of ["gallery", "list", "board"]) {
    const existing = d.views.find((v) => v.type === type);
    const label = existing?.name || BUILTIN_VIEW_LABELS[type];
    checks.push(h("label", { class: "ed-view-check", title: `在选项卡顶部显示“${label}”视图` },
      h("input", { type: "checkbox", checked: !!existing, on: { change: (e) => toggleBuiltin(type, e.target.checked) } }),
      h("span", { text: label })));
  }
  for (const v of [...d.views]) {
    if (BUILTIN_VIEW_LABELS[v.type]) continue;
    checks.push(h("label", { class: "ed-view-check", title: `自定义视图：${v.type}` },
      h("input", { type: "checkbox", checked: true, on: { change: (e) => {
        if (e.target.checked) return;
        const remaining = d.views.filter((x) => x.id !== v.id);
        if (!remaining.length) { toast("至少保留一个显示视图"); mountLeft(); return; }
        d.views = remaining;
        if (!d.views.some((x) => x.id === d.defaultView)) d.defaultView = d.views[0].id;
        markDirty(); mountLeft();
      } } }),
      h("span", { text: v.name || v.type })));
  }
  const defSel = h("select", {
    class: "ed-view-default-select", "aria-label": "默认视图", title: "打开选项卡时默认使用的视图",
    on: { change: (e) => { d.defaultView = e.target.value; markDirty(); } },
  }, d.views.map((v) => h("option", { value: v.id, selected: d.defaultView === v.id }, v.name || BUILTIN_VIEW_LABELS[v.type] || v.type)));
  return h("div", { class: "ed-views-panel" },
    h("div", { class: "ed-views-head", text: "显示的视图" }),
    h("div", { class: "ed-views-checks" }, checks),
    h("div", { class: "ed-views-default" },
      h("span", { class: "ed-views-default-label", text: "默认视图" }), defSel));
}

function renderLeft() {
  const d = S.draft;
  const wrap = h("div", { class: "ed-panel ed-left" });
  wrap.append(h("h3", {}, h("span", { text: "结构" }),
    h("button", { type: "button", class: "btn tiny ghost", on: { click: () => toggleMulti() } }, S.multi ? "退出多选" : "多选删除")));
  wrap.append(h("label", { class: "check-row ed-tab-option", title: "只影响打开条目后的查看页标题，不影响外部视图" },
    h("input", { type: "checkbox", checked: d.showEntryTitle !== false, on: { change: (e) => { d.showEntryTitle = e.target.checked; markDirty(); } } }), "打开条目后显示标题"));
  wrap.append(h("div", { class: "ed-title-align-row" },
    h("span", { class: "small faint", text: "条目标题对齐" }),
    h("div", { class: "seg", style: { flex: "1" } },
      [["left", "靠左"], ["center", "居中"], ["right", "靠右"]].map(([v, lab]) =>
        h("button", { type: "button", class: (d.titleAlign || "left") === v ? "active" : "", on: { click: () => { d.titleAlign = v; markDirty(); mountLeft(); schedulePreview(); } } }, lab)))));
  const viewPanel = renderViewChooser(d);
  if (viewPanel) wrap.append(viewPanel);
  const secWrap = h("div");
  const takenSec = new Set(d.sections.map((s) => s.id));
  void takenSec;

  const buildRow = (f, container, idx, depth, section, parentBox) => {
    const fid = f.id;
    const checked = S.multi && S.checked.has(fid);
    const box = f.type === "box";
    const row = h("div", {
      class: "ed-field-row" + (S.selectedId === fid && !S.multi ? " selected" : "") + (checked ? " checked" : "") + (depth > 0 ? " ed-box-child" : ""),
      dataset: { fid }, draggable: S.multi ? "false" : "true",
      style: depth > 0 ? { marginLeft: depth * 14 + "px" } : null,
      on: {
        click: () => { if (S.multi) { toggleChecked(fid, !S.checked.has(fid)); drawSections(); } else selectField(fid); },
        dragstart: (e) => { e.dataTransfer.setData("text/field-id", fid); e.dataTransfer.effectAllowed = "move"; e.stopPropagation(); },
        dragover: (e) => { e.preventDefault(); e.stopPropagation(); row.classList.add("drag-over"); },
        dragleave: () => row.classList.remove("drag-over"),
        drop: (e) => {
          e.preventDefault(); e.stopPropagation(); row.classList.remove("drag-over");
          const src = e.dataTransfer.getData("text/field-id");
          if (!src || src === fid) return;
          if (box) moveFieldIntoBox(src, fid);
          else moveFieldRelative(src, fid);
        },
      },
    },
      S.multi ? h("input", { type: "checkbox", checked, "aria-label": "选择字段", on: { click: (e) => e.stopPropagation(), change: (e) => { toggleChecked(fid, e.target.checked); drawSections(); } } }) : h("span", { class: "drag" }, ic("grip", 14)),
      h("span", { class: "efi", text: fieldTypeMeta(f.type)?.short || "?" }),
      h("span", { class: "efname", text: f.label || f.id }),
      h("span", { class: "eftype", text: fieldTypeMeta(f.type)?.label || f.type }),
      S.multi ? null : h("span", { class: "mini-btns" },
        h("button", { type: "button", class: "mini-btn", title: "上移", disabled: !container || idx <= 0, on: { click: (e) => { e.stopPropagation(); moveFieldBy(fid, -1); } } }, ic("arrow-up", 12)),
        h("button", { type: "button", class: "mini-btn", title: "下移", disabled: !container || idx >= container.length - 1, on: { click: (e) => { e.stopPropagation(); moveFieldBy(fid, 1); } } }, ic("arrow-down", 12)),
        h("button", { type: "button", class: "mini-btn danger", title: "删除字段", on: { click: (e) => { e.stopPropagation(); removeField(fid); } } }, ic("x", 12))));
    if (!box) return [row];
    const kids = Array.isArray(f.fields) ? f.fields : [];
    const childrenBox = h("div", { class: "ed-box-children" });
    if (!kids.length) {
      childrenBox.append(h("div", { class: "ed-box-empty", text: "空 CSS 盒：选中此盒后，在下方“添加到”里保持此盒，再添加字段。" }));
    } else {
      kids.forEach((child, ci) => {
        if (!child) return;
        for (const el of buildRow(child, kids, ci, depth + 1, section, f)) childrenBox.append(el);
      });
    }
    return [row, childrenBox];
  };

  const drawSections = () => {
    clear(secWrap);
    d.sections.forEach((sec, si) => {
      const secLabel = sec.title || "未命名分区";
      const collapsed = !!(S.collapsedSections && S.collapsedSections.has(sec.id));
      const secEl = h("div", { class: "ed-section" + (collapsed ? " collapsed" : "") });
      const collapseBtn = h("button", {
        type: "button", class: "mini-btn ed-sec-collapse",
        title: collapsed ? "展开分区" : "收起分区",
        "aria-label": `${collapsed ? "展开分区" : "收起分区"}：${secLabel}`,
        "aria-expanded": collapsed ? "false" : "true",
        on: { click: (e) => { e.stopPropagation(); toggleEditorSectionCollapsed(sec.id); } },
      }, ic("chevron-down", 13));
      const titleInput = h("input", { type: "text", value: sec.title || "", placeholder: "分区标题", "aria-label": "分区标题", on: { input: (e) => { sec.title = e.target.value; markDirty(); schedulePreview(); } } });
      const head = h("div", { class: "ed-section-head" }, collapseBtn, titleInput,
        h("label", { class: "ed-sec-toggle", title: "在条目页显示这个分区的标题" },
          h("input", { type: "checkbox", checked: sec.showTitle !== false, on: { change: (e) => { sec.showTitle = e.target.checked; markDirty(); drawSections(); schedulePreview(); } } }), h("span", { text: "标题" })),
        h("button", { type: "button", class: "mini-btn", title: "分区上移", disabled: si === 0, on: { click: () => { if (si === 0) return; [d.sections[si - 1], d.sections[si]] = [d.sections[si], d.sections[si - 1]]; markDirty(); drawSections(); schedulePreview(); } } }, ic("arrow-up", 13)),
        h("button", { type: "button", class: "mini-btn", title: "分区下移", disabled: si === d.sections.length - 1, on: { click: () => { if (si >= d.sections.length - 1) return; [d.sections[si + 1], d.sections[si]] = [d.sections[si], d.sections[si + 1]]; markDirty(); drawSections(); schedulePreview(); } } }, ic("arrow-down", 13)),
        h("button", { type: "button", class: "mini-btn danger", title: "删除分区", on: { click: () => removeSection(sec.id) } }, ic("trash", 13)));
      // clicking the section head selects this section as the add target
      head.addEventListener("click", (e) => { if (e.target === titleInput || e.target.closest(".ed-sec-collapse")) return; S.addTarget = "section:" + sec.id; });
      titleInput.addEventListener("focus", () => { S.addTarget = "section:" + sec.id; });
      secEl.append(head);
      if (collapsed) {
        secWrap.appendChild(secEl);
        return;
      }
      const fwrap = h("div", { class: "ed-section-fields" });
      if (!sec.fields.length) fwrap.append(h("div", { class: "faint small", style: { padding: "10px 12px" }, text: "这个分区还没有字段。从下方添加。" }));
      sec.fields.forEach((fid, fi) => {
        const f = d.fields.find((x) => x.id === fid);
        if (!f) return;
        for (const el of buildRow(f, sec.fields, fi, 0, sec, null)) fwrap.append(el);
      });
      secEl.append(fwrap);
      secEl.addEventListener("dragover", (e) => { if (e.target === secEl || e.target === fwrap) e.preventDefault(); });
      secEl.addEventListener("drop", (e) => {
        if (e.target !== secEl && e.target !== fwrap) return;
        e.preventDefault(); e.stopPropagation();
        const src = e.dataTransfer.getData("text/field-id");
        if (src) moveFieldToSectionEnd(src, sec.id);
      });
      secWrap.appendChild(secEl);
    });

    // Unplaced top-level fields (e.g. after deleting their section)
    const placed = new Set(d.sections.flatMap((s) => s.fields || []));
    const unplaced = d.fields.filter((f) => !placed.has(f.id));
    if (unplaced.length) {
      const uEl = h("div", { class: "ed-unplaced" });
      uEl.append(h("div", { class: "ed-unplaced-title", text: "未分区字段（拖到上方分区即可加入）" }));
      unplaced.forEach((f, ui) => {
        for (const el of buildRow(f, null, ui, 0, null, null)) uEl.append(el);
      });
      uEl.addEventListener("dragover", (e) => { e.preventDefault(); });
      uEl.addEventListener("drop", (e) => {
        e.preventDefault(); e.stopPropagation();
        const src = e.dataTransfer.getData("text/field-id");
        if (src) moveFieldToUnplaced(src);
      });
      secWrap.appendChild(uEl);
    }
    if (!d.sections.length && !d.fields.length) {
      secWrap.appendChild(h("div", { class: "faint small", style: { padding: "14px 4px" }, text: "还没有分区和字段。从下方添加字段，或先添加一个分区。" }));
    }
    const c = wrap.querySelector(".ed-multi-count"); if (c) c.textContent = `已选 ${S.checked.size} 个字段`;
    const db = wrap.querySelector(".ed-multi-del"); if (db) db.disabled = !S.checked.size;
  };
  drawSections();
  wrap.append(secWrap);
  if (S.multi) {
    wrap.append(h("div", { class: "ed-multi-bar" },
      h("span", { class: "small ed-multi-count", text: `已选 ${S.checked.size} 个字段` }),
      h("span", { style: { flex: "1" } }),
      h("button", { type: "button", class: "btn tiny", on: { click: () => { S.multi = false; S.checked.clear(); mountLeft(); } } }, "取消"),
      h("button", { type: "button", class: "btn tiny danger ed-multi-del", disabled: !S.checked.size, on: { click: () => deleteChecked() } }, "删除所选")));
  }
  wrap.append(h("div", { class: "ed-add-section-row" },
    h("button", { type: "button", class: "ed-add-section", on: { click: () => addSection() } }, "＋ 添加分区")));

  // palette
  const pal = h("div", { class: "ed-palette" });
  pal.append(h("h3", {}, "添加字段"));
  const opts = targetOptions();
  let curTarget = syncAddTarget();
  if (!opts.some((o) => o.value === curTarget)) { S.addTarget = opts[0].value; curTarget = S.addTarget; }
  const targetSel = h("select", { class: "ed-add-target", "aria-label": "添加到", on: { change: (e) => { S.addTarget = e.target.value; } } },
    opts.map((o) => h("option", { value: o.value, selected: o.value === curTarget }, o.label)));
  pal.append(h("div", { class: "ed-add-target-row" }, h("span", { class: "small faint", text: "添加到" }), targetSel));
  const seg = h("div", { class: "seg" },
    [["basic", "基础类型"], ["advanced", "高级"], ["presets", "常用预设"], ["custom", "拓展"]].map(([k, lab]) =>
      h("button", { type: "button", class: S.paletteTab === k ? "active" : "", on: { click: () => { S.paletteTab = k; renderAll(); } } }, lab)));
  pal.append(seg);
  const grid = h("div", { class: "palette-grid" });
  if (S.paletteTab === "custom") {
    const box = h("div", { class: "ext-palette" });
    const fileInput = h("input", { type: "file", accept: ".json,.zip,application/json,application/zip", style: { display: "none" } });
    fileInput.addEventListener("change", async () => {
      const file = fileInput.files && fileInput.files[0];
      fileInput.value = "";
      if (!file) return;
      try {
        const r = await api.importFieldType(file);
        await refreshBootstrap();
        S.paletteTab = "custom";
        renderAll();
        toast(`已导入字段类型「${r.fieldType?.label || ""}」`);
      } catch (e) { toast(e.message || "导入失败", "error", 4200); }
    });
    const importBtn = h("button", { type: "button", class: "btn small ext-import-btn", on: { click: () => fileInput.click() } }, ic("upload", 14), "导入自定义字段类型");
    box.append(h("div", { class: "ext-import-row" }, importBtn, fileInput));
    const fts = store.fieldTypes || [];
    if (!fts.length) {
      box.append(h("div", { class: "faint small", style: { padding: "10px 2px" }, text: "还没有导入拓展字段类型。导入后可以在这里点击添加到表单。" }));
    } else {
      const list = h("div", { class: "ext-type-list" });
      for (const ft of fts) {
        list.append(h("div", { class: "ext-type-item" },
          h("button", { type: "button", class: "palette-chip ext-type-chip", title: ft.description || ft.label, on: { click: () => addCustomType(ft) } }, `${ft.icon || "拓"} ${ft.label}`),
          h("button", { type: "button", class: "mini-btn danger", title: "删除这个拓展字段类型", on: { click: () => removeCustomFieldType(ft) } }, ic("trash", 12))));
      }
      box.append(list);
    }
    grid.append(box);
  } else if (S.paletteTab === "presets") {
    const box = h("div", { style: { width: "100%" } });
    for (const g of ["人物", "世界", "写作"]) {
      const items = BUILTIN_PRESETS.filter((p) => p.group === g);
      box.append(h("div", { class: "faint small", style: { margin: "8px 0 5px", fontWeight: "600" }, text: g }));
      box.append(h("div", { class: "palette-grid" }, items.map((p) =>
        h("button", { type: "button", class: "palette-chip", title: fieldTypeMeta(p.type)?.label, on: { click: () => addPreset(p) } }, p.label))));
    }
    grid.append(box);
  } else {
    const types = S.paletteTab === "basic" ? [...BASIC_TYPES, ...MEDIA_TYPES] : ADVANCED_TYPES;
    types.forEach((t) => grid.append(h("button", { type: "button", class: "palette-chip", title: FIELD_TYPE_META[t]?.desc, on: { click: () => addType(t) } }, FIELD_TYPE_META[t]?.label || t)));
  }
  pal.append(grid);
  wrap.append(pal);
  return wrap;
}

function toggleEditorSectionCollapsed(sid) {
  if (!S) return;
  if (!(S.collapsedSections instanceof Set)) S.collapsedSections = new Set();
  if (S.collapsedSections.has(sid)) S.collapsedSections.delete(sid);
  else S.collapsedSections.add(sid);
  const old = overlay?.querySelector("#ed-left");
  const top = old?.scrollTop || 0;
  mountLeft();
  const next = overlay?.querySelector("#ed-left");
  if (next) next.scrollTop = top;
}

function addSection() {
  const d = S.draft;
  const id = nextSectionId();
  d.sections.push({ id, title: "新分区", fields: [] });
  S.collapsedSections?.delete?.(id);
  S.addTarget = "section:" + id;
  markDirty(); renderAll();
}

async function removeSection(sid) {
  const d = S.draft;
  const idx = d.sections.findIndex((s) => s.id === sid);
  if (idx < 0) return;
  const sec = d.sections[idx];
  const fieldIds = [...(sec.fields || [])];
  if (fieldIds.length) {
    const ok = await confirmDialog({
      title: `删除分区“${sec.title || "未命名分区"}”及其中 ${fieldIds.length} 个字段？`,
      message: "分区下的字段会一并删除（包括 CSS 盒内的字段）；原始数据会保留在隐藏区，可随时恢复。",
      confirmText: "删除分区和字段", cancelText: "取消", danger: true,
    });
    if (!ok) return;
  }
  d.sections.splice(idx, 1);
  S.collapsedSections?.delete?.(sid);
  if (fieldIds.length) removeFields(fieldIds);
  if (S.addTarget === "section:" + sid) S.addTarget = autoAddTarget();
  markDirty(); renderAll();
}

function selectField(fid) {
  if (!findFieldDeep(fid)) return;
  S.selectedId = fid;
  S.addTarget = autoAddTarget();
  mountLeft(); mountRight();
}

function hasType(type, exceptId) {
  return leafDeepFields(S.draft.fields).some((f) => f.type === type && f.id !== exceptId);
}

function specialGuard(type, exceptId) {
  if (type === "title" && hasType("title", exceptId)) { toast(`每个${S.contextLabel || "选项卡"}只能设置一个“标题”字段`); return false; }
  if (type === "display" && hasType("display", exceptId)) { toast(`每个${S.contextLabel || "选项卡"}只能设置一个“展示图”字段`); return false; }
  if (type === "group" && hasType("group", exceptId)) { toast(`每个${S.contextLabel || "选项卡"}只能设置一个“分组”字段`); return false; }
  return true;
}

function afterSpecialAdd(f) {
  const d = S.draft;
  if (f.type === "title") {
    const hasTf = d.titleField && leafDeepFields(d.fields).some((x) => x.id === d.titleField);
    if (!hasTf) d.titleField = f.id;
  }
  if (f.type === "display") {
    const hasCf = d.coverField && leafDeepFields(d.fields).some((x) => x.id === d.coverField);
    if (!hasCf) d.coverField = f.id;
  }
}

function toggleChecked(fid, force) {
  const f = findFieldDeep(fid);
  const on = force === undefined ? !S.checked.has(fid) : !!force;
  if (on) S.checked.add(fid); else S.checked.delete(fid);
  if (f && f.type === "box") {
    for (const d of allDeepFields(f.fields || [])) {
      if (on) S.checked.add(d.id); else S.checked.delete(d.id);
    }
  }
}

function toggleMulti() {
  S.multi = !S.multi;
  S.checked.clear();
  mountLeft();
}

async function deleteChecked() {
  const ids = [...S.checked];
  if (!ids.length) { toast("请先勾选要删除的字段"); return; }
  const ok = await confirmDialog({ title: `删除所选的 ${ids.length} 个字段？`, message: "盒内字段会一并删除；原值会保留在隐藏区，可随时恢复。", confirmText: "删除所选", cancelText: "取消", danger: true });
  if (!ok) return;
  removeFields(ids);
  S.multi = false; S.checked.clear();
  markDirty(); renderAll();
}

function placeNewField(f) {
  const d = S.draft;
  const target = resolveAddTarget();
  if (target.kind === "box") {
    // box children live only inside the box's own fields array (draft.fields stays top-level)
    target.container.push(f);
  } else {
    d.fields.push(f);
    target.container.push(f.id);
  }
  return target;
}

function boxTargetDepthBlocked() {
  const targetPreview = syncAddTarget();
  if (!targetPreview.startsWith("box:")) return false;
  const targetBox = findFieldDeep(targetPreview.slice(4));
  return !!(targetBox && targetBox.type === "box" && boxAncestorsOf(targetBox.id).length >= 1);
}

function addPreset(p) {
  if (!specialGuard(p.type)) return;
  if (p.type === "box" && boxTargetDepthBlocked()) { toast("CSS 盒最多嵌套两层"); return; }
  const d = S.draft;
  const taken = new Set(allDeepFields(d.fields).map((f) => f.id));
  const f = presetToField(p);
  f.id = uniqueId(f.id, taken);
  if (f.type === "box" && !Array.isArray(f.fields)) f.fields = [];
  placeNewField(f);
  afterSpecialAdd(f);
  S.selectedId = f.id;
  ensurePreviewDefaults(d, S.previewValues);
  if (f.type === "box") S.addTarget = "box:" + f.id;
  markDirty(); renderAll();
}

function addCustomType(ft) {
  const type = "x-" + ft.id;
  const d = S.draft;
  const taken = new Set(allDeepFields(d.fields).map((f) => f.id));
  const f = newFieldOfType(type, uniqueId("x_" + ft.id, taken));
  placeNewField(f);
  afterSpecialAdd(f);
  S.selectedId = f.id;
  ensurePreviewDefaults(d, S.previewValues);
  markDirty(); renderAll();
}

async function removeCustomFieldType(ft) {
  const type = "x-" + ft.id;
  const used = allDeepFields(S.draft.fields).filter((f) => f.type === type).length;
  const ok = await confirmDialog({
    title: `删除拓展字段类型“${ft.label}”？`,
    message: used ? `当前选项卡有 ${used} 个字段正在使用它；删除后这些字段会显示“未安装”提示。` : "删除后仍可重新导入。",
    confirmText: "删除", cancelText: "取消", danger: true,
  });
  if (!ok) return;
  try {
    const r = await api.deleteFieldType(ft.id);
    store.fieldTypes = r.fieldTypes || (store.fieldTypes || []).filter((t) => t.id !== ft.id);
    await refreshBootstrap();
    renderAll();
    toast("已删除字段类型");
  } catch (e) { toast(e.message || "删除失败", "error"); }
}

function addType(type) {
  if (!specialGuard(type)) return;
  if (type === "box" && boxTargetDepthBlocked()) { toast("CSS 盒最多嵌套两层"); return; }
  const d = S.draft;
  const taken = new Set(allDeepFields(d.fields).map((f) => f.id));
  const id = uniqueId(type, taken);
  const f = newFieldOfType(type, id);
  placeNewField(f);
  afterSpecialAdd(f);
  syncBoardGroupViews(d);
  S.selectedId = f.id;
  ensurePreviewDefaults(d, S.previewValues);
  if (type === "box") S.addTarget = "box:" + f.id;
  markDirty(); renderAll();
}

function cleanupRefsAfterRemoval(removedIds) {
  const d = S.draft;
  const leaves = leafDeepFields(d.fields);
  const ids = new Set(leaves.map((f) => f.id));
  const left = leaves.map((f) => f.id);
  const dedTitle = leaves.find((f) => f.type === "title")?.id || null;
  const dedDisplay = leaves.find((f) => f.type === "display")?.id || null;
  const pickTitle = () => dedTitle || leaves.find((f) => ["text", "longtext", "richtext"].includes(f.type))?.id || null;
  for (const v of d.views || []) {
    if (v.titleField && !ids.has(v.titleField)) v.titleField = d.titleField && ids.has(d.titleField) ? d.titleField : pickTitle();
    if (v.coverField && !ids.has(v.coverField)) v.coverField = dedDisplay;
    if (v.thumbnailField && !ids.has(v.thumbnailField)) v.thumbnailField = null;
    for (const k of ["subtitleFields", "cardFields", "metaFields", "columns"]) if (Array.isArray(v[k])) v[k] = v[k].filter((x) => ids.has(x));
  }
  syncBoardGroupViews(d);
  if (!d.titleField || !ids.has(d.titleField)) d.titleField = pickTitle();
  if (!d.coverField || !ids.has(d.coverField)) d.coverField = dedDisplay;
  d.subtitleFields = (d.subtitleFields || []).filter((x) => ids.has(x));
  void left; void removedIds;
}

function removeFields(ids) {
  const d = S.draft;
  const removeSet = new Set();
  const collect = (f) => {
    if (!f) return;
    removeSet.add(f.id);
    if (f.type === "box") (f.fields || []).forEach(collect);
  };
  for (const id of ids) {
    const f = findFieldDeepIn(d.fields, id);
    if (f) collect(f);
  }
  const prune = (arr) => {
    const out = [];
    for (const f of arr || []) {
      if (!f || removeSet.has(f.id)) continue;
      if (f.type === "box") f.fields = prune(f.fields || []);
      out.push(f);
    }
    return out;
  };
  d.fields = prune(d.fields);
  for (const s of d.sections) s.fields = (s.fields || []).filter((id) => !removeSet.has(id));
  cleanupRefsAfterRemoval(removeSet);
  if (removeSet.has(S.selectedId)) S.selectedId = d.fields[0]?.id || null;
  for (const id of removeSet) delete S.previewValues[id];
  S.checked.clear();
}

async function removeField(fid) {
  const f = findFieldDeep(fid);
  if (!f) return;
  const name = f.label || f.id;
  const ok = await confirmDialog({
    title: `删除字段“${name}”？`,
    message: f.type === "box" ? "盒子以及盒内的字段都会一并删除；原值会保留在隐藏区，可随时恢复。" : "原值会保留在隐藏区，可随时恢复。",
    confirmText: "删除字段", cancelText: "取消", danger: true,
  });
  if (!ok) return;
  removeFields([fid]);
  markDirty(); renderAll();
}

function moveFieldBy(fid, dir) {
  const ctx = findFieldContext(fid);
  if (!ctx || !ctx.container) return;
  const j = ctx.index + dir;
  if (j < 0 || j >= ctx.container.length) return;
  [ctx.container[ctx.index], ctx.container[j]] = [ctx.container[j], ctx.container[ctx.index]];
  markDirty(); renderAll();
}

function removeIdFromSections(fid) {
  for (const sec of S.draft.sections) sec.fields = (sec.fields || []).filter((id) => id !== fid);
}

function boxDepthRejectForInsertingBox(targetCtx) {
  if (targetCtx.kind === "box" && targetCtx.box) return boxAncestorsOf(targetCtx.box.id).length >= 1;
  return false;
}

function moveFieldRelative(srcId, targetId) {
  const d = S.draft;
  const sctx = findFieldContext(srcId);
  if (!sctx) return;
  if (srcId === targetId) return;
  const field = sctx.field;
  if (field.type === "box" && containsField(field, targetId)) { toast("不能把 CSS 盒移进它自己"); return; }
  const tBefore = findFieldContext(targetId);
  if (!tBefore) return;
  if (field.type === "box" && boxDepthRejectForInsertingBox(tBefore)) { toast("CSS 盒最多嵌套两层"); return; }
  const targetKind = tBefore.kind;
  // detach from source container
  if (sctx.kind === "section") sctx.container.splice(sctx.index, 1);
  else if (sctx.kind === "box") sctx.container.splice(sctx.index, 1);
  else d.fields = d.fields.filter((x) => x !== field);
  removeIdFromSections(field.id);
  if (targetKind === "box") {
    d.fields = d.fields.filter((x) => x !== field);
    const t2 = findFieldContext(targetId);
    if (t2 && t2.kind === "box") t2.container.splice(t2.index, 0, field);
    else d.fields.push(field);
  } else if (targetKind === "section") {
    if (!d.fields.includes(field)) d.fields.push(field);
    const t2 = findFieldContext(targetId);
    if (t2 && t2.kind === "section") t2.container.splice(t2.index, 0, field.id);
  } else {
    // target is an unplaced top-level field: keep/move field into top-level list
    if (!d.fields.includes(field)) d.fields.push(field);
  }
  markDirty(); renderAll();
}

function moveFieldToSectionEnd(srcId, secId) {
  const d = S.draft;
  const sctx = findFieldContext(srcId);
  const sec = d.sections.find((s) => s.id === secId);
  if (!sctx || !sec) return;
  const field = sctx.field;
  if (sctx.kind === "section" && sctx.section?.id === secId && sec.fields[sec.fields.length - 1] === srcId) return;
  if (sctx.kind === "section") sctx.container.splice(sctx.index, 1);
  else if (sctx.kind === "box") sctx.container.splice(sctx.index, 1);
  else d.fields = d.fields.filter((x) => x !== field);
  removeIdFromSections(field.id);
  if (!d.fields.includes(field)) d.fields.push(field);
  const targetSec = d.sections.find((s) => s.id === secId);
  if (targetSec && !targetSec.fields.includes(field.id)) targetSec.fields.push(field.id);
  markDirty(); renderAll();
}

function moveFieldIntoBox(srcId, boxId) {
  const d = S.draft;
  const sctx = findFieldContext(srcId);
  const box = findFieldDeep(boxId);
  if (!sctx || !box || box.type !== "box") return;
  if (srcId === boxId) return;
  const field = sctx.field;
  if (field.type === "box" && containsField(field, boxId)) { toast("不能把 CSS 盒移进它自己"); return; }
  if (field.type === "box" && boxAncestorsOf(boxId).length >= 1) { toast("CSS 盒最多嵌套两层"); return; }
  if (sctx.kind === "box" && sctx.box?.id === boxId && sctx.index === (box.fields || []).length - 1) return;
  if (sctx.kind === "section") sctx.container.splice(sctx.index, 1);
  else if (sctx.kind === "box") sctx.container.splice(sctx.index, 1);
  else d.fields = d.fields.filter((x) => x !== field);
  removeIdFromSections(field.id);
  d.fields = d.fields.filter((x) => x !== field);
  if (!Array.isArray(box.fields)) box.fields = [];
  box.fields.push(field);
  markDirty(); renderAll();
}

function moveFieldToUnplaced(srcId) {
  const d = S.draft;
  const sctx = findFieldContext(srcId);
  if (!sctx) return;
  if (sctx.kind === "unplaced") return;
  const field = sctx.field;
  if (sctx.kind === "section") sctx.container.splice(sctx.index, 1);
  else if (sctx.kind === "box") {
    sctx.container.splice(sctx.index, 1);
    if (!d.fields.includes(field)) d.fields.push(field);
  }
  removeIdFromSections(field.id);
  markDirty(); renderAll();
}

/* ------------------------------------------------------------------ center */
const schedulePreview = debounce(() => { renderCenter(); }, 120);

function unplacedTopFields(d = S.draft) {
  const placed = new Set((d.sections || []).flatMap((s) => s.fields || []));
  return (d.fields || []).filter((f) => !placed.has(f.id));
}

function renderCenter() {
  const host = overlay?.querySelector("#ed-center");
  if (!host) return;
  clear(host);
  if (S.mode === "json") {
    const ta = h("textarea", { spellcheck: "false", "aria-label": "选项卡 JSON" }, S.jsonText || JSON.stringify(S.draft, null, 2));
    ta.addEventListener("input", () => { S.jsonText = ta.value; });
    const err = S.jsonError ? h("div", { class: "ed-json-error", text: S.jsonError }) : null;
    host.append(h("div", { class: "ed-center-top" }, h("span", { text: "JSON 模式" }), h("span", { class: "seg", style: { padding: "2px" } },
      h("button", { type: "button", on: { click: applyJsonAndSwitch } }, "校验并应用"), h("button", { type: "button", on: { click: () => { S.mode = "visual"; S.jsonError = ""; renderAll(); } } }, "返回可视化"))), err,
      h("div", { class: "ed-json-wrap" }, ta));
    return;
  }
  const d = S.draft;
  host.append(h("div", { class: "ed-center-top" }, h("span", { text: "条目表单预览" }), h("span", { text: "整行 / 双列" })));
  const paper = h("div", { class: "ed-preview-paper" });
  const previewH2 = h("h2", { text: `新建${d.entryLabel || "条目"} · 预览` });
  previewH2.style.textAlign = ["left", "center", "right"].includes(d.titleAlign) ? d.titleAlign : "left";
  paper.append(previewH2);
  const grid = h("div", { class: "field-grid", style: { display: "block" } });
  const renderPreviewSection = (title, flds, showTitle = true) => {
    if (!flds.length) return;
    const secBox = h("div", { style: { marginBottom: "20px" } });
    if (showTitle) secBox.append(h("div", { class: "sub-section-title", style: { marginBottom: "10px", paddingBottom: "6px", borderBottom: "1px solid var(--line)" }, text: title || "未命名分区" }));
    const inner = h("div", { class: "field-grid" });
    for (const f of flds) {
      const block = renderFieldEditor(f, S.previewValues[f.id], {
        tab: d, entry: { values: S.previewValues }, values: S.previewValues, showLabel: true, preview: true,
        onChangeField: (fid, val) => { S.previewValues[fid] = val; },
      });
      inner.appendChild(block);
    }
    secBox.appendChild(inner);
    grid.appendChild(secBox);
  };
  for (const sec of d.sections) {
    const flds = (sec.fields || []).map((fid) => d.fields.find((f) => f.id === fid)).filter(Boolean);
    renderPreviewSection(sec.title, flds, sec.showTitle !== false);
  }
  const unplaced = unplacedTopFields(d);
  if (unplaced.length) renderPreviewSection(d.sections.length ? "其他字段" : "内容", unplaced);
  if (!allDeepFields(d.fields).length) grid.appendChild(h("div", { class: "empty-state", style: { padding: "30px 10px" } }, h("h3", { text: "还没有字段" }), h("p", { text: "从左侧预设或基础类型里添加一个。" })));
  else if (!grid.childNodes.length) grid.appendChild(h("div", { class: "empty-state", style: { padding: "30px 10px" } }, h("h3", { text: "还没有分区" }), h("p", { text: "添加一个分区，或直接在左侧选中字段后添加新字段。" })));
  paper.appendChild(grid);
  host.append(paper);
}

function validateJsonFields(fields, ids, depth = 0) {
  if (!Array.isArray(fields)) throw new Error("fields 必须是数组");
  for (const f of fields) {
    if (!f || typeof f !== "object" || !f.id || !f.type) throw new Error("每个字段都需要 id 和 type");
    if (ids.has(f.id)) throw new Error(`字段 ID“${f.id}”重复`);
    ids.add(f.id);
    if (!isKnownFieldType(f.type)) throw new Error(`未知字段类型“${f.type}”`);
    if (f.type === "box") {
      if (depth >= 2) throw new Error("CSS 盒最多嵌套两层");
      validateJsonFields(Array.isArray(f.fields) ? f.fields : [], ids, depth + 1);
    }
  }
}

function applyJsonAndSwitch() {
  try {
    const obj = JSON.parse(S.jsonText || JSON.stringify(S.draft));
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw new Error("顶层必须是 JSON 对象");
    if (!Array.isArray(obj.fields)) throw new Error("缺少 fields 数组");
    const ids = new Set();
    validateJsonFields(obj.fields, ids);
    S.draft = normalizeDraft(obj);
    ensurePreviewDefaults(S.draft, S.previewValues);
    S.selectedId = findFieldDeepIn(S.draft.fields, S.selectedId)?.id || S.draft.fields[0]?.id || null;
    S.addTarget = autoAddTarget();
    S.checked.clear(); S.multi = false;
    S.jsonError = ""; S.mode = "visual"; S.dirty = true;
    recordEditorHistory("json");
    renderAll();
    toast("JSON 已应用");
  } catch (e) {
    S.jsonError = "JSON 错误：" + (e.message || String(e));
    renderCenter();
  }
}

/* ------------------------------------------------------------------ right */
function renderRight() {
  const d = S.draft;
  const wrap = h("div", { class: "ed-panel ed-right" });
  wrap.append(h("h3", {}, "字段属性"));
  const f = findFieldDeep(S.selectedId);
  if (!f) {
    wrap.append(h("div", { class: "ed-empty-right", text: "在左侧选择一个字段或 CSS 盒，这里可以改标题、类型、布局、提示文字、选项与占宽。" }));
    return wrap;
  }
  const prop = (label, input, hint) => h("div", { class: "ed-prop-row" }, h("label", { text: label }), input, hint ? h("div", { class: "ed-prop-hint", text: hint }) : null);
  const textInput = (key, placeholder = "") => h("input", { type: "text", value: f[key] ?? "", placeholder, on: { input: (e) => { f[key] = e.target.value; markDirty(); schedulePreview(); } } });

  // basic
  const g1 = h("div", { class: "ed-prop-group" });
  g1.append(h("div", { class: "ed-prop-title", text: "基础" }));
  g1.append(prop("字段 ID（创建后不变）", h("div", { class: "ed-readonly", text: f.id })));
  g1.append(prop("标题", textInput("label", "字段标题")));
  if (!["section", "note", "box", "spacer"].includes(f.type)) {
    const labelHidden = f.hideLabel === true || (f.type === "novel" && f.hideLabel !== false);
    g1.append(h("label", { class: "check-row", title: "隐藏后字段标题完全不占空间" },
      h("input", { type: "checkbox", checked: labelHidden, on: { change: (e) => { f.hideLabel = e.target.checked; markDirty(); mountRight(); schedulePreview(); } } }), "隐藏字段标题（不占空间）"));
  }
  if (f.type === "box") {
    g1.append(prop("类型", h("div", { class: "ed-readonly", text: "CSS 盒（box）" }), "CSS 盒只负责布局，不保存数据，也不能改成其他类型。"));
  } else {
    const typeOpts = Object.entries(FIELD_TYPE_META).map(([t, m]) => h("option", { value: t, selected: f.type === t }, `${m.label}（${t}）`));
    for (const ft of (store.fieldTypes || [])) {
      const t = "x-" + ft.id;
      typeOpts.push(h("option", { value: t, selected: f.type === t }, `${ft.label}（拓展）`));
    }
    if (customTypeId(f.type) && !customFieldType(f.type)) {
      typeOpts.push(h("option", { value: f.type, selected: true }, `${customTypeId(f.type)}（拓展 · 未安装）`));
    }
    const typeSel = h("select", { on: { change: (e) => changeFieldType(f, e.target.value) } }, typeOpts);
    g1.append(prop("类型", typeSel));
  }
  if (TITLEABLE_TYPES.includes(f.type)) {
    g1.append(h("label", { class: "check-row", title: "条目页顶部显示的名称取自这个字段" },
      h("input", { type: "checkbox", checked: d.titleField === f.id, on: { change: (e) => { d.titleField = e.target.checked ? f.id : null; markDirty(); mountRight(); } } }), "用作条目名称"));
  }
  if (f.preset || Object.values(d.presets || {}).some((p) => p === f.preset)) {
    g1.append(prop("来源", h("div", { class: "small" }, h("span", { class: "tag accent", text: `预设 ${f.preset || "内置"}${f.preset ? " · 可覆盖" : ""}` }))));
  }
  if (!["section", "note", "formula", "box", "spacer"].includes(f.type)) g1.append(prop("提示文字", textInput("hint", "显示在控件下方")));
  if (!isLayout(f.type) && f.type !== "formula" && !customTypeId(f.type) && !["boolean", "image", "display", "gallery", "file", "audio", "relation", "table", "repeater", "rating", "progress", "novel"].includes(f.type)) {
    g1.append(prop("占位文字", textInput("placeholder", "输入框里的浅色提示")));
  }
  wrap.append(g1);

  // display
  const g2 = h("div", { class: "ed-prop-group" });
  g2.append(h("div", { class: "ed-prop-title", text: "显示" }));
  if (!["section", "note"].includes(f.type)) {
    const span2 = Number(f.span) >= 2;
    const seg = h("div", { class: "seg", style: { width: "100%" } },
      h("button", { type: "button", class: !span2 ? "active" : "", style: { flex: "1", justifyContent: "center" }, on: { click: () => { f.span = 1; markDirty(); mountRight(); schedulePreview(); } } }, "半行"),
      h("button", { type: "button", class: span2 ? "active" : "", style: { flex: "1", justifyContent: "center" }, on: { click: () => { f.span = 2; markDirty(); mountRight(); schedulePreview(); } } }, "整行"));
    g2.append(prop("占位宽度", seg));
  }
  if (isValueType(f.type)) {
    g2.append(h("label", { class: "check-row" }, h("input", { type: "checkbox", checked: !!f.required, on: { change: (e) => { f.required = e.target.checked; markDirty(); schedulePreview(); } } }), "必填提示"));
  }
  if (!["section", "note", "spacer"].includes(f.type)) {
    g2.append(h("label", { class: "check-row", title: "开启后，这个字段只在点击“编辑”时出现，查看页不显示" },
      h("input", { type: "checkbox", checked: !!f.hideInView, on: { change: (e) => { f.hideInView = e.target.checked; markDirty(); } } }), "查看页隐藏（仅编辑时可见）"));
  }
  if (GALLERY_NOTE_TYPES.has(f.type)) {
    g2.append(h("label", { class: "check-row", title: "没有展示图时，在画廊便签卡片标题下方显示这个字段" },
      h("input", { type: "checkbox", checked: !!f.showInGalleryNote, on: { change: (e) => { f.showInGalleryNote = e.target.checked; markDirty(); } } }), "在无展示图的画廊便签中显示"));
  }
  wrap.append(g2);

  // type options
  const g3 = h("div", { class: "ed-prop-group" });
  g3.append(h("div", { class: "ed-prop-title", text: "类型设置" }));
  const optText = (key, label, hint = "每行一个") => {
    const ta = h("textarea", { placeholder: hint }, Array.isArray(f[key]) ? f[key].join("\n") : "");
    ta.addEventListener("input", () => { f[key] = ta.value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean); markDirty(); schedulePreview(); });
    g3.append(prop(label, ta, hint));
  };
  if (f.type === "box") {
    const layout = f.layout || (f.layout = defaultBoxLayout());
    g3.append(prop("列数", h("select", { on: { change: (e) => { layout.columns = Math.min(4, Math.max(1, Number(e.target.value) || 1)); markDirty(); schedulePreview(); } } },
      [1, 2, 3, 4].map((n) => h("option", { value: String(n), selected: Number(layout.columns) === n }, `${n} 列`)))));
    const numRow = h("div", { class: "ed-prop-inline" },
      h("div", {}, h("label", { class: "f-label", style: { display: "block", fontSize: "11px", color: "var(--text-2)", marginBottom: "4px" }, text: "间距" }),
        h("input", { type: "number", min: 0, max: 64, value: layout.gap ?? 16, on: { input: (e) => { layout.gap = Math.max(0, Math.min(64, Number(e.target.value) || 0)); markDirty(); schedulePreview(); } } })),
      h("div", {}, h("label", { class: "f-label", style: { display: "block", fontSize: "11px", color: "var(--text-2)", marginBottom: "4px" }, text: "内边距" }),
        h("input", { type: "number", min: 0, max: 64, value: layout.padding ?? 16, on: { input: (e) => { layout.padding = Math.max(0, Math.min(64, Number(e.target.value) || 0)); markDirty(); schedulePreview(); } } })),
      h("div", {}, h("label", { class: "f-label", style: { display: "block", fontSize: "11px", color: "var(--text-2)", marginBottom: "4px" }, text: "圆角" }),
        h("input", { type: "number", min: 0, max: 48, value: layout.radius ?? 12, on: { input: (e) => { layout.radius = Math.max(0, Math.min(48, Number(e.target.value) || 0)); markDirty(); schedulePreview(); } } })));
    g3.append(prop("盒内布局", numRow));
    const bgColor = /^#[0-9a-fA-F]{6}$/.test(layout.background || "") ? layout.background : "#ffffff";
    const bgInput = h("input", { type: "color", value: bgColor, title: "背景颜色", on: { input: (e) => { layout.background = e.target.value; markDirty(); mountRight(); schedulePreview(); } } });
    const bgRow = h("div", { class: "ed-layout-row" }, bgInput, h("span", { class: "small faint", text: layout.background || "透明" }),
      h("button", { type: "button", class: "btn tiny", on: { click: () => { layout.background = ""; markDirty(); mountRight(); schedulePreview(); } } }, "透明"));
    g3.append(prop("背景颜色", bgRow));
    g3.append(h("label", { class: "check-row" }, h("input", { type: "checkbox", checked: layout.border !== false, on: { change: (e) => { layout.border = e.target.checked; markDirty(); schedulePreview(); } } }), "显示边框"));
    g3.append(h("label", { class: "check-row" }, h("input", { type: "checkbox", checked: !!layout.showLabel, on: { change: (e) => { layout.showLabel = e.target.checked; markDirty(); schedulePreview(); } } }), "显示盒子标题"));
    g3.append(h("div", { class: "ed-prop-hint", text: "CSS 盒是纯布局容器：把字段放进盒里，可自由设置列数、间距、内边距、背景、边框与圆角；字段值仍存在各字段自己的 ID 下。最多嵌套两层。" }));
    g3.append(h("div", { class: "ed-prop-hint", text: `盒内当前有 ${(f.fields || []).length} 个字段。选中盒子后，在左侧“添加到”保持此盒即可继续添加。` }));
  }
  if (f.type === "spacer") {
    const rowsIn = h("input", { type: "number", min: 1, max: 30, step: 1, value: String(Math.max(1, Math.min(30, Number(f.rows) || 1))), on: { input: (e) => {
      const v = Math.max(1, Math.min(30, Math.round(Number(e.target.value) || 1)));
      f.rows = v; markDirty(); schedulePreview();
    } } });
    g3.append(prop("空白行数", rowsIn, "1–30 行；在查看页和编辑页只占据对应高度的空白，不显示任何文字或边框。"));
    g3.append(h("div", { class: "ed-prop-hint", text: "空白字段不保存数据，可放在分区或 CSS 盒里用于排版。" }));
  }
  if (f.type === "select") optText("options", "选项", "每行一个选项");
  if (f.type === "group") optText("options", "选项", "每行一个选项");
  if (f.type === "multiselect") {
    optText("suggestions", "建议选项", "每行一个建议值，用户仍可新建标签");
    const maxIn = h("input", { type: "number", min: 0, value: f.max ?? "", on: { input: (e) => { f.max = e.target.value === "" ? undefined : Number(e.target.value); markDirty(); } } });
    g3.append(prop("最多选择", maxIn, "留空表示不限制"));
  }
  if (f.type === "number") {
    g3.append(h("div", { class: "ed-prop-inline" },
      h("div", {}, h("label", { class: "f-label", style: { display: "block", fontSize: "11px", color: "var(--text-2)", marginBottom: "4px" }, text: "单位" }), h("input", { type: "text", value: f.unit ?? "", on: { input: (e) => { f.unit = e.target.value; markDirty(); schedulePreview(); } } })),
      h("div", {}, h("label", { class: "f-label", style: { display: "block", fontSize: "11px", color: "var(--text-2)", marginBottom: "4px" }, text: "最小" }), h("input", { type: "number", value: f.min ?? "", on: { input: (e) => { f.min = e.target.value === "" ? undefined : Number(e.target.value); markDirty(); } } })),
      h("div", {}, h("label", { class: "f-label", style: { display: "block", fontSize: "11px", color: "var(--text-2)", marginBottom: "4px" }, text: "最大" }), h("input", { type: "number", value: f.max ?? "", on: { input: (e) => { f.max = e.target.value === "" ? undefined : Number(e.target.value); markDirty(); } } }))));
  }
  if (f.type === "rating") {
    g3.append(prop("最高星级", h("input", { type: "number", min: 1, max: 10, value: f.max ?? 5, on: { input: (e) => { f.max = Math.max(1, Math.min(10, Number(e.target.value) || 5)); markDirty(); schedulePreview(); } } })));
  }
  if (f.type === "date") {
    g3.append(prop("精度", h("select", { on: { change: (e) => { f.precision = e.target.value; markDirty(); schedulePreview(); } } },
      [["day", "年月日"], ["month", "年月"], ["year", "年"], ["datetime", "日期时间"]].map(([v, l]) => h("option", { value: v, selected: (f.precision || "day") === v }, l)))));
  }
  if (f.type === "image" || f.type === "display") {
    g3.append(prop("裁剪比例", h("select", { on: { change: (e) => { f.aspect = e.target.value; markDirty(); schedulePreview(); } } },
      ["3:4", "1:1", "4:3", "16:9"].map((v) => h("option", { value: v, selected: (f.aspect || "3:4") === v }, v)))));
  }
  if (f.type === "title") g3.append(h("div", { class: "ed-prop-hint", text: `“标题”类型直接作用于标题，不显示在内容中；它是外部视图（画廊/列表/组/关系图）显示名称的唯一来源，每个${S.contextLabel || "选项卡"}只能有一个。条目页顶部名称取“用作条目名称”的字段。` }));
  if (f.type === "display") g3.append(h("div", { class: "ed-prop-hint", text: `“展示图”是画廊与列表显示图片的唯一来源，每个${S.contextLabel || "选项卡"}只能有一个；没有展示图的画廊条目会显示为便签。` }));
  if (f.type === "novel") g3.append(h("div", { class: "ed-prop-hint", text: "全屏小说编辑器：在条目编辑模式点击“写入内容”进入，支持字号、字体、行距、加粗、斜体、下划线、删除线、颜色、底色、对齐、撤回重做；查看模式直接显示在条目中，TXT / Word 导出只在写入内容界面内提供。内容以固定格式 JSON 文件保存在工作区 novels/ 目录。标题默认隐藏，可在上方取消“隐藏字段标题”。" }));
  if (customTypeId(f.type)) {
    const ft = customFieldType(f.type);
    g3.append(h("div", { class: "ed-prop-hint", text: ft ? `拓展字段「${ft.label}」${ft.description ? "：" + ft.description : ""}${ft.backend ? "（含 Python 后端）" : ""}。` : `拓展字段类型“${customTypeId(f.type)}”尚未安装，请在左侧“拓展”页签重新导入。` }));
  }
  if (f.type === "relation") {
    const tabs = store.tabs.filter((t) => t.kind !== "extension");
    const targetSel = h("select", { on: { change: (e) => { f.target = e.target.value; markDirty(); schedulePreview(); } } },
      h("option", { value: "" }, "未指定"), tabs.map((t) => h("option", { value: t.id, selected: f.target === t.id }, t.name)));
    g3.append(prop("关联到", targetSel));
    g3.append(h("label", { class: "check-row" }, h("input", { type: "checkbox", checked: f.multiple !== false, on: { change: (e) => { f.multiple = e.target.checked; markDirty(); schedulePreview(); } } }), "允许多个条目"));
    g3.append(h("label", { class: "check-row" }, h("input", { type: "checkbox", checked: !!f.labeled, on: { change: (e) => { f.labeled = e.target.checked; markDirty(); schedulePreview(); } } }), "显示关系说明（写一句关系）"));
  }
  if (f.type === "formula") {
    const inp = h("input", { type: "text", value: f.formula ?? "", placeholder: "例如 len(body) + 1", on: { input: (e) => { f.formula = e.target.value; markDirty(); schedulePreview(); } } });
    g3.append(prop("公式", inp, "支持 + - * / %、字段 ID、len()、count()、sum()、avg()、min()、max()、days()、round()。字段 ID 不能含连字符。"));
  }
  if (f.type === "note") {
    const ta = h("textarea", { placeholder: "提示内容" }, f.text || "");
    ta.addEventListener("input", () => { f.text = ta.value; markDirty(); schedulePreview(); });
    g3.append(prop("提示内容", ta));
  }
  if (f.type === "section") {
    const ta = h("input", { type: "text", value: f.text || f.label || "", on: { input: (e) => { f.text = e.target.value; markDirty(); schedulePreview(); } } });
    g3.append(prop("分区标题", ta));
  }
  if (f.type === "table") {
    const ta = h("textarea", { placeholder: "每行一个列名" }, (f.columns || []).join("\n"));
    ta.addEventListener("input", () => { f.columns = ta.value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean); markDirty(); schedulePreview(); });
    g3.append(prop("表格列", ta, "每行一个列名；已有表格数据不会自动重建。"));
  }
  if (f.type === "repeater") {
    const ta = h("textarea", { placeholder: '[{"id":"name","label":"名称","type":"text"}]', style: { fontFamily: "var(--font-mono)", fontSize: "11px", minHeight: "110px" } }, JSON.stringify(f.subfields || [], null, 2));
    const err = h("div", { class: "ed-prop-hint", style: { color: "var(--danger)" } });
    ta.addEventListener("input", () => {
      try {
        const arr = JSON.parse(ta.value);
        if (!Array.isArray(arr)) throw new Error("需要数组");
        for (const sf of arr) {
          if (!sf.id || !sf.type || !isKnownFieldType(sf.type)) throw new Error("子字段需要 id、type，且 type 合法");
          if (["section", "note", "box", "title", "display", "formula"].includes(sf.type)) throw new Error("子字段不能使用布局、标题、展示图或公式类型");
        }
        f.subfields = arr.map((sf) => ({ ...sf, label: sf.label || sf.id }));
        err.textContent = ""; markDirty(); schedulePreview();
      } catch (e) { err.textContent = "子字段 JSON 有误：" + e.message; }
    });
    g3.append(prop("子字段（JSON）", ta), err);
  }
  if (f.type === "link") g3.append(h("div", { class: "ed-prop-hint", text: "链接字段直接编辑网址。" }));
  wrap.append(g3);

  // delete
  const g4 = h("div", { class: "ed-prop-group", style: { paddingTop: "2px" } });
  g4.append(h("button", { class: "btn small danger", on: { click: () => removeField(f.id) } }, ic("trash", 14), "删除字段"));
  wrap.append(g4);
  return wrap;
}

function changeFieldType(f, newType) {
  if (f.type === newType) return;
  if (f.type === "box") return;
  if (newType === "box") {
    const targetPreview = syncAddTarget();
    if (targetPreview.startsWith("box:")) {
      const targetBox = findFieldDeep(targetPreview.slice(4));
      if (targetBox && targetBox.type === "box" && boxAncestorsOf(targetBox.id).length >= 1) { toast("CSS 盒最多嵌套两层"); mountRight(); return; }
    }
  }
  if (!specialGuard(newType, f.id)) { mountRight(); return; }
  const oldType = f.type;
  const d = S.draft;
  const defaults = newFieldOfType(newType, f.id);
  const oldOptions = Array.isArray(f.options) && f.options.length ? clone(f.options) : null;
  const oldSuggestions = Array.isArray(f.suggestions) && f.suggestions.length ? clone(f.suggestions) : null;
  const kept = {};
  for (const k of ["id", "label", "span", "required", "hint", "placeholder", "preset", "hideInView", "showInGalleryNote", "hideLabel"]) {
    if (f[k] !== undefined) {
      if (k === "hideInView" && oldType === "group" && newType !== "group" && f[k] === true) continue;
      kept[k] = f[k];
    }
  }
  for (const k of Object.keys(f)) delete f[k];
  Object.assign(f, defaults, kept);
  if (newType === "select" || newType === "group") {
    if (oldOptions) f.options = oldOptions;
    else if (oldType === "multiselect" && oldSuggestions) f.options = oldSuggestions;
  }
  if (newType === "multiselect") {
    if (oldSuggestions) f.suggestions = oldSuggestions;
    else if (oldType !== "multiselect" && oldOptions) f.suggestions = oldOptions;
  }
  if (newType === "box") {
    f.fields = []; f.layout = defaultBoxLayout(); delete f.required; delete f.placeholder; delete f.showInGalleryNote;
  }
  const oldLabel = fieldTypeMeta(oldType)?.label || "";
  if (["title", "display", "group", "box", "spacer"].includes(newType) && (!f.label || f.label === oldLabel)) f.label = FIELD_TYPE_META[newType].label;
  if (customTypeId(newType) && (!f.label || f.label === oldLabel)) f.label = fieldTypeMeta(newType).label;
  if (oldType === "title" && d.titleField === f.id) {
    d.titleField = leafDeepFields(d.fields).find((x) => x.type === "title")?.id || leafDeepFields(d.fields).find((x) => ["text", "longtext", "richtext"].includes(x.type))?.id || null;
  }
  if (newType === "title" && !d.titleField) d.titleField = f.id;
  if (oldType === "display" && d.coverField === f.id) {
    d.coverField = leafDeepFields(d.fields).find((x) => x.type === "display")?.id || null;
  }
  if (newType === "display" && !d.coverField) d.coverField = f.id;
  syncBoardGroupViews(d);
  if (newType === "box") {
    delete S.previewValues[f.id];
    S.addTarget = "box:" + f.id;
  } else if (isValueType(newType)) {
    S.previewValues[f.id] = defaultValueFor(f);
  } else {
    delete S.previewValues[f.id];
  }
  markDirty(); renderAll();
}

/* ------------------------------------------------------------------ actions */
async function saveEditor() {
  if (!S) return;
  if (S.mode === "json") {
    applyJsonAndSwitch();
    if (S.mode === "json") return;
  }
  const d = S.draft;
  if (!S.onSave && !String(d.name || "").trim()) { toast("请先填写选项卡名称", "error"); return; }
  syncBoardGroupViews(d);
  // sanitize view refs using leaf field ids
  const leaves = leafDeepFields(d.fields);
  const leafIds = new Set(leaves.map((f) => f.id));
  const topIds = new Set(d.fields.map((f) => f.id));
  for (const sec of d.sections) sec.fields = (sec.fields || []).filter((id) => topIds.has(id));
  for (const v of d.views || []) {
    if (v.titleField && !leafIds.has(v.titleField)) v.titleField = leafIds.has(d.titleField) ? d.titleField : null;
    if (v.coverField && !leafIds.has(v.coverField)) v.coverField = leaves.find((f) => f.type === "display")?.id || null;
    if (v.thumbnailField && !leafIds.has(v.thumbnailField)) v.thumbnailField = null;
    if (v.groupBy && !leafIds.has(v.groupBy)) v.groupBy = leaves.find((f) => f.type === "group")?.id || null;
    for (const k of ["subtitleFields", "cardFields", "metaFields", "columns"]) if (Array.isArray(v[k])) v[k] = v[k].filter((x) => leafIds.has(x));
  }
  if (d.titleField && !leafIds.has(d.titleField)) d.titleField = null;
  if (d.coverField && !leafIds.has(d.coverField)) d.coverField = null;
  d.subtitleFields = (d.subtitleFields || []).filter((x) => leafIds.has(x));
  const payload = clone(d);
  payload.format = "towrite.tab/v1"; payload.version = 1;
  if (S.onSave) {
    const onSave = S.onSave;
    try {
      await onSave(payload);
    } catch (e) {
      toast(e.message || "保存失败", "error", 4200);
      return;
    }
    if (overlay) overlay.remove();
    overlay = null; S = null;
    return;
  }
  try {
    let tab;
    if (S.isNew) tab = (await api.createTab(payload)).tab;
    else tab = (await api.updateTab(payload.id, payload)).tab;
    S.dirty = false;
    const newId = tab.id;
    overlay.remove(); overlay = null; S = null;
    await refreshBootstrap();
    store.activeTabId = newId;
    const { emit } = await import("./context.js");
    emit("bootstrap");
    emit("tab-changed");
    toast("选项卡已保存", "success");
  } catch (e) {
    toast(e.message || "保存失败", "error", 4200);
  }
}

function exportDraft() {
  if (!S) return;
  let obj = S.draft;
  if (S.mode === "json") { try { obj = JSON.parse(S.jsonText); } catch (e) { toast("JSON 有误，无法导出", "error"); return; } }
  const name = S.exportName || obj.id || "tab";
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" });
  downloadBlob(blob, `${name}.json`);
  toast("已导出“" + name + ".json”");
}

export function saveEditorNow() { return saveEditor(); }

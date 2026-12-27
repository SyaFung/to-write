// Entry full-page view/edit + single-page tab inline form (autosave, undo recording, backlinks, history).
import { api, downloadBlob } from "./api.js";
import { h, ic, clear, toast, openModal, confirmDialog, openMenu, fmtTime, fmtClock } from "./ui.js";
import { store, on, emit, tabById, getEntries } from "./context.js";
import { loadEntries, reloadTab, entryTitle, fieldById, leafFields, formTab } from "./data.js";
import { renderFieldEditor, renderFieldView, formulaDisplay, isEmptyValue, boxStyle, wrapBoxView } from "./fields.js";
import { recordAction } from "./undo.js";
import { downloadEntryPng } from "./entry_png.js";
import { openTabEditor, isEditorOpen } from "./editor.js";

const D = store.detail;
const AUTOSAVE_MS = 120000;
let detailTimer = null;

function cloneVal(v) {
  if (v === undefined) return undefined;
  return JSON.parse(JSON.stringify(v));
}

function setSaveStatus(state, extra = {}) {
  store.save = { state, time: state === "saved" ? new Date().toISOString() : store.save.time };
  emit("save-status", { state, ...extra });
}

function entrySaveNode() { return document.querySelector(".entry-page .detail-save"); }
function updateDetailSave(state, msg) {
  const node = entrySaveNode();
  if (!node) return;
  node.classList.toggle("error", state === "error");
  clear(node);
  if (state === "saving") node.append(h("span", { class: "status-dot unsaved", style: { background: "var(--warning)" } }), "保存中…");
  else if (state === "saved") node.append(h("span", { class: "status-dot", style: { background: "var(--success)" } }), `已保存 ${fmtClock(store.save.time)}`);
  else if (state === "unsaved") node.append(h("span", { class: "status-dot unsaved" }), "未保存");
  else if (state === "error") node.append(h("span", { class: "status-dot error" }), "未保存 · 重试");
  node.title = msg || "";
  node.onclick = state === "error" ? () => flushDetail() : null;
}

function scheduleDetailSave() {
  clearTimeout(detailTimer);
  detailTimer = setTimeout(() => { flushDetail(); }, AUTOSAVE_MS);
}

/* ------------------------------------------------------------------ undo helpers */
function updateCacheEntry(tabId, entry) {
  const list = getEntries(tabId);
  const i = list.findIndex((e) => e.id === entry.id);
  if (i < 0) return;
  const merged = { ...list[i], ...entry, values: { ...(entry.values || {}) } };
  if (entry.form) merged.form = JSON.parse(JSON.stringify(entry.form));
  else delete merged.form;
  list[i] = merged;
}

async function applyEntryFieldValue(tabId, entryId, fid, value) {
  const r = await api.patchEntry(tabId, entryId, { values: { [fid]: value === undefined ? null : value } });
  const entry = r.entry;
  updateCacheEntry(tabId, entry);
  if (D.open && D.tabId === tabId && D.entryId === entryId) {
    D.entry = { ...entry, values: { ...(entry.values || {}) } };
    D.pending = {}; D.pendingFavorite = false; D.dirty = false; D.saving = false; D.error = null;
    clearTimeout(detailTimer);
    emit("detail-changed");
    emit("entries-changed", { tabId, silent: true });
    setSaveStatus("saved");
    return;
  }
  const P = store.pageState;
  if (P.tabId === tabId && P.entry?.id === entryId) {
    P.entry = { ...entry, values: { ...(entry.values || {}) } };
    P.pending = {}; P.dirty = false; P.saving = false; P.error = null;
    clearTimeout(pageTimer);
    emit("entries-changed", { tabId });
    setSaveStatus("saved");
    return;
  }
  emit("entries-changed", { tabId });
}

async function applyEntryFavorite(tabId, entryId, flag) {
  const r = await api.patchEntry(tabId, entryId, { favorite: !!flag });
  updateCacheEntry(tabId, r.entry);
  if (D.open && D.tabId === tabId && D.entryId === entryId) {
    D.entry = { ...r.entry };
    D.pendingFavorite = false; D.dirty = Object.keys(D.pending).length > 0;
    emit("detail-changed");
  }
  emit("entries-changed", { tabId, silent: D.open && D.tabId === tabId });
}

export async function flushDetail() {
  clearTimeout(detailTimer);
  if (!D.open || !D.tabId || !D.entryId) return;
  if (D.saving) { D.again = true; return D.savePromise; }
  const patch = {};
  const pendingKeys = Object.keys(D.pending);
  if (pendingKeys.length) patch.values = { ...D.pending };
  if (D.pendingFavorite) patch.favorite = !!D.entry?.favorite;
  if (!Object.keys(patch).length) {
    D.dirty = false;
    updateDetailSave("saved");
    return;
  }
  const sentValues = { ...D.pending };
  const sentFav = D.pendingFavorite;
  D.pending = {};
  D.pendingFavorite = false;
  const tabId = D.tabId, entryId = D.entryId;
  D.saving = true;
  updateDetailSave("saving");
  setSaveStatus("saving");
  D.savePromise = (async () => {
    try {
      const r = await api.patchEntry(tabId, entryId, patch);
      const serverEntry = r.entry;
      D.saving = false;
      D.error = null;
      if (D.open && D.entryId === entryId) {
        D.entry = { ...serverEntry, values: { ...(serverEntry.values || {}), ...D.pending }, favorite: D.pendingFavorite ? D.entry.favorite : !!serverEntry.favorite };
      }
      const list = getEntries(tabId);
      const idx = list.findIndex((e) => e.id === entryId);
      if (idx >= 0) {
        list[idx] = { ...list[idx], ...serverEntry, values: { ...(serverEntry.values || {}), ...(D.open && D.entryId === entryId ? D.pending : {}) } };
      }
      D.dirty = Object.keys(D.pending).length > 0 || D.pendingFavorite;
      emit("entries-changed", { tabId, silent: true });
      if (D.dirty) {
        updateDetailSave("unsaved");
        setSaveStatus("unsaved");
        scheduleDetailSave();
      } else {
        setSaveStatus("saved");
        updateDetailSave("saved");
        emit("entry-saved", { tabId, entryId, entry: serverEntry });
      }
      if (D.again) { D.again = false; if (D.dirty) flushDetail(); }
    } catch (e) {
      D.saving = false;
      D.error = e.message || "保存失败";
      D.pending = { ...sentValues, ...D.pending };
      D.pendingFavorite = sentFav || D.pendingFavorite;
      D.dirty = true;
      updateDetailSave("error", D.error);
      setSaveStatus("error");
    }
  })();
  return D.savePromise;
}

function queueDetailChange(fid, value) {
  if (!D.open || !D.entry) return;
  const tabId = D.tabId, entryId = D.entryId;
  const before = cloneVal(D.entry.values?.[fid]);
  const after = cloneVal(value);
  D.entry.values = { ...(D.entry.values || {}), [fid]: value };
  D.pending[fid] = value;
  D.dirty = true;
  D.error = null;
  const list = getEntries(tabId);
  const cached = list.find((e) => e.id === entryId);
  if (cached) cached.values = { ...(cached.values || {}), [fid]: value };
  const tab = tabById(tabId);
  const ft = tab ? formTab(tab, D.entry) : null;
  if (ft && ft.titleField === fid) {
    const heading = document.querySelector(".entry-page .entry-title");
    if (heading) {
      if (heading.tagName === "INPUT") {
        if (heading !== document.activeElement) heading.value = typeof value === "string" ? value : "";
      } else {
        heading.textContent = entryTitle(tab, D.entry);
      }
    }
    const ti = document.querySelector(".page-paper .title-input");
    if (ti && ti.value !== (typeof value === "string" ? value : "")) ti.value = typeof value === "string" ? value : "";
    const crumb = document.querySelector(".detail-crumb");
    if (crumb) crumb.textContent = `${tab.name} / ${entryTitle(tab, D.entry)}`;
  }
  if (ft) {
    for (const f of leafFields(ft)) {
      if (f.type !== "formula") continue;
      const block = document.querySelector(`.entry-page [data-field-id="${cssEsc(f.id)}"]`);
      const fv = block?.querySelector(".formula-value");
      if (fv) { const d = formulaDisplay(f, ft, D.entry); fv.textContent = d.text; fv.title = d.ok ? "" : "公式有误，请检查"; }
    }
  }
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    recordAction({
      key: `entry:${tabId}:${entryId}:${fid}`,
      undo: () => applyEntryFieldValue(tabId, entryId, fid, before),
      redo: () => applyEntryFieldValue(tabId, entryId, fid, after),
    });
  }
  updateDetailSave("unsaved");
  setSaveStatus("unsaved");
  scheduleDetailSave();
}

function queueDetailFavorite(flag) {
  if (!D.open || !D.entry) return;
  const tabId = D.tabId, entryId = D.entryId;
  const before = !!D.entry.favorite;
  D.entry.favorite = !!flag;
  D.pendingFavorite = true;
  D.dirty = true;
  const list = getEntries(tabId);
  const cached = list.find((e) => e.id === entryId);
  if (cached) cached.favorite = !!flag;
  recordAction({ key: `fav:${tabId}:${entryId}`, undo: () => applyEntryFavorite(tabId, entryId, before), redo: () => applyEntryFavorite(tabId, entryId, !!flag), windowMs: 400 });
  updateDetailSave("unsaved");
  setSaveStatus("unsaved");
  scheduleDetailSave();
}

function cssEsc(s) { return window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/"/g, '\\"'); }

/* ------------------------------------------------------------------ open / close / mode */
export async function openEntry(tabId, entryId, opts = {}) {
  const tab = tabById(tabId);
  if (!tab) return;
  if (D.open) {
    if (D.tabId === tabId && D.entryId === entryId) {
      if (opts.mode && D.mode !== opts.mode) setDetailMode(opts.mode);
      return;
    }
    if (D.dirty) await flushDetail();
  }
  let entry;
  try { entry = (await api.entry(tabId, entryId)).entry; }
  catch (e) { toast(e.message || "条目不存在", "error"); return; }
  Object.assign(D, {
    open: true, tabId, entryId, entry, backlinks: [], dirty: false, saving: false,
    pending: {}, pendingFavorite: false, error: null, mode: opts.mode || "view",
    collapsed: D.collapsed || {},
  });
  store.activeTabId = tabId;
  emit("detail-changed");
  emit("detail-opened", { tabId, entryId });
  api.backlinks(tabId, entryId).then((r) => {
    if (D.open && D.tabId === tabId && D.entryId === entryId) { D.backlinks = r.backlinks || []; renderBacklinks(); }
  }).catch(() => {});
}

export async function closeDetail(force = false) {
  if (!D.open) return;
  if (D.dirty) await flushDetail();
  if (D.error && !force) {
    const ok = await confirmDialog({ title: "还有未保存的修改", message: D.error + "\n现在离开会丢失这次修改。", confirmText: "仍然离开", cancelText: "继续编辑", danger: true });
    if (!ok) return;
  }
  D.open = false;
  clearTimeout(detailTimer);
  D.pending = {}; D.pendingFavorite = false; D.dirty = false; D.saving = false;
  emit("detail-changed");
  emit("detail-closed");
  emit("entries-changed", { tabId: D.tabId });
}

export function closeDetailForce() {
  if (!D.open) return;
  D.open = false;
  clearTimeout(detailTimer);
  D.pending = {}; D.pendingFavorite = false; D.dirty = false; D.saving = false;
}

export async function setDetailMode(mode) {
  if (!D.open) return;
  if (mode === "view" && D.mode === "edit") {
    if (D.dirty) await flushDetail();
    if (D.error) { toast(D.error, "error"); return; }
  }
  D.mode = mode;
  emit("detail-changed");
}

function findFieldDeep(fields, fid) {
  for (const f of fields || []) {
    if (!f) continue;
    if (f.id === fid) return f;
    if (f.type === "box") {
      const hit = findFieldDeep(f.fields || [], fid);
      if (hit) return hit;
    }
  }
  return null;
}

function formPayloadOf(ft) {
  return {
    fields: JSON.parse(JSON.stringify(ft.fields || [])),
    sections: JSON.parse(JSON.stringify(ft.sections || [])),
    titleField: ft.titleField ?? null,
    titleAlign: ["left", "center", "right"].includes(ft.titleAlign) ? ft.titleAlign : "left",
    showEntryTitle: ft.showEntryTitle !== false,
  };
}

function setEntryFormFromServer(tabId, entryId, serverEntry) {
  const list = getEntries(tabId);
  const cached = list.find((e) => e.id === entryId);
  if (cached) {
    if (serverEntry.form) cached.form = JSON.parse(JSON.stringify(serverEntry.form));
    else delete cached.form;
  }
  if (D.open && D.tabId === tabId && D.entryId === entryId && D.entry) {
    const next = { ...D.entry, updatedAt: serverEntry.updatedAt || D.entry.updatedAt };
    if (serverEntry.form) next.form = JSON.parse(JSON.stringify(serverEntry.form));
    else delete next.form;
    D.entry = next;
  }
}

async function toggleHideInView(fid) {
  const tab = tabById(D.tabId);
  if (!tab) return;
  try {
    if (tab.kind === "free") {
      if (!D.open || !D.entry) return;
      const ft = formTab(tab, D.entry);
      const form = formPayloadOf(ft);
      const f = findFieldDeep(form.fields, fid);
      if (!f) return;
      f.hideInView = !f.hideInView;
      const r = await api.patchEntry(tab.id, D.entryId, { form });
      setEntryFormFromServer(tab.id, D.entryId, r.entry);
      toast(f.hideInView ? "查看时隐藏此字段" : "查看时显示此字段");
      emit("detail-changed");
      emit("entries-changed", { tabId: tab.id, silent: true });
      return;
    }
    const def = JSON.parse(JSON.stringify(tab));
    delete def._entryCount;
    const f = findFieldDeep(def.fields, fid);
    if (!f) return;
    f.hideInView = !f.hideInView;
    const r = await api.updateTab(tab.id, def);
    const i = store.tabs.findIndex((t) => t.id === tab.id);
    if (i >= 0) store.tabs[i] = { ...r.tab, _entryCount: tab._entryCount };
    toast(f.hideInView ? "查看时隐藏此字段" : "查看时显示此字段");
    emit("detail-changed");
  } catch (e) { toast(e.message || "保存失败", "error"); }
}

/* ------------------------------------------------------------------ full entry page */
function eyeButton(field) {
  const hidden = !!field.hideInView;
  return h("button", {
    class: "field-eye" + (hidden ? " active" : ""), type: "button",
    title: hidden ? "查看时显示此字段" : "查看时隐藏此字段",
    "aria-label": hidden ? "查看时显示此字段" : "查看时隐藏此字段",
    on: { click: (e) => { e.preventDefault(); e.stopPropagation(); toggleHideInView(field.id); } },
  }, ic(hidden ? "eye-off" : "eye", 15));
}

// View-mode block builder (recursive through CSS boxes). Title field is shown in the page heading.
function buildViewBlock(tab, entry, f) {
  if (f.type === "box") {
    if (f.hideInView) return null;
    const kids = (Array.isArray(f.fields) ? f.fields : []).map((ch) => buildViewBlock(tab, entry, ch)).filter(Boolean);
    if (!kids.length) return null;
    const w = wrapBoxView(f, kids);
    w.dataset.fieldId = f.id;
    return w;
  }
  if (f.id === tab.titleField) return null;
  if (f.hideInView) return null;
  if (!["note", "section", "formula", "spacer"].includes(f.type) && isEmptyValue(entry.values?.[f.id])) return null;
  const b = renderFieldView(f, entry.values?.[f.id], { tab, entry });
  b.dataset.fieldId = f.id;
  return b;
}

// Edit-mode block builder (recursive through CSS boxes). The configured titleField is edited
// directly as the page heading input, so it is skipped here and never shown in the content form.
function buildEditBlock(tab, entry, f, skipTitleId = null) {
  if (skipTitleId && f.id === skipTitleId) return null;
  if (f.type === "box") {
    const layout = f.layout || {};
    const allKids = Array.isArray(f.fields) ? f.fields : [];
    const kids = allKids.map((ch) => buildEditBlock(tab, entry, ch, skipTitleId)).filter(Boolean);
    if (!kids.length && allKids.length) return null;
    const w = h("div", { class: `field-block box-field ${f.span >= 2 ? "span-2" : ""}` });
    if (layout.showLabel && f.label) w.append(h("div", { class: "f-label", text: f.label }));
    const box = h("div", { class: "css-box" });
    Object.assign(box.style, boxStyle(layout));
    if (!kids.length) box.append(h("div", { class: "box-empty faint small", text: "空 CSS 盒：在选项卡编辑器里把字段放进这个盒子里" }));
    for (const k of kids) box.append(k);
    w.append(box);
    w.dataset.fieldId = f.id;
    return w;
  }
  const block = renderFieldEditor(f, entry.values?.[f.id], {
    tab, entry, values: entry.values || {},
    onChangeField: (fid, v) => queueDetailChange(fid, v),
  });
  block.dataset.fieldId = f.id;
  if (!["section", "note", "spacer"].includes(f.type)) block.append(eyeButton(f));
  return block;
}

export function renderEntryPage(container, tab) {
  if (!D.open || D.tabId !== tab.id || !D.entry) return;
  clear(container);
  const entry = D.entry;
  const ft = formTab(tab, entry);
  const editing = D.mode === "edit";
  const page = h("div", { class: "entry-page" });
  const paper = h("article", { class: "entry-page-paper" });
  const saveNode = h("span", { class: "detail-save" });
  const favBtn = h("button", { class: "icon-btn" + (entry.favorite ? " active" : ""), title: entry.favorite ? "已收藏" : "收藏", on: { click: () => {
    queueDetailFavorite(!D.entry.favorite);
    emit("detail-changed");
  } } }, ic("star", 18));
  const moreBtn = h("button", { class: "icon-btn", title: "更多", on: { click: () => openEntryMenu(moreBtn) } }, ic("more", 18));
  const titleField = fieldById(ft, ft.titleField);
  const headingEditable = !!(titleField && ["title", "text", "longtext"].includes(titleField.type));
  const headingHidden = ft.showEntryTitle === false || !!entry.hideTitle;
  const titleAlign = ["left", "center", "right"].includes(ft.titleAlign) ? ft.titleAlign : "left";
  let titleEl;
  if (headingEditable && editing) {
    titleEl = h("input", {
      class: "entry-title entry-title-input", type: "text",
      value: entry.values?.[titleField.id] ?? "",
      placeholder: `未命名${tab.entryLabel || "条目"}`,
      "aria-label": titleField.label || "标题",
      on: { input: (e) => queueDetailChange(titleField.id, e.target.value) },
    });
  } else {
    titleEl = h("h1", { class: "entry-title", text: entryTitle(tab, entry) });
  }
  titleEl.style.textAlign = titleAlign;
  const topRow = h("div", { class: "entry-toprow" },
    h("div", { class: "entry-meta", text: `创建于 ${fmtTime(entry.createdAt)}${entry.updatedAt ? " · 更新于 " + fmtTime(entry.updatedAt) : ""}` }),
    h("div", { class: "entry-actions" }, saveNode, favBtn, moreBtn));
  paper.append(topRow);
  if (editing || !headingHidden) paper.append(titleEl);
  const skipTitleId = headingEditable ? ft.titleField : null;

  let sections = Array.isArray(ft.sections) ? ft.sections : [];
  if (!sections.length && Array.isArray(ft.fields) && ft.fields.length) {
    sections = [{ id: "main", title: "内容", fields: ft.fields.map((f) => f.id) }];
  }
  let visibleCount = 0;
  for (const sec of sections) {
    const flds = (Array.isArray(sec.fields) ? sec.fields : []).map((fid) => fieldById(ft, fid)).filter(Boolean);
    const blocks = [];
    for (const f of flds) {
      if (!editing) {
        const b = buildViewBlock(ft, entry, f);
        if (b) blocks.push(b);
      } else {
        const b = buildEditBlock(ft, entry, f, skipTitleId);
        if (b) blocks.push(b);
      }
    }
    if (!blocks.length) continue;
    visibleCount += blocks.length;
    const showSecTitle = sec.showTitle !== false;
    const secEl = h("section", { class: "entry-section" + (showSecTitle && D.collapsed[sec.id] && !editing ? " collapsed" : "") });
    if (showSecTitle) {
      const head = h("div", { class: "entry-section-head", on: !editing ? { click: () => { D.collapsed[sec.id] = !D.collapsed[sec.id]; secEl.classList.toggle("collapsed", !!D.collapsed[sec.id]); } } : {} },
        h("h3", { text: sec.title || "未命名分区" }), !editing ? ic("chevron-down", 16) : null);
      secEl.append(head);
    }
    secEl.append(h("div", { class: "field-grid" }, blocks));
    paper.append(secEl);
  }
  // Top-level fields not placed in any section (e.g. after deleting their section) stay visible.
  const placedTop = new Set(sections.flatMap((s) => Array.isArray(s.fields) ? s.fields : []));
  const unplaced = (Array.isArray(ft.fields) ? ft.fields : []).filter((f) => !placedTop.has(f.id));
  if (unplaced.length) {
    const blocks = [];
    for (const f of unplaced) {
      if (!editing) {
        const b = buildViewBlock(ft, entry, f);
        if (b) blocks.push(b);
      } else {
        const b = buildEditBlock(ft, entry, f, skipTitleId);
        if (b) blocks.push(b);
      }
    }
    if (blocks.length) {
      visibleCount += blocks.length;
      const secEl = h("section", { class: "entry-section" });
      secEl.append(h("div", { class: "entry-section-head" }, h("h3", { text: sections.length ? "其他字段" : "内容" })));
      secEl.append(h("div", { class: "field-grid" }, blocks));
      paper.append(secEl);
    }
  }
  if (!visibleCount) {
    paper.append(h("div", { class: "empty-state", style: { padding: "36px 10px" } },
      h("h3", { text: editing ? (tab.kind === "free" ? "这个条目表单还没有字段" : "这个选项卡还没有字段") : "没有可显示的字段" }),
      h("p", { text: editing ? (tab.kind === "free" ? "在条目右上角“更多 → 编辑条目表单”里添加字段。" : "先在选项卡编辑器里添加字段。") : "这个选项卡还没有字段，或者所有字段在查看时都被隐藏了。" })));
  }
  const backlinksEl = h("div", { class: "backlinks", hidden: true });
  paper.append(backlinksEl);

  const fab = h("button", {
    class: "entry-fab" + (editing ? " editing" : ""), type: "button",
    title: editing ? "完成编辑" : "进入编辑模式",
    "data-tip": editing ? "完成编辑" : "进入编辑模式",
    "aria-label": editing ? "完成编辑" : "进入编辑模式",
    on: { click: async () => {
      if (editing) {
        await flushDetail();
        if (!D.error) setDetailMode("view");
        else toast(D.error, "error");
      } else {
        setDetailMode("edit");
      }
    } },
  }, ic(editing ? "check" : "edit", 20));
  page.append(paper, fab);
  container.append(page);
  updateDetailSave(D.dirty ? "unsaved" : "saved");
  renderBacklinks();
}

function renderBacklinks() {
  const el = document.querySelector(".entry-page .backlinks");
  if (!el) return;
  clear(el);
  if (!D.backlinks.length) { el.hidden = true; return; }
  el.hidden = false;
  el.appendChild(h("h4", { text: "被引用" }));
  for (const b of D.backlinks) {
    el.appendChild(h("div", { class: "backlink-row", on: { click: () => openEntry(b.tabId, b.entryId) } },
      ic("link", 15), h("span", { text: b.title }), h("span", { class: "bl-tab", text: `${b.tabName} · ${b.fieldLabel}${b.label ? " · " + b.label : ""}` })));
  }
}

async function toggleEntryTitle() {
  if (!D.open || !D.entry) return;
  const next = !D.entry.hideTitle;
  try {
    const r = await api.patchEntry(D.tabId, D.entryId, { hideTitle: next });
    D.entry = { ...D.entry, ...r.entry, hideTitle: next, values: { ...(D.entry.values || {}) } };
    if (!next) delete D.entry.hideTitle;
    updateCacheEntry(D.tabId, D.entry);
    const list = getEntries(D.tabId);
    const cached = list.find((e) => e.id === D.entryId);
    if (cached) { if (next) cached.hideTitle = true; else delete cached.hideTitle; }
    emit("detail-changed");
    emit("entries-changed", { tabId: D.tabId, silent: true });
    toast(next ? "此条目已隐藏标题" : "此条目已显示标题");
  } catch (e) { toast(e.message || "保存失败", "error"); }
}

async function exportEntryPng() {
  const tab = tabById(D.tabId), entry = D.entry;
  if (!tab || !entry) return;
  try {
    if (D.dirty) await flushDetail();
    if (D.error) { toast("保存失败，未导出长图：" + D.error, "error", 4200); return; }
    if (D.mode === "edit") {
      await setDetailMode("view");
      if (D.mode === "edit") return;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    }
    await downloadEntryPng(tab, entry, entryTitle(tab, entry) || entry.id);
    toast("已导出 PNG 长图");
  } catch (e) { toast(e.message || "导出 PNG 长图失败", "error", 4200); }
}

function canonicalForm(f) {
  if (!f || !Array.isArray(f.fields)) return null;
  return JSON.stringify({
    fields: f.fields,
    sections: f.sections || [],
    titleField: f.titleField ?? null,
    titleAlign: f.titleAlign || "left",
    showEntryTitle: f.showEntryTitle !== false,
  });
}

function isUsingDefaultForm(tab, entry) {
  if (!entry?.form) return true;
  const def = {
    fields: tab.fields || [],
    sections: tab.sections || [],
    titleField: tab.titleField ?? null,
    titleAlign: tab.titleAlign || "left",
    showEntryTitle: tab.showEntryTitle !== false,
  };
  return canonicalForm(entry.form) === canonicalForm(def);
}

function openEntryMenu(anchor) {
  const tab = tabById(D.tabId), entry = D.entry;
  const items = [
    { label: entry.hideTitle ? "显示条目标题" : "隐藏条目标题", icon: entry.hideTitle ? "eye" : "eye-off", onClick: toggleEntryTitle },
  ];
  if (tab?.kind === "free" && !isUsingDefaultForm(tab, entry)) {
    items.push({ label: "恢复默认表单", icon: "undo", onClick: resetEntryForm });
  }
  items.push(
    { sep: true },
    { label: "复制条目", icon: "copy", onClick: duplicateEntry },
    { label: "导出条目", icon: "download", onClick: () => {
      const blob = new Blob([JSON.stringify(entry, null, 2)], { type: "application/json" });
      downloadBlob(blob, `${entryTitle(tab, entry) || entry.id}.json`);
      toast("已导出");
    } },
    { label: "导出为 PNG 长图", icon: "image", onClick: exportEntryPng },
    { label: "历史版本", icon: "clock", onClick: openHistory },
    { sep: true },
    { label: "移入回收站", icon: "trash", danger: true, onClick: deleteEntry },
  );
  openMenu(anchor, items, { align: "right" });
}

export async function editEntryForm() {
  if (!D.open || !D.entry) return;
  const tab = tabById(D.tabId);
  if (!tab || tab.kind !== "free" || isEditorOpen()) return;
  if (D.dirty) await flushDetail();
  if (D.error) { toast("还有未保存的修改，暂时无法编辑表单：" + D.error, "error", 4200); return; }
  if (!D.open || D.tabId !== tab.id || !D.entry) return;
  const curTab = tabById(D.tabId);
  const curEntry = D.entry;
  if (!curTab || !curEntry) return;
  const ft = formTab(curTab, curEntry);
  const draft = JSON.parse(JSON.stringify(curTab));
  delete draft._entryCount;
  draft.kind = "free";
  draft.fields = JSON.parse(JSON.stringify(ft.fields || []));
  draft.sections = JSON.parse(JSON.stringify(ft.sections || []));
  draft.titleField = ft.titleField ?? null;
  draft.titleAlign = ["left", "center", "right"].includes(ft.titleAlign) ? ft.titleAlign : "left";
  draft.showEntryTitle = ft.showEntryTitle !== false;
  draft.coverField = null;
  draft.subtitleFields = [];
  draft.views = [];
  const tabId = curTab.id, entryId = curEntry.id;
  const baseTitle = entryTitle(curTab, curEntry) || "条目";
  openTabEditor({
    draft, isNew: false,
    sampleValues: JSON.parse(JSON.stringify(curEntry.values || {})),
    heading: `编辑条目表单 · ${baseTitle}`,
    saveLabel: "保存表单",
    contextLabel: "表单",
    showViews: false,
    exportName: `表单-${baseTitle}`.replace(/[\\/:*?"<>|]+/g, "_").slice(0, 80),
    closePayload: (d) => ({ kind: "entry_form", tabId, entryId, form: formPayloadOf(d) }),
    onSave: async (d) => {
      const r = await api.patchEntry(tabId, entryId, { form: formPayloadOf(d) });
      setEntryFormFromServer(tabId, entryId, r.entry);
      if (D.open && D.tabId === tabId && D.entryId === entryId) emit("detail-changed");
      emit("entries-changed", { tabId, silent: true });
      toast("条目表单已保存", "success");
    },
  });
}

async function resetEntryForm() {
  const tab = tabById(D.tabId), entry = D.entry;
  if (!tab || !entry || tab.kind !== "free") return;
  const ok = await confirmDialog({
    title: "恢复默认表单？",
    message: "将用选项卡当前的默认表单替换这个条目的表单布局；不会影响其他条目。已填写的数据仍会保留，可在新表单中继续使用。",
    confirmText: "恢复默认", cancelText: "取消", danger: true,
  });
  if (!ok) return;
  try {
    if (D.dirty) await flushDetail();
    if (D.error) { toast(D.error, "error"); return; }
    const r = await api.patchEntry(tab.id, D.entryId, { form: null });
    setEntryFormFromServer(tab.id, D.entryId, r.entry);
    emit("detail-changed");
    emit("entries-changed", { tabId: tab.id, silent: true });
    toast("已恢复默认表单");
  } catch (e) { toast(e.message || "恢复失败", "error"); }
}

async function duplicateEntry() {
  try {
    const values = JSON.parse(JSON.stringify(D.entry.values || {}));
    const payload = { values, favorite: false };
    if (D.entry.form) payload.form = JSON.parse(JSON.stringify(D.entry.form));
    const r = await api.createEntry(D.tabId, payload);
    const tabId = D.tabId;
    await reloadTab(tabId);
    toast("已复制条目");
    emit("entries-changed", { tabId });
    openEntry(tabId, r.entry.id);
  } catch (e) { toast(e.message || "复制失败", "error"); }
}

async function deleteEntry() {
  const tab = tabById(D.tabId);
  const title = entryTitle(tab, D.entry);
  const ok = await confirmDialog({ title: `将“${title}”移入回收站？`, message: "30 天内可以在回收站恢复。", confirmText: "移入回收站", cancelText: "取消", danger: true });
  if (!ok) return;
  try {
    D.pending = {}; D.pendingFavorite = false; D.dirty = false; clearTimeout(detailTimer);
    const tabId = D.tabId;
    await api.deleteEntry(tabId, D.entryId);
    closeDetailForce();
    await reloadTab(tabId);
    emit("detail-changed");
    emit("entries-changed", { tabId });
    toast("已移入回收站");
  } catch (e) { toast(e.message || "删除失败", "error"); }
}

async function openHistory() {
  const tabId = D.tabId, entryId = D.entryId;
  let items = [];
  try { items = (await api.history(tabId, entryId)).history || []; }
  catch (e) { toast(e.message || "读取历史失败", "error"); return; }
  const body = h("div");
  if (!items.length) body.appendChild(h("p", { class: "muted", style: { margin: "8px 0" }, text: "还没有历史版本。修改条目时会自动保存快照。" }));
  else body.appendChild(h("p", { class: "small muted", style: { margin: "0 0 8px" }, text: "选择一份恢复。恢复前会先保存当前内容的快照。" }));
  const list = h("div", { class: "modal-list" });
  for (const it of items) {
    list.appendChild(h("div", { class: "modal-list-row" },
      h("div", { class: "ml-main" }, h("div", { class: "ml-title", text: fmtTime(it.updatedAt) || it.snapshot }), h("div", { class: "ml-sub", text: "条目快照" })),
      h("button", { class: "btn small", on: { click: async () => {
        const ok = await confirmDialog({ title: "恢复这个版本？", message: "当前内容会先保存一份快照，然后被这个版本替换。", confirmText: "恢复此版本", cancelText: "取消" });
        if (!ok) return;
        try {
          const r = await api.restoreSnapshot(tabId, entryId, it.snapshot);
          m.close();
          updateCacheEntry(tabId, r.entry);
          if (D.open && D.tabId === tabId && D.entryId === entryId) {
            D.pending = {}; D.pendingFavorite = false; D.dirty = false; D.entry = r.entry;
            emit("detail-changed");
          }
          await reloadTab(tabId);
          emit("entries-changed", { tabId });
          toast("已恢复");
        } catch (e) { toast(e.message || "恢复失败", "error"); }
      } } }, "恢复此版本")));
  }
  if (items.length) body.appendChild(list);
  const m = openModal({ title: "历史版本", content: body, size: "narrow", actions: [{ label: "取消" }] });
}

/* ------------------------------------------------------------------ inline page tab */
let pageTimer = null;
function updatePageSave(state, msg) {
  const node = document.querySelector("#page-save");
  if (!node) return;
  clear(node);
  if (state === "saving") node.append(h("span", { class: "status-dot unsaved", style: { background: "var(--warning)" } }), "保存中…");
  else if (state === "saved") node.append(h("span", { class: "status-dot" }), `已保存 ${fmtClock(store.save.time)}`);
  else if (state === "unsaved") node.append(h("span", { class: "status-dot unsaved" }), "未保存");
  else if (state === "error") node.append(h("span", { class: "status-dot error" }), "未保存 · 重试");
  node.title = msg || "";
}

export async function renderPageTab(container, tab) {
  let entries;
  try { entries = await loadEntries(tab.id); } catch (e) { container.appendChild(h("div", { class: "empty-state" }, h("h3", { text: "加载失败" }), h("p", { text: e.message || "" }))); return; }
  if (!entries.length) {
    try {
      const r = await api.createEntry(tab.id, { values: {} });
      entries = await reloadTab(tab.id);
      if (!entries.length) entries = [r.entry];
    } catch (e) { toast(e.message || "创建失败", "error"); }
  }
  const entry = entries[0];
  if (!entry) return;
  const P = store.pageState;
  if (P.tabId !== tab.id || P.entry?.id !== entry.id) {
    Object.assign(P, { tabId: tab.id, entry, pending: {}, dirty: false, saving: false, error: null });
  } else if (!P.dirty) {
    P.entry = entry;
  }
  clear(container);
  const wrap = h("div", { class: "page-wrap" });
  const paper = h("div", { class: "page-paper" });
  const titleField = fieldById(tab, tab.titleField);
  const headRow = h("div", { class: "detail-title-row", style: { marginBottom: "18px" } });
  if (titleField && !["formula", "section", "note", "relation", "image", "gallery", "file", "audio", "date", "display", "novel", "box"].includes(titleField.type)) {
    const ti = h("input", { class: "title-input", type: "text", value: P.entry.values?.[titleField.id] ?? "", placeholder: `未命名${tab.entryLabel || "条目"}`, on: { input: (e) => queuePageChange(tab, titleField.id, e.target.value) } });
    headRow.append(ti);
  } else {
    headRow.append(h("h2", { text: entryTitle(tab, P.entry), style: { margin: 0, flex: "1", fontSize: "24px" } }));
  }
  const pageAlign = ["left", "center", "right"].includes(tab.titleAlign) ? tab.titleAlign : "left";
  const pageTitle = headRow.querySelector(".title-input, h2");
  if (pageTitle) pageTitle.style.textAlign = pageAlign;
  headRow.append(h("span", { class: "detail-save", id: "page-save" }));
  paper.append(headRow);
  let sections = Array.isArray(tab.sections) ? tab.sections : [];
  if (!sections.length && Array.isArray(tab.fields) && tab.fields.length) {
    sections = [{ id: "main", title: "内容", fields: tab.fields.map((f) => f.id) }];
  }
  const renderPageFields = (title, flds, showTitle = true) => {
    if (!flds.length) return;
    const secEl = h("div", { class: "detail-section" });
    if (showTitle) secEl.append(h("div", { class: "detail-section-head", style: { cursor: "default" } }, h("h3", { text: title || "未命名分区" })));
    const grid = h("div", { class: "field-grid" });
    for (const f of flds) {
      if (f.id === tab.titleField) continue;
      const block = renderFieldEditor(f, P.entry.values?.[f.id], {
        tab, entry: P.entry, values: P.entry.values || {},
        onChangeField: (fid, v) => queuePageChange(tab, fid, v),
      });
      block.dataset.fieldId = f.id;
      grid.appendChild(block);
    }
    if (!grid.childNodes.length) return;
    secEl.append(grid);
    paper.append(secEl);
  };
  for (const sec of sections) {
    const flds = (Array.isArray(sec.fields) ? sec.fields : []).map((fid) => fieldById(tab, fid)).filter(Boolean);
    renderPageFields(sec.title, flds, sec.showTitle !== false);
  }
  const placedTop = new Set(sections.flatMap((s) => Array.isArray(s.fields) ? s.fields : []));
  const unplaced = (Array.isArray(tab.fields) ? tab.fields : []).filter((f) => !placedTop.has(f.id));
  if (unplaced.length) renderPageFields(sections.length ? "其他字段" : "内容", unplaced);
  if (!paper.querySelector(".detail-section")) {
    const onlyTitleField = (tab.fields || []).length === 1 && (tab.fields || [])[0].id === tab.titleField;
    if (!onlyTitleField) {
      paper.append(h("div", { class: "empty-state", style: { padding: "24px 10px" } },
        h("h3", { text: "这个选项卡还没有字段" }), h("p", { text: "先在选项卡编辑器里添加字段。" })));
    }
  }
  wrap.append(paper);
  container.append(wrap);
  updatePageSave(P.dirty ? "unsaved" : "saved");
}

function queuePageChange(tab, fid, value) {
  const P = store.pageState;
  if (!P.entry || P.tabId !== tab.id) return;
  const tabId = tab.id, entryId = P.entry.id;
  const before = cloneVal(P.entry.values?.[fid]);
  const after = cloneVal(value);
  P.entry.values = { ...(P.entry.values || {}), [fid]: value };
  P.pending[fid] = value;
  P.dirty = true;
  const list = getEntries(tabId);
  const cached = list.find((e) => e.id === entryId);
  if (cached) cached.values = { ...(cached.values || {}), [fid]: value };
  if (tab.titleField === fid) {
    const ti = document.querySelector(".page-paper .title-input");
    if (ti && typeof value === "string") ti.value = value;
  }
  for (const f of leafFields(tab)) {
    if (f.type !== "formula") continue;
    const fv = document.querySelector(`.page-paper [data-field-id="${cssEsc(f.id)}"] .formula-value`);
    if (fv) fv.textContent = formulaDisplay(f, tab, P.entry).text;
  }
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    recordAction({
      key: `page:${tabId}:${entryId}:${fid}`,
      undo: () => applyEntryFieldValue(tabId, entryId, fid, before),
      redo: () => applyEntryFieldValue(tabId, entryId, fid, after),
    });
  }
  updatePageSave("unsaved");
  setSaveStatus("unsaved");
  clearTimeout(pageTimer);
  pageTimer = setTimeout(() => flushPage(), AUTOSAVE_MS);
}

export async function flushPage() {
  clearTimeout(pageTimer);
  const P = store.pageState;
  if (!P.tabId || !P.entry || !P.dirty) return;
  if (P.saving) { P.again = true; return; }
  const keys = Object.keys(P.pending);
  if (!keys.length) { P.dirty = false; updatePageSave("saved"); return; }
  const patch = { values: { ...P.pending } };
  const sent = { ...P.pending };
  P.pending = {};
  P.saving = true;
  updatePageSave("saving");
  setSaveStatus("saving");
  try {
    const r = await api.patchEntry(P.tabId, P.entry.id, patch);
    P.saving = false;
    P.entry = { ...r.entry, values: { ...(r.entry.values || {}), ...P.pending } };
    const list = getEntries(P.tabId);
    const idx = list.findIndex((e) => e.id === P.entry.id);
    if (idx >= 0) list[idx] = { ...list[idx], ...r.entry, values: { ...(r.entry.values || {}), ...P.pending } };
    P.dirty = Object.keys(P.pending).length > 0;
    if (P.dirty) { updatePageSave("unsaved"); setSaveStatus("unsaved"); pageTimer = setTimeout(() => flushPage(), AUTOSAVE_MS); }
    else { updatePageSave("saved"); setSaveStatus("saved"); }
    emit("entries-changed", { tabId: P.tabId, silent: true });
    if (P.again) { P.again = false; if (P.dirty) flushPage(); }
  } catch (e) {
    P.saving = false;
    P.pending = { ...sent, ...P.pending };
    P.dirty = true;
    updatePageSave("error", e.message || "保存失败");
    setSaveStatus("error");
  }
}

export async function flushCurrentSave() {
  if (D.open && D.dirty) await flushDetail();
  if (store.pageState.tabId && store.pageState.dirty) await flushPage();
}

export function isDetailOpen() { return D.open; }
export function isPageDirty(tabId) { return store.pageState.tabId === tabId && store.pageState.dirty; }

on("flush-all", () => { flushCurrentSave(); });
on("open-entry", (e) => { if (e.detail?.tabId && e.detail?.entryId) openEntry(e.detail.tabId, e.detail.entryId); });

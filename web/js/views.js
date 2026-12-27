// Collection views: gallery / list / vertical-group board + graph kind.
import { h, ic, clear, fmtTime, toast, promptDialog, confirmDialog } from "./ui.js";
import { store, tabUi, getEntries, emit } from "./context.js";
import {
  externalTitle, titleTypeField, displayField as getDisplayField,
  leafFields, displayValue, entryHaystack, sortEntries, mediaValue, fieldById, relationItems, reloadTab, refreshBootstrap,
  persistTabUi, buildManualOrder, moveIdInList, formTab,
} from "./data.js";
import { assetUrl, api } from "./api.js";

// Extensible view interface: register custom view renderers for view types like "x-myview".
const VIEW_RENDERERS = new Map();
export function registerView(type, renderer) {
  if (typeof type === "string" && type.trim() && typeof renderer === "function") {
    VIEW_RENDERERS.set(type.trim(), renderer);
  }
}
export function registeredViewTypes() { return [...VIEW_RENDERERS.keys()]; }

export function visibleEntries(tab, ui = tabUi(tab.id)) {
  let list = getEntries(tab.id);
  if (ui.favOnly) list = list.filter((e) => e.favorite);
  const q = (ui.search || "").trim().toLowerCase();
  if (q) {
    const terms = q.split(/\s+/).filter(Boolean);
    list = list.filter((e) => { const hay = entryHaystack(tab, e); return terms.every((t) => hay.includes(t)); });
  }
  return sortEntries(tab, list, ui.sort, ui.order);
}

function getView(tab) {
  const ui = tabUi(tab.id);
  return (tab.views || []).find((v) => v.id === ui.view) || tab.views?.[0] || { id: "gallery", type: "gallery" };
}

// Gallery images come strictly from the "展示图" (display) type field, never from image/gallery fields.
function coverOf(tab, entry) {
  const df = getDisplayField(tab, entry);
  if (!df) return null;
  const v = entry.values?.[df.id];
  const m = mediaValue(v);
  return m && m.assetId ? m : null;
}

function subtitleOf(tab, entry, fields) {
  const arr = (fields || []).map((fid) => {
    const f = fieldById(tab, fid, entry);
    if (!f) return "";
    return displayValue(f, entry.values?.[fid]);
  }).filter(Boolean);
  return arr.join(" · ");
}

// Fields explicitly marked "show in imageless gallery note"; nothing is shown automatically.
function galleryNoteLines(tab, entry) {
  const out = [];
  for (const f of leafFields(formTab(tab, entry))) {
    if (!f.showInGalleryNote) continue;
    if (["title", "display", "box", "section", "note", "image", "gallery", "file", "audio"].includes(f.type)) continue;
    const txt = displayValue(f, entry.values?.[f.id]).trim();
    if (txt) out.push(txt);
  }
  return out;
}

const boardCollapsed = new Map();
function boardCollapseKey(tabId, viewId, groupKey) { return `${tabId}::${viewId || "board"}::${groupKey}`; }

/* ------------------------------------------------------------------ quick actions */
async function quickDuplicate(tab, entry) {
  try {
    const payload = { values: JSON.parse(JSON.stringify(entry.values || {})), favorite: false };
    if (tab.kind === "free" && entry.form) payload.form = JSON.parse(JSON.stringify(entry.form));
    await api.createEntry(tab.id, payload);
    await reloadTab(tab.id);
    toast("已复制条目");
  } catch (e) { toast(e.message || "复制失败", "error"); }
}

function quickActions(tab, entry) {
  const wrap = h("span", { class: "quick-actions" },
    h("button", { class: "qa-btn", type: "button", title: "复制条目", "aria-label": "复制条目", on: { click: (e) => { e.stopPropagation(); e.preventDefault(); quickDuplicate(tab, entry); } } }, ic("copy", 14)),
    h("button", { class: "qa-btn", type: "button", title: "重命名", "aria-label": "重命名", on: { click: (e) => { e.stopPropagation(); e.preventDefault(); quickRename(tab, entry); } } }, ic("edit", 14)),
    h("button", { class: "qa-btn danger", type: "button", title: "删除", "aria-label": "删除", on: { click: (e) => { e.stopPropagation(); e.preventDefault(); quickDelete(tab, entry); } } }, ic("trash", 14)));
  wrap.addEventListener("click", (e) => e.stopPropagation());
  return wrap;
}

async function quickRename(tab, entry) {
  const tf = titleTypeField(tab, entry);
  if (!tf) { toast(tab.kind === "free" ? "这个条目表单里没有“标题”字段，请先在“编辑条目表单”中添加" : "请先在选项卡编辑器里添加一个“标题”字段", "error"); return; }
  const current = entry.values?.[tf.id] ?? "";
  const name = await promptDialog({ title: "重命名", label: tf.label || "标题", value: typeof current === "string" ? current : String(current ?? ""), confirmText: "保存" });
  if (name === null) return;
  const v = name.trim();
  if (!v) { toast("名称不能为空", "error"); return; }
  try {
    const r = await api.patchEntry(tab.id, entry.id, { values: { [tf.id]: v } });
    const list = getEntries(tab.id);
    const i = list.findIndex((e) => e.id === entry.id);
    if (i >= 0) list[i] = { ...list[i], ...r.entry };
    if (store.detail.open && store.detail.entryId === entry.id) { store.detail.entry = { ...store.detail.entry, ...r.entry }; }
    emit("entries-changed", { tabId: tab.id });
    toast("已重命名");
  } catch (e) { toast(e.message || "重命名失败", "error"); }
}

async function quickDelete(tab, entry) {
  const title = externalTitle(tab, entry);
  const ok = await confirmDialog({ title: `将“${title}”移入回收站？`, message: "30 天内可以在回收站恢复。", confirmText: "移入回收站", cancelText: "取消", danger: true });
  if (!ok) return;
  try {
    await api.deleteEntry(tab.id, entry.id);
    if (store.detail.open && store.detail.entryId === entry.id) {
      store.detail.open = false; store.detail.dirty = false; emit("detail-changed");
    }
    await reloadTab(tab.id);
    emit("entries-changed", { tabId: tab.id });
    toast("已移入回收站");
  } catch (e) { toast(e.message || "删除失败", "error"); }
}

async function quickFavorite(tab, entry) {
  const next = !entry.favorite;
  try {
    const r = await api.patchEntry(tab.id, entry.id, { favorite: next });
    const fav = !!r.entry?.favorite;
    entry.favorite = fav;
    const list = getEntries(tab.id);
    const i = list.findIndex((e) => e.id === entry.id);
    if (i >= 0) list[i] = { ...list[i], favorite: fav };
    if (store.detail.open && store.detail.entryId === entry.id) store.detail.entry = { ...store.detail.entry, favorite: fav };
    emit("entries-changed", { tabId: tab.id });
  } catch (e) { toast(e.message || "收藏失败", "error"); }
}

function favButton(tab, entry) {
  const on = !!entry.favorite;
  return h("button", {
    type: "button", class: "fav-btn" + (on ? " active" : ""),
    title: on ? "取消收藏" : "收藏", "aria-label": on ? "取消收藏" : "收藏",
    "aria-pressed": on ? "true" : "false",
    on: { click: (e) => { e.stopPropagation(); e.preventDefault(); quickFavorite(tab, entry); } },
  }, ic("star", 16));
}

/* ------------------------------------------------------------------ shared drag reorder */
function baseOrderIds(tab, ui) {
  const all = getEntries(tab.id);
  if (ui.sort === "manual") return buildManualOrder(tab, all, ui.order, "updated");
  return sortEntries(tab, all, ui.sort).map((e) => e.id);
}

function emitOrderChanged() {
  // Render synchronously via the shared event, keeping scroll positions stable after a drag.
  const content = document.getElementById("content");
  const contentTop = content ? content.scrollTop : 0;
  const board = document.querySelector(".board-v");
  const boardTop = board ? board.scrollTop : 0;
  emit("filter-changed");
  if (content) content.scrollTop = contentTop;
  const nextBoard = document.querySelector(".board-v");
  if (nextBoard) nextBoard.scrollTop = boardTop;
}

function applyOrder(tab, nextOrder) {
  const ui = tabUi(tab.id);
  ui.order = nextOrder;
  ui.sort = "manual";
  persistTabUi(tab.id);
  emitOrderChanged();
}

function reorderEntry(tab, dragId, targetId, place) {
  if (!dragId || !targetId || dragId === targetId) return;
  const ui = tabUi(tab.id);
  const next = moveIdInList(baseOrderIds(tab, ui), dragId, targetId, place);
  applyOrder(tab, next);
}

function newDragState() {
  return { id: null, suppressUntil: 0, blocked: false };
}

function isInteractiveTarget(target) {
  return !!(target && target.closest && target.closest("button, a, input, select, textarea, label"));
}

// Makes a card / row / table row draggable to reorder entries. Drop before/after is decided by
// the pointer position along the layout axis (x for gallery, y for list & table).
function attachSortableItem(el, { scope, entryId, axis, dragState, onDrop }) {
  el.setAttribute("draggable", "true");
  const clearMarks = (except) => {
    if (!scope) return;
    scope.querySelectorAll(".drop-before, .drop-after").forEach((x) => {
      if (x !== except) x.classList.remove("drop-before", "drop-after");
    });
  };
  const placeOf = (e) => {
    const r = el.getBoundingClientRect();
    if (axis === "x") return e.clientX > r.left + r.width / 2 ? "after" : "before";
    return e.clientY > r.top + r.height / 2 ? "after" : "before";
  };
  el.addEventListener("pointerdown", (e) => { dragState.blocked = isInteractiveTarget(e.target); });
  el.addEventListener("dragstart", (e) => {
    if (dragState.blocked) { e.preventDefault(); return; }
    dragState.id = entryId;
    dragState.suppressUntil = Date.now() + 300;
    try {
      e.dataTransfer.setData("text/entry-id", entryId);
      e.dataTransfer.effectAllowed = "move";
    } catch (_) {}
    el.classList.add("dragging");
  });
  el.addEventListener("dragend", () => {
    el.classList.remove("dragging", "drop-before", "drop-after");
    if (dragState.id === entryId) dragState.id = null;
    clearMarks();
    dragState.suppressUntil = Date.now() + 120;
  });
  el.addEventListener("dragover", (e) => {
    if (!dragState.id || dragState.id === entryId) return;
    e.preventDefault();
    e.stopPropagation();
    const place = placeOf(e);
    clearMarks(el);
    el.classList.toggle("drop-before", place === "before");
    el.classList.toggle("drop-after", place === "after");
    try { e.dataTransfer.dropEffect = "move"; } catch (_) {}
  });
  el.addEventListener("dragleave", (e) => {
    if (!el.contains(e.relatedTarget)) el.classList.remove("drop-before", "drop-after");
  });
  el.addEventListener("drop", (e) => {
    if (!dragState.id || dragState.id === entryId) return;
    e.preventDefault();
    e.stopPropagation();
    const place = placeOf(e);
    const dragId = dragState.id;
    dragState.id = null;
    dragState.suppressUntil = Date.now() + 250;
    el.classList.remove("drop-before", "drop-after", "dragging");
    clearMarks();
    onDrop(dragId, place);
  });
}

/* ------------------------------------------------------------------ gallery */
function renderGallery(tab, entries, view) {
  const cols = view.columns && view.columns !== "auto" ? `cols-${view.columns}` : "";
  const grid = h("div", { class: `gallery-grid ${cols}` });
  const dragState = newDragState();
  const sortable = (card, entry) => attachSortableItem(card, {
    scope: grid, entryId: entry.id, axis: "x", dragState,
    onDrop: (dragId, place) => reorderEntry(tab, dragId, entry.id, place),
  });
  for (const entry of entries) {
    const title = externalTitle(tab, entry);
    const cover = coverOf(tab, entry);
    const open = () => { if (Date.now() < dragState.suppressUntil) return; emit("open-entry", { tabId: tab.id, entryId: entry.id }); };
    const keyOpen = (e) => { if (e.key === "Enter") open(); };
    if (!cover) {
      const lines = galleryNoteLines(tab, entry);
      const card = h("div", { class: "gcard note-card", tabindex: "0", role: "button", on: { click: open, keydown: keyOpen } },
        h("div", { class: "note-card-inner" },
          h("div", { class: "note-card-title", text: title }),
          lines.length ? h("div", { class: "note-card-body" }, lines.map((line) => h("div", { class: "note-card-line", text: line }))) : null),
        favButton(tab, entry),
        quickActions(tab, entry));
      sortable(card, entry);
      grid.appendChild(card);
      continue;
    }
    const aspect = String(view.aspect || "3:4").replace(":", "-");
    const card = h("div", { class: "gcard", tabindex: "0", role: "button", on: { click: open, keydown: keyOpen } },
      h("div", { class: `cover ratio-${aspect}` }, h("img", { src: assetUrl(cover.assetId), alt: cover.caption || title, loading: "lazy" })),
      favButton(tab, entry),
      quickActions(tab, entry),
      h("div", { class: "gbody" }, h("div", { class: "gtitle", text: title })));
    sortable(card, entry);
    grid.appendChild(card);
  }
  return grid;
}

/* ------------------------------------------------------------------ list */
function renderList(tab, entries, view) {
  const wrap = h("div", { class: "list-view" });
  const dragState = newDragState();
  for (const entry of entries) {
    const title = externalTitle(tab, entry);
    const sub = subtitleOf(tab, entry, view.subtitleFields?.length ? view.subtitleFields : tab.subtitleFields);
    const meta = fmtTime(entry.updatedAt);
    const m = coverOf(tab, entry);
    // Only entries with a display image get a thumbnail; no placeholder / initial avatar.
    const thumb = m?.assetId
      ? h("div", { class: "thumb" }, h("img", { src: assetUrl(m.assetId), alt: "", loading: "lazy" }))
      : null;
    const open = () => { if (Date.now() < dragState.suppressUntil) return; emit("open-entry", { tabId: tab.id, entryId: entry.id }); };
    const row = h("div", { class: "lrow", tabindex: "0", role: "button",
      on: { click: open,
            keydown: (e) => { if (e.key === "Enter") open(); } } },
      thumb,
      h("div", { class: "lmain" }, h("div", { class: "ltitle" }, title, entry.favorite ? " ★" : ""), sub ? h("div", { class: "lsub", text: sub }) : null),
      h("div", { class: "lmeta", text: meta }),
      quickActions(tab, entry));
    attachSortableItem(row, {
      scope: wrap, entryId: entry.id, axis: "y", dragState,
      onDrop: (dragId, place) => reorderEntry(tab, dragId, entry.id, place),
    });
    wrap.appendChild(row);
  }
  return wrap;
}

/* ------------------------------------------------------------------ board (vertical groups) */
async function addBoardGroup(tab, field, currentOptions) {
  const name = await promptDialog({ title: "添加分组", label: "分组名称", placeholder: "例如：主角、配角、未登场", confirmText: "添加" });
  if (name === null) return;
  const v = name.trim();
  if (!v) { toast("分组名称不能为空", "error"); return; }
  if (currentOptions.includes(v)) { toast("这个分组已经存在"); return; }
  try {
    const def = cloneTabDef(tab);
    const f = findFieldInDef(def.fields, field.id);
    if (!f) return;
    f.options = [...(f.options || []), v];
    await api.updateTab(tab.id, def);
    await refreshBootstrap();
    toast("已添加分组");
  } catch (e) { toast(e.message || "添加失败", "error"); }
}

function cloneTabDef(tab) {
  const def = JSON.parse(JSON.stringify(tab));
  delete def._entryCount;
  return def;
}

function findFieldInDef(fields, fid) {
  for (const f of fields || []) {
    if (!f) continue;
    if (f.id === fid) return f;
    if (f.type === "box") {
      const hit = findFieldInDef(f.fields || [], fid);
      if (hit) return hit;
    }
  }
  return null;
}

async function patchGroupEntries(tab, fieldId, oldValue, newValue) {
  const affected = (getEntries(tab.id) || []).filter((e) => (e.values?.[fieldId] ?? "") === oldValue);
  for (const e of affected) {
    await api.patchEntry(tab.id, e.id, { values: { [fieldId]: newValue } });
  }
}

async function renameBoardGroup(tab, field, group, view) {
  if (!group || group.key === "__none__") return;
  const name = await promptDialog({ title: "重命名分组", label: "分组名称", value: group.label, confirmText: "保存" });
  if (name === null) return;
  const v = name.trim();
  if (!v) { toast("分组名称不能为空", "error"); return; }
  if (v === group.label) return;
  const options = Array.isArray(field.options) ? field.options : [];
  if (options.some((o) => o !== group.label && o === v)) { toast("这个分组已经存在", "error"); return; }
  try {
    const def = cloneTabDef(tab);
    const f = findFieldInDef(def.fields, field.id);
    if (!f) return;
    f.options = (Array.isArray(f.options) ? f.options : []).map((o) => (o === group.label ? v : o));
    await api.updateTab(tab.id, def);
    await patchGroupEntries(tab, field.id, group.label, v);
    const viewKey = view?.id || "board";
    const oldKey = boardCollapseKey(tab.id, viewKey, group.label);
    if (boardCollapsed.has(oldKey)) {
      boardCollapsed.set(boardCollapseKey(tab.id, viewKey, v), boardCollapsed.get(oldKey));
      boardCollapsed.delete(oldKey);
    }
    await refreshBootstrap();
    await reloadTab(tab.id);
    toast("已重命名分组");
  } catch (e) { toast(e.message || "重命名失败", "error"); }
}

async function deleteBoardGroup(tab, field, group, view) {
  if (!group || group.key === "__none__") return;
  const count = group.items?.length || 0;
  const ok = await confirmDialog({
    title: `删除分组“${group.label}”？`,
    message: `${count ? `组内 ${count} 个条目会变为未分组；` : ""}该选项会从“${field.label || field.id}”中移除。`,
    confirmText: "删除分组", cancelText: "取消", danger: true,
  });
  if (!ok) return;
  try {
    const def = cloneTabDef(tab);
    const f = findFieldInDef(def.fields, field.id);
    if (!f) return;
    f.options = (Array.isArray(f.options) ? f.options : []).filter((o) => o !== group.label);
    await api.updateTab(tab.id, def);
    await patchGroupEntries(tab, field.id, group.label, null);
    boardCollapsed.delete(boardCollapseKey(tab.id, view?.id || "board", group.label));
    await refreshBootstrap();
    await reloadTab(tab.id);
    toast("已删除分组");
  } catch (e) { toast(e.message || "删除失败", "error"); }
}

function toggleBoardGroupCollapsed(tabId, viewId, groupKey) {
  const key = boardCollapseKey(tabId, viewId, groupKey);
  if (boardCollapsed.has(key)) boardCollapsed.delete(key);
  else boardCollapsed.set(key, true);
  emit("filter-changed");
}

function renderBoard(tab, entries, view) {
  const gb = view.groupBy;
  const gf = gb ? fieldById(tab, gb) : null;
  if (!gf || gf.type !== "group") {
    return h("div", { class: "empty-state" }, ic("board", 28), h("h3", { text: "组需要一个分组" }),
      h("p", { text: "请在选项卡编辑器中添加“分组”字段。" }));
  }
  const viewKey = view.id || "board";
  const options = Array.isArray(gf.options) ? [...gf.options] : [];
  const groups = options.map((o) => ({ key: o, label: o, items: [] }));
  const other = { key: "__none__", label: "未分组", items: [] };
  for (const e of entries) {
    const v = e.values?.[gb];
    const g = groups.find((x) => x.key === v);
    if (g) g.items.push(e); else other.items.push(e);
  }
  if (other.items.length || !groups.length) groups.push(other);

  const board = h("div", { class: "board-v" });
  const bar = h("div", { class: "board-toolbar" },
    h("button", { class: "btn small", on: { click: () => addBoardGroup(tab, gf, options) } }, ic("plus", 14), "添加分组"));
  board.appendChild(bar);

  const dragState = newDragState();
  const allById = new Map(entries.map((e) => [e.id, e]));
  const clearDropMarks = () => {
    board.querySelectorAll(".drop-before, .drop-after").forEach((x) => x.classList.remove("drop-before", "drop-after"));
    board.querySelectorAll(".group-box.drag-over").forEach((x) => x.classList.remove("drag-over"));
  };
  const groupAllowsDrop = (groupKey, dragId) => {
    if (!groupKey || groupKey === "__none__") {
      const e = allById.get(dragId);
      return !!(e && !(e.values?.[gb] ?? ""));
    }
    return true;
  };
  const dropCard = async (dragId, targetGroupKey, targetId, place) => {
    const all = getEntries(tab.id);
    const dragEntry = all.find((e) => e.id === dragId);
    if (!dragEntry) return;
    if (targetGroupKey && targetGroupKey !== "__none__") {
      boardCollapsed.delete(boardCollapseKey(tab.id, viewKey, targetGroupKey));
    }
    const ui = tabUi(tab.id);
    const prevOrder = Array.isArray(ui.order) ? [...ui.order] : [];
    const prevSort = ui.sort;
    const base = baseOrderIds(tab, ui);
    let next;
    if (targetId) {
      next = moveIdInList(base, dragId, targetId, place);
    } else {
      next = base.filter((id) => id !== dragId);
      next.push(dragId);
    }
    const oldVal = dragEntry.values?.[gb] ?? "";
    const targetVal = targetGroupKey === "__none__" ? oldVal : targetGroupKey;
    const groupChanged = targetVal !== oldVal;
    if (groupChanged) {
      dragEntry.values = { ...(dragEntry.values || {}), [gb]: targetVal };
      dragEntry.updatedAt = new Date().toISOString();
    }
    ui.order = next;
    ui.sort = "manual";
    persistTabUi(tab.id);
    emitOrderChanged();
    if (groupChanged) {
      try {
        await api.patchEntry(tab.id, dragId, { values: { [gb]: targetVal } });
      } catch (err) {
        dragEntry.values[gb] = oldVal;
        ui.order = prevOrder;
        ui.sort = prevSort;
        persistTabUi(tab.id);
        toast(err.message || "移动失败", "error");
        emitOrderChanged();
      }
    }
  };

  for (const g of groups) {
    const collapsed = boardCollapsed.get(boardCollapseKey(tab.id, viewKey, g.key)) === true;
    const list = h("div", { class: "group-entry-list", hidden: collapsed });
    for (const entry of g.items) {
      const title = externalTitle(tab, entry);
      const sub = subtitleOf(tab, entry, view.cardFields?.length ? view.cardFields : tab.subtitleFields);
      const row = h("div", { class: "group-entry", tabindex: "0", dataset: { entryId: entry.id },
        on: {
          click: () => {
            if (Date.now() < dragState.suppressUntil) return;
            emit("open-entry", { tabId: tab.id, entryId: entry.id });
          },
          keydown: (e) => { if (e.key === "Enter") emit("open-entry", { tabId: tab.id, entryId: entry.id }); },
        } },
        h("div", { class: "ge-main" },
          h("div", { class: "ge-title", text: title }),
          sub ? h("div", { class: "ge-sub", text: sub }) : null),
        quickActions(tab, entry));
      row.setAttribute("draggable", "true");
      const rowAllowed = (dragId) => groupAllowsDrop(g.key, dragId);
      const placeOnRow = (e) => {
        const r = row.getBoundingClientRect();
        return e.clientY > r.top + r.height / 2 ? "after" : "before";
      };
      row.addEventListener("pointerdown", (e) => { dragState.blocked = isInteractiveTarget(e.target); });
      row.addEventListener("dragstart", (e) => {
        if (dragState.blocked) { e.preventDefault(); return; }
        dragState.id = entry.id;
        dragState.suppressUntil = Date.now() + 300;
        try {
          e.dataTransfer.setData("text/entry-id", entry.id);
          e.dataTransfer.effectAllowed = "move";
        } catch (_) {}
        row.classList.add("dragging");
      });
      row.addEventListener("dragend", () => {
        row.classList.remove("dragging", "drop-before", "drop-after");
        if (dragState.id === entry.id) dragState.id = null;
        clearDropMarks();
        dragState.suppressUntil = Date.now() + 120;
      });
      row.addEventListener("dragover", (e) => {
        if (!dragState.id) return;
        if (dragState.id === entry.id || !rowAllowed(dragState.id)) { e.stopPropagation(); return; }
        e.preventDefault();
        e.stopPropagation();
        const place = placeOnRow(e);
        board.querySelectorAll(".group-entry .drop-before, .group-entry .drop-after").forEach((x) => {
          if (x !== row) x.classList.remove("drop-before", "drop-after");
        });
        board.querySelectorAll(".group-box.drag-over").forEach((x) => x.classList.remove("drag-over"));
        row.classList.toggle("drop-before", place === "before");
        row.classList.toggle("drop-after", place === "after");
        try { e.dataTransfer.dropEffect = "move"; } catch (_) {}
      });
      row.addEventListener("dragleave", (e) => {
        if (!row.contains(e.relatedTarget)) row.classList.remove("drop-before", "drop-after");
      });
      row.addEventListener("drop", (e) => {
        if (!dragState.id) return;
        if (dragState.id === entry.id || !rowAllowed(dragState.id)) { e.stopPropagation(); return; }
        e.preventDefault();
        e.stopPropagation();
        const place = placeOnRow(e);
        const dragId = dragState.id;
        dragState.id = null;
        dragState.suppressUntil = Date.now() + 250;
        row.classList.remove("drop-before", "drop-after", "dragging");
        clearDropMarks();
        dropCard(dragId, g.key, entry.id, place);
      });
      list.appendChild(row);
    }
    if (!g.items.length) list.appendChild(h("div", { class: "group-empty", text: "拖动条目到这里" }));
    const toggleBtn = h("button", {
      class: "gb-toggle", type: "button",
      title: collapsed ? "展开分组" : "收起分组",
      "aria-label": `${collapsed ? "展开分组" : "收起分组"}：${g.label}`,
      "aria-expanded": collapsed ? "false" : "true",
      on: { click: () => toggleBoardGroupCollapsed(tab.id, viewKey, g.key) },
    }, ic("chevron-down", 15), h("span", { class: "gb-name", text: g.label }),
      h("span", { class: "gb-count", text: `${g.items.length} 个` }));
    const head = h("div", { class: "group-box-head" },
      toggleBtn,
      h("span", { class: "gb-spacer" }),
      g.key !== "__none__" ? h("button", {
        class: "gb-action", type: "button", title: "重命名分组", "aria-label": `重命名分组：${g.label}`,
        on: { click: (e) => { e.stopPropagation(); renameBoardGroup(tab, gf, g, view); } },
      }, ic("edit", 14)) : null,
      g.key !== "__none__" ? h("button", {
        class: "gb-action danger", type: "button", title: "删除分组", "aria-label": `删除分组：${g.label}`,
        on: { click: (e) => { e.stopPropagation(); deleteBoardGroup(tab, gf, g, view); } },
      }, ic("trash", 14)) : null);
    const box = h("section", { class: "group-box" + (collapsed ? " collapsed" : ""), dataset: { group: g.key },
      on: {
        dragover: (e) => {
          if (!dragState.id || g.key === "__none__" || !groupAllowsDrop(g.key, dragState.id)) return;
          e.preventDefault();
          board.querySelectorAll(".group-entry .drop-before, .group-entry .drop-after").forEach((x) => x.classList.remove("drop-before", "drop-after"));
          box.classList.add("drag-over");
          try { e.dataTransfer.dropEffect = "move"; } catch (_) {}
        },
        dragleave: (e) => { if (!box.contains(e.relatedTarget)) box.classList.remove("drag-over"); },
        drop: (e) => {
          if (!dragState.id || g.key === "__none__" || !groupAllowsDrop(g.key, dragState.id)) return;
          e.preventDefault();
          box.classList.remove("drag-over");
          const dragId = dragState.id;
          dragState.id = null;
          dragState.suppressUntil = Date.now() + 250;
          clearDropMarks();
          dropCard(dragId, g.key, null, "end");
        },
      } },
      head,
      list);
    board.appendChild(box);
  }
  return board;
}

/* ------------------------------------------------------------------ graph kind (wheel zoom + left-drag pan) */
export function renderGraphView(container, tab) {
  const ui = tabUi(tab.id);
  const entries = visibleEntries(tab, ui);
  clear(container);
  if (!entries.length) {
    container.appendChild(h("div", { class: "empty-state" },
      h("h3", { text: `还没有${tab.entryLabel || "节点"}` }),
      h("p", { text: `点击“＋ 新建${tab.entryLabel || "节点"}”开始；在条目里用“关联”字段连到其他条目，关系图会自动画出来。` }),
      h("button", { class: "btn primary", on: { click: () => emit("new-entry") } }, ic("plus", 16), `新建${tab.entryLabel || "节点"}`)));
    return;
  }
  const byId = new Map(entries.map((e) => [e.id, e]));
  const relFields = leafFields(tab).filter((f) => f.type === "relation" && f.target === tab.id);
  const n = entries.length;
  const VB_W = 1000, VB_H = 620;
  const cx = 500, cy = 300, rx = Math.min(380, 150 + n * 22), ry = 205;
  const pos = new Map();
  const sorted = [...entries].sort((a, b) => externalTitle(tab, a).localeCompare(externalTitle(tab, b), "zh-CN"));
  sorted.forEach((e, i) => {
    if (n === 1) { pos.set(e.id, { x: cx, y: cy }); return; }
    const a = (-Math.PI / 2) + (Math.PI * 2 * i) / n;
    pos.set(e.id, { x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) });
  });
  const SVG_NS = "http://www.w3.org/2000/svg";
  let svg;
  svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${VB_W} ${VB_H}`);
  svg.setAttribute("class", "graph-svg");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", `${tab.name}关系图`);
  const el = (name, attrs = {}, text) => {
    const node = document.createElementNS(SVG_NS, name);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const viewport = el("g", { class: "graph-viewport" });
  const edgeLayer = el("g"), labelLayer = el("g"), nodeLayer = el("g");
  viewport.append(edgeLayer, labelLayer, nodeLayer);
  svg.append(viewport);
  const seen = new Set();
  let edgeCount = 0;
  for (const e of entries) {
    for (const f of relFields) {
      const items = relationItems(e.values?.[f.id]);
      for (const it of items) {
        if (!it.entryId || !byId.has(it.entryId) || it.entryId === e.id) continue;
        const key = [e.id, it.entryId].sort().join("|");
        if (seen.has(key)) continue;
        seen.add(key);
        edgeCount++;
        const a = pos.get(e.id), b = pos.get(it.entryId);
        edgeLayer.append(el("line", { x1: a.x, y1: a.y, x2: b.x, y2: b.y, class: "graph-edge" }));
        const lbl = it.label || f.label || "";
        if (lbl) {
          const t = el("text", { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 - 6, "text-anchor": "middle", class: "graph-edge-label" }, lbl.length > 14 ? lbl.slice(0, 14) + "…" : lbl);
          labelLayer.append(t);
        }
      }
    }
  }
  const palette = ["#f3e1da", "#e8efe4", "#e8eef1", "#f4ebd8", "#ece5f2", "#f6e3e0"];
  const strokes = ["#b55239", "#5f7a5a", "#547386", "#9a7b44", "#7e6590", "#a45d57"];
  let draggedRecently = false;
  sorted.forEach((e, i) => {
    const p = pos.get(e.id);
    const title = externalTitle(tab, e);
    const g = el("g", { class: "graph-node", "data-id": e.id, tabindex: "0", role: "button", "aria-label": title });
    g.append(el("circle", { cx: p.x, cy: p.y, r: 36, fill: palette[i % palette.length], stroke: strokes[i % strokes.length], "stroke-width": "1.5" }));
    g.append(el("text", { x: p.x, y: p.y + 6, "text-anchor": "middle", "font-size": "18", "font-weight": "700", fill: strokes[i % strokes.length] }, title.slice(0, 1)));
    g.append(el("text", { x: p.x, y: p.y + 57, "text-anchor": "middle", "font-size": "12.5", fill: "currentColor", class: "graph-node-name" }, title.length > 12 ? title.slice(0, 12) + "…" : title));
    g.addEventListener("click", () => { if (draggedRecently) return; emit("open-entry", { tabId: tab.id, entryId: e.id }); });
    g.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); emit("open-entry", { tabId: tab.id, entryId: e.id }); } });
    nodeLayer.append(g);
  });

  // Zoom / pan state (transform applied to the viewport group)
  let tx = 0, ty = 0, k = 1;
  const apply = () => { viewport.setAttribute("transform", `translate(${tx} ${ty}) scale(${k})`); };
  apply();
  const svgMetrics = () => {
    const r = svg.getBoundingClientRect();
    const s = Math.min(r.width / VB_W, r.height / VB_H) || 1;
    const ox = (r.width - VB_W * s) / 2;
    const oy = (r.height - VB_H * s) / 2;
    return { r, s, ox, oy };
  };
  const clientToSvg = (clientX, clientY) => {
    const m = svgMetrics();
    return { x: (clientX - m.r.left - m.ox) / m.s, y: (clientY - m.r.top - m.oy) / m.s };
  };
  svg.addEventListener("wheel", (ev) => {
    ev.preventDefault();
    const pt = clientToSvg(ev.clientX, ev.clientY);
    const factor = ev.deltaY < 0 ? 1.12 : 1 / 1.12;
    const nk = Math.min(4, Math.max(0.3, k * factor));
    if (nk === k) return;
    tx = pt.x - (pt.x - tx) * (nk / k);
    ty = pt.y - (pt.y - ty) * (nk / k);
    k = nk;
    apply();
  }, { passive: false });

  let drag = null;
  svg.addEventListener("mousedown", (ev) => {
    if (ev.button !== 0) return;
    const m = svgMetrics();
    drag = { startX: ev.clientX, startY: ev.clientY, startTx: tx, startTy: ty, s: m.s, moved: false };
    svg.classList.add("dragging");
    ev.preventDefault();
  });
  const onMove = (ev) => {
    if (!drag) return;
    const dx = ev.clientX - drag.startX;
    const dy = ev.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) > 3) drag.moved = true;
    if (drag.moved) {
      tx = drag.startTx + dx / (drag.s || 1);
      ty = drag.startTy + dy / (drag.s || 1);
      apply();
    }
  };
  const onUp = () => {
    if (!drag) return;
    const moved = drag.moved;
    drag = null;
    svg.classList.remove("dragging");
    if (moved) {
      draggedRecently = true;
      setTimeout(() => { draggedRecently = false; }, 80);
    }
  };
  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", onUp);
  // Clean up listeners if the graph view is replaced
  const observer = new MutationObserver(() => {
    if (!document.body.contains(svg)) {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      observer.disconnect();
    }
  });
  observer.observe(container, { childList: true, subtree: true });

  const meta = h("div", { class: "graph-meta" },
    h("span", { text: `${n} 个${tab.entryLabel || "节点"} · ${edgeCount} 条关系` }),
    h("span", { class: "faint", text: "滚轮缩放 · 按住左键拖动 · 点击节点打开条目" }));
  container.append(h("div", { class: "graph-page" }, meta, h("div", { class: "graph-stage" }, svg)));
}

/* ------------------------------------------------------------------ entry point */
export function renderCollectionView(container, tab) {
  const ui = tabUi(tab.id);
  const all = getEntries(tab.id);
  const entries = visibleEntries(tab, ui);
  const view = getView(tab);
  clear(container);
  if (!all.length) {
    container.appendChild(h("div", { class: "empty-state" },
      h("h3", { text: `还没有${tab.entryLabel || "条目"}` }),
      h("p", { text: `点击“＋ 新建${tab.entryLabel || "条目"}”开始，或从“＋ → 从模板库”载入现成结构。` }),
      h("button", { class: "btn primary", on: { click: () => emit("new-entry") } }, ic("plus", 16), `新建${tab.entryLabel || "条目"}`)));
    return;
  }
  if (!entries.length) {
    const isSearch = !!(ui.search || "").trim();
    container.appendChild(h("div", { class: "empty-state" },
      h("h3", { text: isSearch ? `没有找到匹配“${ui.search.trim()}”的${tab.entryLabel || "条目"}` : "当前筛选条件下没有条目。" }),
      h("p", { text: isSearch ? "换个关键词，或清除搜索条件。" : "清除筛选后再看看。" }),
      h("button", { class: "btn", on: { click: () => { ui.search = ""; ui.favOnly = false; emit("filter-changed"); } } }, isSearch ? "清除搜索" : "清除筛选")));
    return;
  }
  const renderer = VIEW_RENDERERS.get(view.type);
  if (renderer) {
    try {
      renderer({
        container, tab, entries, view, api, emit,
        helpers: { visibleEntries, fieldById, displayValue, externalTitle, formTab },
      });
    } catch (e) {
      container.appendChild(h("div", { class: "empty-state" },
        h("h3", { text: `自定义视图「${view.name || view.type}」渲染出错` }),
        h("p", { text: e.message || String(e) })));
    }
    return;
  }
  if (String(view.type || "").startsWith("x-")) {
    container.appendChild(h("div", { class: "empty-state" },
      h("h3", { text: `自定义视图「${view.name || view.type}」尚未注册渲染器` }),
      h("p", { text: "这是一个拓展视图类型。请在页面脚本中调用 window.ToWrite.registerView(\"视图类型\", renderer) 注册渲染函数；接口说明见《Tutorial.md》。" })));
    return;
  }
  container.appendChild(h("div", { class: "empty-state" },
    h("h3", { text: `未知视图类型「${view.type}」` }),
    h("p", { text: "请检查选项卡 JSON 或使用内置的 gallery / list / board 视图。" })));
}

// Built-in view renderers are registered through the same extensible interface, so advanced
// extensions can override them or add new view types (e.g. "x-timeline").
registerView("gallery", ({ container, tab, entries, view }) => container.appendChild(renderGallery(tab, entries, view)));
registerView("list", ({ container, tab, entries, view }) => container.appendChild(renderList(tab, entries, view)));
registerView("board", ({ container, tab, entries, view }) => container.appendChild(renderBoard(tab, entries, view)));

if (typeof window !== "undefined") {
  window.ToWrite = Object.assign(window.ToWrite || {}, {
    registerView,
    registeredViewTypes,
    version: "1.0.4",
  });
}

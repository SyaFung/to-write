// Data access helpers shared by views, fields, editor and app shell.
import { api } from "./api.js";
import { store, tabById, getEntries, setEntries, emit, dropTabCache, activeTab } from "./context.js";
import { normalizeSidebarTree } from "./sidebar_tree.js";

const loading = new Map();

export function applyTheme(theme) {
  document.documentElement.dataset.theme = theme === "dark" ? "dark" : "light";
}

export async function refreshBootstrap() {
  const data = await api.bootstrap();
  store.app = data.app || store.app;
  store.workspace = data.workspace || null;
  store.tabs = data.tabs || [];
  store.extensions = data.extensions || {};
  store.fieldTypes = data.fieldTypes || [];
  if (store.workspace) {
    store.workspace.sidebarTree = normalizeSidebarTree(store.workspace.sidebarTree, store.tabs);
  }
  applyTheme(store.workspace ? store.workspace.theme : "light");
  // drop caches of removed tabs + sync count cache
  const ids = new Set(store.tabs.map((t) => t.id));
  for (const tid of [...store.entries.keys()]) if (!ids.has(tid)) dropTabCache(tid);
  for (const t of store.tabs) {
    if (!store.ui[t.id]) store.ui[t.id] = null;
  }
  if (!store.workspace) {
    store.activeTabId = null;
  } else if (!store.activeTabId || !ids.has(store.activeTabId)) {
    const last = store.workspace.lastTabId;
    store.activeTabId = (last && ids.has(last)) ? last : (store.tabs[0]?.id || null);
  }
  emit("bootstrap");
  return data;
}

export function updateTabsFromList(tabs) {
  store.tabs = tabs;
  const ids = new Set(tabs.map((t) => t.id));
  for (const tid of [...store.entries.keys()]) if (!ids.has(tid)) dropTabCache(tid);
}

export function setActiveTab(tabId) {
  if (tabId && !tabById(tabId)) return;
  store.activeTabId = tabId;
  persistLastTab(tabId);
  emit("tab-changed");
}

let lastTabTimer = null;
export function persistLastTab(tabId) {
  clearTimeout(lastTabTimer);
  lastTabTimer = setTimeout(() => { if (tabId) api.updateWorkspace({ lastTabId: tabId }).catch(() => {}); }, 250);
}

const uiTimers = new Map();
export function persistTabUi(tabId) {
  const ui = store.ui[tabId];
  if (!ui) return;
  const snapshot = () => ({
    view: ui.view, sort: ui.sort, favOnly: !!ui.favOnly,
    order: Array.isArray(ui.order) ? [...ui.order] : [],
  });
  store.workspace.uiPrefs = store.workspace.uiPrefs || {};
  store.workspace.uiPrefs[tabId] = snapshot();
  clearTimeout(uiTimers.get(tabId));
  uiTimers.set(tabId, setTimeout(() => {
    api.updateWorkspace({ uiPrefs: { [tabId]: snapshot() } }).catch(() => {});
  }, 200));
}

export async function loadEntries(tabId, force = false) {
  if (!tabId) return [];
  if (!force && store.loaded.has(tabId)) return getEntries(tabId);
  if (loading.has(tabId)) return loading.get(tabId);
  const p = api.entries(tabId).then((d) => {
    const list = d.entries || [];
    setEntries(tabId, list);
    const tab = tabById(tabId);
    if (tab) tab._entryCount = list.length;
    return list;
  }).finally(() => loading.delete(tabId));
  loading.set(tabId, p);
  return p;
}

export async function reloadTab(tabId) {
  if (!tabId) return [];
  const list = await loadEntries(tabId, true);
  emit("entries-changed", { tabId });
  return list;
}

export function leafFields(fieldsOrTab) {
  const fields = Array.isArray(fieldsOrTab) ? fieldsOrTab : (fieldsOrTab?.fields || []);
  const out = [];
  const walk = (list) => {
    for (const f of list || []) {
      if (!f || typeof f !== "object") continue;
      if (f.type === "box") walk(f.fields || []);
      else out.push(f);
    }
  };
  walk(fields);
  return out;
}

export function allFields(fieldsOrTab) {
  const fields = Array.isArray(fieldsOrTab) ? fieldsOrTab : (fieldsOrTab?.fields || []);
  const out = [];
  const walk = (list) => {
    for (const f of list || []) {
      if (!f || typeof f !== "object") continue;
      out.push(f);
      if (f.type === "box") walk(f.fields || []);
    }
  };
  walk(fields);
  return out;
}

// Free-kind entries can override the tab's default form. Returns a tab-like object whose
// fields / sections / title settings come from entry.form (or the tab itself when absent).
export function formTab(tab, entry) {
  if (!tab) return tab;
  const f = entry && tab.kind === "free" ? entry.form : null;
  if (!f || !Array.isArray(f.fields)) return tab;
  return {
    ...tab,
    fields: f.fields,
    sections: Array.isArray(f.sections) ? f.sections : [],
    titleField: f.titleField ?? null,
    titleAlign: ["left", "center", "right"].includes(f.titleAlign) ? f.titleAlign : "left",
    showEntryTitle: f.showEntryTitle !== false,
    entryLabel: tab.entryLabel || "表单",
  };
}

export function fieldById(tab, fid, entry = null) {
  const src = entry ? formTab(tab, entry) : tab;
  return allFields(src).find((f) => f.id === fid) || null;
}

export function displayField(tab, entry = null) {
  return leafFields(entry ? formTab(tab, entry) : tab).find((f) => f.type === "display") || null;
}

export function titleTypeField(tab, entry = null) {
  return leafFields(entry ? formTab(tab, entry) : tab).find((f) => f.type === "title") || null;
}

export function relationItems(value) {
  if (Array.isArray(value)) return value.filter((v) => v && typeof v === "object");
  if (value && typeof value === "object") return [value];
  return [];
}

export function mediaValue(value) {
  if (value && typeof value === "object" && !Array.isArray(value) && typeof value.assetId === "string") return value;
  return null;
}

export function galleryItems(value) {
  if (!Array.isArray(value)) return [];
  return value.filter((v) => v && typeof v === "object" && v.assetId);
}

export function entryTitle(tab, entry) {
  if (!entry) return "";
  const ft = formTab(tab, entry);
  const vals = entry.values || {};
  const tf = ft?.titleField;
  const pick = (v) => {
    if (typeof v === "string" && v.trim()) return v.trim();
    if (typeof v === "number") return String(v);
    return "";
  };
  if (tf) {
    const v = pick(vals[tf]);
    if (v) return v;
  }
  for (const f of leafFields(ft)) {
    if (["title", "text", "longtext", "richtext"].includes(f.type)) {
      const v = pick(vals[f.id]);
      if (v) return v.slice(0, 60);
    }
  }
  return `未命名${tab?.entryLabel || "条目"}`;
}

// Name shown in tab views (gallery / list / table / board / graph): strictly the "标题" type field.
export function externalTitle(tab, entry) {
  if (!entry) return `未命名${tab?.entryLabel || "条目"}`;
  const tf = titleTypeField(tab, entry);
  const fallback = `未命名${tab?.entryLabel || "条目"}`;
  if (!tf) return fallback;
  const v = (entry.values || {})[tf.id];
  if (typeof v === "string" && v.trim()) return v.trim();
  if (typeof v === "number") return String(v);
  return fallback;
}

export function plainText(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    if (value.length && typeof value[0] === "object" && value[0] && ("type" in value[0]) && ("html" in value[0])) {
      return value.map((b) => String(b.html || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()).filter(Boolean).join(" ");
    }
    return value.map((x) => typeof x === "object" ? (x.label || x.name || x.text || x.caption || "") : plainText(x)).filter(Boolean).join("、");
  }
  if (typeof value === "object") {
    if (value.novelId) return String(value.title || "小说");
    if (typeof value.text === "string" && value.text.trim()) return value.text;
    if (value.name) return String(value.name);
    if (value.caption) return String(value.caption);
    if (value.label) return String(value.label);
    if (Array.isArray(value.columns) && Array.isArray(value.rows)) {
      return value.rows.map((r) => (r || []).join(" ")).join(" ");
    }
    return "";
  }
  return "";
}

export function displayValue(field, value) {
  if (value === null || value === undefined || value === "") return "";
  if (typeof field.type === "string" && field.type.startsWith("x-")) return plainText(value).slice(0, 80);
  switch (field.type) {
    case "number": return value === "" ? "" : `${value}${field.unit ? " " + field.unit : ""}`;
    case "rating": return `${"★".repeat(Math.max(0, Math.min(10, Number(value) || 0)))}`;
    case "progress": return `${Number(value) || 0}%`;
    case "boolean": return value ? "是" : "否";
    case "multiselect": return Array.isArray(value) ? value.join("、") : String(value);
    case "select": case "group": return String(value);
    case "date": return String(value);
    case "link": return String(value);
    case "image": return value?.caption || "";
    case "gallery": return `${galleryItems(value).length} 张图片`;
    case "file": return value?.name || "";
    case "audio": return value?.name || "";
    case "relation": {
      const items = relationItems(value);
      return items.map((it) => it.label || externalTitle(tabById(field.target), findEntryCache(field.target, it.entryId)) || "目标已删除").join("、");
    }
    case "novel": return value?.title || (value?.novelId ? "小说" : "");
    case "repeater": return Array.isArray(value) ? `${value.length} 项` : "";
    case "table": return Array.isArray(value?.rows) ? `${value.rows.length} 行` : "";
    case "title": return String(value || "");
    case "display": return value?.caption || "";
    case "longtext": return String(value || "").replace(/\s+/g, " ").slice(0, 80);
    case "richtext": return plainText(value).slice(0, 80);
    default: return plainText(value).slice(0, 80);
  }
}

export function findEntryCache(tabId, entryId) {
  const list = store.entries.get(tabId) || [];
  return list.find((e) => e.id === entryId) || null;
}

export function entryHaystack(tab, entry) {
  const parts = [entryTitle(tab, entry)];
  for (const f of leafFields(formTab(tab, entry))) {
    if (["section", "note", "formula", "box", "spacer"].includes(f.type)) continue;
    const v = entry?.values?.[f.id];
    if (v === null || v === undefined) continue;
    parts.push(flat(v));
  }
  return parts.join(" ").toLowerCase();
}
function flat(v) {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return v.map(flat).join(" ");
  if (typeof v === "object") {
    if (Array.isArray(v.rows)) return v.rows.map((r) => r.map(flat).join(" ")).join(" ");
    return Object.entries(v).filter(([k]) => k !== "assetId" && k !== "focal").map(([, x]) => flat(x)).join(" ");
  }
  return "";
}

export function sortEntries(tab, list, sort, order) {
  const arr = [...list];
  const title = (e) => externalTitle(tab, e).toLowerCase();
  if (sort === "name") arr.sort((a, b) => title(a).localeCompare(title(b), "zh-CN"));
  else if (sort === "created") arr.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  else if (sort === "manual") {
    const pos = new Map();
    (Array.isArray(order) ? order : []).forEach((id, i) => { if (!pos.has(id)) pos.set(id, i); });
    // Entries missing from the saved order (e.g. newly created) stay at the end in their original order.
    arr.sort((a, b) => (pos.has(a.id) ? pos.get(a.id) : Number.MAX_SAFE_INTEGER) - (pos.has(b.id) ? pos.get(b.id) : Number.MAX_SAFE_INTEGER));
  }
  else arr.sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
  return arr;
}

// Merge a saved manual order with all current entries; stale IDs are dropped and new entries
// are appended using fallbackSort so a drag never makes unrelated entries jump around.
export function buildManualOrder(tab, entries, existingOrder, fallbackSort = "updated") {
  const all = Array.isArray(entries) ? entries : [];
  const known = new Set(all.map((e) => e.id));
  const out = [];
  const seen = new Set();
  for (const id of Array.isArray(existingOrder) ? existingOrder : []) {
    if (known.has(id) && !seen.has(id)) { out.push(id); seen.add(id); }
  }
  const rest = all.filter((e) => !seen.has(e.id));
  const sortKey = fallbackSort && fallbackSort !== "manual" ? fallbackSort : "updated";
  for (const e of sortEntries(tab, rest, sortKey)) out.push(e.id);
  return out;
}

export function moveIdInList(list, dragId, targetId, place = "before") {
  const arr = (Array.isArray(list) ? list : []).filter((id) => id !== dragId);
  const idx = arr.indexOf(targetId);
  if (idx < 0) { arr.push(dragId); return arr; }
  arr.splice(place === "after" ? idx + 1 : idx, 0, dragId);
  return arr;
}

export function downloadTabExport(tabId, withData) {
  return api.exportTab(tabId, withData).then(({ blob, filename }) => api.downloadBlob(blob, filename));
}

export { activeTab };

// Shared mutable app state + tiny event bus.
export const store = {
  token: "",
  app: { name: "To Write", version: "1.0.4" },
  workspace: null,
  tabs: [],
  extensions: {},
  fieldTypes: [],
  activeTabId: null,
  entries: new Map(),          // tabId -> array of entries
  loaded: new Set(),           // tabIds whose entries are loaded
  ui: {},                      // tabId -> { view, search, sort, favOnly, order }
  detail: {
    open: false, tabId: null, entryId: null, entry: null, backlinks: [],
    dirty: false, saving: false, pending: {}, pendingFavorite: false, error: null,
  },
  pageState: { tabId: null, entry: null, pending: {}, dirty: false, saving: false, timer: null },
  editor: null,
  save: { state: "saved", time: null },
  cleanup: new Map(),          // tabId -> function (extension iframe listener cleanup)
  overlayDepth: 0,
};

export const bus = new EventTarget();

export function emit(name, detail) {
  bus.dispatchEvent(new CustomEvent(name, { detail }));
}
export function on(name, fn) {
  bus.addEventListener(name, fn);
  return () => bus.removeEventListener(name, fn);
}

export function tabById(id) { return store.tabs.find((t) => t.id === id) || null; }
export function activeTab() { return tabById(store.activeTabId); }

export function tabUi(tabId) {
  const tab = tabById(tabId);
  const validViews = new Set([...(tab?.views || []).map((v) => v.id), "graph"]);
  if (!store.ui[tabId] || store.ui[tabId] === null) {
    const saved = (store.workspace.uiPrefs && store.workspace.uiPrefs[tabId]) || {};
    const view = saved.view && validViews.has(saved.view) ? saved.view : (tab?.defaultView || tab?.views?.[0]?.id || "gallery");
    store.ui[tabId] = {
      view, search: "", sort: saved.sort || "updated", favOnly: !!saved.favOnly,
      order: Array.isArray(saved.order) ? saved.order.filter((x) => typeof x === "string" && x) : [],
    };
  } else if (tab && !validViews.has(store.ui[tabId].view)) {
    store.ui[tabId].view = (tab.defaultView && validViews.has(tab.defaultView)) ? tab.defaultView : (tab.views?.[0]?.id || "gallery");
  }
  return store.ui[tabId];
}

export function getEntries(tabId) { return store.entries.get(tabId) || []; }
export function setEntries(tabId, entries) { store.entries.set(tabId, entries); store.loaded.add(tabId); }
export function dropTabCache(tabId) {
  store.entries.delete(tabId);
  store.loaded.delete(tabId);
  delete store.ui[tabId];
  const fn = store.cleanup.get(tabId);
  if (fn) { try { fn(); } catch (_) {} store.cleanup.delete(tabId); }
}

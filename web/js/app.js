// To Write — app shell, routing, modal flows, search, trash, shortcuts.
import { api, setToken, downloadBlob, tutorialUrl } from "./api.js";
import { h, ic, clear, toast, openModal, closeTopModal, closeAllModals, confirmDialog, promptDialog, openMenu, closeMenu, fmtTime, debounce } from "./ui.js";
import { store, bus, emit, on, tabById, activeTab, tabUi, getEntries, dropTabCache } from "./context.js";
import { refreshBootstrap, applyTheme, loadEntries, reloadTab, entryTitle, persistTabUi, persistLastTab, sortEntries } from "./data.js";
import { renderCollectionView, renderGraphView } from "./views.js";
import { openEntry, closeDetail, closeDetailForce, flushCurrentSave, renderPageTab, renderEntryPage, editEntryForm } from "./entry.js";
import { openTabEditor, isEditorOpen, closeTabEditor, saveEditorNow, editorUndo, editorRedo, collectEditorClosePayload } from "./editor.js";
import { collectNovelClosePayload } from "./novel.js";
import { renderExtensionTab, requestEnableExtension, disableExtension } from "./extension.js";
import { undo as undoAction, redo as redoAction, canUndo, canRedo, clearUndo } from "./undo.js";
import { TAB_COLORS } from "./presets.js";
import {
  tabRef, groupRef, normalizeSidebarTree, flattenTreeTabs, findGroup, canMoveNode, moveNode,
  addGroupNode, removeGroupKeepChildren, renameGroupNode, countGroupTabs,
} from "./sidebar_tree.js";

let shell = null;
let importInput = null;
let sse = null;
let reloadTimer = null;
let exiting = false;
const sidebarDrag = { ref: null, kind: null, blocked: false, suppressUntil: 0 };

/* ------------------------------------------------------------------ init */
function readToken() {
  const hash = new URLSearchParams(location.hash.replace(/^#/, ""));
  if (hash.get("token")) return hash.get("token");
  const q = new URLSearchParams(location.search);
  return q.get("token") || "";
}

async function init() {
  store.token = readToken();
  if (!store.token) {
    renderFatal("缺少本地访问令牌。", "请通过 python app.py 启动，并使用终端里显示的地址打开。");
    return;
  }
  setToken(store.token);
  try {
    await refreshBootstrap();
  } catch (e) {
    renderFatal("无法连接 To Write 本地服务。", e.message || "请确认程序仍在运行，然后刷新页面。");
    return;
  }
  buildShell();
  bindBus();
  bindKeys();
  setupSSE();
  renderAll();
  // A reload briefly fires pagehide (which schedules a close); cancelling it after load keeps F5 safe.
  setTimeout(() => { if (!exiting) api.pageAlive().catch(() => {}); }, 400);
}

function renderFatal(title, message) {
  const app = document.getElementById("app");
  clear(app);
  app.append(h("div", { class: "empty-home", style: { height: "100vh" } },
    h("h2", { text: title }), h("p", { text: message })));
}

/* ------------------------------------------------------------------ shell */
function buildShell() {
  const app = document.getElementById("app");
  clear(app);
  let wsName = null;
  let wsBtn;
  if (store.workspace) {
    wsName = h("span", { class: "ws-name", text: store.workspace.name });
    wsBtn = h("button", { class: "workspace-btn", title: "工作区菜单", on: { click: () => openWorkspaceMenu(wsBtn) } }, wsName, ic("chevron-down", 15));
  } else {
    wsBtn = h("button", { class: "workspace-btn create-first-ws", title: "创建工作区", on: { click: () => createFirstWorkspace() } }, ic("plus", 15), h("span", { class: "ws-name", text: "创建工作区" }));
  }
  const tabList = h("div", { class: "tab-list" });
  const plus = h("button", { class: "add-tab-btn", title: "新建或载入选项卡", "aria-label": "新建或载入选项卡", on: { click: () => openPlusPanel() } }, ic("plus", 20));
  const addGroupBtn = h("button", { class: "add-group-btn", type: "button", title: "新建选项卡组", "aria-label": "新建选项卡组", on: { click: () => createSidebarGroup(null) } }, ic("folder-plus", 18));
  const addRow = h("div", { class: "sidebar-add-row" }, plus, addGroupBtn);
  if (!store.workspace) addRow.style.display = "none";
  const statusDot = h("span", { class: "status-dot" });
  const statusText = h("span", { text: store.workspace ? "本地 · 已保存" : "未创建工作区" });
  const themeBtn = h("button", { class: "icon-btn theme-toggle", type: "button", title: "切换白昼模式 / 夜间模式", "aria-label": "切换白昼模式 / 夜间模式", on: { click: () => toggleTheme() } }, ic("moon", 17));
  const infoBtn = h("button", { class: "icon-btn side-action info-btn", type: "button", title: "应用信息", "aria-label": "应用信息", on: { click: () => openAboutModal() } }, ic("info", 17));
  const exitBtn = h("button", { class: "icon-btn side-action exit-btn", type: "button", title: "退出程序", "aria-label": "退出程序", on: { click: () => exitApp() } }, ic("power", 17));
  const sideActions = h("div", { class: "sidebar-actions" }, themeBtn, infoBtn, exitBtn);
  const bottomLeft = h("div", { class: "sidebar-bottom-left" },
    addRow, h("div", { class: "sidebar-status" }, statusDot, statusText));
  const sidebar = h("aside", { class: "sidebar" },
    h("div", { class: "brand", text: "To Write" }), wsBtn, tabList,
    h("div", { class: "sidebar-bottom" }, bottomLeft, sideActions));
  const topbarSlot = h("div", { id: "topbar-slot" });
  const contentInner = h("div", { class: "content-inner", id: "content-inner" });
  const content = h("div", { class: "content", id: "content" }, contentInner);
  const main = h("div", { class: "main" }, topbarSlot, content);
  app.append(h("div", { class: "app-shell" }, sidebar, main));

  importInput = h("input", { type: "file", accept: ".json,.zip,.ocpack.zip,application/json,application/zip", style: { display: "none" } });
  importInput.addEventListener("change", () => {
    const f = importInput.files && importInput.files[0];
    importInput.value = "";
    if (f) openImportModal(f);
  });
  document.body.appendChild(importInput);

  shell = { wsName, wsBtn, tabList, plus, addGroupBtn, addRow, statusDot, statusText, themeBtn, exitBtn, infoBtn, topbarSlot, content, contentInner, searchInput: null, searchTimer: null };
}

function updateThemeButton() {
  if (!shell?.themeBtn) return;
  const dark = store.workspace?.theme === "dark";
  clear(shell.themeBtn);
  shell.themeBtn.append(ic(dark ? "sun" : "moon", 17));
  shell.themeBtn.title = dark ? "切换到白昼模式" : "切换到夜间模式";
  shell.themeBtn.setAttribute("aria-label", dark ? "切换到白昼模式" : "切换到夜间模式");
}

/* ------------------------------------------------------------------ undo / redo */
function undoRedoButtons() {
  return [
    h("button", { class: "icon-btn", type: "button", "data-undo": "1", title: "撤销 (Ctrl+Z)", "aria-label": "撤销", disabled: !canUndo(), on: { click: () => doUndo() } }, ic("undo", 17)),
    h("button", { class: "icon-btn", type: "button", "data-redo": "1", title: "重做 (Ctrl+Y)", "aria-label": "重做", disabled: !canRedo(), on: { click: () => doRedo() } }, ic("redo", 17)),
  ];
}
function updateUndoButtons() {
  for (const b of document.querySelectorAll("[data-undo]")) b.disabled = !canUndo();
  for (const b of document.querySelectorAll("[data-redo]")) b.disabled = !canRedo();
}
async function doUndo() {
  try {
    await flushCurrentSave();
    const ok = await undoAction();
    if (ok) toast("已撤销");
  } catch (e) { toast(e.message || "撤销失败", "error"); }
}
async function doRedo() {
  try {
    await flushCurrentSave();
    const ok = await redoAction();
    if (ok) toast("已重做");
  } catch (e) { toast(e.message || "重做失败", "error"); }
}

function renderAll() {
  renderSidebar();
  renderTopbar();
  renderTabBody();
}

function applyWorkspaceLook() {
  applyTheme(store.workspace ? store.workspace.theme : "light");
  if (shell) {
    if (shell.wsName && store.workspace) shell.wsName.textContent = store.workspace.name;
    if (shell.plus) shell.plus.style.display = store.workspace ? "" : "none";
    if (shell.addRow) shell.addRow.style.display = store.workspace ? "" : "none";
    updateThemeButton();
  }
  document.title = store.workspace && store.workspace.name && store.workspace.name !== "我的工作区" ? `${store.workspace.name} · To Write` : "To Write";
  updateUndoButtons();
}

function sortTabsByTreeOrder(order) {
  const pos = new Map((order || []).map((id, i) => [id, i]));
  store.tabs.sort((a, b) => (pos.has(a.id) ? pos.get(a.id) : 1e9) - (pos.has(b.id) ? pos.get(b.id) : 1e9));
}

function cloneSidebarTree() {
  return JSON.parse(JSON.stringify(store.workspace?.sidebarTree || []));
}

async function persistSidebarTree(tree, revert = null) {
  if (!store.workspace) return;
  const prevTree = revert?.oldTree ?? JSON.parse(JSON.stringify(store.workspace.sidebarTree || []));
  const prevOrder = revert?.oldOrder ?? [...(store.workspace.tabOrder || [])];
  const normalized = normalizeSidebarTree(tree, store.tabs || []);
  const tabOrder = flattenTreeTabs(normalized);
  store.workspace.sidebarTree = normalized;
  store.workspace.tabOrder = tabOrder;
  sortTabsByTreeOrder(tabOrder);
  renderSidebar();
  try {
    await api.updateWorkspace({ sidebarTree: normalized, tabOrder });
  } catch (e) {
    store.workspace.sidebarTree = prevTree;
    store.workspace.tabOrder = prevOrder;
    sortTabsByTreeOrder(prevOrder);
    renderSidebar();
    toast(e.message || "保存分组失败", "error");
  }
}

async function toggleSidebarGroup(groupId) {
  if (!store.workspace) return;
  const tree = cloneSidebarTree();
  const g = findGroup(tree, groupId);
  if (!g) return;
  g.collapsed = !g.collapsed;
  await persistSidebarTree(tree);
}

async function createSidebarGroup(parentGroupId = null) {
  if (!store.workspace) return;
  if (parentGroupId) {
    const check = cloneSidebarTree();
    if (!findGroup(check, parentGroupId)) return;
  }
  const name = await promptDialog({
    title: parentGroupId ? "新建子分组" : "新建分组",
    label: "分组名称",
    value: "新分组",
    confirmText: "创建",
  });
  if (name === null) return;
  const v = name.trim();
  if (!v) { toast("请填写分组名称", "error"); return; }
  const tree = cloneSidebarTree();
  const g = addGroupNode(tree, v, parentGroupId);
  if (!g) { toast("找不到父分组", "error"); return; }
  await persistSidebarTree(tree);
  toast("已创建分组");
}

async function renameSidebarGroup(groupId, oldName) {
  if (!store.workspace) return;
  const name = await promptDialog({ title: "重命名分组", label: "分组名称", value: oldName || "", confirmText: "保存" });
  if (name === null) return;
  const v = name.trim();
  if (!v) { toast("分组名称不能为空", "error"); return; }
  const tree = cloneSidebarTree();
  if (!renameGroupNode(tree, groupId, v)) return;
  await persistSidebarTree(tree);
  toast("已重命名分组");
}

async function deleteSidebarGroup(groupId, name) {
  if (!store.workspace) return;
  const ok = await confirmDialog({
    title: `删除分组“${name}”？`,
    message: "组内的选项卡和子分组会移到上一级，不会被删除。",
    confirmText: "删除分组", cancelText: "取消", danger: true,
  });
  if (!ok) return;
  const tree = cloneSidebarTree();
  if (!removeGroupKeepChildren(tree, groupId)) return;
  await persistSidebarTree(tree);
  toast("已删除分组");
}

function openSidebarGroupMenu(anchor, group) {
  openMenu(anchor, [
    { label: "新建子分组", icon: "folder-plus", onClick: () => createSidebarGroup(group.id) },
    { label: "重命名分组", icon: "edit", onClick: () => renameSidebarGroup(group.id, group.name) },
    { sep: true },
    { label: "删除分组", icon: "trash", danger: true, onClick: () => deleteSidebarGroup(group.id, group.name) },
  ], { align: "left" });
}

async function moveSidebarNode(dragRef, targetRef, place) {
  const tree = cloneSidebarTree();
  const res = moveNode(tree, dragRef, targetRef, place);
  if (!res.moved) return;
  await persistSidebarTree(tree);
}

function renderSidebar() {
  if (!shell) return;
  clear(shell.tabList);
  if (!store.workspace) {
    if (shell.statusText) shell.statusText.textContent = "未创建工作区";
    applyWorkspaceLook();
    return;
  }
  const tree = normalizeSidebarTree(store.workspace.sidebarTree, store.tabs || []);
  store.workspace.sidebarTree = tree;
  const drag = sidebarDrag;

  const clearDropMarks = (keep = null) => {
    shell.tabList.querySelectorAll(".side-drop-before, .side-drop-after, .side-drop-inside, .drop-inside").forEach((el) => {
      if (el !== keep) el.classList.remove("side-drop-before", "side-drop-after", "side-drop-inside", "drop-inside");
    });
  };
  const rowPlace = (row, e, kind) => {
    const r = row.getBoundingClientRect();
    const ratio = r.height ? (e.clientY - r.top) / r.height : 0.5;
    if (kind === "group") {
      if (ratio <= 0.28) return "before";
      if (ratio >= 0.72) return "after";
      return "inside";
    }
    return ratio < 0.5 ? "before" : "after";
  };
  const markDrop = (el, place, kind) => {
    el.classList.toggle("side-drop-before", place === "before");
    el.classList.toggle("side-drop-after", place === "after");
    el.classList.toggle("side-drop-inside", place === "inside" && kind === "group");
  };
  const endDrag = () => {
    clearDropMarks();
    document.body.classList.remove("side-dragging");
    drag.ref = null; drag.kind = null; drag.suppressUntil = Date.now() + 180;
  };
  const attachDrop = (el, ref, kind, forcePlace = null) => {
    el.addEventListener("dragover", (e) => {
      if (!drag.ref) return;
      const place = forcePlace || rowPlace(el, e, kind);
      if (!canMoveNode(store.workspace.sidebarTree, drag.ref, ref, place)) {
        el.classList.remove("side-drop-before", "side-drop-after", "side-drop-inside", "drop-inside");
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      clearDropMarks(el);
      if (forcePlace === "inside" && el.classList.contains("side-children")) {
        el.classList.add("side-drop-inside");
      } else {
        markDrop(el, place, kind);
      }
      try { e.dataTransfer.dropEffect = "move"; } catch (_) {}
    });
    el.addEventListener("dragleave", (e) => {
      if (!el.contains(e.relatedTarget)) el.classList.remove("side-drop-before", "side-drop-after", "side-drop-inside", "drop-inside");
    });
    el.addEventListener("drop", async (e) => {
      if (!drag.ref) return;
      e.preventDefault();
      e.stopPropagation();
      const place = forcePlace || rowPlace(el, e, kind);
      const dragRef = drag.ref;
      el.classList.remove("side-drop-before", "side-drop-after", "side-drop-inside", "drop-inside");
      endDrag();
      if (canMoveNode(store.workspace.sidebarTree, dragRef, ref, place)) {
        await moveSidebarNode(dragRef, ref, place);
      }
    });
  };
  const attachDragSource = (row, ref, kind) => {
    row.setAttribute("draggable", "true");
    row.addEventListener("pointerdown", (e) => {
      drag.blocked = !!(e.target.closest && e.target.closest(".side-group-more, .side-tab-copy"));
    });
    row.addEventListener("dragstart", (e) => {
      if (drag.blocked) { e.preventDefault(); return; }
      drag.ref = ref; drag.kind = kind; drag.suppressUntil = Date.now() + 350;
      try {
        e.dataTransfer.setData("text/tw-side-ref", ref);
        e.dataTransfer.effectAllowed = "move";
      } catch (_) {}
      row.classList.add("dragging");
      document.body.classList.add("side-dragging");
    });
    row.addEventListener("dragend", () => {
      row.classList.remove("dragging");
      endDrag();
    });
  };
  const attachRootDrop = (el) => {
    el.addEventListener("dragover", (e) => {
      if (!drag.ref) return;
      if (!canMoveNode(store.workspace.sidebarTree, drag.ref, null, "root-end")) return;
      e.preventDefault();
      e.stopPropagation();
      clearDropMarks(el);
      el.classList.add("side-drop-inside");
      try { e.dataTransfer.dropEffect = "move"; } catch (_) {}
    });
    el.addEventListener("dragleave", (e) => {
      if (!el.contains(e.relatedTarget)) el.classList.remove("side-drop-inside");
    });
    el.addEventListener("drop", async (e) => {
      if (!drag.ref) return;
      e.preventDefault();
      e.stopPropagation();
      const dragRef = drag.ref;
      el.classList.remove("side-drop-inside");
      endDrag();
      await moveSidebarNode(dragRef, null, "root-end");
    });
  };

  const tabNode = (tabId) => {
    const tab = tabById(tabId);
    if (!tab) return null;
    const active = tab.id === store.activeTabId;
    const count = tab.kind === "extension" ? 0 : (tab._entryCount ?? getEntries(tab.id).length);
    const ref = tabRef(tab.id);
    const btn = h("button", {
      class: "tab-item" + (active ? " active" : ""), dataset: { id: tab.id }, title: tab.name,
      style: { "--tab-color": tab.color || "var(--accent)" },
      on: { click: () => { if (Date.now() < drag.suppressUntil) return; selectTab(tab.id); } },
    },
      h("span", { class: "tab-ico" }, ic(tab.icon || (tab.kind === "extension" ? "puzzle" : "layers"), 16)),
      h("span", { class: "tab-name", text: tab.name }),
      count ? h("span", { class: "tab-count", text: String(count) }) : null);
    const copyBtn = h("button", {
      class: "side-tab-copy", type: "button", title: "复制选项卡", "aria-label": `复制选项卡：${tab.name}`,
      on: { click: (e) => { e.stopPropagation(); duplicateTab(tab); } },
    }, ic("copy", 13));
    const row = h("div", { class: "side-node side-tab-node", dataset: { kind: "tab", ref } }, btn, copyBtn);
    attachDragSource(row, ref, "tab");
    attachDrop(row, ref, "tab");
    return row;
  };

  const groupNode = (group) => {
    const ref = groupRef(group.id);
    const total = countGroupTabs(group);
    const toggleBtn = h("button", {
      class: "side-group-toggle", type: "button", title: group.collapsed ? "展开分组" : "收起分组",
      "aria-label": group.collapsed ? `展开分组：${group.name}` : `收起分组：${group.name}`,
      "aria-expanded": group.collapsed ? "false" : "true",
      on: { click: (e) => { e.stopPropagation(); toggleSidebarGroup(group.id); } },
    }, ic("chevron-down", 14));
    const nameBtn = h("button", { class: "side-group-name", type: "button", title: "展开 / 收起分组", on: { click: () => toggleSidebarGroup(group.id) } }, group.name);
    const moreBtn = h("button", {
      class: "side-group-more", type: "button", title: "分组菜单", "aria-label": `分组菜单：${group.name}`,
      on: { click: (e) => { e.stopPropagation(); openSidebarGroupMenu(moreBtn, group); } },
    }, ic("more", 14));
    const row = h("div", { class: "side-node side-group-row", dataset: { kind: "group", ref } },
      toggleBtn,
      h("span", { class: "side-group-ico" }, ic("folder", 15)),
      nameBtn,
      total ? h("span", { class: "side-group-count", text: String(total) }) : null,
      moreBtn);
    attachDragSource(row, ref, "group");
    attachDrop(row, ref, "group");
    const wrap = h("div", { class: "side-group" + (group.collapsed ? " collapsed" : ""), dataset: { groupId: group.id } }, row);
    if (!group.collapsed) {
      const kids = h("div", { class: "side-children" });
      attachDrop(kids, ref, "group", "inside");
      for (const child of group.children || []) {
        if (child.type === "tab") { const el = tabNode(child.tabId); if (el) kids.append(el); }
        else kids.append(groupNode(child));
      }
      const tail = h("div", { class: "side-child-tail" + (total ? "" : " empty"), text: total ? "拖到此处放入分组末尾" : "空分组，拖动到这里" });
      attachDrop(tail, ref, "group", "inside");
      kids.append(tail);
      wrap.append(kids);
    }
    return wrap;
  };

  for (const node of tree) {
    if (node.type === "tab") { const el = tabNode(node.tabId); if (el) shell.tabList.append(el); }
    else shell.tabList.append(groupNode(node));
  }
  const rootDrop = h("div", { class: "side-root-drop", text: "拖到此处移到顶层" });
  attachRootDrop(rootDrop);
  shell.tabList.append(rootDrop);
  applyWorkspaceLook();
}

function updateSaveIndicator() {
  if (!shell) return;
  const s = store.save.state;
  shell.statusDot.className = "status-dot" + (s === "saved" ? "" : s === "error" ? " error" : " unsaved");
  shell.statusText.textContent = s === "saved" ? "本地 · 已保存" : s === "error" ? "本地 · 保存失败" : "本地 · 未保存";
}

/* ------------------------------------------------------------------ topbar */
function tabIconEl(tab, cls = "tab-ico") {
  return h("span", { class: cls, style: { color: tab.color || "var(--accent)" } }, ic(tab.icon || (tab.kind === "extension" ? "puzzle" : "layers"), 18));
}

function renderTopbar() {
  if (!shell) return;
  clear(shell.topbarSlot);
  shell.searchInput = null;
  const tab = activeTab();
  if (!tab) return;

  // full-page entry view gets a focused top bar: back + undo/redo
  if (store.detail.open && store.detail.tabId === tab.id) {
    const back = h("button", { class: "btn ghost back-top", on: { click: () => closeDetail() } }, ic("chevron-left", 16), `返回${tab.name}`);
    const crumb = h("span", { class: "muted small detail-crumb", text: `${tab.name} / ${entryTitle(tab, store.detail.entry || {})}` });
    const tools = h("div", { class: "topbar-tools" });
    if (tab.kind === "free") {
      tools.append(h("button", {
        class: "btn entry-form-top-btn", type: "button", title: "编辑条目表单", "aria-label": "编辑条目表单",
        on: { click: () => editEntryForm() },
      }, ic("edit", 16), h("span", { text: "编辑表单" })));
    }
    tools.append(...undoRedoButtons());
    shell.topbarSlot.append(h("header", { class: "topbar detail-topbar" }, h("div", { class: "topbar-title" }, back, crumb), tools));
    updateUndoButtons();
    return;
  }

  const count = tab.kind === "extension" ? 0 : (tab._entryCount ?? getEntries(tab.id).length);
  const iconName = tab.icon || (tab.kind === "extension" ? "puzzle" : tab.kind === "graph" ? "graph" : "layers");
  const titleBox = h("div", { class: "topbar-title" },
    h("span", { class: "tab-ico", style: { background: "var(--accent-soft)", color: tab.color || "var(--accent)", width: "32px", height: "32px", borderRadius: "10px", display: "inline-flex", alignItems: "center", justifyContent: "center" } }, ic(iconName, 18)),
    h("h1", { text: tab.name }),
    tab.kind === "extension" ? null : h("span", { class: "badge", id: "topbar-count", text: String(count) }));
  const tools = h("div", { class: "topbar-tools" }, undoRedoButtons());
  const makeSearch = () => {
    const ui = tabUi(tab.id);
    const searchInput = h("input", { type: "search", placeholder: `搜索${tab.entryLabel || "条目"}…`, value: ui.search || "", "aria-label": `搜索${tab.entryLabel || "条目"}` });
    searchInput.addEventListener("input", () => {
      tabUi(tab.id).search = searchInput.value;
      updateClearTimer();
    });
    shell.searchInput = searchInput;
    return h("div", { class: "search-box" }, ic("search", 15), searchInput);
  };
  if (tab.kind === "collection" || tab.kind === "free") {
    const ui = tabUi(tab.id);
    const views = Array.isArray(tab.views) && tab.views.length ? tab.views : [{ id: "gallery", type: "gallery", name: "画廊" }];
    const viewSeg = h("div", { class: "seg" }, views.map((v) =>
      h("button", { type: "button", class: ui.view === v.id ? "active" : "", title: v.name, on: { click: () => {
        tabUi(tab.id).view = v.id; ui.view = v.id;
        persistTabUi(tab.id);
        renderTopbar(); renderTabBody();
      } } }, ic(v.type === "list" ? "list" : v.type === "board" ? "board" : "grid", 15), h("span", { class: "lbl", text: v.name }))));
    const favBtn = h("button", { class: "icon-btn" + (ui.favOnly ? " active" : ""), title: ui.favOnly ? "显示全部" : "只看收藏", on: { click: () => {
      const u = tabUi(tab.id); u.favOnly = !u.favOnly; favBtn.classList.toggle("active", u.favOnly); favBtn.title = u.favOnly ? "显示全部" : "只看收藏"; persistTabUi(tab.id); renderTabBody();
    } } }, ic("star", 17));
    const sortSel = h("select", { class: "select sort-select", title: "排序", on: { change: (e) => {
      const u = tabUi(tab.id);
      const next = e.target.value;
      if (next === "manual" && !(u.order && u.order.length)) {
        const prev = u.sort && u.sort !== "manual" ? u.sort : "updated";
        u.order = sortEntries(tab, getEntries(tab.id), prev).map((x) => x.id);
      }
      u.sort = next;
      persistTabUi(tab.id);
      renderTabBody();
    } } },
      [["updated", "最近修改"], ["created", "最近创建"], ["name", "名称"], ["manual", "手动排序"]].map(([v, l]) => h("option", { value: v, selected: ui.sort === v }, l)));
    const moreBtn = h("button", { class: "icon-btn", title: "更多", on: { click: () => openTabMenu(moreBtn, tab) } }, ic("more", 18));
    tools.append(makeSearch(), viewSeg, favBtn, sortSel, moreBtn,
      h("button", { class: "btn primary", on: { click: createNewEntry } }, ic("plus", 15), `新建${tab.entryLabel || "条目"}`));
  } else if (tab.kind === "graph") {
    const moreBtn = h("button", { class: "icon-btn", title: "更多", on: { click: () => openTabMenu(moreBtn, tab) } }, ic("more", 18));
    tools.append(makeSearch(), moreBtn,
      h("button", { class: "btn primary", on: { click: createNewEntry } }, ic("plus", 15), `新建${tab.entryLabel || "节点"}`));
  } else if (tab.kind === "page") {
    const moreBtn = h("button", { class: "icon-btn", title: "更多", on: { click: () => openTabMenu(moreBtn, tab) } }, ic("more", 18));
    tools.append(moreBtn);
  } else {
    const moreBtn = h("button", { class: "icon-btn", title: "更多", on: { click: () => openTabMenu(moreBtn, tab) } }, ic("more", 18));
    tools.append(moreBtn);
  }
  shell.topbarSlot.append(h("header", { class: "topbar" }, titleBox, tools));
  updateUndoButtons();
}

function updateClearTimer() {
  clearTimeout(shell.searchTimer);
  shell.searchTimer = setTimeout(() => { renderTabBody(); }, 160);
}

function updateTopbarCount() {
  const tab = activeTab();
  if (!tab) return;
  const el = document.getElementById("topbar-count");
  if (el) el.textContent = String(tab.kind === "extension" ? 0 : (getEntries(tab.id).length));
}

/* ------------------------------------------------------------------ tab body */
async function selectTab(tabId) {
  if (tabId === store.activeTabId) return;
  await flushCurrentSave();
  if (isEditorOpen()) closeTabEditor(true);
  closeDetailForce();
  closeMenu();
  // cleanup previous extension cleanup
  const prev = store.activeTabId;
  if (prev && prev !== tabId) {
    const fn = store.cleanup.get(prev);
    if (fn) { try { fn(); } catch (_) {} store.cleanup.delete(prev); }
  }
  store.activeTabId = tabId;
  persistLastTab(tabId);
  emit("tab-changed");
}

let bodyToken = 0;
async function renderTabBody() {
  if (!shell) return;
  const my = ++bodyToken;
  const tab = activeTab();
  shell.content.className = "content" + (!tab ? " empty-mode" : "");
  clear(shell.contentInner);
  if (!tab) {
    renderEmptyHome(shell.contentInner);
    return;
  }
  if (tab.kind === "extension") {
    clear(shell.contentInner);
    shell.content.className = "content ext-content";
    renderExtensionTab(shell.contentInner, tab);
    return;
  }
  if (!store.loaded.has(tab.id)) {
    shell.contentInner.append(h("div", { class: "empty-state" }, h("p", { text: "正在加载…" })));
    try { await loadEntries(tab.id); } catch (e) {
      if (my !== bodyToken) return;
      clear(shell.contentInner);
      shell.contentInner.append(h("div", { class: "empty-state" }, h("h3", { text: "加载失败" }), h("p", { text: e.message || "" }), h("button", { class: "btn", on: { click: () => renderTabBody() } }, "重试")));
      return;
    }
    if (my !== bodyToken) return;
    updateTopbarCount();
    renderSidebar();
  }
  if (my !== bodyToken) return;
  if (store.detail.open && store.detail.tabId === tab.id) {
    renderEntryPage(shell.contentInner, tab);
    return;
  }
  if (tab.kind === "page") {
    await renderPageTab(shell.contentInner, tab);
  } else if (tab.kind === "graph") {
    renderGraphView(shell.contentInner, tab);
  } else {
    renderCollectionView(shell.contentInner, tab);
  }
  updateTopbarCount();
}

function renderEmptyHome(host) {
  if (!store.workspace) {
    host.append(h("div", { class: "empty-home" },
      h("h2", { text: "欢迎来到 To Write" }),
      h("p", { text: "还没有工作区，先创建一个工作区开始使用。" }),
      h("div", { class: "actions" },
        h("button", { class: "btn primary", on: { click: () => createFirstWorkspace() } }, ic("plus", 18), "创建工作区"))));
    return;
  }
  host.append(h("div", { class: "empty-home" },
    h("h2", { text: "欢迎来到 To Write" }),
    h("p", { text: "新建一个选项卡，或载入现有的 JSON" }),
    h("div", { class: "actions" },
      h("button", { class: "btn primary", on: { click: () => openPlusPanel() } }, ic("plus", 18), "新建选项卡"),
      h("button", { class: "btn", on: { click: () => { shell ? importInput.click() : null; } } }, "载入 JSON"))));
}

async function createFirstWorkspace() {
  const name = await promptDialog({ title: "创建工作区", label: "工作区名称", value: "我的工作区", confirmText: "创建" });
  if (name === null) return;
  const v = name.trim();
  if (!v) { toast("请填写工作区名称", "error"); return; }
  try {
    const r = await api.createWorkspace(v);
    await api.switchWorkspace(r.workspace.id);
    toast("已创建工作区");
    setTimeout(() => location.reload(), 150);
  } catch (e) { toast(e.message || "创建失败", "error"); }
}

async function createNewEntry() {
  const tab = activeTab();
  if (!tab || (tab.kind !== "collection" && tab.kind !== "free" && tab.kind !== "graph")) return;
  if (tab.kind === "free") {
    const ok = await confirmDialog({
      title: "新建表单",
      message: "将以选项卡当前的默认表单为基础创建一张新表单，创建后可以单独编辑这个条目的字段和样式。\n之后修改选项卡的默认表单，不会影响已经创建的表单。",
      confirmText: "创建表单", cancelText: "取消",
    });
    if (!ok) return;
  }
  try {
    const r = await api.createEntry(tab.id, { values: {} });
    const list = getEntries(tab.id);
    if (store.loaded.has(tab.id)) {
      list.unshift(r.entry);
      if (tab._entryCount !== undefined) tab._entryCount = list.length;
      emit("entries-changed", { tabId: tab.id });
    } else {
      await loadEntries(tab.id, true);
      emit("entries-changed", { tabId: tab.id });
    }
    renderSidebar();
    renderTabBody();
    openEntry(tab.id, r.entry.id, { mode: "edit" });
  } catch (e) { toast(e.message || "新建条目失败", "error"); }
}

/* ------------------------------------------------------------------ "+" panel / new / import / templates */
function modalBodyClose(close) { return close; }

function openPlusPanel() {
  let m = null;
  const close = () => { if (m) m.close(); };
  const opt = (icon, title, desc, onClick) => h("button", { class: "option-card", on: { click: onClick } },
    h("span", { class: "oc-ico" }, ic(icon, 21)),
    h("span", { class: "oc-main" }, h("div", { class: "oc-title", text: title }), h("div", { class: "oc-desc", text: desc })),
    h("span", { class: "oc-arrow" }, ic("chevron-right", 18)));
  const content = h("div", {},
    opt("edit", "从空白创建", "选择形态与名称，进入选项卡编辑器", () => { close(); openNewTabModal(); }),
    opt("file", "载入 JSON 文件", "导入 .json 或 .ocpack.zip", () => { close(); importInput.click(); }),
    opt("layers", "从模板库选择", "在这里按需载入模板", () => { close(); openTemplateModal(); }));
  m = openModal({ title: "新建或载入选项卡", content, size: "narrow" });
}

function openNewTabModal() {
  const nameInput = h("input", { type: "text", placeholder: "例如：人物档案" });
  const descInput = h("textarea", { placeholder: "这个选项卡用来记录什么？", style: { minHeight: "70px" } });
  const kind = { v: "free" };
  const viewsChoice = { gallery: true, list: true, board: true };
  const kinds = [
    ["free", "自由型", "每个条目可使用不同样式的表单"],
    ["collection", "集合型", "管理多条结构相同的条目"],
    ["page", "单页型", "只有一张固定表单"],
    ["graph", "关系图", "把条目与关联字段画成静态关系图"],
    ["extension", "扩展型", "自定义面板，可用图形、HTML 与 Python"],
  ];
  const kindHints = {
    free: "自由型：选项卡里的表单只是新建表单时的基础样式；创建条目后可单独编辑每个条目的表单，之后修改选项卡样式不会影响已有条目。",
    collection: "集合型：所有条目共用选项卡预设的表单样式，不能单独更改条目样式。",
    page: "单页型：整个选项卡只有一张固定表单。",
    graph: "关系图：把条目与关联字段画成静态关系图。",
    extension: "扩展型：创建后会在扩展目录生成 panel.html / style.css / app.js / main.py 空白文件。",
  };
  const defaultIconByKind = { free: "file", collection: "layers", page: "book", graph: "graph", extension: "puzzle" };
  const iconPresets = [
    ["layers", "图层"], ["file", "表单 / 文档"], ["user", "人物"], ["globe", "世界观"], ["book", "书籍"],
    ["graph", "关系图"], ["star", "星标"], ["heart", "喜爱"], ["folder", "资料夹"], ["tag", "标签"],
    ["image", "图片"], ["clock", "时间"], ["link", "链接"], ["edit", "记录"], ["map", "地图"],
    ["compass", "探索"], ["flag", "目标"], ["music", "音乐"], ["sparkles", "灵感"], ["home", "主页"],
    ["leaf", "自然"], ["puzzle", "扩展"],
  ];
  let chosenIcon = null;
  const viewDefs = [["gallery", "画廊"], ["list", "列表"], ["board", "组"]];
  const viewsField = h("div", { class: "form-field" },
    h("label", { text: "视图" }),
    h("div", { class: "view-check-row" }, viewDefs.map(([v, label]) =>
      h("label", { class: "view-check" }, h("input", { type: "checkbox", checked: viewsChoice[v], on: { change: (e) => { viewsChoice[v] = e.target.checked; } } }), label))),
    );
  const kindHint = h("div", { class: "form-hint", text: kindHints.free });
  const iconButtons = iconPresets.map(([name, label]) => {
    const btn = h("button", {
      type: "button", class: "icon-pick-item", title: label, "aria-label": `选项卡图标：${label}`,
      on: { click: () => { chosenIcon = name; syncIcons(); } },
    }, ic(name, 18));
    btn.dataset.icon = name;
    return btn;
  });
  const syncIcons = () => {
    const current = chosenIcon || defaultIconByKind[kind.v] || "layers";
    for (const btn of iconButtons) {
      const on = btn.dataset.icon === current;
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    }
  };
  const iconField = h("div", { class: "form-field" },
    h("label", { text: "图标" }),
    h("div", { class: "icon-pick-grid" }, iconButtons));
  const setKind = (v) => {
    kind.v = v;
    viewsField.hidden = !(v === "collection" || v === "free");
    kindHint.textContent = kindHints[v] || "";
    syncIcons();
  };
  const kindRow = h("div", { class: "radio-row" }, kinds.map(([v, label, desc]) =>
    h("label", { class: "radio-pill", title: desc }, h("input", { type: "radio", name: "new-kind", value: v, checked: v === "free", on: { change: () => { setKind(v); } } }), label)));
  kindRow.querySelectorAll(".radio-pill").forEach((el, i) => el.addEventListener("click", () => {
    kindRow.querySelectorAll("input")[i].checked = true;
    setKind(kinds[i][0]);
  }));
  setKind("free");
  const content = h("div", {},
    h("div", { class: "form-field" }, h("label", { text: "名称" }), nameInput),
    h("div", { class: "form-field" }, h("label", { text: "形态" }), kindRow, kindHint),
    iconField,
    viewsField,
    h("div", { class: "form-field" }, h("label", { text: "说明（可选）" }), descInput));
  const m = openModal({
    title: "新建选项卡", content, size: "narrow", dismissible: true,
    actions: [
      { label: "取消" },
      { label: "创建并编辑", kind: "primary", onClick: async (close) => {
        const name = nameInput.value.trim();
        if (!name) { toast("请填写选项卡名称", "error"); nameInput.focus(); return false; }
        let picked = null;
        if (kind.v === "collection" || kind.v === "free") {
          picked = Object.keys(viewsChoice).filter((k) => viewsChoice[k]);
          if (!picked.length) { toast("请至少选择一个视图", "error"); return false; }
        }
        const icon = chosenIcon || defaultIconByKind[kind.v] || "layers";
        close();
        await createBlankTab(name, kind.v, descInput.value.trim(), picked, icon);
      } },
    ],
  });
  setTimeout(() => nameInput.focus(), 30);
}

function randomHex(n = 8) {
  const arr = new Uint8Array(n);
  crypto.getRandomValues(arr);
  return [...arr].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function createBlankTab(name, kind, description, selectedViews = null, icon = "") {
  const color = TAB_COLORS[Math.floor(Math.random() * TAB_COLORS.length)];
  const id = `tab-${randomHex(4)}`;
  if (kind === "extension") {
    const def = {
      format: "towrite.tab/v1", version: 1, id, name, kind: "extension", description,
      icon: icon || "puzzle", color, apiVersion: 1, minAppVersion: "1.0.0",
      permissions: { "data.read": [], "data.write": [], "assets.read": false, "assets.write": false, network: [] },
      ui: { entry: "panel.html" }, backend: { entry: "main.py", timeoutMs: 10000 }, settings: [],
    };
    try {
      const tab = (await api.createTab(def)).tab;
      await refreshBootstrap();
      store.activeTabId = tab.id;
      emit("bootstrap"); emit("tab-changed");
      toast("已创建扩展选项卡，空白文件已生成在扩展目录");
    } catch (e) { toast(e.message || "创建失败", "error"); }
    return;
  }
  const baseFields = [
    { id: "title", label: "标题", type: "title", required: true, span: 2, placeholder: "给这个条目起个标题" },
    { id: "display", label: "展示图", type: "display", span: 1, aspect: "3:4" },
  ];
  if (kind === "graph") {
    const fields = [...baseFields,
      { id: "relations", label: "关联", type: "relation", span: 2, target: id, multiple: true, labeled: true, placeholder: "选择节点，并写一句关系" }];
    const draft = {
      format: "towrite.tab/v1", version: 1, id, name, kind: "graph", description,
      icon: icon || "graph", color, entryLabel: "节点",
      titleField: "title", coverField: "display", subtitleFields: [],
      sections: [
        { id: "basic", title: "节点信息", fields: ["title", "display"] },
        { id: "links", title: "关系", fields: ["relations"] },
      ],
      fields,
      views: [
        { id: "gallery", type: "gallery", name: "画廊", coverField: "display", titleField: "title", subtitleFields: [], cardFields: [], aspect: "3:4", columns: "auto" },
      ],
      defaultView: "gallery",
    };
    openTabEditor({ draft, isNew: true, sampleValues: {} });
    return;
  }
  if (kind === "page") {
    const fields = [...baseFields,
      { id: "content", label: "内容", type: "longtext", span: 2, placeholder: "在这里写长期维护的内容" }];
    const draft = {
      format: "towrite.tab/v1", version: 1, id, name, kind: "page", description,
      icon: icon || "book", color, entryLabel: "页面",
      titleField: "title", coverField: "display", subtitleFields: [],
      sections: [{ id: "basic", title: "页面内容", fields: ["title", "display", "content"] }],
      fields,
      views: [{ id: "gallery", type: "gallery", name: "画廊", coverField: "display", titleField: "title", subtitleFields: [], cardFields: [], aspect: "3:4", columns: "auto" }],
      defaultView: "gallery",
    };
    openTabEditor({ draft, isNew: true, sampleValues: {} });
    return;
  }
  const chosenRaw = Array.isArray(selectedViews) && selectedViews.length ? selectedViews : ["gallery", "list", "board"];
  const selected = ["gallery", "list", "board"].filter((k) => chosenRaw.includes(k));
  if (!selected.length) selected.push("gallery");
  const hasGallery = selected.includes("gallery");
  const hasBoard = selected.includes("board");
  const visualFields = [
    { id: "title", label: "标题", type: "title", required: true, span: 2, placeholder: "给这个条目起个标题" },
  ];
  if (hasGallery) {
    visualFields.push({ id: "display", label: "展示图", type: "display", span: 1, aspect: "3:4" });
  }
  if (hasBoard) {
    visualFields.push({ id: "group", label: "分组", type: "group", span: 1, hideInView: true, options: ["分组 1", "分组 2", "分组 3"] });
  }
  const builders = {
    gallery: () => ({ id: "gallery", type: "gallery", name: "画廊", coverField: hasGallery ? "display" : null, titleField: "title", subtitleFields: [], cardFields: [], aspect: "3:4", columns: "auto" }),
    list: () => ({ id: "list", type: "list", name: "列表", titleField: "title", subtitleFields: [], metaFields: [] }),
    board: () => ({ id: "board", type: "board", name: "组", groupBy: hasBoard ? "group" : null, cardFields: [] }),
  };
  const views = selected.map((k) => builders[k]());
  const isFree = kind === "free";
  const draft = {
    format: "towrite.tab/v1", version: 1, id, name, kind: isFree ? "free" : "collection", description,
    icon: icon || (isFree ? "file" : "layers"), color, entryLabel: isFree ? "表单" : "条目",
    titleField: "title", coverField: hasGallery ? "display" : null, subtitleFields: [],
    sections: [{ id: "basic", title: "基本信息", fields: visualFields.map((f) => f.id) }],
    fields: visualFields,
    views,
    defaultView: views[0].id,
  };
  openTabEditor({
    draft, isNew: true, sampleValues: {},
    notice: isFree
      ? "这是自由型选项卡的默认表单，只作为之后新建表单的基础样式；创建条目后，每个条目都可以单独编辑自己的表单。"
      : "集合型选项卡的所有条目共用这份表单样式，不能单独更改条目样式。",
  });
}

function openImportModal(file) {
  const mode = { v: "all" };
  const content = h("div", {},
    h("div", { class: "asset-link", style: { marginBottom: "12px" } }, ic("file", 18), h("span", { class: "al-name", text: file.name }), h("span", { class: "faint small", text: `${Math.max(1, Math.round(file.size / 1024))} KB` })),
    h("div", { class: "form-field" }, h("label", { text: "导入内容" }),
      h("div", { class: "radio-row" },
        h("label", { class: "radio-pill" }, h("input", { type: "radio", name: "imp-mode", value: "schema", on: { change: () => { mode.v = "schema"; } } }), "仅载入结构"),
        h("label", { class: "radio-pill" }, h("input", { type: "radio", name: "imp-mode", value: "all", checked: true, on: { change: () => { mode.v = "all"; } } }), "连同示例数据"))),
    h("p", { class: "small faint", style: { margin: "4px 0 0" }, text: "支持单个 .json 选项卡包，以及包含 panel.html / main.py 的 .ocpack.zip。" }));
  openModal({
    title: "导入选项卡", content, size: "narrow",
    actions: [
      { label: "取消" },
      { label: "导入", kind: "primary", onClick: async (close) => {
        close();
        await doImport(file, mode.v);
      } },
    ],
  });
}

async function doImport(file, mode) {
  try {
    const r = await api.importTab(file, mode);
    const tab = r.tab;
    await refreshBootstrap();
    store.activeTabId = tab.id;
    emit("bootstrap"); emit("tab-changed");
    toast(r.savedTemplate ? `已导入「${tab.name}」，并加入模板库` : `已导入「${tab.name}」`, "success");
  } catch (e) {
    toast(e.message || "无法导入", "error", 4200);
  }
}

async function openTemplateModal() {
  let tpls = [];
  try { tpls = (await api.templates()).templates || []; } catch (e) { toast(e.message || "读取模板失败", "error"); return; }
  if (!tpls.length) { toast("模板库是空的"); return; }
  const selected = { v: tpls[0].id };
  const mode = { v: "all" };
  let modal = null;
  const deleteTpl = async (t) => {
    const ok = await confirmDialog({
      title: `删除模板“${t.name}”？`,
      message: t.source === "user" ? "将从这个工作区的模板库中移除该导入模板。" : "将把该内置模板从当前工作区的模板库中移除（源文件仍保留）。",
      confirmText: "删除模板", cancelText: "取消", danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteTemplate(t.id);
      toast("已删除模板");
      if (modal) modal.close();
      openTemplateModal();
    } catch (e) { toast(e.message || "删除失败", "error"); }
  };
  const list = h("div", { class: "tpl-list" }, tpls.map((t, i) => {
    const radio = h("input", { type: "radio", name: "tpl-pick", checked: i === 0, on: { change: () => { selected.v = t.id; } } });
    const metaBits = [];
    if (t.source === "user") metaBits.push("导入的模板");
    if (t.extension) metaBits.push("扩展");
    else if (t.kind === "graph") metaBits.push("关系图");
    else metaBits.push(`${t.fieldCount} 个字段`);
    if (t.sampleCount) metaBits.push(`${t.sampleCount} 条示例`);
    const icon = t.extension ? "puzzle" : (t.kind === "graph" || t.id.startsWith("relationship") || t.id.startsWith("relations") ? "graph" : (t.id.startsWith("oc") ? "user" : (t.id.startsWith("novel") ? "book" : "globe")));
    return h("div", { class: "tpl-row-wrap" },
      h("label", { class: "tpl-row" }, radio,
        h("span", { class: "tpl-ico" }, ic(icon, 17)),
        h("span", { style: { flex: "1", minWidth: "0" } }, h("div", { class: "tpl-name", text: t.name }), h("div", { class: "tpl-desc", text: t.description || "" })),
        h("span", { class: "tpl-meta", text: metaBits.join(" · ") })),
      h("button", { type: "button", class: "mini-btn danger tpl-del-btn", title: "删除模板", "aria-label": `删除模板 ${t.name}`, on: { click: (e) => { e.preventDefault(); e.stopPropagation(); deleteTpl(t); } } }, ic("trash", 13)));
  }));
  const content = h("div", {},
    list,
    h("div", { class: "form-field", style: { marginTop: "14px" } }, h("label", { text: "导入内容" }),
      h("div", { class: "radio-row" },
        h("label", { class: "radio-pill" }, h("input", { type: "radio", name: "tpl-mode", value: "schema", on: { change: () => { mode.v = "schema"; } } }), "仅载入结构"),
        h("label", { class: "radio-pill" }, h("input", { type: "radio", name: "tpl-mode", value: "all", checked: true, on: { change: () => { mode.v = "all"; } } }), "连同示例数据"))),
    (() => {
      const fts = store.fieldTypes || [];
      const box = h("div", { class: "tpl-ext-box" },
        h("div", { class: "tpl-ext-title", text: "已导入的拓展字段类型" }));
      if (!fts.length) box.append(h("div", { class: "small faint", style: { padding: "4px 2px" }, text: "暂无拓展字段类型。可在选项卡编辑器“添加字段 → 拓展”或拓展管理中导入。" }));
      else {
        for (const ft of fts) {
          box.append(h("div", { class: "tpl-ext-row" },
            h("span", { class: "tpl-ext-ico", text: ft.icon || "拓" }),
            h("div", { class: "ml-main" }, h("div", { class: "tpl-ext-name", text: ft.label }), h("div", { class: "tpl-ext-desc", text: ft.description || "" })),
            h("button", { type: "button", class: "btn small danger", on: { click: async () => {
              const ok = await confirmDialog({ title: `删除拓展字段类型“${ft.label}”？`, message: "删除后将从模板库和编辑器“拓展”页签中移除。", confirmText: "删除", cancelText: "取消", danger: true });
              if (!ok) return;
              try { await api.deleteFieldType(ft.id); await refreshBootstrap(); if (modal) modal.close(); openTemplateModal(); toast("已删除字段类型"); }
              catch (e) { toast(e.message || "删除失败", "error"); }
            } } }, ic("trash", 13), "删除")));
        }
      }
      return box;
    })(),
    h("div", { class: "tpl-footer" },
      h("button", { type: "button", class: "btn small ghost tpl-tutorial-btn", on: { click: () => window.open(tutorialUrl(), "_blank", "noopener") } }, "如何制作扩展")));
  modal = openModal({
    title: "模板库", subtitle: "在这里按需载入模板；导入的外部选项卡也会自动出现在这里。", content, size: "wide",
    actions: [
      { label: "取消" },
      { label: "载入", kind: "primary", onClick: async (close) => {
        close();
        try {
          const tab = (await api.loadTemplate(selected.v, mode.v)).tab;
          await refreshBootstrap();
          store.activeTabId = tab.id;
          emit("bootstrap"); emit("tab-changed");
          toast(`已导入「${tab.name}」`, "success");
        } catch (e) { toast(e.message || "载入失败", "error", 4200); }
      } },
    ],
  });
}

/* ------------------------------------------------------------------ tab menu */
function openTabMenu(anchor, tab) {
  const items = [];
  if (tab.kind !== "extension") items.push({ label: "编辑选项卡", icon: "edit", onClick: () => editTab(tab) });
  items.push({ label: "复制选项卡", icon: "copy", onClick: () => duplicateTab(tab) });
  items.push({ label: "导出选项卡", icon: "download", onClick: () => exportTab(tab, false) });
  items.push({ label: "导出选项卡与数据", icon: "download", onClick: () => exportTab(tab, true) });
  if (tab.kind !== "extension") {
    items.push({ sep: true });
    items.push({ label: "清空所有条目", icon: "trash", danger: true, onClick: () => clearTabEntries(tab) });
  }
  items.push({ sep: true });
  items.push({ label: "删除", icon: "trash", danger: true, onClick: () => deleteTab(tab) });
  openMenu(anchor, items, { align: "right" });
}

async function clearTabEntries(tab) {
  const n = tab._entryCount ?? getEntries(tab.id).length;
  if (!n) { toast("这个选项卡还没有条目"); return; }
  const ok = await confirmDialog({
    title: `清空“${tab.name}”的全部条目？`,
    message: `将把 ${n} 个条目移入回收站，30 天内可以恢复。`,
    confirmText: "清空所有条目", cancelText: "取消", danger: true,
  });
  if (!ok) return;
  try {
    if (store.detail.open && store.detail.tabId === tab.id) { closeDetailForce(); emit("detail-changed"); }
    const r = await api.clearEntries(tab.id);
    await reloadTab(tab.id);
    emit("entries-changed", { tabId: tab.id });
    emit("bootstrap");
    toast(`已将 ${r.count} 个条目移入回收站`);
  } catch (e) { toast(e.message || "清空失败", "error"); }
}

async function editTab(tab) {
  if (isEditorOpen()) return;
  let sampleValues = null;
  try {
    let entries = getEntries(tab.id);
    if (!store.loaded.has(tab.id)) entries = await loadEntries(tab.id);
    sampleValues = entries[0]?.values ? JSON.parse(JSON.stringify(entries[0].values)) : null;
  } catch (_) {}
  const notice = tab.kind === "free"
    ? "正在编辑自由型选项卡的默认表单：这里的修改只作为新建表单的基础样式，不会影响已有条目。"
    : (tab.kind === "collection" ? "集合型选项卡的所有条目共用这份表单样式，修改会同步到所有条目。" : "");
  openTabEditor({ draft: tab, isNew: false, sampleValues, notice });
}

async function exportTab(tab, withData) {
  try {
    const { blob, filename } = await api.exportTab(tab.id, withData);
    downloadBlob(blob, filename);
    toast(`已导出“${filename}”`);
  } catch (e) { toast(e.message || "导出失败", "error"); }
}

async function duplicateTab(tab) {
  try {
    const { blob, filename } = await api.exportTab(tab.id, true);
    const file = new File([blob], filename, { type: "application/zip" });
    const copy = (await api.importTab(file, "all", false)).tab;
    await refreshBootstrap();
    store.activeTabId = copy.id;
    emit("bootstrap"); emit("tab-changed");
    toast("已复制选项卡");
  } catch (e) { toast(e.message || "复制失败", "error"); }
}

async function deleteTab(tab) {
  const ok = await confirmDialog({
    title: `删除选项卡“${tab.name}”？`,
    message: "删除后，选项卡及其条目会移入回收站，30 天内可恢复。",
    confirmText: "删除", cancelText: "取消", danger: true,
  });
  if (!ok) return;
  try {
    await api.deleteTab(tab.id);
    dropTabCache(tab.id);
    if (store.activeTabId === tab.id) { closeDetailForce(); store.activeTabId = null; }
    await refreshBootstrap();
    toast("已删除");
  } catch (e) { toast(e.message || "删除失败", "error"); }
}

/* ------------------------------------------------------------------ workspace menu */
function openWorkspaceMenu(anchor) {
  openMenu(anchor, [
    { header: "工作区" },
    { label: "切换工作区", icon: "folder", onClick: openWorkspacesModal },
    { label: "在资源管理器中打开", icon: "external", onClick: revealWorkspace },
    { label: "重命名工作区", icon: "edit", onClick: renameWorkspace },
    { label: "导出工作区", icon: "download", onClick: exportWorkspace },
    { label: "立即备份", icon: "clock", onClick: backupNow },
    { label: "备份记录", icon: "folder", onClick: openBackupsModal },
    { label: "新建选项卡组", icon: "folder-plus", onClick: () => createSidebarGroup(null) },
    { sep: true },
    { label: "清空工作区", icon: "trash", danger: true, onClick: clearWorkspace },
    { sep: true },
    { label: "回收站", icon: "trash", onClick: openTrashModal },
    { label: "扩展管理", icon: "puzzle", onClick: openExtensionsModal },
    { label: "快捷键", icon: "info", onClick: openShortcutsModal },
  ]);
}

async function revealWorkspace() {
  if (!store.workspace) return;
  try {
    await api.revealWorkspace();
  } catch (e) { toast(e.message || "无法打开工作区文件夹", "error"); }
}

async function clearWorkspace() {
  if (!store.workspace) return;
  const ok = await confirmDialog({
    title: `清空工作区“${store.workspace.name}”？`,
    message: "将删除当前工作区中的全部选项卡、条目、图片、小说、拓展字段与导入模板，并清空回收站和历史版本；备份文件会保留。此操作无法撤销。",
    confirmText: "清空工作区", cancelText: "取消", danger: true,
  });
  if (!ok) return;
  try {
    closeDetailForce();
    if (isEditorOpen()) closeTabEditor(true);
    await api.clearWorkspace();
    clearUndo();
    closeAllModals();
    await refreshBootstrap();
    toast("工作区已清空");
  } catch (e) { toast(e.message || "清空失败", "error"); }
}

async function quickRenameWorkspace(w, workspaces) {
  const name = await promptDialog({ title: "重命名工作区", label: "工作区名称", value: w.name, confirmText: "保存" });
  if (name === null) return;
  const v = name.trim();
  if (!v) { toast("工作区名称不能为空", "error"); return; }
  if ((workspaces || []).some((x) => x.id !== w.id && String(x.name || "").trim().toLowerCase() === v.toLowerCase())) {
    toast("已有同名工作区，请换一个名称。", "error");
    return;
  }
  try {
    await api.renameWorkspaceById(w.id, v);
    if (w.current) await refreshBootstrap();
    toast("已重命名工作区");
    closeAllModals();
    openWorkspacesModal();
  } catch (e) { toast(e.message || "重命名失败", "error"); }
}

async function quickDeleteWorkspace(w) {
  const ok = await confirmDialog({
    title: `删除工作区“${w.name}”？`,
    message: `将从工作区列表中移除这个工作区。托管在 To Write 目录内的工作区数据会移入 .deleted_workspaces 备份目录；外部文件夹不会被删除。${w.current ? "当前工作区被删除后会自动切换到其他工作区；如果没有其他工作区，将回到创建工作区界面。" : ""}`,
    confirmText: "删除工作区", cancelText: "取消", danger: true,
  });
  if (!ok) return;
  try {
    await api.deleteWorkspaceById(w.id);
    closeAllModals();
    toast("已删除工作区");
    if (w.current) setTimeout(() => location.reload(), 150);
    else openWorkspacesModal();
  } catch (e) { toast(e.message || "删除失败", "error"); }
}

async function openWorkspacesModal() {
  let data;
  try { data = await api.workspaces(); } catch (e) { toast(e.message || "读取工作区失败", "error"); return; }
  const body = h("div");
  const draw = (workspaces) => {
    clear(body);
    if (!workspaces.length) body.append(h("p", { class: "muted", style: { margin: "6px 0 10px" }, text: "还没有工作区。请在下方输入名称创建工作区。" }));
    const list = h("div", { class: "modal-list" });
    for (const w of workspaces) {
      const actions = h("div", { class: "ws-row-actions" },
        h("button", { class: "btn small", title: "重命名工作区", on: { click: () => quickRenameWorkspace(w, workspaces) } }, ic("edit", 13), "重命名"),
        w.current ? null : h("button", { class: "btn small primary", on: { click: async () => {
          try { await api.switchWorkspace(w.id); toast("正在切换工作区…"); setTimeout(() => location.reload(), 150); }
          catch (e) { toast(e.message || "切换失败", "error"); }
        } } }, "切换"),
        h("button", { class: "btn small danger", title: "删除工作区", on: { click: () => quickDeleteWorkspace(w) } }, ic("trash", 13), "删除"));
      list.append(h("div", { class: "modal-list-row" + (w.current ? " current-ws" : "") },
        h("span", { class: "tpl-ico" }, ic("folder", 17)),
        h("div", { class: "ml-main" },
          h("div", { class: "ml-title" }, w.name, w.current ? h("span", { class: "tag accent", style: { marginLeft: "6px", height: "20px", fontSize: "10px" }, text: "当前" }) : null),
          h("div", { class: "ml-sub", text: w.path || "" })),
        actions));
    }
    body.append(list);
    const nameInput = h("input", { type: "text", placeholder: "新工作区名称，例如：第二个故事" });
    const createBtn = h("button", { class: "btn primary", on: { click: async () => {
      const name = nameInput.value.trim();
      if (!name) { toast("请填写工作区名称", "error"); nameInput.focus(); return; }
      if (workspaces.some((x) => String(x.name || "").trim().toLowerCase() === name.toLowerCase())) { toast("已有同名工作区，请换一个名称。", "error"); nameInput.focus(); return; }
      try {
        const r = await api.createWorkspace(name);
        await api.switchWorkspace(r.workspace.id);
        toast("已新建并切换工作区…");
        setTimeout(() => location.reload(), 150);
      } catch (e) { toast(e.message || "新建失败", "error"); }
    } } }, ic("plus", 15), "新建工作区");
    body.append(h("div", { class: "ws-create-row" }, nameInput, createBtn));
    body.append(h("p", { class: "small faint", style: { margin: "8px 0 0" }, text: "每个工作区是独立的文件夹，数据互不影响；可以用“重命名”修改显示名称，用“删除”移除工作区。" }));
  };
  draw(data.workspaces || []);
  openModal({ title: "切换工作区", subtitle: "同时保存多个工作区；可切换、重命名或删除工作区。", content: body, size: "wide", actions: [{ label: "关闭" }] });
}

async function renameWorkspace() {
  const name = await promptDialog({ title: "重命名工作区", label: "工作区名称", value: store.workspace.name, confirmText: "保存" });
  if (name === null) return;
  const v = name.trim();
  if (!v) { toast("名称不能为空", "error"); return; }
  try { await api.updateWorkspace({ name: v }); await refreshBootstrap(); applyWorkspaceLook(); toast("已保存", "success"); }
  catch (e) { toast(e.message || "保存失败", "error"); }
}

async function exportWorkspace() {
  try { const { blob, filename } = await api.exportWorkspace(); downloadBlob(blob, filename); toast("已导出工作区"); }
  catch (e) { toast(e.message || "导出失败", "error"); }
}

async function backupNow() {
  try { const r = await api.backupNow(); toast("备份完成", "success"); }
  catch (e) { toast(e.message || "备份失败", "error"); }
}

async function openBackupsModal() {
  let list = [];
  try { list = (await api.backups()).backups || []; } catch (e) { toast(e.message || "读取失败", "error"); return; }
  const body = h("div");
  if (!list.length) body.append(h("p", { class: "muted", text: "还没有备份。" }));
  else {
    body.append(h("p", { class: "small muted", style: { margin: "0 0 8px" }, text: "每天首次打开时自动备份；保留最近 7 份每日、4 份每周备份。" }));
    body.append(h("div", { class: "modal-list" }, list.map((b) => h("div", { class: "modal-list-row" },
      ic("clock", 16),
      h("div", { class: "ml-main" }, h("div", { class: "ml-title", text: b.name }), h("div", { class: "ml-sub", text: `${fmtTime(b.modifiedAt)} · ${Math.max(1, Math.round(b.size / 1024))} KB` }))))));
  }
  openModal({ title: "备份记录", subtitle: "备份保存在工作区的 backups/ 目录中。", content: body, size: "narrow" });
}

async function toggleTheme() {
  if (!store.workspace) { toast("请先创建工作区"); return; }
  const theme = store.workspace.theme === "dark" ? "light" : "dark";
  try {
    await api.updateWorkspace({ theme });
    store.workspace.theme = theme;
    applyTheme(theme);
    updateThemeButton();
    toast(theme === "dark" ? "已切换到夜间模式" : "已切换到白昼模式");
  } catch (e) { toast(e.message || "切换失败", "error"); }
}

function buildCloseSaves() {
  const saves = [];
  const D = store.detail;
  if (D.open && D.tabId && D.entryId) {
    const patch = {};
    if (D.pending && Object.keys(D.pending).length) patch.values = { ...D.pending };
    if (D.pendingFavorite) patch.favorite = !!D.entry?.favorite;
    if (Object.keys(patch).length) saves.push({ kind: "entry", tabId: D.tabId, entryId: D.entryId, ...patch });
  }
  const P = store.pageState;
  if (P.tabId && P.entry && P.pending && Object.keys(P.pending).length) {
    saves.push({ kind: "entry", tabId: P.tabId, entryId: P.entry.id, values: { ...P.pending } });
  }
  const nv = collectNovelClosePayload();
  if (nv && nv.novelId && nv.doc) saves.push({ kind: "novel", novelId: nv.novelId, doc: nv.doc });
  const ed = collectEditorClosePayload();
  if (ed) saves.push(ed.kind ? ed : { kind: "tab", ...ed });
  return saves;
}

// Closing the browser window via the native X button: save pending edits with a beacon and ask
// the backend to stop after a short grace period (cancelled if the page is actually reloading).
function sendWindowClose() {
  if (exiting || !store.token) return;
  const payload = JSON.stringify({ saves: buildCloseSaves() });
  const url = `/api/window-close?token=${encodeURIComponent(store.token)}`;
  try {
    const blob = new Blob([payload], { type: "application/json" });
    if (navigator.sendBeacon && navigator.sendBeacon(url, blob)) return;
  } catch (_) {}
  try {
    fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: payload, keepalive: true }).catch(() => {});
  } catch (_) {}
}

async function exitApp() {
  const ok = await confirmDialog({
    title: "退出 To Write？",
    message: "退出前会自动保存当前修改，并终止本地后端服务。",
    confirmText: "保存并退出", cancelText: "取消", danger: true,
  });
  if (!ok) return;
  exiting = true;
  try { await flushCurrentSave(); } catch (_) {}
  const saveErr = store.detail.error || store.pageState.error;
  if (saveErr) { exiting = false; toast("自动保存失败，未退出：" + saveErr, "error", 4200); return; }
  try {
    await api.shutdown();
    const app = document.getElementById("app");
    if (app) {
      clear(app);
      app.append(h("div", { class: "exit-screen" },
        h("div", { class: "exit-card" },
          h("h2", { text: "修改已自动保存，后端已终止" }),
          h("p", { text: "请关闭网页窗口。" }))));
    }
    setTimeout(() => { try { window.close(); } catch (_) {} }, 180);
  } catch (e) {
    exiting = false;
    toast(e.message || "退出失败", "error");
  }
}

function openAboutModal() {
  const version = store.app?.version || "1.0.4";
  const row = (k, v) => h("div", { class: "about-row" }, h("span", { class: "about-k", text: k }), h("span", { class: "about-v", text: v }));
  const body = h("div", { class: "about-box" },
    h("div", { class: "about-head" },
      h("div", { class: "about-logo" }, h("img", { src: "/icon.png", alt: "To Write" })),
      h("div", {},
        h("div", { class: "about-name", text: "To Write" }),
        h("div", { class: "about-sub", text: "离线写作与 OC 创作工作台" }))),
    h("div", { class: "about-rows" },
      row("软件名称", "To Write"),
      row("版本号", version),
      row("软件类型", "离线桌面创作工具"),
      row("作者", "SyaFung"),
      row("版权归属", "© 2026 SyaFung. 保留所有权利。")),
    h("p", { class: "about-foot", text: "感谢使用 To Write。" }));
  openModal({ title: "应用信息", subtitle: "关于本软件", content: body, size: "narrow", actions: [{ label: "关闭" }] });
}

function openShortcutsModal() {
  const rows = [["Ctrl+K", "全局搜索"], ["Ctrl+N", "新建条目"], ["Ctrl+S", "立即保存"], ["Ctrl+Z", "撤销（不在输入框内时）"], ["Ctrl+Y / Ctrl+Shift+Z", "重做（不在输入框内时）"], ["Esc", "关闭当前纸页 / 面板"], ["Alt+1…9", "切换到第 1–9 个选项卡"]];
  const body = h("div", { class: "modal-list" }, rows.map(([k, d]) => h("div", { class: "modal-list-row" },
    h("span", { class: "tag", text: k, style: { minWidth: "86px", justifyContent: "center" } }), h("span", { text: d }))));
  openModal({ title: "快捷键", content: body, size: "narrow" });
}

/* ------------------------------------------------------------------ trash */
async function openTrashModal() {
  let items = [];
  try { items = (await api.trash()).items || []; } catch (e) { toast(e.message || "读取回收站失败", "error"); return; }
  const body = h("div");
  const draw = (list) => {
    clear(body);
    if (!list.length) { body.append(h("p", { class: "muted", style: { margin: "8px 0" }, text: "回收站是空的。" })); return; }
    const wrap = h("div", { class: "modal-list" });
    for (const it of list) {
      wrap.append(h("div", { class: "modal-list-row" },
        h("div", { class: "ml-main" }, h("div", { class: "ml-title", text: it.title || "未命名条目" }), h("div", { class: "ml-sub", text: `${it.tabName} · ${fmtTime(it.deletedAt)}` })),
        h("button", { class: "btn small", on: { click: async () => {
          try { await api.restoreTrash(it.trashId); await refreshBootstrap(); const tid = it.tabId; if (tabById(tid)) { await reloadTab(tid); emit("entries-changed", { tabId: tid }); } toast(`已恢复“${it.title}”`, "success"); m.close(); }
          catch (e) { toast(e.message || "恢复失败", "error"); }
        } } }, "恢复"),
        h("button", { class: "btn small danger", on: { click: async () => {
          const ok = await confirmDialog({ title: `彻底删除“${it.title}”？`, message: "此操作无法撤销。", confirmText: "彻底删除", cancelText: "取消", danger: true });
          if (!ok) return;
          try { await api.purgeTrash(it.trashId); const fresh = (await api.trash()).items || []; draw(fresh); updateEmptyBtn(fresh.length); toast("已彻底删除"); }
          catch (e) { toast(e.message || "删除失败", "error"); }
        } } }, "彻底删除")));
    }
    body.append(wrap);
  };
  draw(items);
  const emptyBtn = h("button", { class: "btn danger", disabled: !items.length, on: { click: async () => {
    const ok = await confirmDialog({ title: "清空回收站", message: "彻底删除回收站里的全部条目？此操作无法撤销。", confirmText: "清空", cancelText: "取消", danger: true });
    if (!ok) return;
    try { await api.emptyTrash(); draw([]); emptyBtn.disabled = true; toast("回收站已清空"); }
    catch (e) { toast(e.message || "清空失败", "error"); }
  } } }, "清空回收站");
  const updateEmptyBtn = (n) => { emptyBtn.disabled = !n; };
  const m = openModal({ title: "回收站", subtitle: "删除的条目会在这里保留 30 天。", content: body, size: "wide", actions: [
    { label: "关闭" },
  ] });
  m.modal.querySelector(".modal-foot").prepend(emptyBtn);
}

/* ------------------------------------------------------------------ extensions management */
async function openExtensionsModal() {
  const body = h("div", { class: "ext-manage" });
  let tpls = [];
  try { tpls = (await api.templates()).templates || []; } catch (_) { tpls = []; }
  const m = openModal({ title: "拓展管理", content: body, size: "wide", actions: [{ label: "关闭" }] });
  const draw = () => {
    clear(body);
    // One unified list: installed extension tabs + all templates (built-in and imported)
    body.append(h("div", { class: "ext-sec-title", text: "扩展与模板" }));
    const exts = store.tabs.filter((t) => t.kind === "extension");
    const unified = [];
    for (const t of exts) {
      const enabled = !!store.extensions[t.id]?.enabled;
      unified.push(h("div", { class: "modal-list-row" },
        h("span", { class: "tpl-ico" }, ic("puzzle", 17)),
        h("div", { class: "ml-main" },
          h("div", { class: "ml-title" }, t.name, " ",
            h("span", { class: "tag" + (enabled ? " accent" : ""), style: { marginLeft: "6px", height: "20px", fontSize: "10px" }, text: "已安装 · " + (enabled ? "已启用" : "已停用") })),
          h("div", { class: "ml-sub", text: t.description || "" })),
        enabled
          ? h("button", { class: "btn small", on: { click: async () => { await disableExtension(t); draw(); } } }, "停用")
          : h("button", { class: "btn small primary", on: { click: async () => { const ok = await requestEnableExtension(t); if (ok) { draw(); if (store.activeTabId === t.id) renderTabBody(); } } } }, "启用"),
        h("button", { class: "btn small danger", on: { click: async () => {
          const ok = await confirmDialog({ title: `卸载“${t.name}”？`, message: "将移除扩展代码和选项卡入口。扩展创建的数据会保留在数据目录中。", confirmText: "卸载", cancelText: "取消", danger: true });
          if (!ok) return;
          try { await api.deleteTab(t.id); dropTabCache(t.id); await refreshBootstrap(); draw(); toast("已卸载扩展"); }
          catch (e) { toast(e.message || "卸载失败", "error"); }
        } } }, "卸载")));
    }
    for (const t of (tpls || [])) {
      const kindLabel = t.extension ? "扩展型" : (t.kind === "graph" ? "关系图" : (t.kind === "page" ? "单页型" : (t.kind === "free" ? "自由型" : "集合型")));
      const sourceLabel = t.source === "user" ? "导入的模板" : "系统自带";
      const row = h("div", { class: "modal-list-row" },
        h("span", { class: "tpl-ico" }, ic(t.extension ? "puzzle" : (t.kind === "graph" ? "graph" : (t.kind === "free" ? "file" : "layers")), 17)),
        h("div", { class: "ml-main" },
          h("div", { class: "ml-title" }, t.name, " ",
            h("span", { class: "tag", style: { marginLeft: "6px", height: "20px", fontSize: "10px" }, text: sourceLabel }),
            h("span", { class: "tag", style: { marginLeft: "4px", height: "20px", fontSize: "10px" }, text: kindLabel })),
          h("div", { class: "ml-sub", text: t.description || "" })),
        h("button", { class: "btn small primary", on: { click: async () => {
          try {
            const tab = (await api.loadTemplate(t.id, "all")).tab;
            await refreshBootstrap();
            store.activeTabId = tab.id;
            emit("bootstrap"); emit("tab-changed");
            tpls = (await api.templates()).templates || [];
            draw();
            toast(`已载入「${tab.name}」`, "success");
          } catch (e) { toast(e.message || "载入失败", "error"); }
        } } }, "载入"),
        h("button", { class: "btn small danger", on: { click: async () => {
          const ok = await confirmDialog({ title: `删除模板“${t.name}”？`, message: "将把该模板从模板库中移除；已安装的选项卡不受影响。", confirmText: "删除模板", cancelText: "取消", danger: true });
          if (!ok) return;
          try { await api.deleteTemplate(t.id); tpls = (await api.templates()).templates || []; draw(); toast("已删除模板"); }
          catch (e) { toast(e.message || "删除失败", "error"); }
        } } }, "删除模板"));
      unified.push(row);
    }
    if (!unified.length) body.append(h("p", { class: "muted small", style: { margin: "0 0 8px" }, text: "还没有扩展或模板。" }));
    else body.append(h("div", { class: "modal-list" }, unified));

    body.append(h("div", { class: "ext-sec-title", text: "拓展字段类型" }));
    const fts = store.fieldTypes || [];
    if (!fts.length) body.append(h("p", { class: "muted small", style: { margin: "0 0 8px" }, text: "还没有导入拓展字段类型。" }));
    else {
      const flist = h("div", { class: "modal-list" });
      for (const ft of fts) {
        flist.append(h("div", { class: "modal-list-row" },
          h("span", { class: "tpl-ico" }, h("span", { text: ft.icon || "拓" })),
          h("div", { class: "ml-main" }, h("div", { class: "ml-title" }, ft.label, h("span", { class: "tag", style: { marginLeft: "6px", height: "20px", fontSize: "10px" }, text: ft.hasBackend ? "含 Python 后端" : "字段面板" })), h("div", { class: "ml-sub", text: ft.description || "" })),
          h("button", { class: "btn small danger", on: { click: async () => {
            const ok = await confirmDialog({ title: `删除拓展字段类型“${ft.label}”？`, message: "删除后已使用该类型的字段会显示“未安装”提示。", confirmText: "删除", cancelText: "取消", danger: true });
            if (!ok) return;
            try { await api.deleteFieldType(ft.id); await refreshBootstrap(); draw(); toast("已删除字段类型"); }
            catch (e) { toast(e.message || "删除失败", "error"); }
          } } }, ic("trash", 13), "删除")));
      }
      body.append(flist);
    }
    const fileInput = h("input", { type: "file", accept: ".json,.zip,application/json,application/zip", style: { display: "none" } });
    fileInput.addEventListener("change", async () => {
      const file = fileInput.files && fileInput.files[0];
      fileInput.value = "";
      if (!file) return;
      try {
        const r = await api.importFieldType(file);
        await refreshBootstrap();
        draw();
        toast(`已导入字段类型「${r.fieldType?.label || ""}」`);
      } catch (e) { toast(e.message || "导入失败", "error", 4200); }
    });
    body.append(h("div", { class: "ext-manage-actions" },
      h("button", { class: "btn small", on: { click: () => fileInput.click() } }, ic("upload", 14), "导入拓展字段类型"), fileInput));
  };
  draw();
}

/* ------------------------------------------------------------------ global search */
async function openGlobalSearch() {
  if (isEditorOpen()) return;
  const input = h("input", { type: "search", placeholder: "搜索全部选项卡…", "aria-label": "全局搜索" });
  const results = h("div", { style: { marginTop: "6px" } });
  let seq = 0;
  const paint = async () => {
    const q = input.value.trim();
    const my = ++seq;
    clear(results);
    if (!q) { results.append(h("p", { class: "small faint", style: { padding: "14px 2px" }, text: "输入关键词搜索全部选项卡。" })); return; }
    try {
      const data = await api.search(q);
      if (my !== seq) return;
      const list = data.results || [];
      if (!list.length) { results.append(h("p", { class: "small faint", style: { padding: "14px 2px" }, text: "没有找到匹配的条目。" })); return; }
      const groups = new Map();
      for (const r of list) { if (!groups.has(r.tabId)) groups.set(r.tabId, { name: r.tabName, items: [] }); groups.get(r.tabId).items.push(r); }
      for (const [, g] of groups) {
        results.append(h("div", { class: "search-group-title", text: g.name }));
        for (const r of g.items) {
          results.append(h("button", { class: "search-result", on: { click: () => { m.close(); jumpToResult(r.tabId, r.entryId); } } },
            h("div", { class: "sr-title", text: r.title }), h("div", { class: "sr-snippet", text: r.snippet || "" })));
        }
      }
    } catch (e) { if (my === seq) { clear(results); results.append(h("p", { class: "small", style: { color: "var(--danger)", padding: "10px 2px" }, text: e.message || "搜索失败" })); } }
  };
  input.addEventListener("input", debounce(paint, 180));
  const content = h("div", {}, h("div", { class: "search-input-big" }, ic("search", 18), input), results);
  const m = openModal({ title: "全局搜索", content, size: "wide" });
  paint();
  setTimeout(() => input.focus(), 40);
}

async function jumpToResult(tabId, entryId) {
  if (activeTab()?.id !== tabId) {
    await flushCurrentSave();
    closeDetailForce();
    store.activeTabId = tabId;
    emit("tab-changed");
  }
  await loadEntries(tabId).catch(() => {});
  openEntry(tabId, entryId);
}

/* ------------------------------------------------------------------ SSE */
function setupSSE() {
  try {
    sse = new EventSource(`/api/events?token=${encodeURIComponent(store.token)}`);
    sse.addEventListener("change", (e) => {
      let ev;
      try { ev = JSON.parse(e.data); } catch (_) { return; }
      handleServerEvent(ev);
    });
    sse.onerror = () => {};
  } catch (_) {}
}

function handleServerEvent(ev) {
  const type = ev.type || "";
  const data = ev.data || {};
  if (type === "extension.updated") {
    store.extensions[data.tabId] = { enabled: !!data.enabled };
    if (store.activeTabId === data.tabId) renderTabBody();
    return;
  }
  if (type === "tab.created" || type === "tab.deleted" || type === "workspace.updated") {
    if (isEditorOpen() || document.querySelector(".overlay .modal")) return;
    scheduleBootstrapRefresh();
    return;
  }
  if (type === "tab.updated") {
    if (isEditorOpen()) return;
    scheduleBootstrapRefresh();
    return;
  }
  if (type === "entry.created" || type === "entry.updated" || type === "entry.deleted") {
    const tabId = data.tabId;
    if (!tabId) return;
    // ignore events for entries currently open with local unsaved changes
    if (store.detail.open && store.detail.tabId === tabId && store.detail.dirty) return;
    if (tabId === store.activeTabId) scheduleActiveReload();
    return;
  }
}

const scheduleBootstrapRefresh = debounce(async () => {
  try {
    await refreshBootstrap(); // refreshBootstrap already emits "bootstrap"
  } catch (_) {}
}, 220);

function scheduleActiveReload() {
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(async () => {
    const tab = activeTab();
    if (!tab || tab.kind === "extension" || isEditorOpen()) return;
    if (store.detail.open && store.detail.dirty) return;
    if (store.pageState.tabId === tab.id && store.pageState.dirty) return;
    try {
      await reloadTab(tab.id);
      updateTopbarCount();
      renderSidebar();
      if (!store.detail.open) renderTabBody();
    } catch (_) {}
  }, 160);
}

/* ------------------------------------------------------------------ bus & keys */
function bindBus() {
  on("bootstrap", () => { applyWorkspaceLook(); renderSidebar(); renderTopbar(); renderTabBody(); });
  on("tab-changed", () => { if (store.activeTabId) persistLastTab(store.activeTabId); renderSidebar(); renderTopbar(); closeMenu(); renderTabBody(); });
  on("entries-changed", (e) => {
    const d = e.detail || {};
    renderSidebar();
    updateTopbarCount();
    if (d.silent) return;
    if (!shell || activeTab()?.id !== d.tabId) return;
    if (store.detail.open && store.detail.tabId === d.tabId) return; // entry page handles its own refresh via detail-changed
    renderTabBody();
  });
  on("detail-changed", () => {
    if (!shell) return;
    renderTopbar();
    renderTabBody();
  });
  on("undo-changed", () => updateUndoButtons());
  on("extension-changed", (e) => {
    if (store.activeTabId === e.detail?.tabId) { renderTopbar(); renderTabBody(); }
  });
  on("filter-changed", () => {
    const tab = activeTab();
    if (!tab) return;
    const ui = tabUi(tab.id);
    if (shell?.searchInput) shell.searchInput.value = ui.search || "";
    renderTopbar(); renderTabBody();
  });
  on("new-entry", () => createNewEntry());
  on("save-status", () => updateSaveIndicator());
  on("data-changed", () => {});
  on("detail-closed", () => { closeMenu(); });
}

function bindKeys() {
  document.addEventListener("keydown", (e) => {
    const mod = e.ctrlKey || e.metaKey;
    const tag = (e.target?.tagName || "").toLowerCase();
    const typing = tag === "input" || tag === "textarea" || tag === "select" || e.target?.isContentEditable;
    if (mod && e.key.toLowerCase() === "k") { e.preventDefault(); openGlobalSearch(); return; }
    if (mod && e.key.toLowerCase() === "s") {
      e.preventDefault();
      if (isEditorOpen()) { saveEditorNow(); return; }
      flushCurrentSave();
      return;
    }
    if (mod && isEditorOpen() && !typing && (e.key.toLowerCase() === "z" || e.key.toLowerCase() === "y")) {
      e.preventDefault();
      if (e.key.toLowerCase() === "y" || e.shiftKey) editorRedo(); else editorUndo();
      return;
    }
    if (mod && !typing && !isEditorOpen() && (e.key.toLowerCase() === "z" || e.key.toLowerCase() === "y")) {
      if (store.overlayDepth > 0) return;
      e.preventDefault();
      if (e.key.toLowerCase() === "y" || e.shiftKey) doRedo(); else doUndo();
      return;
    }
    if (mod && e.key.toLowerCase() === "n") {
      if (typing || isEditorOpen() || store.overlayDepth > 0) return;
      const tab = activeTab();
      if (tab && (tab.kind === "collection" || tab.kind === "free" || tab.kind === "graph")) { e.preventDefault(); createNewEntry(); }
      return;
    }
    if (e.key === "Escape") {
      if (document.querySelector(".menu")) { closeMenu(); return; }
      if (isEditorOpen()) { closeTabEditor(); return; }
      if (store.overlayDepth > 0) { if (closeTopModal()) return; }
      if (store.detail.open) { closeDetail(); return; }
    }
    if (e.altKey && !e.ctrlKey && !e.metaKey && /^[1-9]$/.test(e.key)) {
      const idx = Number(e.key) - 1;
      if (store.tabs[idx]) { e.preventDefault(); selectTab(store.tabs[idx].id); }
    }
  });
  window.addEventListener("pagehide", sendWindowClose);
  window.addEventListener("pageshow", () => { if (!exiting) api.pageAlive().catch(() => {}); });
}

init();

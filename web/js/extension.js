// Extension tab host: enable/permission flow + sandbox iframe bridge.
import { api, assetUrl } from "./api.js";
import { h, ic, clear, toast, openModal, confirmDialog } from "./ui.js";
import { store, tabById, emit, on } from "./context.js";
import { openEntry } from "./entry.js";

const frames = new Map();       // tabId -> iframe
const listeners = new Map();    // tabId -> message handler

function permList(tab) {
  const p = tab.permissions || {};
  const nameOf = (id) => tabById(id)?.name || id;
  const lines = [];
  const read = Array.isArray(p["data.read"]) ? p["data.read"] : [];
  const write = Array.isArray(p["data.write"]) ? p["data.write"] : [];
  if (read.includes("*")) lines.push(["eye", "可以读取所有选项卡"]);
  else read.forEach((id) => lines.push(["eye", `可以读取「${nameOf(id)}」`]));
  if (write.includes("*")) lines.push(["edit", "可以修改所有选项卡"]);
  else write.forEach((id) => lines.push(["edit", `可以修改「${nameOf(id)}」`]));
  if (p["assets.read"]) lines.push(["image", "可以读取你选择的图片和附件"]);
  if (p["assets.write"]) lines.push(["upload", "可以保存新的图片和附件"]);
  if (tab.backend) lines.push(["file", "包含在本机运行的 Python 代码"]);
  (Array.isArray(p.network) ? p.network : []).forEach((host) => lines.push(["globe", `可以访问 ${host}`]));
  if (Array.isArray(tab.settings) && tab.settings.length) lines.push(["settings", "可以读取和保存此扩展的设置"]);
  return lines;
}

export function requestEnableExtension(tab) {
  return new Promise((resolve) => {
    let answered = false;
    const lines = permList(tab);
    const content = h("div",
      h("p", { class: "small muted", style: { margin: "0 0 8px" }, text: tab.description || tab.name }),
      lines.length ? h("ul", { class: "perm-list" }, lines.map(([icon, text]) => h("li", {}, ic(icon, 15), h("span", { text })))) : null,
      h("p", { class: "small", style: { margin: "12px 0 0", color: "var(--text-2)" }, text: "只启用你信任来源的扩展。Python 代码会在本机运行。" })
    );
    const finish = (val, close) => { if (answered) return; answered = true; close(); resolve(val); };
    openModal({
      title: `启用扩展“${tab.name}”？`, content, size: "narrow",
      actions: [
        { label: "暂不启用", onClick: (close) => finish(false, close) },
        { label: "启用", kind: "primary", onClick: async (close) => {
          try {
            await api.enableExtension(tab.id, true);
            store.extensions[tab.id] = { enabled: true };
            finish(true, close);
            emit("extension-changed", { tabId: tab.id });
            toast("扩展已启用", "success");
          } catch (e) { toast(e.message || "启用失败", "error"); }
          return false;
        } },
      ],
      onClose: () => { if (!answered) { answered = true; resolve(false); } },
    });
  });
}

export async function disableExtension(tab) {
  try {
    await api.enableExtension(tab.id, false);
    store.extensions[tab.id] = { enabled: false };
    emit("extension-changed", { tabId: tab.id });
    toast("扩展已停用");
  } catch (e) { toast(e.message || "停用失败", "error"); }
}

function checkRead(tab, target, perms) {
  const read = Array.isArray(perms["data.read"]) ? perms["data.read"] : [];
  if (!target || !(read.includes("*") || read.includes(target))) throw new Error(`此扩展没有读取「${target}」的权限。`);
}
function checkWrite(tab, target, perms) {
  const write = Array.isArray(perms["data.write"]) ? perms["data.write"] : [];
  if (!target || !(write.includes("*") || write.includes(target))) throw new Error(`此扩展没有修改「${target}」的权限。`);
}

function pickFileViaInput() {
  return new Promise((resolve) => {
    const input = h("input", { type: "file", style: { display: "none" } });
    document.body.appendChild(input);
    input.addEventListener("change", () => {
      const file = input.files && input.files[0];
      input.remove();
      resolve(file || null);
    });
    input.click();
  });
}

function reply(iframe, id, ok, payload) {
  try {
    iframe.contentWindow?.postMessage(ok ? { source: "tw-host", id, ok: true, result: payload } : { source: "tw-host", id, ok: false, error: payload }, "*");
  } catch (_) {}
}

export function renderExtensionTab(container, tab) {
  const prev = store.cleanup.get(tab.id);
  if (prev) { try { prev(); } catch (_) {} store.cleanup.delete(tab.id); }
  frames.delete(tab.id);
  clear(container);

  const revealDir = async () => {
    try { await api.revealExtension(tab.id); }
    catch (e) { toast(e.message || "无法打开扩展文件夹", "error"); }
  };
  const enabled = !!store.extensions[tab.id]?.enabled;
  if (!enabled) {
    const btn = h("button", { class: "btn primary", on: { click: async () => { const ok = await requestEnableExtension(tab); if (ok) renderExtensionTab(container, tab); } } }, "启用扩展");
    const editBtn = h("button", { class: "btn", on: { click: revealDir } }, "打开资源管理器编辑");
    container.append(h("div", { class: "ext-disabled" },
      h("div", { class: "ed-ico" }, ic("puzzle", 26)),
      h("h3", { text: "此扩展尚未启用。" }),
      h("p", { text: tab.description || "启用后才会加载面板与代码。" }),
      h("div", { style: { display: "flex", gap: "8px", justifyContent: "center", flexWrap: "wrap" } }, btn, editBtn)));
    return;
  }

  const ui = tab.ui && typeof tab.ui === "object" ? tab.ui : {};
  const entry = (ui.entry || "panel.html").replace(/^\/+/, "");
  const iframe = h("iframe", { class: "ext-frame", sandbox: "allow-scripts", title: tab.name, src: `/ext/${encodeURIComponent(tab.id)}/${entry}` });
  const wrap = h("div", { class: "ext-wrap" }, iframe);
  container.append(wrap);
  frames.set(tab.id, iframe);

  const perms = tab.permissions || {};
  const handler = async (ev) => {
    if (ev.source !== iframe.contentWindow) return;
    const msg = ev.data;
    if (!msg || typeof msg !== "object" || msg.source !== "tw-panel" || typeof msg.method !== "string") return;
    const id = msg.id;
    const p = msg.params && typeof msg.params === "object" ? msg.params : {};
    try {
      let result;
      switch (msg.method) {
        case "ready": {
          let settings = {};
          try { settings = (await api.getExtSettings(tab.id)).settings || {}; } catch (_) {}
          result = { tabId: tab.id, theme: store.workspace.theme, settings };
          break;
        }
        case "data.query":
          checkRead(tab, p.tab, perms);
          result = (await api.entries(p.tab)).entries || [];
          break;
        case "data.get":
          checkRead(tab, p.tab, perms);
          result = (await api.entry(p.tab, p.id)).entry;
          break;
        case "data.create":
          checkWrite(tab, p.tab, perms);
          result = (await api.createEntry(p.tab, { values: p.values || {} })).entry;
          emit("entries-changed", { tabId: p.tab });
          emit("data-changed", { tabId: p.tab });
          break;
        case "data.update":
          checkWrite(tab, p.tab, perms);
          result = (await api.patchEntry(p.tab, p.id, p.patch || {})).entry || (await api.entry(p.tab, p.id)).entry;
          emit("entries-changed", { tabId: p.tab });
          emit("data-changed", { tabId: p.tab });
          break;
        case "data.delete":
          checkWrite(tab, p.tab, perms);
          await api.deleteEntry(p.tab, p.id);
          result = { ok: true };
          emit("entries-changed", { tabId: p.tab });
          emit("data-changed", { tabId: p.tab });
          break;
        case "assets.pick": {
          if (!perms["assets.read"] && !perms["assets.write"]) throw new Error("此扩展没有读取图片和附件的权限。");
          const file = await pickFileViaInput();
          if (!file) { result = null; break; }
          result = (await api.uploadAsset(file)).asset;
          break;
        }
        case "assets.url":
          if (!perms["assets.read"]) throw new Error("此扩展没有读取图片和附件的权限。");
          result = assetUrl(p.assetId);
          break;
        case "ui.toast":
          toast(String(p.message || ""));
          result = true;
          break;
        case "ui.confirm":
          result = await confirmDialog({ title: "确认", message: String(p.message || ""), confirmText: "确定" });
          break;
        case "ui.openEntry":
          checkRead(tab, p.tab, perms);
          openEntry(p.tab, p.entryId);
          result = true;
          break;
        case "ui.reveal":
          result = await api.revealExtension(tab.id);
          break;
        case "python.call":
          result = (await api.callExtRpc(tab.id, p.method, p.params || {})).result;
          break;
        case "settings.get":
          result = (await api.getExtSettings(tab.id)).settings || {};
          break;
        case "settings.set":
          result = (await api.setExtSettings(tab.id, p.values || {})).settings || {};
          break;
        default:
          throw new Error(`未知的桥接方法：${msg.method}`);
      }
      reply(iframe, id, true, result);
    } catch (e) {
      reply(iframe, id, false, e.message || String(e));
    }
  };
  window.addEventListener("message", handler);
  listeners.set(tab.id, handler);
  store.cleanup.set(tab.id, () => {
    window.removeEventListener("message", handler);
    listeners.delete(tab.id);
    frames.delete(tab.id);
  });
}

// notify extension panels when data changed elsewhere
on("data-changed", (e) => {
  const tabId = e.detail?.tabId;
  for (const [tid, frame] of frames.entries()) {
    if (tabId && tid !== tabId) {
      // an extension may read other tabs; notify everyone, permissions are enforced on query
    }
    try { frame.contentWindow?.postMessage({ source: "tw-host", event: "change", data: e.detail || {} }, "*"); } catch (_) {}
  }
});

export function extensionPermissionLines(tab) { return permList(tab); }

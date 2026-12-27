// HTTP client for the local To Write server.
let token = "";

export function setToken(t) { token = t || ""; }
export function getToken() { return token; }

export class ApiError extends Error {
  constructor(message, { code = "error", fieldId = null, details = null, status = 0 } = {}) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.fieldId = fieldId;
    this.details = details;
    this.status = status;
  }
}

async function parseError(res) {
  let data = null;
  try { data = await res.json(); } catch (_) {}
  const msg = (data && (data.message || data.error)) || `请求失败（${res.status}）`;
  throw new ApiError(msg, { code: data?.code, fieldId: data?.fieldId, details: data?.details, status: res.status });
}

async function request(method, path, { json, rawBody, headers = {}, signal } = {}) {
  const h = { ...headers, "X-TW-Token": token };
  let body;
  if (json !== undefined) {
    h["Content-Type"] = "application/json";
    body = JSON.stringify(json);
  } else if (rawBody !== undefined) {
    body = rawBody;
  }
  let res;
  try {
    res = await fetch(path, { method, headers: h, body, signal });
  } catch (e) {
    if (e?.name === "AbortError") throw e;
    throw new ApiError("无法连接本地服务。请确认 To Write 仍在运行。", { code: "network_error" });
  }
  if (!res.ok) await parseError(res);
  const ctype = res.headers.get("Content-Type") || "";
  if (ctype.includes("application/json")) return res.json();
  return res;
}

function filenameFromDisposition(disp, fallback) {
  if (!disp) return fallback;
  const m = /filename\*=UTF-8''([^;]+)/i.exec(disp);
  if (m) { try { return decodeURIComponent(m[1]); } catch (_) {} }
  const m2 = /filename="?([^";]+)"?/i.exec(disp);
  return m2 ? m2[1] : fallback;
}

export function assetUrl(assetId) {
  if (!assetId) return "";
  return `/api/assets/${encodeURIComponent(assetId)}?token=${encodeURIComponent(token)}`;
}

export function fieldTypePanelUrl(typeId, entry, mode = "edit") {
  const rel = String(entry || "panel.html").split("/").filter(Boolean).map(encodeURIComponent).join("/");
  return `/fieldtypes/${encodeURIComponent(typeId)}/${rel}?mode=${encodeURIComponent(mode)}&token=${encodeURIComponent(token)}`;
}

export function tutorialUrl() {
  return `/tutorial?token=${encodeURIComponent(token)}`;
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename || "download";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export const api = {
  setToken, assetUrl, downloadBlob,

  bootstrap: () => request("GET", "/api/bootstrap"),
  updateWorkspace: (patch) => request("PATCH", "/api/workspace", { json: patch }),
  clearWorkspace: () => request("POST", "/api/workspace/clear", { json: {} }),
  revealWorkspace: () => request("POST", "/api/workspace/reveal", { json: {} }),
  revealExtension: (id) => request("POST", `/api/extensions/${encodeURIComponent(id)}/reveal`, { json: {} }),
  workspaces: () => request("GET", "/api/workspaces"),
  createWorkspace: (name) => request("POST", "/api/workspaces", { json: { name } }),
  switchWorkspace: (id) => request("POST", "/api/workspaces/switch", { json: { id } }),
  renameWorkspaceById: (id, name) => request("POST", "/api/workspaces/rename", { json: { id, name } }),
  deleteWorkspaceById: (id) => request("POST", "/api/workspaces/delete", { json: { id } }),

  templates: () => request("GET", "/api/templates"),
  loadTemplate: (template, mode = "all") => request("POST", "/api/templates/load", { json: { template, mode } }),
  deleteTemplate: (id) => request("DELETE", `/api/templates/${encodeURIComponent(id)}`),
  shutdown: () => request("POST", "/api/shutdown", { json: {} }),
  pageAlive: () => request("POST", "/api/page-alive", { json: {} }),
  importFieldType: (file) => {
    const qs = `filename=${encodeURIComponent(file.name || "field.zip")}`;
    return request("POST", `/api/fieldtypes/import?${qs}`, { rawBody: file, headers: { "Content-Type": "application/octet-stream" } });
  },
  deleteFieldType: (id) => request("DELETE", `/api/fieldtypes/${encodeURIComponent(id)}`),
  callFieldTypeRpc: (id, method, params) => request("POST", `/api/fieldtypes/${encodeURIComponent(id)}/rpc`, { json: { method, params } }),

  createTab: (tab) => request("POST", "/api/tabs", { json: { tab } }),
  getTab: (id) => request("GET", `/api/tabs/${encodeURIComponent(id)}`),
  updateTab: (id, tab) => request("PATCH", `/api/tabs/${encodeURIComponent(id)}`, { json: { tab } }),
  deleteTab: (id) => request("DELETE", `/api/tabs/${encodeURIComponent(id)}`),

  entries: (tabId) => request("GET", `/api/tabs/${encodeURIComponent(tabId)}/entries`),
  entry: (tabId, eid) => request("GET", `/api/tabs/${encodeURIComponent(tabId)}/entries/${encodeURIComponent(eid)}`),
  createEntry: (tabId, payload) => request("POST", `/api/tabs/${encodeURIComponent(tabId)}/entries`, { json: payload }),
  patchEntry: (tabId, eid, patch) => request("PATCH", `/api/tabs/${encodeURIComponent(tabId)}/entries/${encodeURIComponent(eid)}`, { json: patch }),
  deleteEntry: (tabId, eid) => request("DELETE", `/api/tabs/${encodeURIComponent(tabId)}/entries/${encodeURIComponent(eid)}`),
  clearEntries: (tabId) => request("POST", `/api/tabs/${encodeURIComponent(tabId)}/entries/clear`, { json: {} }),

  createNovel: (title = "未命名小说") => request("POST", "/api/novels", { json: { title } }),
  getNovel: (id) => request("GET", `/api/novels/${encodeURIComponent(id)}`),
  saveNovel: (id, novel) => request("PUT", `/api/novels/${encodeURIComponent(id)}`, { json: { novel } }),
  async exportNovel(id) {
    const res = await request("GET", `/api/novels/${encodeURIComponent(id)}/export.txt`);
    const blob = await res.blob();
    return { blob, filename: filenameFromDisposition(res.headers.get("Content-Disposition"), "小说.txt") };
  },
  async exportNovelDocx(id) {
    const res = await request("GET", `/api/novels/${encodeURIComponent(id)}/export.docx`);
    const blob = await res.blob();
    return { blob, filename: filenameFromDisposition(res.headers.get("Content-Disposition"), "小说.docx") };
  },

  uploadAsset: (file) => {
    const qs = `name=${encodeURIComponent(file.name || "file")}&mime=${encodeURIComponent(file.type || "application/octet-stream")}`;
    return request("POST", `/api/assets?${qs}`, { rawBody: file, headers: { "Content-Type": "application/octet-stream" } });
  },

  importTab: (file, mode = "all", saveAsTemplate = true) => {
    const qs = `mode=${encodeURIComponent(mode)}&filename=${encodeURIComponent(file.name || "import.bin")}&saveTemplate=${saveAsTemplate ? 1 : 0}`;
    return request("POST", `/api/tabs/import?${qs}`, { rawBody: file, headers: { "Content-Type": "application/octet-stream" } });
  },

  async exportTab(tabId, withData = false) {
    const res = await request("GET", `/api/tabs/${encodeURIComponent(tabId)}/export?withData=${withData ? 1 : 0}`);
    const blob = await res.blob();
    return { blob, filename: filenameFromDisposition(res.headers.get("Content-Disposition"), `${tabId}.json`) };
  },

  async exportWorkspace() {
    const res = await request("GET", "/api/workspace/export");
    return { blob: await res.blob(), filename: filenameFromDisposition(res.headers.get("Content-Disposition"), "ToWrite-workspace.zip") };
  },

  search: (q, tab = "") => request("GET", `/api/search?q=${encodeURIComponent(q)}${tab ? `&tab=${encodeURIComponent(tab)}` : ""}`),
  backlinks: (tab, entry) => request("GET", `/api/backlinks?tab=${encodeURIComponent(tab)}&entry=${encodeURIComponent(entry)}`),

  history: (tabId, eid) => request("GET", `/api/tabs/${encodeURIComponent(tabId)}/entries/${encodeURIComponent(eid)}/history`),
  restoreSnapshot: (tabId, eid, snap) => request("POST", `/api/tabs/${encodeURIComponent(tabId)}/entries/${encodeURIComponent(eid)}/history/${encodeURIComponent(snap)}/restore`, { json: {} }),

  trash: () => request("GET", "/api/trash"),
  restoreTrash: (id) => request("POST", `/api/trash/${encodeURIComponent(id)}/restore`, { json: {} }),
  purgeTrash: (id) => request("DELETE", `/api/trash/${encodeURIComponent(id)}`),
  emptyTrash: () => request("DELETE", "/api/trash"),

  backupNow: () => request("POST", "/api/backup", { json: {} }),
  backups: () => request("GET", "/api/backups"),

  enableExtension: (tabId, enabled) => request("POST", `/api/extensions/${encodeURIComponent(tabId)}/enable`, { json: { enabled } }),
  getExtSettings: (tabId) => request("GET", `/api/extensions/${encodeURIComponent(tabId)}/settings`),
  setExtSettings: (tabId, values) => request("POST", `/api/extensions/${encodeURIComponent(tabId)}/settings`, { json: { values } }),
  callExtRpc: (tabId, method, params) => request("POST", `/api/extensions/${encodeURIComponent(tabId)}/rpc`, { json: { method, params } }),
};

// DOM helpers, inline icons, modals, menus, toasts.
import { store } from "./context.js";

const ICONS = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  "chevron-down": '<path d="M6 9l6 6 6-6"/>',
  "chevron-left": '<path d="M15 6l-6 6 6 6"/>',
  "chevron-right": '<path d="M9 6l6 6-6 6"/>',
  "arrow-up": '<path d="M12 19V5M6 11l6-6 6 6"/>',
  "arrow-down": '<path d="M12 5v14M6 13l6 6 6-6"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.7-3.7"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  layers: '<path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 13l9 5 9-5"/><path d="M3 17l9 5 9-5" opacity=".45"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 20c0-4 3.6-6.2 8-6.2S20 16 20 20"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.6 2.7 4 5.7 4 9s-1.4 6.3-4 9c-2.6-2.7-4-5.7-4-9s1.4-6.3 4-9z"/>',
  book: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15.5H6.5A2.5 2.5 0 0 0 4 21V5.5z"/><path d="M8 7.5h8M8 11h6"/>',
  graph: '<circle cx="6" cy="7" r="2.5"/><circle cx="18" cy="7" r="2.5"/><circle cx="12" cy="18" r="2.5"/><path d="M8.2 8.2l2.8 7.5M15.8 8.2L13 15.7M8.5 7h7"/>',
  puzzle: '<path d="M10 4h4v3a2 2 0 1 0 4 0h2v5h-3a2 2 0 1 0 0 4h3v4h-5v-2.5a2 2 0 1 0-4 0V20H6v-4h2.5a2 2 0 1 0 0-4H6V7h4V4z"/>',
  grid: '<rect x="4" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5"/>',
  list: '<path d="M8 6h12M8 12h12M8 18h12"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/>',
  board: '<rect x="3.5" y="4" width="5" height="16" rx="1.5"/><rect x="9.5" y="4" width="5" height="11" rx="1.5"/><rect x="15.5" y="4" width="5" height="14" rx="1.5"/>',
  star: '<path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.2 1 5.9-5.2-2.8-5.2 2.8 1-5.9L3.5 9.7l5.9-.8L12 3.5z"/>',
  trash: '<path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13M10 11v5.5M14 11v5.5"/>',
  edit: '<path d="M4 20h4.5L19 9.5a2.1 2.1 0 0 0-3-3L5.5 17 4 20z"/><path d="M14.5 8l3 3"/>',
  download: '<path d="M12 4v11M7.5 11.5L12 16l4.5-4.5M4 20h16"/>',
  upload: '<path d="M12 16V5M7.5 9.5L12 5l4.5 4.5M4 20h16"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  copy: '<rect x="8" y="8" width="11" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h2"/>',
  image: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><circle cx="8.5" cy="9.5" r="1.6"/><path d="M4.5 17l5-5 4 4 2.5-2.5 4 3.5"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1.5 1.5"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.5-1.5"/>',
  file: '<path d="M6 3.5h7l5 5V20a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1z"/><path d="M13 3.5V9h5"/>',
  volume: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4v-5z"/><path d="M15.5 9a4.5 4.5 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  warning: '<path d="M12 4l9 15.5H3L12 4z"/><path d="M12 9.5v4.5M12 17h.01"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.5h.01"/>',
  folder: '<path d="M3.5 7A2 2 0 0 1 5.5 5h4l2 2.2h7a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V7z"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 0 0-.1-1.2l2-1.5-2-3.4-2.3.9a7 7 0 0 0-2-1.2L14.2 3H9.8l-.4 2.6a7 7 0 0 0-2 1.2l-2.3-.9-2 3.4 2 1.5A7 7 0 0 0 5 12c0 .4 0 .8.1 1.2l-2 1.5 2 3.4 2.3-.9a7 7 0 0 0 2 1.2l.4 2.6h4.4l.4-2.6a7 7 0 0 0 2-1.2l2.3.9 2-3.4-2-1.5c.06-.4.1-.8.1-1.2z"/>',
  filter: '<path d="M4 5h16l-6 7.5V19l-4-2v-4.5L4 5z"/>',
  tag: '<path d="M3.5 12.2V4.5h7.7l9 9-7.5 7.5-9-8.8z"/><circle cx="8" cy="8.5" r="1.3"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9M10 6H5a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-5"/>',
  "check-circle": '<circle cx="12" cy="12" r="9"/><path d="M8 12.2l2.7 2.8L16.2 9"/>',
  dot: '<circle cx="12" cy="12" r="3" fill="currentColor" stroke="none"/>',
  grip: '<circle cx="9" cy="6" r="1"/><circle cx="15" cy="6" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="9" cy="18" r="1"/><circle cx="15" cy="18" r="1"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
  "eye-off": '<path d="M3 3l18 18M10.6 6.1A9.6 9.6 0 0 1 12 6c6 0 9.5 6 9.5 6a17 17 0 0 1-3.3 4M6.5 7.6C4 9.3 2.5 12 2.5 12S6 18 12 18c1.3 0 2.5-.3 3.6-.7"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  undo: '<path d="M9 7L4 12l5 5"/><path d="M4 12h9a6 6 0 0 1 6 6v1"/>',
  redo: '<path d="M15 7l5 5-5 5"/><path d="M20 12h-9a6 6 0 0 0-6 6v1"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.2 5.2l1.6 1.6M17.2 17.2l1.6 1.6M18.8 5.2l-1.6 1.6M6.8 17.2l-1.6 1.6"/>',
  moon: '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.4 8.4 0 1 0 20 14.5z"/>',
  power: '<path d="M12 3v9"/><path d="M6.4 6.4a8 8 0 1 0 11.2 0"/>',
  heart: '<path d="M12 20.2S4.7 15.8 2.8 11.7C1.2 8.3 3.3 5 6.6 5c2 0 3.5 1 4.4 2.4C11.9 6 13.4 5 15.4 5c3.3 0 5.4 3.3 3.8 6.7-1.9 4.1-9.2 8.5-9.2 8.5z"/>',
  compass: '<circle cx="12" cy="12" r="9"/><path d="M15.8 8.2l-2.1 5-5 2.1 2.1-5 5-2.1z"/>',
  map: '<path d="M3.5 6.5l5.5-2 6 2 5.5-2v13l-5.5 2-6-2-5.5 2v-13z"/><path d="M9 4.5v13M15 6.5v13"/>',
  flag: '<path d="M6 21V4M6 4.5c4-2 8 2 12 0v9c-4 2-8-2-12 0"/>',
  music: '<path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>',
  sparkles: '<path d="M12 3l1.7 4.8L18.5 9.5l-4.8 1.7L12 16l-1.7-4.8L5.5 9.5l4.8-1.7L12 3z"/><path d="M18.5 15l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2z"/>',
  home: '<path d="M3.5 11L12 4l8.5 7"/><path d="M5.5 9.5V20h13V9.5"/><path d="M9.5 20v-5.5h5V20"/>',
  leaf: '<path d="M20 4c-7.5 0-14 4-14 10 0 3 2 5 5 5 6 0 9-6.5 9-15z"/><path d="M4 20c3-5 7-8 12-10"/>',
  "folder-plus": '<path d="M3.5 7A2 2 0 0 1 5.5 5h4l2 2.2h7a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V7z"/><path d="M12 11v6M9 14h6"/>',
};

export function ic(name, size = 18, cls = "") {
  const span = document.createElement("span");
  span.className = "ic " + cls;
  span.style.display = "inline-flex";
  span.style.alignItems = "center";
  span.style.justifyContent = "center";
  span.style.flex = "0 0 auto";
  const svgNS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("width", size);
  svg.setAttribute("height", size);
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.75");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = ICONS[name] || ICONS.dot;
  span.appendChild(svg);
  return span;
}

export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "text") el.textContent = v;
      else if (k === "html") el.innerHTML = v;
      else if (k === "on") for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
      else if (k === "dataset") Object.assign(el.dataset, v);
      else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
      else if (k === "value") el.value = v;
      else if (k === "checked") el.checked = !!v;
      else if (k === "disabled") el.disabled = !!v;
      else if (k === "selected") el.selected = !!v;
      else if (k === "multiple") el.multiple = !!v;
      else if (v === true) el.setAttribute(k, "");
      else el.setAttribute(k, String(v));
    }
  }
  append(el, children);
  return el;
}

export function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false || c === true) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }

export function toast(message, kind = "", ms = 2600) {
  const root = document.getElementById("toast-root");
  if (!root) return;
  const el = h("div", { class: "toast " + kind, text: message });
  root.appendChild(el);
  setTimeout(() => { el.style.opacity = "0"; el.style.transition = "opacity .2s"; setTimeout(() => el.remove(), 220); }, ms);
}

export function fmtTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return String(iso);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function fmtClock(iso) {
  const d = iso ? new Date(iso) : new Date();
  if (isNaN(d.getTime())) return "";
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

const COVER_COLORS = [
  ["#C9D3C0", "#6F8268"], ["#D9C7B6", "#9A7C5E"], ["#C7CFD9", "#6C7F95"],
  ["#E0D3C2", "#9B7C55"], ["#D3CADD", "#7B6692"], ["#E3C9C4", "#A25F57"],
  ["#C8D8D4", "#5E857D"], ["#DFD6B8", "#8E7C45"],
];
export function coverColors(seed) {
  const s = String(seed || "");
  let n = 0;
  for (let i = 0; i < s.length; i++) n = (n * 31 + s.charCodeAt(i)) >>> 0;
  return COVER_COLORS[n % COVER_COLORS.length];
}

/* ------------------------------------------------------------------ modals */
function overlayRoot() { return document.getElementById("overlay-root"); }

export function closeAllModals() {
  const root = overlayRoot();
  const overlays = [...root.querySelectorAll(":scope > .overlay")];
  for (const el of overlays) {
    const cb = el.__onClose;
    el.remove();
    store.overlayDepth = Math.max(0, store.overlayDepth - 1);
    if (typeof cb === "function") { try { cb(); } catch (_) {} }
  }
}

export function closeTopModal() {
  const root = overlayRoot();
  const overlays = [...root.querySelectorAll(":scope > .overlay")];
  const top = overlays[overlays.length - 1];
  if (!top) return false;
  const cb = top.__onClose;
  top.remove();
  store.overlayDepth = Math.max(0, store.overlayDepth - 1);
  if (typeof cb === "function") { try { cb(); } catch (_) {} }
  return true;
}

export function openModal({ title = "", subtitle = "", content = null, size = "", actions = [], onClose = null, dismissible = true, className = "" }) {
  const root = overlayRoot();
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    overlay.remove();
    store.overlayDepth = Math.max(0, store.overlayDepth - 1);
    if (typeof onClose === "function") { try { onClose(); } catch (_) {} }
  };
  const foot = actions.length ? h("div", { class: "modal-foot" },
    actions.map((a) => h("button", {
      class: `btn ${a.kind || ""}`, disabled: a.disabled,
      on: { click: async () => { if (a.onClick) { const r = await a.onClick(close); if (r === false) return; } if (a.closeOnClick !== false) close(); } },
    }, a.label))
  ) : null;
  const modal = h("div", { class: `modal ${size} ${className}`, role: "dialog", "aria-modal": "true" },
    h("div", { class: "modal-head" },
      h("div", { style: { flex: "1", minWidth: "0" } }, h("h3", { text: title }), subtitle ? h("p", { text: subtitle }) : null),
      dismissible ? h("button", { class: "icon-btn modal-close", title: "关闭", on: { click: close } }, ic("x", 18)) : null
    ),
    h("div", { class: "modal-body" }, content),
    foot
  );
  const overlay = h("div", { class: "overlay" },
    h("div", { class: "overlay-backdrop", on: { click: () => { if (dismissible) close(); } } }),
    modal
  );
  overlay.__onClose = () => { if (typeof onClose === "function" && !closed) { closed = true; try { onClose(); } catch (_) {} } };
  root.appendChild(overlay);
  store.overlayDepth += 1;
  // autofocus first input
  setTimeout(() => { const inp = modal.querySelector("input, textarea, select"); if (inp && dismissible) inp.focus(); }, 30);
  return { close, modal, overlay };
}

export function confirmDialog({ title, message = "", confirmText = "确定", cancelText = "取消", danger = false }) {
  return new Promise((resolve) => {
    let answered = false;
    let m = null;
    const onKey = (e) => {
      if (!m || m.overlay !== overlayRoot().lastElementChild) return;
      if (e.key !== "Enter" || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      finish(true);
    };
    const cleanup = () => { document.removeEventListener("keydown", onKey, true); };
    const finish = (val) => {
      if (answered) return;
      answered = true;
      cleanup();
      if (m) m.close();
      resolve(val);
    };
    m = openModal({
      title, size: "narrow", content: h("p", { style: { margin: "2px 0 0", fontSize: "13px", color: "var(--text-2)", lineHeight: "1.75", whiteSpace: "pre-wrap" }, text: message }),
      actions: [
        { label: cancelText, onClick: () => finish(false) },
        { label: confirmText, kind: danger ? "danger" : "primary", onClick: () => finish(true) },
      ],
      onClose: () => { if (!answered) { answered = true; cleanup(); resolve(false); } },
    });
    document.addEventListener("keydown", onKey, true);
  });
}

export function promptDialog({ title, label = "", value = "", placeholder = "", confirmText = "保存", multiline = false }) {
  return new Promise((resolve) => {
    let answered = false;
    const input = multiline
      ? h("textarea", { placeholder, style: { minHeight: "96px" } }, value)
      : h("input", { type: "text", value, placeholder });
    const done = (val, close) => { if (answered) return; answered = true; close(); resolve(val); };
    const modal = openModal({
      title, size: "narrow",
      content: h("div", { class: "form-field" }, label ? h("label", { text: label }) : null, input),
      actions: [
        { label: "取消", onClick: (close) => done(null, close) },
        { label: confirmText, kind: "primary", onClick: (close) => done(input.value, close) },
      ],
      onClose: () => { if (!answered) { answered = true; resolve(null); } },
    });
    input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !multiline) { e.preventDefault(); done(input.value, modal.close); } });
  });
}

/* ------------------------------------------------------------------ popover menus */
let openMenuEl = null;
let menuCleanup = null;
export function closeMenu() {
  if (openMenuEl) { openMenuEl.remove(); openMenuEl = null; }
  if (menuCleanup) { try { menuCleanup(); } catch (_) {} menuCleanup = null; }
}
export function openMenu(anchor, items, opts = {}) {
  closeMenu();
  const menu = h("div", { class: "menu", role: "menu" });
  for (const it of items) {
    if (!it) continue;
    if (it.sep) { menu.appendChild(h("div", { class: "sep" })); continue; }
    if (it.header) { menu.appendChild(h("div", { class: "menu-label", text: it.header })); continue; }
    menu.appendChild(h("button", {
      class: it.danger ? "danger" : "", disabled: it.disabled, role: "menuitem",
      on: { click: () => { closeMenu(); if (it.onClick) it.onClick(); } },
    }, it.icon ? ic(it.icon, 16) : null, h("span", { text: it.label })));
  }
  menu.style.visibility = "hidden";
  document.body.appendChild(menu);
  const r = anchor.getBoundingClientRect();
  const mw = menu.offsetWidth, mh = menu.offsetHeight;
  let left = opts.align === "right" ? r.right - mw : r.left;
  let top = r.bottom + 5;
  if (left + mw > window.innerWidth - 8) left = window.innerWidth - mw - 8;
  if (left < 8) left = 8;
  if (top + mh > window.innerHeight - 8) top = Math.max(8, r.top - mh - 5);
  menu.style.left = left + "px"; menu.style.top = top + "px"; menu.style.position = "fixed"; menu.style.visibility = "visible";
  openMenuEl = menu;
  const onDown = (e) => { if (!menu.contains(e.target) && !anchor.contains(e.target)) closeMenu(); };
  const onKey = (e) => { if (e.key === "Escape") { closeMenu(); } };
  setTimeout(() => { document.addEventListener("mousedown", onDown); document.addEventListener("keydown", onKey); }, 0);
  menuCleanup = () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  return menu;
}

export function debounce(fn, ms = 200) {
  let t = null;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

export function safeText(v) {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return "";
}

// Field renderers/editors for all built-in field types + formula evaluator.
import { api, assetUrl, fieldTypePanelUrl } from "./api.js";
import { h, ic, toast, openModal, coverColors, clear } from "./ui.js";
import { loadEntries, externalTitle, displayField } from "./data.js";
import { store, tabById, emit } from "./context.js";
import { openNovelEditor, renderNovelView } from "./novel.js";
import { customTypeId, customFieldType } from "./presets.js";

function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/* ------------------------------------------------------------------ rich text */
export function normalizeBlocks(value) {
  if (Array.isArray(value)) {
    const arr = value.filter((b) => b && typeof b === "object").map((b) => ({
      type: ["p", "h2", "h3", "quote", "li"].includes(b.type) ? b.type : "p",
      html: sanitizeRichHtml(String(b.html ?? b.text ?? "")),
    }));
    return arr.length ? arr : [{ type: "p", html: "" }];
  }
  if (typeof value === "string" && value.trim()) return [{ type: "p", html: esc(value) }];
  return [{ type: "p", html: "" }];
}

export function sanitizeRichHtml(html) {
  const tpl = document.createElement("div");
  tpl.innerHTML = String(html || "");
  const walk = (node) => {
    if (node.nodeType === 3) return esc(node.textContent);
    if (node.nodeType !== 1) return "";
    const tag = node.tagName.toLowerCase();
    if (tag === "br") return "<br>";
    const inner = [...node.childNodes].map(walk).join("");
    if (tag === "b" || tag === "strong") return `<b>${inner}</b>`;
    if (tag === "i" || tag === "em") return `<i>${inner}</i>`;
    if (tag === "div" || tag === "p") return inner + (node.nextSibling ? "<br>" : "");
    return inner;
  };
  return [...tpl.childNodes].map(walk).join("").replace(/<br>+$/g, "");
}

export function renderRichView(value) {
  const blocks = normalizeBlocks(value);
  const view = h("div", { class: "rt-view" });
  for (const b of blocks) {
    if (!b.html) continue;
    const div = h("div", { class: `rt-${b.type}` });
    div.innerHTML = sanitizeRichHtml(b.html);
    view.appendChild(div);
  }
  if (!view.childNodes.length) view.appendChild(h("div", { class: "rt-p faint", text: "（空）" }));
  return view;
}

function renderRichEditor(field, value, commit) {
  const blocks = normalizeBlocks(value);
  const wrap = h("div", { class: "rt-editor" });
  const list = h("div", { class: "rt-blocks" });
  let activeIndex = 0;

  const syncAndCommit = () => commit(clone(blocks));
  const focusBlock = (idx) => {
    const el = list.querySelector(`.rt-block[data-idx="${idx}"]`);
    if (el) { el.focus(); const r = document.createRange(); r.selectNodeContents(el); r.collapse(false); const s = window.getSelection(); s.removeAllRanges(); s.addRange(r); }
  };
  const buildTypeSelect = (idx) => {
    const sel = h("select", { class: "rt-type", title: "段落类型", style: { height: "26px", fontSize: "11px", border: "1px solid var(--line)", borderRadius: "6px", background: "var(--surface)", color: "var(--text-2)", padding: "0 2px", flex: "0 0 auto", maxWidth: "62px" } },
      [["p", "正文"], ["h2", "标题"], ["h3", "小标题"], ["quote", "引用"], ["li", "列表"]].map(([v, lab]) => h("option", { value: v, selected: blocks[idx].type === v }, lab))
    );
    sel.addEventListener("change", () => {
      blocks[idx].type = sel.value;
      const blk = list.querySelector(`.rt-block[data-idx="${idx}"]`);
      if (blk) blk.className = `rt-block rt-${sel.value}`;
      syncAndCommit();
    });
    sel.addEventListener("mousedown", (e) => e.stopPropagation());
    return sel;
  };
  const rebuild = () => {
    clear(list);
    blocks.forEach((b, idx) => {
      const blk = h("div", {
        class: `rt-block rt-${b.type}`, contenteditable: "true", "data-idx": idx, "data-placeholder": idx === 0 ? (field.placeholder || "开始写…") : "",
      });
      blk.innerHTML = b.html || "";
      blk.addEventListener("focus", () => { activeIndex = idx; });
      blk.addEventListener("input", () => {
        blocks[idx].html = sanitizeRichHtml(blk.innerHTML);
        syncAndCommit();
      });
      blk.addEventListener("blur", () => { blk.innerHTML = sanitizeRichHtml(blk.innerHTML); blocks[idx].html = blk.innerHTML; });
      blk.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          document.execCommand("insertLineBreak");
        }
        if (e.key === "Backspace" && !blk.textContent && blocks.length > 1) {
          e.preventDefault();
          blocks.splice(idx, 1);
          syncAndCommit();
          rebuild();
          focusBlock(Math.max(0, idx - 1));
        }
      });
      const del = h("button", { class: "rt-del", title: "删除这一段", type: "button", on: { click: () => {
        if (blocks.length <= 1) { blocks[0] = { type: "p", html: "" }; } else { blocks.splice(idx, 1); }
        syncAndCommit(); rebuild(); focusBlock(Math.max(0, idx - 1));
      } } }, ic("x", 13));
      list.appendChild(h("div", { class: "rt-row" }, buildTypeSelect(idx), blk, del));
    });
  };
  const toolbar = h("div", { class: "rt-toolbar" },
    h("button", { type: "button", on: { click: () => { blocks.push({ type: "p", html: "" }); syncAndCommit(); rebuild(); focusBlock(blocks.length - 1); } } }, ic("plus", 13), "段落"),
    h("button", { type: "button", title: "加粗选中文字", on: { mousedown: (e) => e.preventDefault(), click: () => {
      const el = list.querySelector(`.rt-block[data-idx="${activeIndex}"]`);
      if (el) { el.focus(); document.execCommand("bold"); blocks[activeIndex].html = sanitizeRichHtml(el.innerHTML); syncAndCommit(); }
    } } }, h("b", { text: "B" })),
    h("button", { type: "button", title: "斜体选中文字", on: { mousedown: (e) => e.preventDefault(), click: () => {
      const el = list.querySelector(`.rt-block[data-idx="${activeIndex}"]`);
      if (el) { el.focus(); document.execCommand("italic"); blocks[activeIndex].html = sanitizeRichHtml(el.innerHTML); syncAndCommit(); }
    } } }, h("i", { text: "I" })),
    h("span", { class: "faint", style: { fontSize: "10.5px", marginLeft: "4px" }, text: "Enter 换行 · 空段落按退格删除" })
  );
  wrap.append(toolbar, list);
  rebuild();
  return wrap;
}

/* ------------------------------------------------------------------ formula */
function richLen(v) {
  if (Array.isArray(v) && v.length && typeof v[0] === "object" && v[0] && "html" in v[0]) {
    return v.reduce((n, b) => n + String(b.html || "").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").length, 0);
  }
  return null;
}

export function computeFormula(expression, values) {
  if (!expression || !String(expression).trim()) return 0;
  const toks = [];
  let i = 0;
  const s = String(expression);
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) { i++; continue; }
    if (/[0-9.]/.test(c)) {
      let j = i; while (j < s.length && /[0-9.]/.test(s[j])) j++;
      const n = Number(s.slice(i, j)); if (isNaN(n)) throw new Error("数字格式错误"); toks.push({ t: "num", v: n }); i = j; continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i; while (j < s.length && /[A-Za-z0-9_]/.test(s[j])) j++;
      toks.push({ t: "id", v: s.slice(i, j) }); i = j; continue;
    }
    if ("+-*/%(),".includes(c)) { toks.push({ t: c }); i++; continue; }
    throw new Error(`不支持的字符 ${c}`);
  }
  let p = 0;
  const peek = () => toks[p];
  const take = (t) => { if (!toks[p] || toks[p].t !== t) throw new Error("公式语法错误"); return toks[p++]; };
  const asNum = (v) => {
    if (typeof v === "number") return v;
    if (typeof v === "boolean") return v ? 1 : 0;
    if (typeof v === "string" && v.trim() !== "" && !isNaN(Number(v))) return Number(v);
    return 0;
  };
  const countOf = (v) => {
    if (v === null || v === undefined) return 0;
    if (Array.isArray(v)) return v.length;
    if (typeof v === "object") return Object.keys(v).length;
    if (typeof v === "string") return v.length;
    return 0;
  };
  const fn = (name, args) => {
    switch (name) {
      case "len": {
        const v = args[0];
        const rl = richLen(v);
        if (rl !== null) return rl;
        if (typeof v === "string") return v.replace(/<[^>]+>/g, "").length;
        return countOf(v);
      }
      case "count": return countOf(args[0]);
      case "sum": {
        const flatNums = args.length === 1 && Array.isArray(args[0]) ? args[0].map(asNum) : args.map(asNum);
        return flatNums.reduce((a, b) => a + b, 0);
      }
      case "avg": {
        const arr = args.length === 1 && Array.isArray(args[0]) ? args[0].map(asNum) : args.map(asNum);
        return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
      }
      case "min": return Math.min(...args.map(asNum));
      case "max": return Math.max(...args.map(asNum));
      case "round": { const n = args.length > 1 ? asNum(args[1]) : 0; const f = Math.pow(10, n); return Math.round(asNum(args[0]) * f) / f; }
      case "abs": return Math.abs(asNum(args[0]));
      case "days": {
        const a = new Date(args[0]), b = args[1] !== undefined ? new Date(args[1]) : new Date();
        if (isNaN(a.getTime()) || isNaN(b.getTime())) return 0;
        return Math.round(Math.abs(a - b) / 86400000);
      }
      default: throw new Error(`未知函数 ${name}`);
    }
  };
  const primary = () => {
    const tk = peek();
    if (!tk) throw new Error("公式不完整");
    if (tk.t === "num") { p++; return tk.v; }
    if (tk.t === "id") {
      p++;
      if (peek() && peek().t === "(") {
        p++;
        const args = [];
        if (peek() && peek().t !== ")") {
          args.push(rawArg());
          while (peek() && peek().t === ",") { p++; args.push(rawArg()); }
        }
        take(")");
        return fn(tk.v, args);
      }
      if (tk.v === "true") return 1;
      if (tk.v === "false") return 0;
      return values?.[tk.v];
    }
    if (tk.t === "(") { p++; const v = parseExpr(); take(")"); return v; }
    if (tk.t === "-") { p++; return -asNum(unary()); }
    throw new Error("公式语法错误");
  };
  const unary = () => {
    if (peek() && peek().t === "-") { p++; return -asNum(unary()); }
    if (peek() && peek().t === "+") { p++; return asNum(unary()); }
    return asNum(primary());
  };
  const term = () => {
    let v = unary();
    while (peek() && ["*", "/", "%"].includes(peek().t)) {
      const op = toks[p++].t; const r = unary();
      if (op === "*") v *= r; else if (op === "/") v = r === 0 ? 0 : v / r; else v = r === 0 ? 0 : v % r;
    }
    return v;
  };
  const parseExpr = () => {
    let v = term();
    while (peek() && ["+", "-"].includes(peek().t)) {
      const op = toks[p++].t; const r = term();
      v = op === "+" ? v + r : v - r;
    }
    return v;
  };
  const rawArg = () => {
    const tk = peek();
    if (tk && tk.t === "id" && !(toks[p + 1] && toks[p + 1].t === "(")) {
      p++;
      if (tk.v === "true") return true;
      if (tk.v === "false") return false;
      return values?.[tk.v];
    }
    return parseExpr();
  };
  const result = parseExpr();
  if (p < toks.length) throw new Error("公式语法错误");
  return result;
}

export function isFieldLabelHidden(field) {
  if (!field) return false;
  if (field.type === "spacer") return true;
  if (field.hideLabel === true) return true;
  // “小说”字段默认隐藏字段标题；显式设为 false 才显示。
  if (field.type === "novel" && field.hideLabel !== false) return true;
  return false;
}

const CUSTOM_FRAMES = new Set();
window.addEventListener("message", (ev) => {
  for (const f of [...CUSTOM_FRAMES]) {
    if (!f.iframe.isConnected) { CUSTOM_FRAMES.delete(f); continue; }
    if (f.iframe.contentWindow === ev.source) {
      try { f.onMsg(ev.data); } catch (_) {}
      return;
    }
  }
});

function renderCustomFieldFrame(field, value, { mode = "edit", onChange = null } = {}) {
  const cid = customTypeId(field.type);
  const ft = customFieldType(field.type);
  if (!cid) return h("div", { class: "faint small", text: "无效的拓展字段类型。" });
  if (!ft) return h("div", { class: "custom-field-missing faint small", text: `拓展字段类型“${cid}”尚未安装，请在选项卡编辑器的“拓展”页签重新导入。` });
  const entry = ft.ui?.entry || "panel.html";
  const iframe = h("iframe", {
    class: "custom-field-iframe", sandbox: "allow-scripts", title: field.label || cid,
    style: { height: `${Math.max(40, Math.min(1200, Number(ft.height) || 150))}px` },
  });
  let current = value;
  const sendValue = () => {
    try { iframe.contentWindow?.postMessage({ source: "tw-field-host", type: "value", value: current }, "*"); } catch (_) {}
  };
  const onMsg = async (msg) => {
    if (!msg || msg.source !== "tw-field") return;
    if (msg.type === "ready") { sendValue(); }
    else if (msg.type === "change") {
      if (mode === "view") return;
      current = msg.value;
      if (typeof onChange === "function") onChange(current);
    } else if (msg.type === "resize") {
      const hgt = Math.max(40, Math.min(1200, Number(msg.height) || 0));
      if (hgt) iframe.style.height = `${hgt}px`;
    } else if (msg.type === "toast") {
      toast(String(msg.message || ""));
    } else if (msg.type === "rpc") {
      try {
        const res = await api.callFieldTypeRpc(cid, msg.method, { ...(msg.params || {}), value: current });
        iframe.contentWindow?.postMessage({ source: "tw-field-host", type: "rpc-result", id: msg.id, ok: true, result: res.result }, "*");
      } catch (e) {
        iframe.contentWindow?.postMessage({ source: "tw-field-host", type: "rpc-result", id: msg.id, ok: false, error: e.message || "Python 调用失败" }, "*");
      }
    }
  };
  const frame = { iframe, onMsg };
  iframe.addEventListener("load", () => { CUSTOM_FRAMES.add(frame); sendValue(); });
  CUSTOM_FRAMES.add(frame);
  iframe.src = fieldTypePanelUrl(cid, entry, mode);
  return h("div", { class: "custom-field-frame" }, iframe);
}

export function isEmptyValue(v) {
  if (v === null || v === undefined) return true;
  if (typeof v === "string") return v.trim() === "";
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === "object") {
    if (v.assetId) return false;
    if ("novelId" in v) return !v.novelId;
    if (Array.isArray(v.columns) && Array.isArray(v.rows)) return v.rows.length === 0;
    return Object.keys(v).length === 0;
  }
  return false;
}

export function boxStyle(layout = {}) {
  const cols = Math.min(4, Math.max(1, Number(layout.columns) || 2));
  const gap = Math.max(0, Math.min(64, Number(layout.gap ?? 16)));
  const pad = Math.max(0, Math.min(64, Number(layout.padding ?? 16)));
  const radius = Math.max(0, Math.min(48, Number(layout.radius ?? 12)));
  return {
    display: "grid",
    gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
    gap: `${gap}px`,
    padding: `${pad}px`,
    borderRadius: `${radius}px`,
    border: layout.border === false ? "1px solid transparent" : "1px solid var(--line)",
    background: layout.background || "transparent",
  };
}

export function wrapBoxView(field, children) {
  const layout = field.layout || {};
  const wrap = h("div", { class: `box-view ${field.span >= 2 ? "span-2" : ""}` });
  if (layout.showLabel && field.label) wrap.append(h("div", { class: "f-label", text: field.label }));
  const box = h("div", { class: "css-box" });
  Object.assign(box.style, boxStyle(layout));
  for (const c of children) box.append(c);
  wrap.append(box);
  return wrap;
}

function viewText(v) {
  if (v === null || v === undefined) return "";
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return v.map((x) => (x && typeof x === "object" ? (x.label || x.name || x.text || "") : viewText(x))).filter(Boolean).join("、");
  if (typeof v === "object") return v.name || v.caption || v.label || "";
  return "";
}

export function renderFieldView(field, value, opts = {}) {
  const tab = opts.tab || null;
  const entry = opts.entry || { values: {} };
  if (field.type === "section") {
    return h("div", { class: "field-block span-2" }, h("div", { class: "sub-section-title", text: field.text || field.label || "" }));
  }
  if (field.type === "note") {
    return h("div", { class: "field-block span-2" }, h("div", { class: "note-block", text: field.text || field.label || "" }));
  }
  if (field.type === "spacer") {
    const rows = Math.min(30, Math.max(1, Number(field.rows) || 1));
    return h("div", { class: `field-block spacer-block ${field.span >= 2 ? "span-2" : ""}`, style: { height: `${rows * 28}px` }, "aria-hidden": "true" });
  }
  const block = h("div", { class: `field-block view-block ${field.span >= 2 ? "span-2" : ""}` });
  if (!isFieldLabelHidden(field)) block.append(h("div", { class: "f-label" }, h("span", { text: field.label || field.id })));
  const node = h("div", { class: "view-value" });
  if (customTypeId(field.type)) {
    node.append(renderCustomFieldFrame(field, value, { mode: "view" }));
    block.append(node);
    return block;
  }
  if (field.type === "formula") {
    const d = formulaDisplay(field, tab, entry);
    node.append(h("span", { class: "formula-value", text: d.text }));
    block.append(node);
    return block;
  }
  switch (field.type) {
    case "title": case "text": case "select": case "date":
      node.append(h("div", { class: "view-text", text: value ?? "" }));
      break;
    case "longtext":
      node.append(h("div", { class: "view-text pre", text: value ?? "" }));
      break;
    case "richtext":
      node.append(renderRichView(value));
      break;
    case "novel":
      node.append(renderNovelView(value));
      break;
    case "number":
      node.append(h("div", { class: "view-text" }, String(value ?? ""), field.unit ? h("span", { class: "unit", text: " " + field.unit }) : null));
      break;
    case "rating": {
      const max = Number(field.max) || 5, v = Number(value) || 0;
      node.append(h("div", { class: "stars view-stars" },
        Array.from({ length: max }, (_, i) => h("span", { class: i < v ? "on" : "" }, ic("star", 18))),
        h("span", { class: "small faint", style: { marginLeft: "6px" }, text: `${v} / ${max}` })));
      break;
    }
    case "progress": {
      const v = Math.max(0, Math.min(100, Number(value) || 0));
      node.append(h("div", { class: "view-progress" },
        h("div", { class: "bar" }, h("span", { style: { width: v + "%" } })), h("span", { class: "pct", text: v + "%" })));
      break;
    }
    case "multiselect":
      node.append(h("div", { class: "view-tags" }, (Array.isArray(value) ? value : [value]).map((t) => h("span", { class: "tag", text: String(t) }))));
      break;
    case "boolean":
      node.append(h("span", { class: "tag" + (value ? " accent" : ""), text: value ? "是" : "否" }));
      break;
    case "color": {
      const c = /^#[0-9a-fA-F]{6}$/.test(String(value || "")) ? value : "#cccccc";
      node.append(h("div", { class: "color-input" }, h("span", { class: "view-color", style: { background: c } }), h("span", { text: value || "" })));
      break;
    }
    case "link":
      node.append(h("a", { href: value, target: "_blank", rel: "noopener", text: value }));
      break;
    case "image": case "display": {
      if (value && value.assetId) {
        node.append(h("div", { class: "view-media-card" },
          h("img", { src: assetUrl(value.assetId), alt: value.caption || field.label, loading: "lazy", on: { click: () => window.open(assetUrl(value.assetId), "_blank", "noopener") } }),
          value.caption ? h("div", { class: "caption", text: value.caption }) : null));
      }
      break;
    }
    case "gallery": {
      const arr = Array.isArray(value) ? value.filter((v) => v && v.assetId) : [];
      if (arr.length) {
        node.append(h("div", { class: "view-gallery" }, arr.map((m) => h("div", { class: "view-media-card" },
          h("img", { src: assetUrl(m.assetId), alt: m.caption || "", loading: "lazy", on: { click: () => window.open(assetUrl(m.assetId), "_blank", "noopener") } }),
          m.caption ? h("div", { class: "caption", text: m.caption }) : null))));
      }
      break;
    }
    case "file":
      if (value && value.assetId) node.append(h("div", { class: "asset-link" }, ic("file", 17), h("a", { class: "al-name", href: assetUrl(value.assetId), target: "_blank", rel: "noopener", text: value.name || "附件" })));
      break;
    case "audio":
      if (value && value.assetId) node.append(h("div", { class: "asset-link", style: { flexDirection: "column", alignItems: "stretch" } },
        h("div", { style: { display: "flex", alignItems: "center", gap: "8px" } }, ic("volume", 17), h("span", { class: "al-name", text: value.name || "音频" })),
        h("audio", { controls: true, src: assetUrl(value.assetId), preload: "none" })));
      break;
    case "repeater": {
      const subs = Array.isArray(field.subfields) ? field.subfields : [];
      const arr = Array.isArray(value) ? value : [];
      if (arr.length) {
        node.append(h("div", { class: "view-repeater" }, arr.map((item, idx) => h("div", { class: "view-rep-item" },
          h("div", { class: "view-rep-idx", text: String(idx + 1) }),
          h("div", { class: "view-rep-grid" }, subs.map((sf) => h("div", { class: "view-rep-field" },
            h("span", { class: "k", text: sf.label || sf.id }), h("span", { class: "v", text: viewText(item?.[sf.id]) || "—" }))))))));
      }
      break;
    }
    case "table": {
      const cols = Array.isArray(value?.columns) ? value.columns : [];
      const rows = Array.isArray(value?.rows) ? value.rows : [];
      if (cols.length && rows.length) {
        node.append(h("div", { class: "table-wrap", style: { maxHeight: "none" } }, h("table", { class: "data-table" },
          h("thead", {}, h("tr", {}, cols.map((c) => h("th", { text: c })))),
          h("tbody", {}, rows.map((r) => h("tr", { style: { cursor: "default" } }, cols.map((_, ci) => h("td", { text: r[ci] ?? "" }))))))));
      }
      break;
    }
    case "relation": {
      const target = field.target;
      const targetTab = target ? tabById(target) : null;
      const items = Array.isArray(value) ? value : (value && value.entryId ? [value] : []);
      if (items.length) {
        const list = h("div", { class: "rel-list" });
        const loaded = !target || store.entries.has(target);
        const paint = () => {
          clear(list);
          const ready = !target || store.entries.has(target);
          for (const it of items) {
            const te = targetTab ? storeLookup(target, it.entryId) : null;
            const title = te ? entryTitleSafe(targetTab, te) : (ready ? "目标已删除" : (it.label || "读取中…"));
            const card = h("div", { class: "rel-card" + (te ? " clickable" : ""), on: te ? { click: () => emit("open-entry", { tabId: target, entryId: it.entryId }) } : {} },
              h("div", { class: "rel-av" }, te ? avatarOf(targetTab, te, title) : h("span", { class: "rel-av placeholder", text: "…" })),
              h("div", { class: "rel-main" }, h("div", { class: "rel-title" + (te ? "" : " broken"), text: title }),
                it.label ? h("div", { class: "view-rel-label", text: it.label }) : null));
            list.appendChild(card);
          }
        };
        paint();
        node.append(list);
        if (target && targetTab && !loaded) {
          loadEntries(target).then(() => { try { paint(); } catch (_) {} }).catch(() => {});
        }
      }
      break;
    }
    default:
      node.append(h("div", { class: "view-text", text: viewText(value) }));
  }
  block.append(node);
  return block;
}

export function formulaDisplay(field, tab, entry) {
  try {
    const v = computeFormula(field.formula || "", entry?.values || {});
    const n = typeof v === "number" ? (Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100)) : String(v ?? "—");
    return { ok: true, text: n + (field.unit ? " " + field.unit : "") };
  } catch (e) {
    return { ok: false, text: "—" };
  }
}

/* ------------------------------------------------------------------ helpers */
async function uploadFiles(files) {
  const out = [];
  for (const f of files) {
    const r = await api.uploadAsset(f);
    out.push(r.asset);
  }
  return out;
}

function fieldLabel(field) {
  return h("div", { class: "f-label" },
    h("span", { text: field.label || field.id }),
    field.required && !["section", "note", "formula"].includes(field.type) ? h("span", { class: "f-req", text: "*" }) : null
  );
}

function wrapBlock(field, opts, control) {
  const block = h("div", { class: `field-block ${field.span >= 2 || opts.forceSpan2 ? "span-2" : ""}` });
  if (opts.showLabel !== false && !["section", "note"].includes(field.type) && !isFieldLabelHidden(field)) block.appendChild(fieldLabel(field));
  block.appendChild(control);
  if (field.hint && opts.showLabel !== false) block.appendChild(h("div", { class: "f-hint", text: field.hint }));
  return block;
}

/* ------------------------------------------------------------------ main */
export function renderFieldEditor(field, value, opts = {}) {
  const readonly = !!opts.readOnly;
  const tab = opts.tab || null;
  const entry = opts.entry || null;
  const commit = (v) => {
    if (typeof opts.onChangeField === "function") opts.onChangeField(field.id, v);
    else if (typeof opts.onChange === "function") opts.onChange(v);
  };
  if (field.type === "spacer") {
    const rows = Math.min(30, Math.max(1, Number(field.rows) || 1));
    return h("div", { class: `field-block spacer-block ${field.span >= 2 ? "span-2" : ""}`, style: { height: `${rows * 28}px` }, "aria-hidden": "true" });
  }
  if (field.type === "box") {
    const values = opts.values || (entry && entry.values) || {};
    const layout = field.layout || {};
    const wrap = h("div", { class: `field-block box-field ${field.span >= 2 ? "span-2" : ""}` });
    if (layout.showLabel && field.label) wrap.append(h("div", { class: "f-label", text: field.label }));
    const box = h("div", { class: "css-box" });
    Object.assign(box.style, boxStyle(layout));
    const children = Array.isArray(field.fields) ? field.fields : [];
    if (!children.length) box.append(h("div", { class: "box-empty faint small", text: "空 CSS 盒：在左侧结构里选中它，再添加字段" }));
    for (const child of children) {
      box.append(renderFieldEditor(child, values[child.id], {
        ...opts,
        showLabel: opts.showLabel !== false,
        values,
        entry: { ...(entry || {}), values },
      }));
    }
    wrap.append(box);
    return wrap;
  }
  if (field.type === "section") {
    return h("div", { class: "field-block span-2" }, h("div", { class: "sub-section-title", text: field.text || field.label || "分区" }));
  }
  if (field.type === "note") {
    return wrapBlock(field, { ...opts, showLabel: false }, h("div", { class: "note-block", text: field.text || field.label || "" }));
  }
  if (field.type === "formula") {
    const d = formulaDisplay(field, tab, entry || { values: {} });
    return wrapBlock(field, opts, h("div", { class: "field-control" },
      h("div", { class: "formula-value", title: d.ok ? "" : "公式有误，请检查" }, d.text)));
  }

  let control;
  const editorType = field.type === "display" ? "image" : (field.type === "title" ? "text" : field.type);
  switch (editorType) {
    /* ---- text ---- */
    case "text": {
      if (readonly) control = h("div", { text: value || "—" });
      else control = h("input", { type: "text", value: value ?? "", placeholder: field.placeholder || "", on: { input: (e) => commit(e.target.value) } });
      break;
    }
    case "novel": {
      const cur = value && value.novelId ? value : null;
      const holder = h("div", { class: "novel-field-card" });
      const meta = cur
        ? h("div", { class: "novel-field-meta" },
            h("span", { class: "novel-field-title", text: cur.title || "未命名小说" }),
            h("span", { class: "faint small", text: cur.words != null ? `约 ${cur.words} 字` : "已写入" }))
        : h("div", { class: "novel-field-meta faint small", text: "还没有内容，点击“写入内容”进入全屏小说编辑器。" });
      const openBtn = h("button", {
        type: "button", class: "btn novel-write-btn", disabled: readonly || !!opts.preview,
        title: opts.preview ? "保存选项卡后，可在条目里写入内容" : "打开全屏小说编辑器",
        on: { click: async () => {
          if (readonly || opts.preview) return;
          const keyOf = (v) => v && v.novelId ? `${v.novelId}|${v.title || ""}|${v.words ?? ""}` : "";
          let latest = cur && cur.novelId ? { novelId: cur.novelId, title: cur.title || "", words: cur.words } : null;
          let changed = false;
          const applyInfo = (info, forceEmit = false) => {
            if (!info || !info.novelId) return;
            const norm = { novelId: info.novelId, title: info.title || "", words: info.words };
            if (forceEmit || keyOf(norm) !== keyOf(latest)) {
              commit(norm);
              latest = norm;
              changed = true;
            }
          };
          const res = await openNovelEditor({
            value: cur, title: field.label || "小说",
            onAutoSaved: (info) => applyInfo(info),
          });
          applyInfo(res);
          if (changed) emit("detail-changed");
        } },
      }, ic("book", 16), "写入内容");
      holder.append(meta, openBtn);
      control = holder;
      break;
    }
    case "_old_text": {
      if (readonly) control = h("div", { text: value || "—" });
      else control = h("input", { type: "text", value: value ?? "", placeholder: field.placeholder || "", on: { input: (e) => commit(e.target.value) } });
      break;
    }
    case "longtext": {
      control = h("textarea", { placeholder: field.placeholder || "", rows: 3, readonly, on: { input: (e) => { commit(e.target.value); autoGrow(e.target); } } }, value ?? "");
      queueMicrotask(() => control && control.tagName === "TEXTAREA" && autoGrow(control));
      break;
    }
    case "richtext": {
      control = readonly ? renderRichView(value) : renderRichEditor(field, value, commit);
      break;
    }
    /* ---- number / rating / progress ---- */
    case "number": {
      control = h("div", { class: "input-group" },
        h("input", {
          type: "number", value: value ?? "", placeholder: field.placeholder || "", readonly,
          min: field.min ?? undefined, max: field.max ?? undefined, step: "any",
          on: { input: (e) => { const v = e.target.value; commit(v === "" ? null : Number(v)); } },
        }),
        field.unit ? h("span", { class: "unit", text: field.unit }) : null
      );
      break;
    }
    case "rating": {
      const max = Math.max(1, Math.min(10, Number(field.max) || 5));
      const cur = { v: Number(value) || 0 };
      const stars = h("div", { class: "stars" });
      const paint = () => {
        clear(stars);
        for (let i = 1; i <= max; i++) {
          stars.appendChild(h("button", {
            type: "button", class: i <= cur.v ? "on" : "", title: `${i} 星`, disabled: readonly,
            on: { click: () => { if (readonly) return; cur.v = cur.v === i ? 0 : i; paint(); commit(cur.v); } },
          }, ic("star", 21)));
        }
        stars.appendChild(h("span", { class: "small faint", style: { marginLeft: "6px" }, text: cur.v ? `${cur.v} / ${max}` : `未评分` }));
      };
      paint();
      control = stars;
      break;
    }
    case "progress": {
      const cur = { v: Math.max(0, Math.min(100, Number(value) || 0)) };
      const range = h("input", { type: "range", min: 0, max: 100, step: 1, value: cur.v, disabled: readonly });
      const pct = h("span", { class: "pct", text: `${cur.v}%` });
      const bar = h("div", { class: "progress-row" }, range, pct);
      range.addEventListener("input", () => { cur.v = Number(range.value); pct.textContent = `${cur.v}%`; commit(cur.v); });
      control = bar;
      break;
    }
    /* ---- select / multiselect ---- */
    case "select": {
      const optsList = Array.isArray(field.options) ? field.options : [];
      const sel = h("select", { disabled: readonly, on: { change: (e) => commit(e.target.value) } },
        h("option", { value: "" }, field.placeholder || "未选择"),
        optsList.map((o) => h("option", { value: o, selected: String(value ?? "") === String(o) }, String(o)))
      );
      control = sel;
      break;
    }
    case "multiselect": {
      let current = Array.isArray(value) ? [...value] : [];
      const max = Number(field.max) || 0;
      const suggestions = Array.isArray(field.suggestions) ? field.suggestions : [];
      control = h("div", { class: "tags-field" });
      const draw = (focus = false) => {
        clear(control);
        const editor = h("div", { class: "tags-editor" });
        current.forEach((tag, idx) => {
          editor.appendChild(h("span", { class: "tag" }, h("span", { text: String(tag) }),
            readonly ? null : h("button", { type: "button", title: "移除", on: { click: () => { current.splice(idx, 1); commit([...current]); draw(); } } }, ic("x", 12))));
        });
        if (!readonly) {
          const input = h("input", { type: "text", placeholder: current.length ? "" : (field.placeholder || "输入后回车，可创建新标签") });
          const add = () => {
            const v = input.value.trim().replace(/[,，]$/, "");
            if (!v) return;
            if (current.includes(v)) { input.value = ""; return; }
            if (max && current.length >= max) { toast(`最多选择 ${max} 项`); return; }
            current.push(v); commit([...current]); draw(true);
          };
          input.addEventListener("keydown", (e) => {
            if (e.key === "Enter" || e.key === "," || e.key === "，") { e.preventDefault(); add(); }
            if (e.key === "Backspace" && !input.value && current.length) { current.pop(); commit([...current]); draw(true); }
          });
          editor.appendChild(input);
          control.__tagInput = input;
        }
        control.appendChild(editor);
        const remain = suggestions.filter((s) => !current.includes(s));
        if (!readonly && remain.length) {
          control.appendChild(h("div", { class: "tag-suggestions" },
            remain.slice(0, 24).map((s) => h("button", { type: "button", on: { click: () => {
              if (max && current.length >= max) { toast(`最多选择 ${max} 项`); return; }
              current.push(s); commit([...current]); draw();
            } } }, "+ " + s))));
        }
        if (focus && control.__tagInput) control.__tagInput.focus();
      };
      draw();
      break;
    }
    /* ---- date / boolean / color / link ---- */
    case "date": {
      const prec = field.precision || "day";
      if (readonly) { control = h("div", { text: value || "—" }); break; }
      if (prec === "year") {
        control = h("input", { type: "text", value: value ?? "", placeholder: "YYYY", on: { input: (e) => commit(e.target.value) } });
      } else {
        const type = prec === "month" ? "month" : (prec === "datetime" ? "datetime-local" : "date");
        let v = value ?? "";
        if (type === "date" && typeof v === "string" && v.length > 10) v = v.slice(0, 10);
        if (type === "month" && typeof v === "string" && v.length > 7) v = v.slice(0, 7);
        control = h("input", { type, value: v, on: { change: (e) => commit(e.target.value) } });
      }
      break;
    }
    case "boolean": {
      control = h("label", { class: "switch" },
        h("input", { type: "checkbox", checked: !!value, disabled: readonly, on: { change: (e) => commit(e.target.checked) } }),
        h("span"));
      break;
    }
    case "color": {
      const v = /^#[0-9a-fA-F]{6}$/.test(String(value || "")) ? value : "#c9d3c0";
      if (readonly) { control = h("div", { class: "color-input" }, h("span", { style: { width: "26px", height: "26px", borderRadius: "7px", background: v, border: "1px solid var(--line)", display: "inline-block" } }), h("span", { text: value || "—" })); break; }
      const pick = h("input", { type: "color", value: v });
      const txt = h("input", { type: "text", value: value || v, style: { maxWidth: "120px" }, on: { input: (e) => { commit(e.target.value); if (/^#[0-9a-fA-F]{6}$/.test(e.target.value)) pick.value = e.target.value; } } });
      pick.addEventListener("input", () => { txt.value = pick.value; commit(pick.value); });
      control = h("div", { class: "color-input" }, pick, txt);
      break;
    }
    case "link": {
      if (readonly) { control = value ? h("a", { href: value, target: "_blank", rel: "noopener", text: value }) : h("span", { class: "faint", text: "—" }); break; }
      const input = h("input", { type: "url", value: value ?? "", placeholder: "https://…", on: { input: (e) => commit(e.target.value) } });
      control = h("div", { class: "input-group" }, input,
        h("button", { type: "button", class: "icon-btn", title: "打开链接", on: { click: () => { const u = input.value.trim(); if (/^https?:\/\//i.test(u)) window.open(u, "_blank", "noopener"); else toast("请输入 http(s) 链接"); } } }, ic("external", 16)));
      break;
    }
    /* ---- media ---- */
    case "image": {
      let cur = value && typeof value === "object" && value.assetId ? { ...value } : null;
      const holder = h("div", { class: "field-control" });
      const redraw = () => {
        clear(holder);
        const picker = h("input", { type: "file", accept: "image/*", style: { display: "none" } });
        picker.addEventListener("change", async () => {
          if (!picker.files.length) return;
          try {
            const assets = await uploadFiles([picker.files[0]]);
            if (assets.length) {
              cur = { assetId: assets[0].assetId, caption: cur?.caption || "", focal: cur?.focal || [0.5, 0.5] };
              commit({ ...cur }); redraw();
            }
          } catch (e) { toast(e.message || "上传失败", "error"); }
        });
        const choose = () => picker.click();
        if (cur) {
          const img = h("img", { class: "avatar-preview", src: assetUrl(cur.assetId), alt: cur.caption || field.label, on: { click: () => window.open(assetUrl(cur.assetId), "_blank", "noopener") } });
          const cap = h("input", { type: "text", value: cur.caption || "", placeholder: "说明（可选）", on: { input: (e) => { cur.caption = e.target.value; commit({ ...cur }); } } });
          holder.append(h("div", { style: { display: "flex", gap: "12px", alignItems: "flex-start" } }, img,
            h("div", { style: { flex: "1", minWidth: "0" } }, cap,
              readonly ? null : h("div", { style: { display: "flex", gap: "6px", marginTop: "8px" } },
                h("button", { type: "button", class: "btn small", on: { click: choose } }, "替换"),
                h("button", { type: "button", class: "btn small danger", on: { click: () => { cur = null; commit(null); redraw(); } } }, "移除")))));
        } else if (readonly) {
          holder.append(h("span", { class: "faint", text: "—" }));
        } else {
          holder.append(dropZone("image/*", false, "拖拽图片到此处，或点击选择", (assets) => {
            if (!assets.length) return;
            cur = { assetId: assets[0].assetId, caption: cur?.caption || "", focal: cur?.focal || [0.5, 0.5] };
            commit({ ...cur }); redraw();
          }, choose));
        }
        holder.append(picker);
      };
      redraw();
      control = holder;
      break;
    }
    case "gallery": {
      let cur = Array.isArray(value) ? value.filter((v) => v && v.assetId).map((v) => ({ ...v })) : [];
      const holder = h("div", { class: "field-control" });
      const redraw = () => {
        clear(holder);
        if (cur.length) {
          holder.append(h("div", { class: "gallery-grid-edit" }, cur.map((it, idx) => {
            const cap = h("input", { type: "text", value: it.caption || "", placeholder: "说明（可选）", on: { input: (e) => { cur[idx].caption = e.target.value; commit(clone(cur)); } } });
            return h("div", { class: "media-card" },
              h("img", { class: "mc-img", style: { aspectRatio: "4/3", maxHeight: "150px" }, src: assetUrl(it.assetId), alt: it.caption || "", on: { click: () => window.open(assetUrl(it.assetId), "_blank", "noopener") } }),
              h("div", { class: "mc-body" }, h("div", { class: "mc-row" }, cap,
                readonly ? null : h("button", { type: "button", class: "mini-btn danger", title: "移除", on: { click: () => { cur.splice(idx, 1); commit(clone(cur)); redraw(); } } }, ic("x", 14)))));
          })));
        }
        if (!readonly) {
          const input = h("input", { type: "file", accept: "image/*", multiple: true, style: { display: "none" } });
          input.addEventListener("change", async () => {
            if (!input.files.length) return;
            try {
              const assets = await uploadFiles([...input.files]);
              assets.forEach((a) => cur.push({ assetId: a.assetId, caption: "" }));
              commit(clone(cur)); redraw();
            } catch (e) { toast(e.message || "上传失败", "error"); }
          });
          holder.append(h("button", { type: "button", class: "btn small", on: { click: () => input.click() } }, ic("plus", 14), "添加图片"), input);
          holder.addEventListener("dragover", (e) => { e.preventDefault(); });
          holder.addEventListener("drop", async (e) => {
            e.preventDefault();
            const files = [...(e.dataTransfer?.files || [])].filter((f) => f.type.startsWith("image/"));
            if (!files.length) return;
            try { const assets = await uploadFiles(files); assets.forEach((a) => cur.push({ assetId: a.assetId, caption: "" })); commit(clone(cur)); redraw(); } catch (err) { toast(err.message || "上传失败", "error"); }
          });
        } else if (!cur.length) {
          holder.append(h("span", { class: "faint", text: "—" }));
        }
      };
      redraw();
      control = holder;
      break;
    }
    case "file":
    case "audio": {
      const accept = field.type === "audio" ? "audio/*" : "";
      let cur = value && typeof value === "object" && value.assetId ? { ...value } : null;
      const holder = h("div", { class: "field-control" });
      const redraw = () => {
        clear(holder);
        const input = h("input", { type: "file", accept, style: { display: "none" } });
        input.addEventListener("change", async () => {
          if (!input.files.length) return;
          try {
            const f = input.files[0];
            const assets = await uploadFiles([f]);
            const a = assets[0];
            cur = field.type === "audio"
              ? { assetId: a.assetId, name: a.name || f.name, mime: a.mime || f.type }
              : { assetId: a.assetId, name: a.name || f.name, mime: a.mime || f.type };
            commit({ ...cur }); redraw();
          } catch (e) { toast(e.message || "上传失败", "error"); }
        });
        if (cur) {
          if (field.type === "audio") {
            holder.append(h("div", { class: "asset-link", style: { flexDirection: "column", alignItems: "stretch" } },
              h("div", { style: { display: "flex", alignItems: "center", gap: "8px" } }, ic("volume", 18), h("span", { class: "al-name", text: cur.name || "音频" })),
              h("audio", { controls: true, src: assetUrl(cur.assetId), preload: "none" }),
              readonly ? null : h("div", { style: { display: "flex", gap: "6px" } },
                h("button", { type: "button", class: "btn small", on: { click: () => input.click() } }, "替换"),
                h("button", { type: "button", class: "btn small danger", on: { click: () => { cur = null; commit(null); redraw(); } } }, "移除"))));
          } else {
            holder.append(h("div", { class: "asset-link" }, ic("file", 18),
              h("a", { class: "al-name", href: assetUrl(cur.assetId), target: "_blank", rel: "noopener", text: cur.name || "附件" }),
              readonly ? null : h("button", { type: "button", class: "btn small ghost", on: { click: () => input.click() } }, "替换"),
              readonly ? null : h("button", { type: "button", class: "btn small ghost danger", on: { click: () => { cur = null; commit(null); redraw(); } } }, "移除")));
          }
        } else if (readonly) {
          holder.append(h("span", { class: "faint", text: "—" }));
        } else {
          holder.append(dropZone(accept, false, field.type === "audio" ? "拖拽音频到此处，或点击选择" : "拖拽文件到此处，或点击选择", (assets) => {
            if (!assets.length) return;
            const a = assets[0]; cur = { assetId: a.assetId, name: a.name, mime: a.mime }; commit({ ...cur }); redraw();
          }, () => input.click()));
        }
        holder.append(input);
      };
      redraw();
      control = holder;
      break;
    }
    /* ---- repeater ---- */
    case "repeater": {
      const subs = Array.isArray(field.subfields) ? field.subfields : [];
      let cur = Array.isArray(value) ? clone(value) : [];
      const holder = h("div", { class: "field-control" });
      const redraw = () => {
        clear(holder);
        if (!cur.length) holder.append(h("div", { class: "faint small", style: { marginBottom: "8px" }, text: "还没有内容。" }));
        else holder.append(h("div", { class: "repeater-list" }, cur.map((item, idx) => {
          const grid = h("div", { class: "repeater-sub" }, subs.map((sf) =>
            renderFieldEditor(sf, item[sf.id], { showLabel: true, compact: true, tab, entry, onChangeField: undefined, onChange: (v) => { item[sf.id] = v; commit(clone(cur)); } })
          ));
          return h("div", { class: "repeater-item" },
            h("div", { class: "repeater-head" }, h("span", { text: `第 ${idx + 1} 项` }),
              readonly ? null : h("span", { style: { display: "inline-flex", gap: "1px" } },
                h("button", { type: "button", class: "mini-btn", title: "上移", disabled: idx === 0, on: { click: () => { [cur[idx - 1], cur[idx]] = [cur[idx], cur[idx - 1]]; commit(clone(cur)); redraw(); } } }, ic("arrow-up", 13)),
                h("button", { type: "button", class: "mini-btn", title: "下移", disabled: idx === cur.length - 1, on: { click: () => { [cur[idx + 1], cur[idx]] = [cur[idx], cur[idx + 1]]; commit(clone(cur)); redraw(); } } }, ic("arrow-down", 13)),
                h("button", { type: "button", class: "mini-btn danger", title: "删除", on: { click: () => { cur.splice(idx, 1); commit(clone(cur)); redraw(); } } }, ic("trash", 13)))),
            grid);
        })));
        if (!readonly) holder.append(h("button", { type: "button", class: "btn small", on: { click: () => {
          const item = {};
          subs.forEach((sf) => { if (sf.default !== undefined) item[sf.id] = clone(sf.default); });
          cur.push(item); commit(clone(cur)); redraw();
        } } }, ic("plus", 14), "添加一项"));
      };
      redraw();
      control = holder;
      break;
    }
    /* ---- table ---- */
    case "table": {
      let cur = value && Array.isArray(value.columns) && Array.isArray(value.rows)
        ? { columns: [...value.columns], rows: value.rows.map((r) => [...r]) }
        : { columns: Array.isArray(field.columns) && field.columns.length ? [...field.columns] : ["列 1", "列 2"], rows: [] };
      const holder = h("div", { class: "field-control" });
      const redraw = () => {
        clear(holder);
        const cols = cur.columns;
        const table = h("table", { class: "sub-table" },
          h("thead", {}, h("tr", {}, cols.map((c, ci) => h("th", {},
            readonly ? h("span", { text: c || `列 ${ci + 1}` }) : h("div", { style: { display: "flex", alignItems: "center" } },
              h("input", { type: "text", value: c, placeholder: `列 ${ci + 1}`, on: { input: (e) => { cur.columns[ci] = e.target.value; commit(clone(cur)); } } }),
              h("button", { type: "button", class: "col-del", title: "删除这一列", on: { click: () => { cur.columns.splice(ci, 1); cur.rows.forEach((r) => r.splice(ci, 1)); commit(clone(cur)); redraw(); } } }, "×")))))),
          h("tbody", {}, cur.rows.map((row, ri) => h("tr", {}, cols.map((_, ci) => h("td", {},
            h("input", { type: "text", value: row[ci] ?? "", readonly, on: { input: (e) => { row[ci] = e.target.value; commit(clone(cur)); } } }))),
            readonly ? null : h("td", { style: { width: "28px", textAlign: "center" } }, h("button", { type: "button", class: "mini-btn danger", title: "删除这一行", on: { click: () => { cur.rows.splice(ri, 1); commit(clone(cur)); redraw(); } } }, ic("x", 13)))
          )))
        );
        if (!cur.rows.length) table.querySelector("tbody").append(h("tr", {}, h("td", { colspan: Math.max(1, cols.length), class: "faint small", style: { textAlign: "center", padding: "10px" }, text: "还没有行" })));
        holder.append(h("div", { class: "table-edit-wrap" }, table));
        if (!readonly) holder.append(h("div", { style: { display: "flex", gap: "6px", marginTop: "8px" } },
          h("button", { type: "button", class: "btn small", on: { click: () => { cur.rows.push(cur.columns.map(() => "")); commit(clone(cur)); redraw(); } } }, ic("plus", 14), "添加一行"),
          h("button", { type: "button", class: "btn small", on: { click: () => { cur.columns.push(`列 ${cur.columns.length + 1}`); cur.rows.forEach((r) => r.push("")); commit(clone(cur)); redraw(); } } }, ic("plus", 14), "添加一列")));
      };
      redraw();
      control = holder;
      break;
    }
    /* ---- relation ---- */
    case "relation": {
      let cur = Array.isArray(value) ? value.filter((v) => v && typeof v === "object").map((v) => ({ ...v })) : (value && typeof value === "object" && value.entryId ? [{ ...value }] : []);
      const target = field.target;
      const holder = h("div", { class: "field-control" });
      let targetTab = null, targetEntries = [];
      const render = () => {
        clear(holder);
        if (!target) { holder.append(h("div", { class: "faint small", text: "还没有指定关联的选项卡，请在选项卡编辑器里设置目标。" })); return; }
        targetTab = tabById(target);
        if (!targetTab) { holder.append(h("div", { class: "faint small", text: "关联的选项卡尚未载入，当前值会先保留。" })); }
        const list = h("div", { class: "rel-list" });
        cur.forEach((it, idx) => {
          const targetEntry = (storeLookup(target, it.entryId));
          const title = targetEntry ? entryTitleSafe(targetTab, targetEntry) : "目标已删除";
          const av = avatarOf(targetTab, targetEntry, title);
          const labelInput = field.labeled && !readonly
            ? h("input", { class: "rel-label", type: "text", value: it.label || "", placeholder: "写一句关系（可选）", on: { input: (e) => { cur[idx].label = e.target.value; commit(clone(cur)); } } })
            : (field.labeled && it.label ? h("div", { class: "small faint", text: it.label }) : null);
          list.append(h("div", { class: "rel-card" },
            h("div", { class: "rel-av" }, av),
            h("div", { class: "rel-main" }, h("div", { class: `rel-title ${targetEntry ? "" : "broken"}`, text: title }), labelInput),
            h("div", { class: "rel-actions" },
              targetEntry ? h("button", { type: "button", class: "btn tiny ghost", on: { click: () => emit("open-entry", { tabId: target, entryId: it.entryId }) } }, "查看 →") : null,
              readonly ? null : h("button", { type: "button", class: "mini-btn danger", title: "移除", on: { click: () => { cur.splice(idx, 1); commit(clone(cur)); render(); } } }, ic("x", 14)))));
        });
        holder.append(list);
        if (!readonly && target && targetTab) {
          const canAdd = field.multiple !== false || cur.length === 0;
          const addBtn = h("button", { type: "button", class: "btn small", on: { click: () => openRelationPicker() } },
            ic("plus", 14), canAdd ? `选择${targetTab?.entryLabel || "条目"}…` : `更换${targetTab?.entryLabel || "条目"}`);
          holder.append(addBtn);
        }
        if (!cur.length && readonly) holder.append(h("span", { class: "faint", text: "—" }));
      };
      const openRelationPicker = async () => {
        let entries = [];
        try { entries = await loadEntries(target); } catch (e) { toast(e.message || "读取失败", "error"); return; }
        const modalBody = h("div");
        const searchInput = h("input", { type: "search", placeholder: `搜索${targetTab?.entryLabel || "条目"}…`, style: { width: "100%", padding: "8px 10px", borderRadius: "9px", border: "1px solid var(--line)", background: "var(--surface)" } });
        const list = h("div", { class: "pick-list" });
        const paint = () => {
          clear(list);
          const q = searchInput.value.trim().toLowerCase();
          const filtered = entries.filter((e) => !q || entryTitleSafe(targetTab, e).toLowerCase().includes(q));
          if (!filtered.length) { list.append(h("div", { class: "faint small", style: { padding: "18px 4px" }, text: entries.length ? "没有匹配的条目。" : "暂无可用条目" })); return; }
          for (const e of filtered) {
            const title = entryTitleSafe(targetTab, e);
            list.append(h("div", { class: "pick-row", on: { click: () => {
              if (field.multiple === false) cur = [{ entryId: e.id, label: "" }];
              else if (!cur.some((x) => x.entryId === e.id)) cur.push({ entryId: e.id, label: "" });
              commit(clone(cur)); m.close(); render();
            } } }, h("div", { class: "rel-av" }, avatarOf(targetTab, e, title)), h("span", { text: title }), h("span", { class: "pr-sub", text: e.updatedAt ? e.updatedAt.slice(0, 10) : "" })));
          }
        };
        searchInput.addEventListener("input", paint);
        modalBody.append(searchInput, list);
        const m = openModal({ title: `选择${targetTab?.entryLabel || "条目"}`, content: modalBody, size: "narrow" });
        paint();
        setTimeout(() => searchInput.focus(), 30);
      };
      render();
      // refresh when target entries finish loading
      if (target) loadEntries(target).then(() => { try { render(); } catch (_) {} }).catch(() => {});
      control = holder;
      break;
    }
    default: {
      if (customTypeId(field.type)) {
        if (readonly) control = renderCustomFieldFrame(field, value, { mode: "view" });
        else control = renderCustomFieldFrame(field, value, { mode: "edit", onChange: (v) => commit(v) });
      } else {
        control = h("div", { class: "faint small", text: `暂不支持的字段类型：${field.type}` });
      }
    }
  }
  return wrapBlock(field, opts, h("div", { class: "field-control" }, control));
}

function autoGrow(el) {
  el.style.height = "auto";
  el.style.height = Math.min(Math.max(el.scrollHeight + 2, 72), 520) + "px";
}

function dropZone(accept, multiple, text, onAssets, onPick) {
  const pick = () => { if (onPick) onPick(); else input.click(); };
  const input = h("input", { type: "file", accept: accept || "", multiple: !!multiple, style: { display: "none" } });
  input.addEventListener("change", async () => {
    if (!input.files.length) return;
    try { const assets = await uploadFiles([...input.files]); onAssets(assets); } catch (e) { toast(e.message || "上传失败", "error"); }
  });
  const zone = h("div", { class: "media-drop", tabindex: "0", role: "button",
    on: {
      click: () => { if (onPick) onPick(); else input.click(); },
      keydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(); } },
      dragover: (e) => { e.preventDefault(); zone.classList.add("drag-over"); },
      dragleave: () => zone.classList.remove("drag-over"),
      drop: async (e) => {
        e.preventDefault(); zone.classList.remove("drag-over");
        let files = [...(e.dataTransfer?.files || [])];
        if (accept) { const ok = accept.replace("/*", "/"); files = files.filter((f) => f.type.startsWith(ok)); }
        if (!files.length) { toast("文件类型不匹配"); return; }
        try { const assets = await uploadFiles(files); onAssets(assets); } catch (err) { toast(err.message || "上传失败", "error"); }
      },
    }
  }, h("div", { class: "md-ico" }, ic("upload", 18)), h("div", { class: "md-text", text }), input);
  return zone;
}

// lookup helpers for relation cards / formula/relation targets
function storeLookup(tabId, entryId) {
  const list = store.entries.get(tabId) || [];
  return list.find((e) => e.id === entryId) || null;
}
function entryTitleSafe(tab, entry) {
  if (!entry) return "目标已删除";
  return externalTitle(tab, entry);
}
function avatarOf(tab, entry, title) {
  const df = tab ? displayField(tab) : null;
  if (entry && df) {
    const v = (entry.values || {})[df.id];
    if (v && typeof v === "object" && v.assetId) return h("img", { src: assetUrl(v.assetId), alt: "" });
  }
  const [bg, fg] = coverColors(title);
  // solid-ish initial avatar
  const span = h("span", { style: { width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", background: bg, color: fg, fontWeight: "800" }, text: String(title || "?").slice(0, 1) });
  return span;
}

export { storeLookup as findLoadedEntry };

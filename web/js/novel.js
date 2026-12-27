// Full-screen novel editor + read-only novel field renderer.
// Fixed document format: towrite.novel/v1 (stored as novels/<novelId>.json on the backend).
import { api } from "./api.js";
import { h, ic, clear, toast } from "./ui.js";

const NOVEL_FORMAT = "towrite.novel/v1";
const AUTOSAVE_MS = 120000;
let activeCloseCollector = null;
const BLOCK_TAGS = { p: "p", h1: "h1", h2: "h2", h3: "h3", quote: "blockquote" };
const TAG_TO_TYPE = { P: "p", DIV: "p", H1: "h1", H2: "h2", H3: "h3", BLOCKQUOTE: "quote" };
const FONT_STACKS = {
  serif: '"Georgia", "Songti SC", "SimSun", serif',
  sans: '"Microsoft YaHei", "PingFang SC", "Segoe UI", system-ui, sans-serif',
  mono: '"Consolas", "Courier New", monospace',
};
const FONT_SIZES = [12, 14, 15, 16, 17, 18, 20, 22, 24, 28, 32, 36, 42, 48];
const LINE_HEIGHTS = [1.2, 1.4, 1.6, 1.8, 1.9, 2.0, 2.2, 2.5, 2.8, 3.0];

function esc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function safeStyleValue(prop, value) {
  const v = String(value || "").trim();
  if (!v || v.length > 120) return "";
  if (prop === "color" || prop === "background-color") {
    if (/^#[0-9a-fA-F]{3,8}$/.test(v) || /^rgba?\([\d.,\s%]+\)$/.test(v) || /^hsla?\([\d.,\s%]+\)$/.test(v)) return v;
    if (/^[a-zA-Z]{3,20}$/.test(v)) return v;
    return "";
  }
  if (prop === "font-size") return /^\d+(\.\d+)?(px|em|rem|%)$/.test(v) ? v : "";
  if (prop === "font-family") return /^[a-zA-Z0-9_\u4e00-\u9fff\s,"'\-]+$/.test(v) ? v : "";
  return "";
}

export function sanitizeNovelHtml(html) {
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
    if (tag === "u") return `<u>${inner}</u>`;
    if (tag === "s" || tag === "strike" || tag === "del") return `<s>${inner}</s>`;
    if (tag === "span") {
      const styles = [];
      for (const prop of ["color", "background-color", "font-size", "font-family"]) {
        const sv = safeStyleValue(prop, node.style.getPropertyValue(prop));
        if (sv) styles.push(`${prop}:${sv}`);
      }
      return styles.length ? `<span style="${esc(styles.join(";"))}">${inner}</span>` : inner;
    }
    if (tag === "div" || tag === "p") return inner + (node.nextSibling ? "<br>" : "");
    return inner;
  };
  return [...tpl.childNodes].map(walk).join("").replace(/<br>+$/g, "");
}

function stripHtml(html) {
  const d = document.createElement("div");
  d.innerHTML = String(html || "");
  return (d.textContent || "").replace(/\u200b/g, "");
}

function countDocWords(blocks) {
  let n = 0;
  for (const b of blocks || []) n += stripHtml(b.html).replace(/\s+/g, "").length;
  return n;
}

function normalizeBlocks(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.filter((b) => b && typeof b === "object").map((b, i) => ({
    id: typeof b.id === "string" ? b.id : `b${i + 1}`,
    type: ["p", "h1", "h2", "h3", "quote"].includes(b.type) ? b.type : "p",
    align: ["left", "center", "right", "justify"].includes(b.align) ? b.align : "left",
    html: sanitizeNovelHtml(b.html || ""),
  }));
}

function placeCaretAtEnd(el) {
  const sel = window.getSelection();
  if (!sel) return;
  const r = document.createRange();
  r.selectNodeContents(el);
  r.collapse(false);
  sel.removeAllRanges();
  sel.addRange(r);
}

function makeBlockEl(b, focusEnd = false) {
  const tag = BLOCK_TAGS[b.type] || "p";
  const el = document.createElement(tag);
  el.className = `nv-b nv-${b.type}`;
  el.dataset.type = b.type;
  if (b.align && b.align !== "left") el.style.textAlign = b.align;
  el.innerHTML = sanitizeNovelHtml(b.html || "");
  if (!el.innerHTML) el.innerHTML = "<br>";
  if (focusEnd) placeCaretAtEnd(el);
  return el;
}

function applyNovelSettings(canvas, settings, paper) {
  const s = settings || {};
  canvas.style.fontFamily = FONT_STACKS[s.fontFamily] || FONT_STACKS.serif;
  canvas.style.fontSize = `${Math.min(96, Math.max(8, Number(s.fontSize) || 17))}px`;
  canvas.style.lineHeight = String(Math.min(4, Math.max(1, Number(s.lineHeight) || 1.9)));
  canvas.style.setProperty("--nv-block-gap", `${Math.min(3, Math.max(0, Number(s.paragraphGap ?? 0.8)))}em`);
  canvas.classList.toggle("nv-indent-all", !!s.indentAll);
  if (paper) paper.style.maxWidth = `${Math.min(1600, Math.max(420, Math.round(Number(s.pageWidth) || 820)))}px`;
}

function buildReadOnlyBlocks(container, doc) {
  clear(container);
  const settings = doc.settings || {};
  const paper = h("div", { class: "novel-view-paper" });
  paper.style.fontFamily = FONT_STACKS[settings.fontFamily] || FONT_STACKS.serif;
  paper.style.fontSize = `${Math.min(96, Math.max(8, Number(settings.fontSize) || 17))}px`;
  paper.style.lineHeight = String(Math.min(4, Math.max(1, Number(settings.lineHeight) || 1.9)));
  paper.style.setProperty("--nv-block-gap", `${Math.min(3, Math.max(0, Number(settings.paragraphGap ?? 0.8)))}em`);
  paper.style.width = "100%";
  paper.style.maxWidth = `${Math.min(1600, Math.max(420, Math.round(Number(settings.pageWidth) || 820)))}px`;
  paper.style.margin = "0 auto";
  paper.classList.toggle("nv-indent-all", !!settings.indentAll);
  const blocks = normalizeBlocks(doc.blocks);
  let shown = 0;
  for (const b of blocks) {
    if (!stripHtml(b.html).trim() && b.html.indexOf("<br") === -1) continue;
    const el = document.createElement(BLOCK_TAGS[b.type] || "p");
    el.className = `nv-b nv-${b.type}`;
    if (b.align && b.align !== "left") el.style.textAlign = b.align;
    el.innerHTML = sanitizeNovelHtml(b.html);
    paper.append(el);
    shown++;
  }
  if (!shown) paper.append(h("div", { class: "faint", text: "（尚未写入内容）" }));
  container.append(paper);
}

// Read-only view: no card/frame, no background, no doc title, no export button. Export lives inside the editor only.
export function renderNovelView(value) {
  const wrap = h("div", { class: "novel-view" });
  const novelId = value && value.novelId;
  if (!novelId) {
    wrap.append(h("div", { class: "faint", text: "（尚未写入内容）" }));
    return wrap;
  }
  const body = h("div", { class: "novel-view-body" }, h("div", { class: "faint small", text: "正在读取小说内容…" }));
  wrap.append(body);
  api.getNovel(novelId).then((d) => {
    if (d && d.novel) buildReadOnlyBlocks(body, d.novel);
    else { clear(body); body.append(h("div", { class: "faint", text: "（小说文档不存在）" })); }
  }).catch(() => {
    clear(body);
    body.append(h("div", { class: "faint", text: "小说文档不存在或无法读取。" }));
  });
  return wrap;
}

/* ------------------------------------------------------------------ full-screen editor */
export function openNovelEditor({ value = null, title = "小说", onAutoSaved = null } = {}) {
  return new Promise((resolve) => {
    let novelId = value && value.novelId ? value.novelId : null;
    let doc = null;
    let dirty = false;
    let closing = false;
    let saving = false;
    let restoring = false;
    let lastRange = null;
    let overlay = null;
    let canvas = null;
    let titleInput = null;
    let statusEl = null;
    let wordEl = null;
    let undoBtn = null;
    let redoBtn = null;
    let fontSel = null;
    let sizeInput = null;
    let lineInput = null;
    let paperEl = null;
    let settingsPop = null;
    let settingsBtn = null;
    let autoIndentCb = null;
    let indentAllCb = null;
    let gapInput = null;
    let widthInput = null;
    let onDocClick = null;
    let autoTimer = null;
    let lastSavedInfo = null;
    let history = [];
    let histIndex = -1;
    let lastRecordKind = "";
    let lastRecordTime = 0;

    function collectNovelClose() {
      if (!canvas || !doc || !dirty || !novelId) return null;
      try {
        const blocks = collectBlocks();
        const cleanBlocks = blocks.filter((b, i) => i < blocks.length - 1 || stripHtml(b.html).trim() || b.html.includes("<br"));
        const out = {
          ...doc,
          title: (titleInput?.value || doc.title || "未命名小说").trim() || "未命名小说",
          blocks: cleanBlocks.length ? cleanBlocks : [],
          settings: { ...(doc.settings || {}) },
        };
        return { novelId, doc: out };
      } catch (_) { return null; }
    }

    const finish = (result) => {
      if (closing) return;
      closing = true;
      if (activeCloseCollector === collectNovelClose) activeCloseCollector = null;
      clearTimeout(autoTimer);
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("selectionchange", onSelectionChange);
      if (onDocClick) document.removeEventListener("click", onDocClick, true);
      overlay?.remove();
      resolve(result);
    };

    const onKey = (e) => {
      if (closing) return;
      if (overlay && !document.body.contains(overlay)) { finish(null); return; }
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (e.key === "Escape") {
        e.preventDefault(); e.stopPropagation();
        if (settingsPop && !settingsPop.hidden) { settingsPop.hidden = true; return; }
        doBack();
      } else if (mod && key === "s") {
        e.preventDefault(); e.stopPropagation();
        saveDoc().then(() => toast("小说已保存")).catch((err) => toast(err.message || "保存失败", "error"));
      } else if (mod && key === "z") {
        e.preventDefault(); e.stopPropagation();
        if (e.shiftKey) performRedo(); else performUndo();
      } else if (mod && key === "y") {
        e.preventDefault(); e.stopPropagation();
        performRedo();
      }
    };

    const onSelectionChange = () => {
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount || !canvas) return;
      const r = sel.getRangeAt(0);
      if (canvas.contains(r.commonAncestorContainer)) lastRange = r.cloneRange();
    };

    const updateStatus = (msg) => {
      if (statusEl) statusEl.textContent = msg || (dirty ? "未保存" : "已保存");
      if (wordEl) wordEl.textContent = `字数 ${countBlocksWords()}`;
    };

    const collectBlocks = () => {
      if (!canvas) return [];
      const out = [];
      let idx = 0;
      const addEl = (el) => {
        const tag = el.tagName.toUpperCase();
        const type = TAG_TO_TYPE[tag] || "p";
        const html = sanitizeNovelHtml(el.innerHTML);
        let align = (el.style.textAlign || "").toLowerCase();
        if (align === "start") align = "left";
        if (!["left", "center", "right", "justify"].includes(align)) align = "left";
        idx += 1;
        out.push({ id: `b${idx}`, type, align, html });
      };
      for (const node of [...canvas.childNodes]) {
        if (node.nodeType === 1) {
          if (["P", "DIV", "H1", "H2", "H3", "BLOCKQUOTE"].includes(node.tagName.toUpperCase())) addEl(node);
          else {
            const wrap = document.createElement("p");
            wrap.innerHTML = node.outerHTML;
            addEl(wrap);
          }
        } else if (node.nodeType === 3 && node.textContent.trim()) {
          const wrap = document.createElement("p");
          wrap.textContent = node.textContent;
          addEl(wrap);
        }
      }
      return out;
    };

    const countBlocksWords = () => countDocWords(collectBlocks());

    const hasContent = () => {
      if (!canvas) return false;
      return !!stripHtml(canvas.innerHTML).trim();
    };

    const restoreSelection = () => {
      if (!canvas) return;
      canvas.focus();
      const sel = window.getSelection();
      if (!sel) return;
      if (lastRange && canvas.contains(lastRange.commonAncestorContainer)) {
        sel.removeAllRanges();
        sel.addRange(lastRange);
      } else if (!sel.rangeCount || !canvas.contains(sel.anchorNode)) {
        const b = canvas.lastElementChild || canvas;
        placeCaretAtEnd(b);
      }
    };

    const activeBlock = () => {
      if (!canvas) return null;
      const sel = window.getSelection();
      let node = sel && sel.rangeCount ? sel.anchorNode : null;
      while (node && node.parentNode !== canvas) node = node.parentNode;
      if (node && node.nodeType === 1 && canvas.contains(node)) return node;
      return canvas.lastElementChild || canvas.firstElementChild || null;
    };

    /* ---- custom undo / redo history (DOM snapshots) ---- */
    const snapshot = () => ({
      title: doc.title || "",
      settings: { ...(doc.settings || {}) },
      blocks: collectBlocks(),
    });

    const updateHistoryButtons = () => {
      if (undoBtn) undoBtn.disabled = histIndex <= 0;
      if (redoBtn) redoBtn.disabled = histIndex >= history.length - 1;
    };

    const recordHistory = (kind) => {
      if (!canvas || restoring) return;
      const snap = snapshot();
      const key = JSON.stringify(snap);
      if (history[histIndex] && history[histIndex]._key === key) return;
      const now = Date.now();
      const canCoalesce = kind !== "force" && kind === lastRecordKind && (now - lastRecordTime) < 800 && histIndex === history.length - 1;
      snap._key = key;
      if (canCoalesce) {
        history[histIndex] = snap;
        lastRecordTime = now;
        updateHistoryButtons();
        return;
      }
      history = history.slice(0, histIndex + 1);
      history.push(snap);
      if (history.length > 120) {
        history.shift();
      }
      histIndex = history.length - 1;
      lastRecordKind = kind;
      lastRecordTime = now;
      updateHistoryButtons();
    };

    const restoreSnapshot = (snap) => {
      if (!snap || !canvas) return;
      restoring = true;
      doc.title = snap.title || "未命名小说";
      if (titleInput) titleInput.value = doc.title;
      doc.settings = { ...(snap.settings || doc.settings || {}) };
      applyNovelSettings(canvas, doc.settings, paperEl);
      if (fontSel) fontSel.value = doc.settings.fontFamily || "serif";
      if (sizeInput) sizeInput.value = String(Math.min(96, Math.max(8, Number(doc.settings.fontSize) || 17)));
      if (lineInput) lineInput.value = String(Math.min(4, Math.max(1, Number(doc.settings.lineHeight) || 1.9)));
      if (autoIndentCb) autoIndentCb.checked = !!doc.settings.autoIndent;
      if (indentAllCb) indentAllCb.checked = !!doc.settings.indentAll;
      if (gapInput) gapInput.value = String(Number(doc.settings.paragraphGap ?? 0.8));
      if (widthInput) widthInput.value = String(Number(doc.settings.pageWidth) || 820);
      clear(canvas);
      const blocks = normalizeBlocks(snap.blocks);
      if (blocks.length) for (const b of blocks) canvas.append(makeBlockEl(b));
      else canvas.append(makeBlockEl({ type: "p", align: "left", html: "" }));
      lastRange = null;
      restoring = false;
      dirty = true;
      updateStatus();
      updateHistoryButtons();
      scheduleAutoSave();
    };

    const performUndo = () => {
      if (histIndex <= 0) return;
      histIndex -= 1;
      restoreSnapshot(history[histIndex]);
      lastRecordKind = "";
    };

    const performRedo = () => {
      if (histIndex >= history.length - 1) return;
      histIndex += 1;
      restoreSnapshot(history[histIndex]);
      lastRecordKind = "";
    };

    /* ---- auto save ---- */
    function scheduleAutoSave() {
      clearTimeout(autoTimer);
      autoTimer = setTimeout(async () => {
        if (closing || restoring || !dirty) return;
        try {
          const info = await saveDoc({ auto: true });
          if (info && typeof onAutoSaved === "function") {
            try { onAutoSaved(info); } catch (_) {}
            toast("小说已自动保存");
          }
        } catch (_) {
          if (statusEl) statusEl.textContent = "自动保存失败";
        }
      }, AUTOSAVE_MS);
    }

    const markChanged = (kind = "type") => {
      dirty = true;
      updateStatus();
      if (!restoring) {
        recordHistory(kind);
        scheduleAutoSave();
      }
    };

    /* ---- formatting helpers ---- */
    const applyInlineStyle = (styleObj) => {
      restoreSelection();
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount || !canvas) return;
      const range = sel.getRangeAt(0);
      if (range.collapsed) {
        const blk = activeBlock();
        if (blk && blk !== canvas) Object.assign(blk.style, styleObj);
        markChanged("force");
        return;
      }
      const walker = document.createTreeWalker(canvas, NodeFilter.SHOW_TEXT);
      const targets = [];
      while (walker.nextNode()) {
        const tn = walker.currentNode;
        if (!range.intersectsNode(tn)) continue;
        const start = tn === range.startContainer ? range.startOffset : 0;
        const end = tn === range.endContainer ? range.endOffset : tn.textContent.length;
        if (start < end) targets.push({ tn, start, end });
      }
      const spans = [];
      for (const { tn, start, end } of targets) {
        const mid = tn.splitText(start);
        mid.splitText(end - start);
        const span = document.createElement("span");
        Object.assign(span.style, styleObj);
        mid.parentNode.insertBefore(span, mid);
        span.appendChild(mid);
        spans.push(span);
      }
      if (spans.length) {
        const nr = document.createRange();
        nr.setStart(spans[0].firstChild || spans[0], 0);
        const last = spans[spans.length - 1];
        nr.setEnd(last.lastChild || last, last.lastChild && last.lastChild.nodeType === 3 ? last.lastChild.textContent.length : last.childNodes.length);
        sel.removeAllRanges();
        sel.addRange(nr);
        lastRange = nr.cloneRange();
      }
      markChanged("force");
    };

    const exec = (cmd, val = null) => {
      restoreSelection();
      try { document.execCommand("styleWithCSS", false, false); } catch (_) {}
      try { document.execCommand(cmd, false, val); } catch (_) {}
      markChanged("force");
    };

    const setBlockType = (type) => {
      restoreSelection();
      const blk = activeBlock();
      if (!canvas || !blk || blk === canvas) return;
      const tag = BLOCK_TAGS[type] || "p";
      const nb = document.createElement(tag);
      nb.className = `nv-b nv-${type}`;
      nb.dataset.type = type;
      nb.innerHTML = blk.innerHTML || "<br>";
      if (blk.style.textAlign) nb.style.textAlign = blk.style.textAlign;
      blk.replaceWith(nb);
      placeCaretAtEnd(nb);
      markChanged("force");
    };

    const setAlign = (align) => {
      restoreSelection();
      const blk = activeBlock();
      if (!blk || blk === canvas) return;
      blk.style.textAlign = align === "left" ? "" : align;
      markChanged("force");
    };

    const clearFormat = () => {
      restoreSelection();
      const sel = window.getSelection();
      if (sel && sel.rangeCount && !sel.getRangeAt(0).collapsed) {
        try { document.execCommand("removeFormat"); } catch (_) {}
      }
      const blk = activeBlock();
      if (blk && blk !== canvas) {
        blk.style.color = ""; blk.style.background = ""; blk.style.fontSize = ""; blk.style.fontFamily = "";
        blk.innerHTML = sanitizeNovelHtml(blk.innerHTML.replace(/<span[^>]*>/gi, "").replace(/<\/span>/gi, ""));
      }
      markChanged("force");
    };

    const buildEditorDom = () => {
      paperEl = h("div", { class: "nv-paper" });
      canvas = h("div", {
        class: "nv-canvas", contenteditable: "true", spellcheck: "false",
        "data-placeholder": "开始写…",
      });
      applyNovelSettings(canvas, doc.settings, paperEl);
      if (Array.isArray(doc.blocks) && doc.blocks.length) {
        for (const b of normalizeBlocks(doc.blocks)) canvas.append(makeBlockEl(b));
      } else {
        canvas.append(makeBlockEl({ type: "p", align: "left", html: "" }));
      }
      canvas.addEventListener("input", () => { markChanged("type"); });
      canvas.addEventListener("keydown", (e) => {
        if (e.isComposing) return;
        if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && doc.settings.autoIndent) {
          e.preventDefault();
          restoring = true;
          try {
            document.execCommand("defaultParagraphSeparator", false, "p");
            document.execCommand("insertParagraph");
            document.execCommand("insertText", false, "\u3000\u3000");
          } catch (_) {}
          restoring = false;
          lastRange = null;
          markChanged("force");
        }
      });
      canvas.addEventListener("keyup", onSelectionChange);
      canvas.addEventListener("mouseup", onSelectionChange);
      canvas.addEventListener("paste", (e) => {
        e.preventDefault();
        const text = (e.clipboardData || window.clipboardData)?.getData("text/plain") || "";
        document.execCommand("insertText", false, text);
      });

      titleInput = h("input", {
        class: "nv-title", type: "text", value: doc.title || "未命名小说", placeholder: "小说标题",
        on: { input: (e) => { doc.title = e.target.value; markChanged("title"); } },
      });
      statusEl = h("span", { class: "nv-status", text: dirty ? "未保存" : "已保存" });
      wordEl = h("span", { class: "nv-wordcount", text: "字数 0" });

      const blockSel = h("select", { class: "nv-select", title: "段落类型" },
        [["p", "正文"], ["h1", "标题 1"], ["h2", "标题 2"], ["h3", "标题 3"], ["quote", "引用"]].map(([v, lab]) => h("option", { value: v }, lab)));
      blockSel.addEventListener("change", () => { setBlockType(blockSel.value); restoreSelection(); });

      fontSel = h("select", { class: "nv-select", title: "字体" },
        [["serif", "衬线体"], ["sans", "无衬线体"], ["mono", "等宽体"]].map(([v, lab]) => h("option", { value: v, selected: (doc.settings.fontFamily || "serif") === v }, lab)));
      fontSel.addEventListener("change", () => {
        const sel = window.getSelection();
        if (activeBlock() && sel && sel.rangeCount && !sel.getRangeAt(0).collapsed) {
          applyInlineStyle({ fontFamily: FONT_STACKS[fontSel.value] });
          fontSel.value = doc.settings.fontFamily || "serif";
        } else {
          doc.settings.fontFamily = fontSel.value;
          applyNovelSettings(canvas, doc.settings, paperEl);
          markChanged("force");
        }
      });

      const curSize = Math.min(96, Math.max(8, Number(doc.settings.fontSize) || 17));
      sizeInput = h("input", { type: "number", class: "nv-num", min: 8, max: 96, step: 1, value: String(curSize), title: "字号（可手动输入）", "aria-label": "字号" });
      const applySizeValue = (raw, isFinal) => {
        let px = Number(raw);
        if (raw === "" || !Number.isFinite(px)) return;
        if (isFinal) { px = Math.min(96, Math.max(8, Math.round(px))); sizeInput.value = String(px); }
        else { if (px < 8 || px > 96) return; px = Math.round(px); }
        if (lastRange && !lastRange.collapsed) {
          restoreSelection();
          applyInlineStyle({ fontSize: `${px}px` });
        } else {
          doc.settings.fontSize = px;
          applyNovelSettings(canvas, doc.settings, paperEl);
          markChanged("force");
        }
      };
      sizeInput.addEventListener("change", () => applySizeValue(sizeInput.value, true));
      sizeInput.addEventListener("input", () => applySizeValue(sizeInput.value, false));

      const curLH = Math.min(4, Math.max(1, Number(doc.settings.lineHeight) || 1.9));
      lineInput = h("input", { type: "number", class: "nv-num nv-num-wide", min: 1, max: 4, step: 0.1, value: String(curLH), title: "行间距（可手动输入）", "aria-label": "行间距" });
      const applyLineValue = (raw, isFinal) => {
        let lh = Number(raw);
        if (raw === "" || !Number.isFinite(lh)) return;
        if (isFinal) { lh = Math.round(Math.min(4, Math.max(1, lh)) * 100) / 100; lineInput.value = String(lh); }
        else { if (lh < 1 || lh > 4) return; lh = Math.round(lh * 100) / 100; }
        doc.settings.lineHeight = lh;
        applyNovelSettings(canvas, doc.settings, paperEl);
        markChanged("force");
      };
      lineInput.addEventListener("change", () => applyLineValue(lineInput.value, true));
      lineInput.addEventListener("input", () => applyLineValue(lineInput.value, false));

      const mkBtn = (label, titleText, fn, cls = "", act = "") => h("button", {
        type: "button", class: "nv-tool " + cls, title: titleText, "data-act": act || null,
        on: { mousedown: (e) => e.preventDefault(), click: fn },
      }, label);

      const colorInput = h("input", { type: "color", class: "nv-color", value: "#8c3b2e", title: "文字颜色" });
      colorInput.addEventListener("input", () => applyInlineStyle({ color: colorInput.value }));
      const bgInput = h("input", { type: "color", class: "nv-color", value: "#f1e3b5", title: "文字底色" });
      bgInput.addEventListener("input", () => applyInlineStyle({ backgroundColor: bgInput.value }));

      undoBtn = mkBtn(ic("undo", 15), "撤回 (Ctrl+Z)", () => performUndo(), "", "undo");
      redoBtn = mkBtn(ic("redo", 15), "重做 (Ctrl+Y)", () => performRedo(), "", "redo");

      autoIndentCb = h("input", { type: "checkbox", checked: !!doc.settings.autoIndent, on: { change: (e) => { doc.settings.autoIndent = e.target.checked; markChanged("force"); } } });
      indentAllCb = h("input", { type: "checkbox", checked: !!doc.settings.indentAll, on: { change: (e) => { doc.settings.indentAll = e.target.checked; applyNovelSettings(canvas, doc.settings, paperEl); markChanged("force"); } } });
      gapInput = h("input", { type: "number", class: "nv-num", min: 0, max: 3, step: 0.1, value: String(Number(doc.settings.paragraphGap ?? 0.8)) });
      const applyGapValue = (raw, isFinal) => {
        let v = Number(raw);
        if (raw === "" || !Number.isFinite(v)) return;
        if (isFinal) { v = Math.round(Math.min(3, Math.max(0, v)) * 100) / 100; gapInput.value = String(v); }
        else { if (v < 0 || v > 3) return; v = Math.round(v * 100) / 100; }
        doc.settings.paragraphGap = v;
        applyNovelSettings(canvas, doc.settings, paperEl);
        markChanged("force");
      };
      gapInput.addEventListener("change", () => applyGapValue(gapInput.value, true));
      gapInput.addEventListener("input", () => applyGapValue(gapInput.value, false));
      widthInput = h("input", { type: "number", class: "nv-num nv-num-wide", min: 420, max: 1600, step: 10, value: String(Number(doc.settings.pageWidth) || 820) });
      const applyWidthValue = (raw, isFinal) => {
        let v = Number(raw);
        if (raw === "" || !Number.isFinite(v)) return;
        if (isFinal) { v = Math.min(1600, Math.max(420, Math.round(v))); widthInput.value = String(v); }
        else { if (v < 420 || v > 1600) return; v = Math.round(v); }
        doc.settings.pageWidth = v;
        applyNovelSettings(canvas, doc.settings, paperEl);
        markChanged("force");
      };
      widthInput.addEventListener("change", () => applyWidthValue(widthInput.value, true));
      widthInput.addEventListener("input", () => applyWidthValue(widthInput.value, false));
      settingsPop = h("div", { class: "nv-settings-pop", hidden: true, on: { click: (e) => e.stopPropagation(), mousedown: (e) => e.stopPropagation() } },
        h("div", { class: "nv-pop-title", text: "排版设置" }),
        h("label", { class: "nv-pop-check" }, autoIndentCb, h("span", { text: "回车自动空两格（开启新行）" })),
        h("label", { class: "nv-pop-check" }, indentAllCb, h("span", { text: "所有正文段首缩进两格（2em）" })),
        h("div", { class: "nv-pop-row" }, h("span", { text: "段落间距（em）" }), gapInput),
        h("div", { class: "nv-pop-row" }, h("span", { text: "编辑区宽度（px）" }), widthInput),
        h("div", { class: "nv-pop-hint", text: "字号与行间距可在上方工具栏直接输入任意数值。" }),
      );
      settingsBtn = mkBtn(h("span", { class: "nv-settings-label" }, ic("settings", 14), "设置"), "排版设置", () => {
        settingsPop.hidden = !settingsPop.hidden;
      }, "nv-settings-btn", "");
      onDocClick = (e) => {
        if (!settingsPop || settingsPop.hidden) return;
        if (settingsPop.contains(e.target) || (settingsBtn && settingsBtn.contains(e.target))) return;
        settingsPop.hidden = true;
      };
      document.addEventListener("click", onDocClick, true);

      const toolbar = h("div", { class: "nv-toolbar" },
        h("div", { class: "nv-tool-group" },
          blockSel, fontSel,
          h("span", { class: "nv-num-label", text: "字号" }), sizeInput,
          h("span", { class: "nv-num-label", text: "行距" }), lineInput),
        h("div", { class: "nv-tool-group" },
          mkBtn(h("b", { text: "B" }), "加粗", () => exec("bold")),
          mkBtn(h("i", { text: "I" }), "斜体", () => exec("italic")),
          mkBtn(h("u", { text: "U" }), "下划线", () => exec("underline")),
          mkBtn(h("s", { text: "S" }), "删除线", () => exec("strikeThrough")),
          mkBtn("清格式", "清除所选文字格式", clearFormat),
        ),
        h("div", { class: "nv-tool-group nv-colors" },
          h("label", { class: "nv-color-wrap", title: "文字颜色" }, colorInput, h("span", { text: "字色" })),
          h("label", { class: "nv-color-wrap", title: "文字底色" }, bgInput, h("span", { text: "底色" })),
        ),
        h("div", { class: "nv-tool-group" },
          mkBtn("左", "左对齐", () => setAlign("left")),
          mkBtn("中", "居中", () => setAlign("center")),
          mkBtn("右", "右对齐", () => setAlign("right")),
          mkBtn("两端", "两端对齐", () => setAlign("justify")),
        ),
        h("div", { class: "nv-tool-group" }, undoBtn, redoBtn, settingsBtn),
      );
      const toolsWrap = h("div", { class: "nv-tools-wrap" }, toolbar, settingsPop);
      paperEl.append(canvas);
      const scroll = h("main", { class: "nv-scroll" }, paperEl);

      const saveBtn = h("button", { type: "button", class: "btn small", on: { click: () => saveDoc().then(() => toast("小说已保存")).catch((e) => toast(e.message || "保存失败", "error")) } }, "保存");
      const exportBtn = h("button", {
        type: "button", class: "btn small", on: { click: async () => {
          try {
            if (!novelId || dirty) await saveDoc();
            if (!novelId) return;
            const { blob, filename } = await api.exportNovel(novelId);
            api.downloadBlob(blob, filename);
            toast("已导出 TXT");
          } catch (e) { toast(e.message || "导出失败", "error"); }
        } },
      }, ic("download", 14), "导出 TXT");
      const exportDocxBtn = h("button", {
        type: "button", class: "btn small", on: { click: async () => {
          try {
            if (!novelId || dirty) await saveDoc();
            if (!novelId) return;
            const { blob, filename } = await api.exportNovelDocx(novelId);
            api.downloadBlob(blob, filename);
            toast("已导出 Word");
          } catch (e) { toast(e.message || "导出失败", "error"); }
        } },
      }, ic("download", 14), "导出 Word");
      const closeBtn = h("button", { type: "button", class: "btn small primary", on: { click: () => doSaveAndClose() } }, "保存并返回");
      const backBtn = h("button", { type: "button", class: "btn small ghost", title: "返回（不保存）", on: { click: () => doBack() } }, ic("chevron-left", 15), "返回");

      const top = h("header", { class: "nv-top" },
        backBtn,
        titleInput,
        h("div", { class: "nv-top-actions" }, statusEl, wordEl, exportBtn, exportDocxBtn, saveBtn, closeBtn),
      );

      overlay = h("div", { class: "novel-overlay", role: "dialog", "aria-label": "小说编辑器" }, top, toolsWrap, scroll);
      document.body.append(overlay);
      // initial history snapshot
      const firstSnap = snapshot();
      firstSnap._key = JSON.stringify(firstSnap);
      history = [firstSnap];
      histIndex = 0;
      lastRecordKind = ""; lastRecordTime = 0;
      updateStatus();
      updateHistoryButtons();
      onSelectionChange();
      requestAnimationFrame(() => {
        try { document.execCommand("defaultParagraphSeparator", false, "p"); } catch (_) {}
        if (hasContent()) {
          const first = canvas.querySelector(".nv-b");
          if (first) placeCaretAtEnd(first);
        } else canvas.focus();
      });
    };

    const saveDoc = async ({ auto = false } = {}) => {
      if (saving) return null;
      if (!canvas) return null;
      saving = true;
      clearTimeout(autoTimer);
      if (statusEl) statusEl.textContent = "保存中…";
      try {
        const blocks = collectBlocks();
        const cleanBlocks = blocks.filter((b, i) => i < blocks.length - 1 || stripHtml(b.html).trim() || b.html.includes("<br"));
        doc.blocks = cleanBlocks.length ? cleanBlocks : [];
        doc.settings = doc.settings || { fontSize: 17, lineHeight: 1.9, fontFamily: "serif" };
        doc.title = (titleInput?.value || doc.title || "未命名小说").trim() || "未命名小说";
        if (!novelId) {
          const created = await api.createNovel(doc.title);
          novelId = created.novel.id;
        }
        const res = await api.saveNovel(novelId, doc);
        if (res && res.novel) doc = { ...doc, ...res.novel };
        dirty = false;
        lastSavedInfo = { novelId, title: doc.title, words: countDocWords(doc.blocks) };
        updateStatus(auto ? "已自动保存" : "已保存");
        updateHistoryButtons();
        return lastSavedInfo;
      } catch (e) {
        if (statusEl) statusEl.textContent = "保存失败";
        throw e;
      } finally {
        saving = false;
      }
    };

    // 返回：不保存，只回到上级；保存由自动保存（2 分钟）或手动保存/保存并返回完成。
    const doBack = () => {
      if (closing) return;
      finish(lastSavedInfo);
    };

    const doSaveAndClose = async () => {
      if (closing) return;
      try {
        const info = await saveDoc();
        finish(info || lastSavedInfo);
      } catch (e) {
        toast(e.message || "保存失败", "error");
        if (statusEl) statusEl.textContent = "保存失败";
      }
    };

    const boot = async () => {
      if (value && value.novelId) {
        try {
          const d = await api.getNovel(value.novelId);
          doc = d.novel;
        } catch (_) {
          novelId = null;
          doc = null;
        }
      }
      const baseTitle = (value && value.title) || title || "未命名小说";
      if (!doc) {
        doc = {
          format: NOVEL_FORMAT, id: novelId || "", title: baseTitle,
          settings: { fontSize: 17, lineHeight: 1.9, fontFamily: "serif" },
          blocks: [],
        };
      }
      doc.settings = doc.settings || { fontSize: 17, lineHeight: 1.9, fontFamily: "serif" };
      doc.blocks = normalizeBlocks(doc.blocks || []);
      if (novelId) {
        lastSavedInfo = {
          novelId,
          title: doc.title || baseTitle,
          words: (value && value.words != null) ? value.words : null,
        };
      }
      document.addEventListener("keydown", onKey, true);
      document.addEventListener("selectionchange", onSelectionChange);
      activeCloseCollector = collectNovelClose;
      buildEditorDom();
    };

    boot().catch((e) => {
      toast(e.message || "无法打开小说编辑器", "error");
      finish(null);
    });
  });
}

export function collectNovelClosePayload() {
  try { return activeCloseCollector ? activeCloseCollector() : null; } catch (_) { return null; }
}

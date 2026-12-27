// Export a single entry view as a long PNG image using the browser's own layout engine.
// Renders the current entry paper inside an SVG <foreignObject>, so all field styles match the UI.
import { downloadBlob } from "./api.js";

function safeFileName(name) {
  return String(name || "条目").replace(/[\\/:*?"<>|]+/g, "_").replace(/\s+/g, " ").trim().slice(0, 80) || "条目";
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result || ""));
    fr.onerror = () => reject(new Error("读取图片失败"));
    fr.readAsDataURL(blob);
  });
}

async function inlineImages(root) {
  const imgs = [...root.querySelectorAll("img")];
  await Promise.all(imgs.map(async (img) => {
    const src = img.getAttribute("src") || "";
    if (!src || src.startsWith("data:")) { img.removeAttribute("loading"); return; }
    try {
      const res = await fetch(src, { credentials: "same-origin" });
      if (!res.ok) throw new Error("图片加载失败");
      const blob = await res.blob();
      img.setAttribute("src", await blobToDataUrl(blob));
      img.removeAttribute("srcset");
      img.removeAttribute("loading");
    } catch (_) {
      const ph = document.createElement("span");
      ph.textContent = img.getAttribute("alt") || "（图片无法导出）";
      ph.style.cssText = "display:inline-block;padding:8px 10px;border:1px dashed #c9c1b4;border-radius:8px;font-size:12px;color:#8a8277;";
      img.replaceWith(ph);
    }
  }));
}

function collectCss() {
  let css = "";
  for (const sheet of document.styleSheets) {
    try {
      for (const rule of sheet.cssRules || []) css += rule.cssText + "\n";
    } catch (_) {}
  }
  return css;
}

export async function downloadEntryPng(tab, entry, title) {
  const source = document.querySelector(".entry-page-paper");
  if (!source) throw new Error("找不到可导出的条目内容");
  await document.fonts?.ready?.catch?.(() => {});

  const clone = source.cloneNode(true);
  // Drop interactive controls and expand collapsed sections so the full entry is captured.
  clone.querySelectorAll(".entry-actions, .quick-actions, .field-eye, .entry-fab, button").forEach((el) => el.remove());
  clone.querySelectorAll("[hidden]").forEach((el) => el.remove());
  clone.querySelectorAll(".entry-section.collapsed").forEach((el) => el.classList.remove("collapsed"));
  clone.querySelectorAll("iframe").forEach((frame) => {
    const ph = document.createElement("div");
    ph.textContent = "（扩展字段内容）";
    ph.style.cssText = "padding:12px;border:1px dashed #d8d0c2;border-radius:10px;color:#8a8277;font-size:12px;";
    frame.replaceWith(ph);
  });
  await inlineImages(clone);

  const rootStyle = getComputedStyle(document.documentElement);
  const bodyStyle = getComputedStyle(document.body);
  const theme = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
  const bg = (rootStyle.getPropertyValue("--bg") || (theme === "dark" ? "#171614" : "#F6F3EC")).trim();
  const W = 960;

  const wrap = document.createElement("div");
  wrap.setAttribute("data-theme", theme);
  wrap.setAttribute("xmlns", "http://www.w3.org/1999/xhtml");
  wrap.style.cssText = `position:fixed;left:-100000px;top:0;width:${W}px;box-sizing:border-box;padding:26px;background:${bg};color:${rootStyle.getPropertyValue("--text") || "#24211d"};font-family:${bodyStyle.fontFamily};font-size:14px;line-height:1.6;`;
  for (let i = 0; i < rootStyle.length; i++) {
    const prop = rootStyle[i];
    if (prop.startsWith("--")) wrap.style.setProperty(prop, rootStyle.getPropertyValue(prop));
  }
  const cssStyle = document.createElement("style");
  cssStyle.textContent = collectCss();
  wrap.append(cssStyle, clone);
  clone.style.width = "100%";
  clone.style.maxWidth = "none";
  clone.style.margin = "0";
  clone.style.boxSizing = "border-box";
  clone.style.boxShadow = "none";
  document.body.appendChild(wrap);

  let width = W, height = 100, xhtml = "";
  try {
    // Wait for images inside the cloned preview and a layout pass.
    await Promise.all([...clone.querySelectorAll("img")].map((img) => {
      if (img.complete && img.naturalWidth) return Promise.resolve();
      return new Promise((resolve) => { img.onload = img.onerror = () => resolve(); });
    }));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    height = Math.max(120, Math.ceil(wrap.getBoundingClientRect().height));
    wrap.style.position = "static";
    wrap.style.left = "auto";
    wrap.style.top = "auto";
    xhtml = new XMLSerializer().serializeToString(wrap);
    if (!/xmlns=/.test(xhtml.slice(0, 260))) xhtml = xhtml.replace(/^<div/, '<div xmlns="http://www.w3.org/1999/xhtml"');
  } finally {
    wrap.remove();
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><foreignObject x="0" y="0" width="${width}" height="${height}">${xhtml}</foreignObject></svg>`;
  // Use a data: URL (not a Blob URL): Chromium taints canvases drawn from Blob-URL SVGs with foreignObject.
  const url = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  const img = new Image();
  await new Promise((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("生成长图失败"));
    img.src = url;
  });
  const maxDim = 15000;
  const scale = Math.min(1, maxDim / width, maxDim / height);
  const cw = Math.max(1, Math.round(width * scale));
  const ch = Math.max(1, Math.round(height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("浏览器不支持画布导出");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, cw, ch);
  ctx.drawImage(img, 0, 0, cw, ch);
  const blob = await new Promise((resolve) => canvas.toBlob((b) => resolve(b), "image/png"));
  if (!blob) throw new Error("生成长图失败");
  downloadBlob(blob, `${safeFileName(title || tab?.name || entry?.id)}.png`);
  return { width: cw, height: ch, size: blob.size };
}

# -*- coding: utf-8 -*-
"""Render the bundled Markdown tutorial as a standalone HTML page."""
from __future__ import annotations

import html
import re
from pathlib import Path

from .paths import resource_root

TUTORIAL_FILE = resource_root() / "Tutorial.md"


def _inline(text: str) -> str:
    s = html.escape(text, quote=False)
    s = re.sub(r"`([^`]+)`", lambda m: "<code>" + m.group(1) + "</code>", s)
    s = re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", s)
    s = re.sub(r"\[([^\]]+)\]\((https?://[^\s)]+)\)", r'<a href="\2" target="_blank" rel="noopener">\1</a>', s)
    return s


def markdown_to_html(md: str) -> str:
    lines = str(md or "").replace("\r\n", "\n").split("\n")
    out: list[str] = []
    i = 0
    in_list = False
    while i < len(lines):
        line = lines[i]
        if line.strip().startswith("```"):
            if in_list:
                out.append("</ul>")
                in_list = False
            lang = line.strip()[3:].strip()
            code: list[str] = []
            i += 1
            while i < len(lines) and not lines[i].strip().startswith("```"):
                code.append(lines[i])
                i += 1
            i += 1
            cls = f' class="lang-{html.escape(lang)}"' if lang else ""
            out.append("<pre><code" + cls + ">" + html.escape("\n".join(code)) + "</code></pre>")
            continue
        m = re.match(r"^(#{1,6})\s+(.*)$", line)
        if m:
            if in_list:
                out.append("</ul>")
                in_list = False
            level = len(m.group(1))
            out.append(f"<h{level}>{_inline(m.group(2).strip())}</h{level}>")
            i += 1
            continue
        if re.match(r"^\s*[-*]\s+", line):
            text = re.sub(r"^\s*[-*]\s+", "", line)
            if not in_list:
                out.append("<ul>")
                in_list = True
            out.append("<li>" + _inline(text) + "</li>")
            i += 1
            continue
        if re.match(r"^\s*---+\s*$", line):
            if in_list:
                out.append("</ul>")
                in_list = False
            out.append("<hr>")
            i += 1
            continue
        if re.match(r"^\s*>\s?", line):
            if in_list:
                out.append("</ul>")
                in_list = False
            quote = []
            while i < len(lines) and re.match(r"^\s*>\s?", lines[i]):
                quote.append(re.sub(r"^\s*>\s?", "", lines[i]))
                i += 1
            out.append("<blockquote>" + _inline(" ".join(quote)) + "</blockquote>")
            continue
        if in_list:
            out.append("</ul>")
            in_list = False
        if line.strip():
            para = [line.strip()]
            i += 1
            while i < len(lines) and lines[i].strip() and not re.match(r"^(#{1,6})\s+|^\s*[-*]\s+|^\s*```|^\s*>\s?", lines[i]):
                para.append(lines[i].strip())
                i += 1
            out.append("<p>" + _inline(" ".join(para)) + "</p>")
        else:
            i += 1
    if in_list:
        out.append("</ul>")
    return "\n".join(out)


def render_tutorial_html() -> str:
    if TUTORIAL_FILE.exists():
        body = markdown_to_html(TUTORIAL_FILE.read_text(encoding="utf-8"))
    else:
        body = "<h1>教程文件不存在</h1><p>找不到 <code>Tutorial.md</code>。</p>"
    return """<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>如何制作扩展 · To Write</title>
<style>
  :root { --bg:#F6F3EC; --surface:#FFFDF9; --line:#E2DBCE; --text:#24211D; --text2:#6F685D; --accent:#B55239; --code:#F1ECE2; }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--text); font-family: "Microsoft YaHei", "PingFang SC", "Noto Sans SC", system-ui, sans-serif; line-height: 1.8; font-size: 15px; }
  main { max-width: 880px; margin: 0 auto; padding: 42px 34px 80px; }
  .sheet { background: var(--surface); border: 1px solid var(--line); border-radius: 18px; padding: 38px 46px 52px; box-shadow: 0 6px 18px rgba(36,33,29,.06); }
  .back { display: inline-block; margin-bottom: 18px; color: var(--accent); text-decoration: none; font-size: 13px; }
  .back:hover { text-decoration: underline; }
  h1 { font-size: 30px; line-height: 1.35; margin: 0 0 18px; letter-spacing: -.2px; }
  h2 { font-size: 21px; margin: 34px 0 12px; padding-bottom: 7px; border-bottom: 1px solid var(--line); }
  h3 { font-size: 16.5px; margin: 24px 0 8px; }
  p { margin: 10px 0; color: var(--text); }
  li { margin: 5px 0; }
  ul { padding-left: 24px; }
  code { font-family: "Cascadia Mono", Consolas, monospace; font-size: 13px; background: var(--code); padding: 2px 5px; border-radius: 5px; }
  pre { background: #272A2F; color: #ECEAE4; border-radius: 12px; padding: 15px 18px; overflow-x: auto; line-height: 1.6; }
  pre code { background: transparent; color: inherit; padding: 0; font-size: 12.5px; }
  blockquote { margin: 14px 0; padding: 10px 16px; border-left: 3px solid var(--accent); background: #F8F0E8; border-radius: 0 9px 9px 0; color: var(--text2); }
  hr { border: 0; border-top: 1px solid var(--line); margin: 28px 0; }
  a { color: var(--accent); }
  strong { font-weight: 700; }
  @media (max-width: 720px) { main { padding: 20px 12px 50px; } .sheet { padding: 24px 18px 36px; } h1 { font-size: 25px; } }
</style>
</head>
<body>
<main class="sheet">
__BODY__
</main>
</body>
</html>""".replace("__BODY__", body)

# -*- coding: utf-8 -*-
"""Minimal DOCX (Office Open XML) exporter for novel documents (standard library only).

Converts sanitized novel blocks (p / h1 / h2 / h3 / quote with inline b/i/u/s/span styles)
into a Word document that preserves alignment, bold/italic/underline/strike, colours,
background shading, font sizes and Chinese font faces.
"""
from __future__ import annotations

import colorsys
import re
import zipfile
from datetime import datetime, timezone
from html.parser import HTMLParser
from io import BytesIO
from xml.sax.saxutils import escape as xml_escape

from . import __version__ as APP_VERSION

INVALID_XML = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")

# Word font tuples: (ascii, eastAsia, hAnsi, cs)
FONT_PRESETS = {
    "serif": ("Georgia", "宋体", "Georgia", "Times New Roman"),
    "sans": ("Microsoft YaHei", "微软雅黑", "Microsoft YaHei", "Arial"),
    "mono": ("Consolas", "新宋体", "Consolas", "Courier New"),
}
FONTS_LIST = [
    ("宋体", "SimSun"), ("微软雅黑", "Microsoft YaHei"), ("新宋体", "NSimSun"),
    ("Georgia", None), ("Microsoft YaHei", None), ("Consolas", None),
    ("Times New Roman", None), ("Arial", None), ("Courier New", None),
]

HEADING_SCALE = {"h1": 1.85, "h2": 1.50, "h3": 1.22}
NAMED_COLORS = {
    "black": "000000", "white": "FFFFFF", "red": "FF0000", "green": "008000",
    "blue": "0000FF", "yellow": "FFFF00", "orange": "FFA500", "purple": "800080",
    "gray": "808080", "grey": "808080", "silver": "C0C0C0", "maroon": "800000",
    "olive": "808000", "lime": "00FF00", "aqua": "00FFFF", "cyan": "00FFFF",
    "teal": "008080", "navy": "000080", "fuchsia": "FF00FF", "magenta": "FF00FF",
    "brown": "A52A2A", "pink": "FFC0CB", "gold": "FFD700", "darkred": "8B0000",
    "darkgreen": "006400", "darkblue": "00008B", "darkgray": "A9A9A9",
    "darkgrey": "A9A9A9", "lightgray": "D3D3D3", "lightgrey": "D3D3D3",
    "transparent": None, "none": None,
}


def _x(text) -> str:
    return xml_escape(INVALID_XML.sub("", str(text or "")), {'"': "&quot;"})


def _font_from_css(raw: str | None):
    """Map a CSS font-family stack to Word (ascii, eastAsia, hAnsi, cs) fonts."""
    s = str(raw or "").strip()
    if not s:
        return None
    low = s.lower()
    first = s.split(",")[0].strip().strip("\"'")
    if "consolas" in low or "courier" in low or "monospace" in low:
        name = first or "Consolas"
        return (name, "新宋体", name, "Courier New")
    if "georgia" in low or "songti" in low or "simsun" in low or "宋体" in low or re.search(r"\bserif\b", low):
        name = "Georgia" if ("georgia" in low or re.search(r"\bserif\b", low)) else first
        return (name, "宋体", name, "Times New Roman")
    if "yahei" in low or "pingfang" in low or "segoe" in low or "system-ui" in low or "sans" in low or "微软雅黑" in low:
        name = "Microsoft YaHei" if ("yahei" in low or "微软雅黑" in low) else (first or "Microsoft YaHei")
        return (name, "微软雅黑", name, "Arial")
    if first:
        return (first, first, first, first)
    return None


def _css_color_to_hex(value: str | None):
    s = str(value or "").strip().lower()
    if not s:
        return None
    if s.startswith("#"):
        h = s[1:]
        if len(h) in (3, 4):
            h = "".join(c * 2 for c in h[:3])
        elif len(h) in (6, 8):
            h = h[:6]
        else:
            return None
        return h.upper() if re.fullmatch(r"[0-9a-f]{6}", h) else None
    m = re.match(r"rgba?\(([^)]+)\)", s)
    if m:
        parts = [p for p in re.split(r"[,/\s]+", m.group(1).strip()) if p]
        if len(parts) >= 3:
            vals = []
            try:
                for p in parts[:3]:
                    v = float(p[:-1]) * 2.55 if p.endswith("%") else float(p)
                    vals.append(max(0, min(255, int(round(v)))))
            except ValueError:
                return None
            return "%02X%02X%02X" % tuple(vals)
    m = re.match(r"hsla?\(([^)]+)\)", s)
    if m:
        parts = [p for p in re.split(r"[,/\s]+", m.group(1).strip()) if p]
        if len(parts) >= 3:
            try:
                hue = float(parts[0].rstrip("deg")) % 360 / 360.0
                sat = float(parts[1].rstrip("%")) / 100.0
                light = float(parts[2].rstrip("%")) / 100.0
                r, g, b = colorsys.hls_to_rgb(hue, light, sat)
                return "%02X%02X%02X" % (round(r * 255), round(g * 255), round(b * 255))
            except ValueError:
                return None
    return NAMED_COLORS.get(s)


def _parse_font_px(value: str, current_px: float, base_px: float):
    m = re.match(r"^\s*(\d+(?:\.\d+)?)\s*(px|em|rem|%|pt)?\s*$", str(value or ""))
    if not m:
        return None
    num = float(m.group(1))
    unit = m.group(2) or "px"
    if unit == "px":
        px = num
    elif unit == "em":
        px = current_px * num
    elif unit == "rem":
        px = base_px * num
    elif unit == "%":
        px = current_px * num / 100.0
    elif unit == "pt":
        px = num * 96.0 / 72.0
    else:
        return None
    return max(4.0, min(200.0, px))


class _BlockParser(HTMLParser):
    def __init__(self, base_px: float, base_font):
        super().__init__(convert_charrefs=True)
        self.base_px = base_px
        self.base_font = base_font
        self.stack = [{
            "bold": False, "italic": False, "underline": False, "strike": False,
            "color": None, "bg": None, "px": base_px, "explicit_px": False, "font": None,
        }]
        self.runs: list[dict] = []

    def _push(self, tag: str, st: dict):
        self.stack.append((tag, st))  # type: ignore[arg-type]

    def _current(self) -> dict:
        top = self.stack[-1]
        return top[1] if isinstance(top, tuple) else top

    def handle_starttag(self, tag, attrs):
        tag = tag.lower()
        cur = dict(self._current())
        if tag in ("b", "strong"):
            cur["bold"] = True
        elif tag in ("i", "em"):
            cur["italic"] = True
        elif tag == "u":
            cur["underline"] = True
        elif tag in ("s", "strike", "del"):
            cur["strike"] = True
        elif tag == "br":
            self.runs.append({"text": "\n", **cur})
            return
        elif tag == "span":
            for k, v in dict(attrs).items():
                if k.lower() != "style" or not v:
                    continue
                for decl in str(v).split(";"):
                    if ":" not in decl:
                        continue
                    prop, val = decl.split(":", 1)
                    prop, val = prop.strip().lower(), val.strip()
                    if not val:
                        continue
                    if prop == "color":
                        h = _css_color_to_hex(val)
                        if h:
                            cur["color"] = h
                    elif prop in ("background-color", "background"):
                        h = _css_color_to_hex(val)
                        if h:
                            cur["bg"] = h
                    elif prop == "font-size":
                        px = _parse_font_px(val, cur["px"], self.base_px)
                        if px:
                            cur["px"] = px
                            cur["explicit_px"] = True
                    elif prop == "font-family":
                        f = _font_from_css(val)
                        if f:
                            cur["font"] = f
        else:
            return
        self._push(tag, cur)

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if tag.lower() != "br":
            self.handle_endtag(tag)

    def handle_endtag(self, tag):
        tag = tag.lower()
        if tag == "br":
            return
        if len(self.stack) <= 1:
            return
        # Pop back to the matching open tag (keeps malformed input from leaking styles).
        for i in range(len(self.stack) - 1, 0, -1):
            top = self.stack[i]
            if isinstance(top, tuple) and top[0] == tag:
                del self.stack[i:]
                return

    def handle_data(self, data):
        if data:
            self.runs.append({"text": data, **self._current()})


def _run_xml(run: dict, base_font, base_px: float, *, heading_scale: float = 1.0,
             heading_bold: bool = False, default_color: str | None = None) -> str:
    text = str(run.get("text") or "")
    if not text:
        return ""
    fonts = run.get("font") or base_font
    px = float(run.get("px") or base_px)
    if heading_scale != 1.0 and not run.get("explicit_px"):
        px *= heading_scale
    half_points = max(2, int(round(px * 1.5)))
    props = [
        f'<w:rFonts w:ascii="{_x(fonts[0])}" w:hAnsi="{_x(fonts[2])}" '
        f'w:eastAsia="{_x(fonts[1])}" w:cs="{_x(fonts[3])}"/>'
    ]
    if run.get("bold") or heading_bold:
        props.append("<w:b/><w:bCs/>")
    if run.get("italic"):
        props.append("<w:i/><w:iCs/>")
    if run.get("underline"):
        props.append('<w:u w:val="single"/>')
    if run.get("strike"):
        props.append("<w:strike/>")
    color = run.get("color") or default_color
    if color:
        props.append(f'<w:color w:val="{_x(color)}"/>')
    if run.get("bg"):
        props.append(f'<w:shd w:val="clear" w:color="auto" w:fill="{_x(run["bg"])}"/>')
    props.append(f'<w:sz w:val="{half_points}"/><w:szCs w:val="{half_points}"/>')
    content = []
    for i, part in enumerate(text.split("\n")):
        if i > 0:
            content.append("<w:br/>")
        if part:
            content.append(f'<w:t xml:space="preserve">{_x(part)}</w:t>')
    return "<w:r><w:rPr>" + "".join(props) + "</w:rPr>" + "".join(content) + "</w:r>"


def _ppr_xml(*, align: str, line_height: float, after_twips: int, before_twips: int = 0,
             first_line_twips: int = 0, indent_chars: int = 0, left_twips: int = 0,
             right_twips: int = 0, outline_level: int | None = None) -> str:
    parts = []
    spacing = f'<w:spacing w:before="{max(0, int(before_twips))}" w:after="{max(0, int(after_twips))}" w:line="{max(1, int(round(240 * line_height)))}" w:lineRule="auto"/>'
    parts.append(spacing)
    if first_line_twips or indent_chars:
        ind = ""
        if left_twips:
            ind += f' w:left="{int(left_twips)}"'
        if right_twips:
            ind += f' w:right="{int(right_twips)}"'
        if first_line_twips:
            ind += f' w:firstLine="{int(first_line_twips)}"'
        if indent_chars:
            ind += f' w:firstLineChars="{int(indent_chars)}"'
        parts.append(f"<w:ind{ind}/>")
    elif left_twips or right_twips:
        parts.append(f'<w:ind w:left="{int(left_twips)}" w:right="{int(right_twips)}"/>')
    jc = {"left": "left", "center": "center", "right": "right", "justify": "both"}.get(align, "left")
    parts.append(f'<w:jc w:val="{jc}"/>')
    if outline_level is not None:
        parts.append(f'<w:outlineLvl w:val="{outline_level}"/>')
    return "<w:pPr>" + "".join(parts) + "</w:pPr>"


def _block_xml(block: dict, base_px: float, base_font, line_height: float, gap_em: float) -> str:
    btype = block.get("type") if block.get("type") in ("p", "h1", "h2", "h3", "quote") else "p"
    align = block.get("align") if block.get("align") in ("left", "center", "right", "justify") else "left"
    base_pt = base_px * 0.75
    after_twips = int(round(gap_em * base_pt * 20))
    before_twips = 0
    first_line = 0
    indent_chars = 0
    left_twips = 0
    right_twips = 0
    scale = 1.0
    heading_bold = False
    default_color = None
    outline_level = None
    if btype == "p" and block.get("_indent_all"):
        first_line = int(round(2 * base_pt * 20))
        indent_chars = 200
    elif btype in ("h1", "h2", "h3"):
        scale = HEADING_SCALE[btype]
        heading_bold = True
        outline_level = {"h1": 0, "h2": 1, "h3": 2}[btype]
        before_twips = int(round(base_pt * 20 * (1.0 if btype == "h1" else 0.85)))
        after_twips = int(round(max(gap_em, 0.4) * base_pt * 20))
    elif btype == "quote":
        left_twips = int(round(base_pt * 20 * 1.2))
        right_twips = int(round(base_pt * 20 * 0.6))
        default_color = "6F685D"

    parser = _BlockParser(base_px, base_font)
    try:
        parser.feed(str(block.get("html") or ""))
        parser.close()
    except Exception:
        pass
    runs_xml = []
    for run in parser.runs:
        rx = _run_xml(run, base_font, base_px, heading_scale=scale, heading_bold=heading_bold,
                      default_color=default_color)
        if rx:
            runs_xml.append(rx)
    ppr = _ppr_xml(align=align, line_height=line_height, after_twips=after_twips,
                   before_twips=before_twips, first_line_twips=first_line, indent_chars=indent_chars,
                   left_twips=left_twips, right_twips=right_twips, outline_level=outline_level)
    return "<w:p>" + ppr + "".join(runs_xml) + "</w:p>"


def _title_xml(title: str, base_px: float, base_font) -> str:
    px = min(48.0, max(18.0, base_px * 1.4))
    run = {"text": title or "未命名小说", "bold": True, "italic": False, "underline": False,
           "strike": False, "color": None, "bg": None, "px": px, "explicit_px": True, "font": None}
    ppr = _ppr_xml(align="center", line_height=1.4, after_twips=int(round(base_px * 0.75 * 20 * 1.2)))
    return "<w:p>" + ppr + _run_xml(run, base_font, base_px, heading_bold=True) + "</w:p>"


def _styles_xml(base_px: float, base_font, line_height: float) -> str:
    half_points = max(2, int(round(base_px * 1.5)))
    line = max(1, int(round(240 * line_height)))
    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        "<w:docDefaults><w:rPrDefault><w:rPr>"
        f'<w:rFonts w:ascii="{_x(base_font[0])}" w:hAnsi="{_x(base_font[2])}" '
        f'w:eastAsia="{_x(base_font[1])}" w:cs="{_x(base_font[3])}"/>'
        f'<w:sz w:val="{half_points}"/><w:szCs w:val="{half_points}"/>'
        '<w:lang w:val="en-US" w:eastAsia="zh-CN"/>'
        "</w:rPr></w:rPrDefault><w:pPrDefault><w:pPr>"
        f'<w:spacing w:before="0" w:after="0" w:line="{line}" w:lineRule="auto"/>'
        '</w:pPr></w:pPrDefault></w:docDefaults>'
        '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>'
        "</w:styles>"
    )


def _font_table_xml() -> str:
    fonts = []
    for name, alt in FONTS_LIST:
        inner = f'<w:altName w:val="{_x(alt)}"/>' if alt else ""
        fonts.append(f'<w:font w:name="{_x(name)}">{inner}</w:font>')
    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:fonts xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        + "".join(fonts) + "</w:fonts>"
    )


def novel_to_docx(doc: dict) -> bytes:
    """Build a Word .docx file from a normalized towrite.novel/v1 document."""
    settings = doc.get("settings") if isinstance(doc.get("settings"), dict) else {}
    try:
        base_px = float(min(96, max(8, int(round(float(settings.get("fontSize", 17)))))))
    except (TypeError, ValueError):
        base_px = 17.0
    try:
        line_height = float(min(4.0, max(1.0, float(settings.get("lineHeight", 1.9)))))
    except (TypeError, ValueError):
        line_height = 1.9
    try:
        gap_em = float(min(3.0, max(0.0, float(settings.get("paragraphGap", 0.8)))))
    except (TypeError, ValueError):
        gap_em = 0.8
    indent_all = bool(settings.get("indentAll", False))
    fam = settings.get("fontFamily")
    base_font = FONT_PRESETS.get(fam if fam in FONT_PRESETS else "serif", FONT_PRESETS["serif"])

    title = str(doc.get("title") or "未命名小说")
    blocks = doc.get("blocks") if isinstance(doc.get("blocks"), list) else []
    body_parts = [_title_xml(title, base_px, base_font)]
    for b in blocks:
        if not isinstance(b, dict):
            continue
        blk = dict(b)
        if indent_all:
            blk["_indent_all"] = True
        body_parts.append(_block_xml(blk, base_px, base_font, line_height, gap_em))

    sect = (
        "<w:sectPr>"
        '<w:pgSz w:w="11906" w:h="16838"/>'
        '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" '
        'w:header="708" w:footer="708" w:gutter="0"/>'
        "</w:sectPr>"
    )
    document_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        "<w:body>" + "".join(body_parts) + sect + "</w:body></w:document>"
    )

    content_types = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
        '<Override PartName="/word/fontTable.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.fontTable+xml"/>'
        '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
        '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>'
        "</Types>"
    )
    root_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>'
        '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>'
        "</Relationships>"
    )
    doc_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/fontTable" Target="fontTable.xml"/>'
        "</Relationships>"
    )
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    core_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" '
        'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" '
        'xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
        f"<dc:title>{_x(title)}</dc:title>"
        "<dc:creator>SyaFung</dc:creator>"
        "<cp:lastModifiedBy>To Write</cp:lastModifiedBy>"
        f'<dcterms:created xsi:type="dcterms:W3CDTF">{now}</dcterms:created>'
        f'<dcterms:modified xsi:type="dcterms:W3CDTF">{now}</dcterms:modified>'
        "</cp:coreProperties>"
    )
    app_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" '
        'xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">'
        f"<Application>To Write</Application><AppVersion>{APP_VERSION}</AppVersion>"
        "</Properties>"
    )

    buf = BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types)
        zf.writestr("_rels/.rels", root_rels)
        zf.writestr("word/document.xml", document_xml)
        zf.writestr("word/styles.xml", _styles_xml(base_px, base_font, line_height))
        zf.writestr("word/fontTable.xml", _font_table_xml())
        zf.writestr("word/_rels/document.xml.rels", doc_rels)
        zf.writestr("docProps/core.xml", core_xml)
        zf.writestr("docProps/app.xml", app_xml)
    return buf.getvalue()

# 如何制作扩展

本教程面向**没有读过 To Write 源代码的人或 AI**。只要按本文给出的文件结构、字段含义、接口签名和完整示例操作，就可以独立做出可用的扩展，不需要修改主程序。

To Write 是一个完全本地离线的写作 / OC 创作工具（Python 标准库后端 + 原生网页前端），没有内置 AI，也不访问网络。它提供三种扩展方式：

| 类型 | 用途 | 需要的能力 | 导入入口 |
| --- | --- | --- | --- |
| 扩展型选项卡（`kind: "extension"`） | 新增一个独立选项卡，可绘制任意 HTML/CSS/JS 面板，并调用 Python 后端读写数据 | 面板 iframe + 可选 `main.py` | “＋ → 载入 JSON 文件”导入 `.json` 或 `.ocpack.zip` |
| 拓展字段类型 | 在普通条目的表单里新增一种字段控件，可调用 Python 后端做纯计算 | 字段面板 iframe + 可选 `main.py` | 选项卡编辑器“添加字段 → 拓展 → 导入自定义字段类型”，或“我的工作区 → 拓展管理” |
| 视图扩展接口 | 给集合型选项卡增加一种新的视图类型（如时间线、日历） | 前端 JavaScript 渲染函数 | 选项卡 JSON 中使用 `x-*` 视图类型 + 注册渲染函数 |

> 通用限制：只用本机已有能力；不要引用外部 CDN、在线字体、外部图片或网络请求；前端面板运行在沙箱 iframe 中，无法访问宿主页面 DOM；Python 后端只使用 Python 标准库，每次调用都在新的隔离进程中执行。**只启用你信任来源的扩展，Python 代码会在本机以你的用户权限运行。**

---

## 一、扩展型选项卡（Python + HTML 面板）

### 1.1 最小完整示例：OC 人物概览

这个示例读取“OC 档案”选项卡的条目，在面板里画出卡片列表，并通过 Python 后端统计人数。

#### 文件 1：`tab.json`

```json
{
  "format": "towrite.tab/v1",
  "version": 1,
  "id": "oc-overview",
  "name": "OC 概览",
  "kind": "extension",
  "icon": "puzzle",
  "color": "#547386",
  "description": "读取 OC 档案并显示人物概览。",
  "apiVersion": 1,
  "minAppVersion": "1.0.0",
  "permissions": {
    "data.read": ["oc-archive"],
    "data.write": [],
    "assets.read": false,
    "assets.write": false,
    "network": []
  },
  "ui": { "entry": "panel.html" },
  "backend": { "entry": "main.py", "timeoutMs": 5000 },
  "settings": [
    { "key": "heading", "label": "面板标题", "type": "text", "default": "OC 人物概览" }
  ]
}
```

#### 文件 2：`panel.html`

```html
<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; padding: 22px 26px; font-family: "Microsoft YaHei", system-ui, sans-serif;
           background: #f6f3ec; color: #24211d; }
    header { display: flex; align-items: baseline; gap: 12px; margin-bottom: 14px; }
    h1 { margin: 0; font-size: 19px; }
    #count { color: #7b7469; font-size: 12px; }
    #list { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 10px; }
    .card { background: #fffdf9; border: 1px solid #e2dbce; border-radius: 12px; padding: 12px 14px; cursor: pointer; }
    .card:hover { border-color: #b55239; }
    .name { font-weight: 700; font-size: 15px; }
    .meta { font-size: 12px; color: #7b7469; margin-top: 3px; }
    .error { color: #b34a3f; font-size: 12.5px; white-space: pre-wrap; }
  </style>
</head>
<body>
  <header>
    <h1 id="title">OC 人物概览</h1>
    <span id="count">读取中…</span>
    <button id="refresh" type="button">刷新</button>
  </header>
  <div id="list"></div>
  <p id="error" class="error"></p>

  <script>
    let settings = {};
    const $ = (id) => document.getElementById(id);

    async function refresh() {
      $("error").textContent = "";
      try {
        // 1) 读取 OC 档案条目（需要 permissions.data.read 包含 oc-archive）
        const rows = await lb.data.query("oc-archive");
        // 2) 调用 Python 后端统计（可选）
        const summary = await lb.python.call("summarize", { tab: "oc-archive" });

        $("title").textContent = settings.heading || "OC 人物概览";
        $("count").textContent = "共 " + summary.count + " 人：" + summary.names.join("、");

        const list = $("list");
        list.innerHTML = "";
        for (const entry of rows) {
          const card = document.createElement("div");
          card.className = "card";
          const name = entry.values.name || "未命名";
          card.innerHTML = '<div class="name"></div><div class="meta"></div>';
          card.querySelector(".name").textContent = name;
          card.querySelector(".meta").textContent = (entry.values.identity || "") + (entry.values.age ? " · " + entry.values.age + " 岁" : "");
          // 点击卡片打开条目（ui.openEntry 会再次检查 data.read 权限）
          card.onclick = () => lb.ui.openEntry("oc-archive", entry.id);
          list.appendChild(card);
        }
      } catch (e) {
        $("error").textContent = "读取失败：" + (e.message || e);
      }
    }

    async function boot() {
      // lb.ready() 返回 { tabId, theme, settings }，settings 不包含 secret 字段
      const info = await lb.ready();
      settings = info.settings || {};
      await refresh();
    }

    $("refresh").onclick = refresh;
    // 当宿主或其它扩展通过桥接修改数据后会触发 onChange
    lb.data.onChange(() => { refresh(); });
    boot();
  </script>
</body>
</html>
```

#### 文件 3：`main.py`（可选）

```python
# -*- coding: utf-8 -*-
# 扩展的 Python 后端：每次 lb.python.call 都会在一个新的隔离进程里执行 handle(method, params, ctx)


def handle(method, params, ctx):
    if method == "summarize":
        tab = params.get("tab") or "oc-archive"
        rows = ctx.data.query(tab)  # 宿主按 permissions.data.read 再次校验
        names = []
        for row in rows:
            values = row.get("values") or {}
            name = values.get("name")
            if isinstance(name, str) and name.strip():
                names.append(name.strip())
        return {"count": len(rows), "names": names}
    raise ValueError("unknown method: %s" % method)
```

#### 打包与导入

1. 把 `tab.json`、`panel.html`、`main.py` 放在同一层，压缩成 `oc-overview.ocpack.zip`（也支持不压缩的文件夹导入）。
2. 打开 To Write → 左侧“＋ → 载入 JSON 文件” → 选择这个 zip。
3. 导入后会生成“OC 概览”选项卡，并自动收入模板库；打开“我的工作区 → 拓展管理”或直接打开扩展页，点击“启用”并在权限确认框里确认。
4. 在“OC 档案”里先载入模板或新建人物，再切到“OC 概览”，即可看到人物卡片与 Python 统计结果；修改人物后点“刷新”或触发 `onChange` 会更新。

### 1.2 `tab.json` 字段说明

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `format` | 否 | 固定为 `"towrite.tab/v1"`（缺省按此处理）。 |
| `version` | 否 | 固定为 `1`。 |
| `id` | 建议 | 选项卡唯一 ID，只能用小写字母、数字、`-`、`_`，以字母或数字开头。冲突时导入会自动改名（如 `-2`）。 |
| `name` | 是 | 侧栏与标题栏显示的名称。 |
| `kind` | 是 | 扩展型选项卡必须是 `"extension"`。 |
| `icon` | 否 | 图标名，可用 `puzzle`、`layers`、`user`、`globe`、`book`、`graph`、`star`、`folder`、`tag`。 |
| `color` | 否 | 主题色，如 `#547386`。 |
| `description` | 否 | 启用确认框和选项卡说明里显示的文字。 |
| `apiVersion` | 否 | 目前为 `1`。 |
| `minAppVersion` | 否 | 兼容版本，建议 `"1.0.0"`。 |
| `permissions` | 是 | 权限清单，见下表；不声明就用不了对应桥接能力。 |
| `ui.entry` | 否 | 面板 HTML 文件（相对于扩展目录，默认 `panel.html`）。 |
| `backend.entry` | 否 | Python 入口文件（默认 `main.py`）。没有 `backend` 时不启动 Python。 |
| `backend.timeoutMs` | 否 | 单次 Python 调用超时，默认 `10000`，最小 200，最大 60000。 |
| `settings` | 否 | 设置声明数组，每项形如 `{"key":"heading","label":"面板标题","type":"text","default":"OC 概览","options":[],"secret":false}`。宿主目前不会自动生成设置界面，面板自己用 `lb.settings` 读写；`secret: true` 的键不会返回给面板，只有 Python 后端能读到，且保存在不随导出/备份分发的 `secrets.json`。 |

权限字段：

```json
"permissions": {
  "data.read": ["oc-archive"],
  "data.write": ["oc-archive"],
  "assets.read": false,
  "assets.write": false,
  "network": []
}
```

- `data.read` / `data.write`：允许读 / 改的选项卡 ID 列表，`"*"` 表示所有选项卡。
- `assets.read`：允许 `lb.assets.pick()` 与 `lb.assets.url(assetId)`。
- `assets.write`：允许 `lb.assets.pick()` 上传新文件（`assets.read`/`assets.write` 至少一个即可调用 `pick`）。
- `network`：目前只写入清单并在启用确认里提示，宿主**尚未实现 HTTP 代理**；扩展面板 CSP 也禁止 `fetch`/XHR。需要网络的功能当前不可用，请保持离线。

### 1.3 `window.lb` 桥接 API 完整签名

宿主会把桥接脚本自动注入到你的面板 HTML 中（不需要自己引入）。所有方法都返回 Promise（`onChange` 返回取消订阅函数）：

| 方法 | 参数 | 返回 / 说明 |
| --- | --- | --- |
| `lb.ready()` | 无 | `{ tabId, theme: "light"\|"dark", settings: {...} }`；`settings` 不包含 `secret: true` 的键。 |
| `lb.data.query(tabId)` | 选项卡 ID | 该选项卡全部条目数组；每条为 `{id, createdAt, updatedAt, favorite, values}`。需要 `data.read`。 |
| `lb.data.get(tabId, entryId)` | 选项卡 ID、条目 ID | 单条条目对象。需要 `data.read`。 |
| `lb.data.create(tabId, values)` | 选项卡 ID、values 对象 | 新建并返回条目对象。需要 `data.write`。 |
| `lb.data.update(tabId, entryId, patch)` | 选项卡 ID、条目 ID、补丁对象（可含 `values`、`favorite`、`hideTitle`） | 返回更新后的条目。需要 `data.write`。 |
| `lb.data.delete(tabId, entryId)` | 选项卡 ID、条目 ID | 移入回收站，返回 `{ok: true}`。需要 `data.write`。 |
| `lb.data.onChange(fn)` | 回调函数 | 返回取消函数；当宿主侧数据变化时调用 `fn({tabId})`（例如桥接的增删改、其他扩展的修改）。 |
| `lb.assets.pick()` | 无 | 打开本机文件选择框；取消返回 `null`；选中会上传并返回资源元数据 `{assetId, name, storedName, mime, size, createdAt}`。需要 `assets.read` 或 `assets.write`。 |
| `lb.assets.url(assetId)` | `assetId` | 可直接放进 `<img src>` / `<audio src>` 的本地 URL 字符串。需要 `assets.read`。 |
| `lb.ui.toast(message)` | 字符串 | 宿主轻提示，返回 `true`。 |
| `lb.ui.confirm(message)` | 字符串 | 宿主确认对话框，返回 `true` / `false`。 |
| `lb.ui.openEntry(tabId, entryId)` | 选项卡 ID、条目 ID | 打开条目整页；需要对该选项卡的 `data.read`。 |
| `lb.ui.reveal()` | 无 | 在系统资源管理器中打开当前扩展的目录 `extensions/<tabId>/`，返回 `{ok: true, path}`；用于面板内引导用户编辑扩展文件。 |
| `lb.python.call(method, params)` | 方法名、JSON 参数对象 | 调用 `main.py` 的 `handle(method, params, ctx)`，resolve 为返回值；无后端/超时/异常时 reject 一个 Error（`message` 为错误说明）。 |
| `lb.settings.get()` | 无 | 返回公开设置对象（不含 `secret` 键）。 |
| `lb.settings.set(values)` | 对象 | 合并保存设置，返回公开设置对象。 |

示例：上传图片并在面板显示：

```js
const asset = await lb.assets.pick();       // 用户取消时为 null
if (asset) {
  const img = document.createElement("img");
  img.src = await lb.assets.url(asset.assetId);
  img.style.maxWidth = "240px";
  document.body.appendChild(img);
}
```

### 1.4 面板运行环境与限制

- 面板运行在 `sandbox="allow-scripts"` 的 iframe 中，**没有 same-origin**：不能读取或修改宿主页面 DOM，不能访问宿主的 `localStorage` / Cookie，不能跳转顶层窗口，不能使用表单提交/弹窗（`alert` 可能被拦截，请用 `lb.ui.toast`）。
- 面板 CSP 允许内联 `<script>` / `<style>`、`data:` / `blob:` 的图片与媒体，但 `connect-src 'none'`，不能 `fetch` / `XMLHttpRequest` / `WebSocket`。请把 CSS 和 JS 内联在 HTML 里，或放在扩展目录并用相对路径引用（如 `style.css`、`app.js`）。
- 面板 HTML 的 `<head>` 会被宿主插入桥接脚本；你的脚本放到 `<body>` 末尾或监听 `DOMContentLoaded` 后再使用 `window.lb`。
- 面板文字与界面请使用中文、浅色风格；面板内不能直接读取宿主主题 CSS 变量，可用 `lb.ready()` 返回的 `theme` 自行切换颜色。
- 扩展被停用或未启用时不会加载 iframe；卸载会把扩展代码和选项卡入口从工作区移除，扩展通过桥接写入其他选项卡的数据会保留。
- 导入扩展时会进行路径安全检查、压缩包体积限制；扩展文件会写入工作区 `extensions/<tabId>/` 目录。

### 1.5 Python 后端协议（`main.py`）

`main.py` 必须定义：

```python
def handle(method, params, ctx):
    ...
    return result
```

- `method`、`params` 来自 `lb.python.call(method, params)`；`params` 始终是 JSON 对象（默认 `{}`）。
- 返回值必须可 JSON 序列化（dict / list / str / int / float / bool / None）。不要返回 set、bytes、自定义对象、datetime 等；需要时自行转成字符串/列表/字典。
- 抛出的异常会变成 `lb.python.call` 的 reject 错误（错误信息含异常类型与消息）。未知方法建议 `raise ValueError("unknown method: ...")`。
- 运行方式：每次调用由宿主启动独立子进程 `python -I -S -u towrite/runner.py <扩展目录>`，工作目录是临时目录，不保留进程内全局变量。跨调用状态请写入条目数据或设置；不要假设前一次调用修改的模块变量还在。
- 超时：按 `backend.timeoutMs`（默认 10 秒、最大 60 秒）终止子进程并返回超时错误；崩溃会返回“扩展进程异常退出”。
- 只能使用 Python 标准库；不能依赖第三方包、当前工作目录文件、或外部网络（公开版本不提供网络代理）。
- `ctx` 对象可用方法：

| 方法 | 说明 |
| --- | --- |
| `ctx.data.query(tabId)` | 读取条目列表（需要 `data.read` 包含该选项卡）。 |
| `ctx.data.get(tabId, entryId)` | 读取单条条目（需要 `data.read`）。 |
| `ctx.data.create(tabId, values)` | 新建条目，返回条目对象（需要 `data.write`）。 |
| `ctx.data.update(tabId, entryId, patch)` | 更新条目，返回条目对象（需要 `data.write`）。 |
| `ctx.data.delete(tabId, entryId)` | 把条目移入回收站（需要 `data.write`）。 |
| `ctx.settings.get()` | 返回全部设置，**包含** `secret: true` 的密钥值。 |
| `ctx.settings.set(values)` | 合并保存设置（支持写入 secret 键），返回 `{"ok": True}`。 |

- `ctx` 没有 UI、资源上传/下载、文件系统或网络 API。权限校验在宿主侧执行：没有权限的调用会返回含“权限”字样的错误，`lb.python.call` 收到 reject。

### 1.6 在拓展管理中管理扩展

“我的工作区 → 拓展管理”把所有扩展与模板合并在一个列表“扩展与模板”里：

- 已安装的扩展型选项卡显示“已安装 · 已启用/已停用”，可直接启用、停用、卸载。
- 模板库中的所有模板（包括系统自带模板和导入的模板）都显示在同一列表里，可直接“载入”或“删除模板”。载入扩展型模板后，上方/同列表中会出现对应的已安装扩展项，需要启用后才会运行。
- 下方“拓展字段类型”列表用于管理自定义字段类型（导入 / 删除）。

---

## 二、拓展字段类型（自定义字段）

拓展字段类型用于给普通选项卡增加一种新的输入控件。导入入口有两个：

- 选项卡编辑器 → 添加字段 → **拓展** → 导入自定义字段类型；
- 我的工作区 → 拓展管理 → 拓展字段类型 → 导入拓展字段类型。

### 2.1 包格式

支持两种导入文件：

1. `.zip`：根目录含 `field.json`，同级放 `panel.html` 和可选的 `main.py`（也可以把入口放到子目录，在清单 `ui.entry` 指定相对路径）。
2. `.json`：单个清单文件；如果没有面板文件，可以把面板 HTML 字符串写在清单的 `html` 字段里（宿主自动写入 `panel.html`）。

```
my-field.zip
├─ field.json      # 必需
├─ panel.html      # 面板（或清单 ui.entry 指定的文件）
└─ main.py         # 可选：Python 后端
```

### 2.2 完整示例：心情（与源码 `examples/custom-field-mood/` 相同）

`field.json`：

```json
{
  "format": "towrite.field/v1",
  "id": "mood",
  "label": "心情",
  "icon": "☺",
  "description": "示例拓展字段：点选心情，并由 Python 生成一句状态说明。",
  "height": 132,
  "span": 1,
  "ui": { "entry": "panel.html" },
  "backend": { "entry": "main.py", "timeoutMs": 5000 }
}
```

`panel.html`：

```html
<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; }
  body { padding: 8px 10px; font-family: "Microsoft YaHei", system-ui, sans-serif; color: #24211d; background: transparent; }
  .moods { display: flex; flex-wrap: wrap; gap: 6px; }
  button { border: 1px solid #e2dbce; background: #fffdf9; color: #4b453b; border-radius: 999px; padding: 5px 12px; font-size: 12.5px; cursor: pointer; }
  button.active { background: #f3e1da; border-color: #b55239; color: #9f4530; font-weight: 700; }
  .note { margin-top: 9px; font-size: 12px; line-height: 1.65; color: #7b7469; min-height: 20px; }
  body.view button { cursor: default; }
  body.view button:not(.active) { opacity: .45; }
</style>
</head>
<body>
<div class="moods" id="moods"></div>
<div class="note" id="note">读取中…</div>
<script>
  const MOODS = ["低落", "平静", "开心", "兴奋", "疲惫"];
  let current = null;
  const moodsEl = document.getElementById("moods");
  const noteEl = document.getElementById("note");
  if (twField.mode === "view") document.body.classList.add("view");

  function paint() {
    moodsEl.innerHTML = "";
    for (const m of MOODS) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = m;
      if (current && current.mood === m) b.classList.add("active");
      b.onclick = () => {
        if (twField.mode === "view") return;
        current = { mood: m };
        twField.setValue(current);       // 写回宿主，条目进入未保存状态，随自动保存落盘
        paint();
        describe(m);
      };
      moodsEl.appendChild(b);
    }
  }

  async function describe(mood) {
    noteEl.textContent = "生成中…";
    try {
      const res = await twField.python.call("describe", { value: current, mood });
      noteEl.textContent = (res && res.text) || "";
    } catch (e) {
      noteEl.textContent = "Python 调用失败：" + (e.message || e);
    }
  }

  twField.onValue((v) => {
    current = v && typeof v === "object" ? v : (v ? { mood: String(v) } : null);
    paint();
    if (current && current.mood) describe(current.mood);
    else noteEl.textContent = "还没有选择心情。";
  });
</script>
</body>
</html>
```

`main.py`：

```python
# -*- coding: utf-8 -*-
NOTES = {
    "低落": "今天有点沉，先把节奏放慢一点。",
    "平静": "状态平稳，适合慢慢写。",
    "开心": "心情不错，适合推进轻松的场景。",
    "兴奋": "灵感很足，记得把想法记下来。",
    "疲惫": "有些累了，休息一下再继续。",
}

def handle(method, params, ctx):
    if method == "describe":
        value = params.get("value")
        mood = params.get("mood")
        if not mood and isinstance(value, dict):
            mood = value.get("mood")
        return {"text": NOTES.get(str(mood or ""), "还没有选择心情。")}
    raise ValueError("unknown method: %s" % method)
```

导入后：在选项卡编辑器“添加字段 → 拓展”里点击“☺ 心情”即可加入当前分区或 CSS 盒；保存选项卡后，条目编辑页会显示该字段面板，查看页以只读模式（`mode="view"`）显示。示例目录在源码 `examples/custom-field-mood/`。

### 2.3 `field.json` 字段说明

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `format` | 否 | 固定 `"towrite.field/v1"`。 |
| `id` | 是 | 字段类型 ID，只能用小写字母、数字、`-`、`_`，以字母或数字开头，最多 32 字符。导入后在选项卡字段定义里写作 `"type": "x-<id>"`（例如 `x-mood`）。 |
| `label` | 否 | 加入编辑器时默认显示的字段标题（默认等于 id）。 |
| `icon` | 否 | 编辑器列表与拓展管理里显示的 1–4 字符图标（默认 `拓`）。 |
| `description` | 否 | 说明文字，显示在字段面板提示与拓展管理里。 |
| `height` | 否 | 面板 iframe 初始高度（60–800 px，默认 150）；面板里可再调用 `twField.resize(px)` 调整。 |
| `span` | 否 | 字段默认占位宽度：`1` 半行、`2` 整行。 |
| `default` | 否 | 新条目的初始值（任意可 JSON 序列化的值）；不写则初始值为空。 |
| `ui.entry` | 否 | 面板 HTML 相对路径，默认 `"panel.html"`。 |
| `backend.entry` / `timeoutMs` | 否 | 可选 Python 入口（默认 `main.py`）和单次调用超时（默认 10000，最大 60000）。 |
| `html` | 否 | 仅单个 `.json` 清单时可用：内联面板 HTML 字符串；没有对应面板文件时宿主会写入 `panel.html`。 |

限制与存储：

- zip 压缩包最大 5 MB，单文件最大 2 MB；只取 `field.json` 同级（或一层子目录）下的安全相对路径文件。
- 导入后保存在当前工作区 `field_types/<id>/`；同 ID 再次导入会覆盖旧文件。工作区导出与备份包含 `field_types/`。
- 删除字段类型后，已使用它的字段在条目页显示“拓展字段类型尚未安装”，可重新导入恢复；字段值仍保留在条目的 `values` 中。
- 字段值可以是任意 JSON 值（字符串、数字、对象、数组等）；它会像普通字段一样参与 2 分钟自动保存、历史版本、回收站与导出。列表 / 画廊 / 组中自定义字段的文本展示取值的 `text`、`name`、`label` 或 `caption` 字符串。

### 2.4 `window.twField` 桥接 API 完整签名

字段面板同样运行在 `sandbox="allow-scripts"` iframe 中，宿主自动注入 `window.twField`（脚本注入在 `<head>` 或最前面，所以你的脚本直接使用即可；建议放到 `</body>` 前）：

| 成员 | 说明 |
| --- | --- |
| `twField.mode` | 字符串 `"edit"`（条目编辑 / 选项卡编辑器预览）或 `"view"`（条目查看页）。查看页应当只展示、不提交修改。 |
| `twField.getValue()` | 返回宿主最近一次推送的当前字段值（尚未收到时为 `undefined`）。 |
| `twField.setValue(value)` | 提交新的字段值。只有在 `mode === "edit"` 时宿主才会写入条目；查看模式忽略。值必须可 JSON 序列化。 |
| `twField.onValue(callback)` | 注册值变化回调；宿主推送值或面板调用 `setValue` 后回调收到值。如果注册时宿主已经推送过值，会立即回调一次。 |
| `twField.ready()` | 通知宿主面板已就绪（宿主在 iframe `load` 时也会主动推送当前值，通常不需要手动调用）。 |
| `twField.resize(heightPx)` | 请求宿主调整 iframe 高度（建议 60–800，宿主会限制范围）。 |
| `twField.toast(message)` | 请求宿主显示一条轻提示。 |
| `twField.python.call(method, params)` | 调用字段的 `main.py`：`handle(method, params, ctx)`，返回 Promise；宿主会自动把当前字段值放进 `params.value` 再传入（如果 `params` 里已有 `value` 则以宿主当前值为准）。 |

生命周期：

1. 面板加载 → 你的脚本执行 → 宿主在 iframe load / 收到 `ready` 后推送 `{type:"value", value}`。
2. 用 `twField.onValue(v => ...)` 渲染当前值（初始值可能是 `null` / `undefined` / 默认值）。
3. 用户修改时在 `mode === "edit"` 下调用 `twField.setValue(newValue)`；宿主触发条目的未保存状态并随自动保存落盘。
4. 需要计算时调用 `twField.python.call(...)`，等 Promise 返回后再更新界面。
5. 宿主重新渲染（例如切换查看/编辑、撤销重做）会重建 iframe，面板重新初始化；不要依赖页面内存跨渲染保存未提交状态（未提交状态应立即 `setValue`）。

面板环境限制与扩展面板相同：无 same-origin、不能访问父页面 DOM、不能 `fetch`/XHR、无 `alert`（用 `twField.toast`）、CSP 允许内联脚本/样式与 `data:`/`blob:` 资源；不要加载外部 CDN。

字段 Python 后端与扩展型选项卡 Python 后端的区别：

- 字段后端**只做纯计算**，`handle(method, params, ctx)` 中 `ctx.data.*` 等宿主数据访问一律返回错误“字段扩展不支持宿主数据访问。”；需要读其他选项卡时请使用扩展型选项卡或由宿主面板通过自己的逻辑处理。
- `params` 包含调用方参数以及宿主自动附加的 `value`（当前字段值）。
- 其余协议一致：独立 `-I -S` 子进程、每次调用全新进程、仅标准库、返回值必须 JSON 可序列化、超时与崩溃隔离、异常变成 Promise reject。

### 2.5 使用与调试清单

- 导入后出现在编辑器“添加字段 → 拓展”列表；点击即可加入当前“添加到”选中的分区或 CSS 盒。
- 同一字段类型可添加多个字段（字段 ID 由编辑器自动生成如 `x_mood`、`x_mood_2`），每个字段各自保存值。
- 调试时把错误显示在面板文字里（`catch (e) { note.textContent = e.message; }`）或调用 `twField.toast`，不要依赖浏览器控制台（iframe 内的日志可能不在主页面控制台显示）。
- 如果面板没有显示，检查：`field.json` 是否在 zip 根目录、`ui.entry` 指向的文件是否存在、`twField.mode` 下是否正常渲染、是否在查看模式误调用 `setValue`（查看模式不会保存）。

---

## 三、视图扩展接口

集合型选项卡的视图（画廊 / 列表 / 组）在前端通过同一套可扩展接口注册，你也可以注册自己的视图类型（类型名以 `x-` 开头）。新建选项卡时可以在弹窗里勾选要启用的内置视图（视图）。

### 3.1 选项卡 JSON 中使用自定义视图

把某个视图的 `type` 写成自定义类型，例如 `x-timeline`：

```json
{
  "format": "towrite.tab/v1",
  "version": 1,
  "id": "my-timeline-tab",
  "name": "事件时间线",
  "kind": "collection",
  "titleField": "title",
  "titleAlign": "left",
  "fields": [
    { "id": "title", "type": "title", "label": "标题" },
    { "id": "time", "type": "date", "label": "时间" }
  ],
  "sections": [
    { "id": "main", "title": "内容", "fields": ["title", "time"] }
  ],
  "views": [
    { "id": "timeline", "type": "x-timeline", "name": "时间线", "dateField": "time" }
  ],
  "defaultView": "timeline"
}
```

后端允许多种 `x-*` 视图类型（`^x-[a-z0-9][a-z0-9_-]{0,47}$`），会把视图里的自定义配置项（如 `dateField`、`mode` 等）原样保留；如果视图里写了 `columns`、`subtitleFields`、`cardFields`、`metaFields`、`groupBy`、`titleField`、`coverField` 等字段引用，后端会校验这些字段存在。导入或通过编辑器 JSON 模式保存都可以。

### 3.2 注册渲染函数

原理：前端页面加载后会在全局暴露 `window.ToWrite`：

```js
window.ToWrite.registerView(type, renderer);
window.ToWrite.registeredViewTypes(); // 返回已注册视图类型数组
```

- `type`：字符串，必须与选项卡 JSON 里的 `view.type` 一致（如 `"x-timeline"`）。内置的 `"gallery"`、`"list"`、`"board"` 也通过同一接口注册，可以覆盖（覆盖前请确认行为兼容）。
- `renderer(ctx)`：同步函数，返回 `void`；宿主已经清空 `ctx.container`，直接把渲染结果挂进去即可。

`ctx` 字段：

| 字段 | 说明 |
| --- | --- |
| `ctx.container` | 要渲染到的 DOM 容器（`HTMLElement`，已清空）。 |
| `ctx.tab` | 当前选项卡定义对象（与选项卡 JSON 相同）。 |
| `ctx.entries` | 当前可见（已按搜索 / 收藏筛选 / 排序处理）的条目数组。 |
| `ctx.view` | 当前视图配置对象（含自定义字段如 `dateField`）。 |
| `ctx.api` | 前端本地 API 客户端（与内部模块相同的对象，一般可不用；常用 `ctx.api.patchEntry(tabId, entryId, patch)` 等）。 |
| `ctx.emit(event, detail)` | 触发应用事件：`emit("open-entry", { tabId, entryId })` 打开条目；`emit("filter-changed")` 刷新筛选；`emit("new-entry")` 新建条目。 |
| `ctx.helpers.visibleEntries(tab, ui)` | 计算当前可见条目（一般直接用 `ctx.entries` 即可）。 |
| `ctx.helpers.fieldById(tab, fieldId)` | 查找字段定义（支持 CSS 盒内嵌套字段）。 |
| `ctx.helpers.displayValue(field, value)` | 按字段类型生成展示文本。 |
| `ctx.helpers.externalTitle(tab, entry)` | 严格的外部标题（仅取 `title` 类型字段的值）。 |

完整示例（时间线视图）：

```js
window.ToWrite.registerView("x-timeline", function renderTimeline(ctx) {
  const { container, tab, entries, view, helpers } = ctx;
  const wrap = document.createElement("div");
  wrap.className = "timeline-view";
  wrap.style.cssText = "max-width:960px;margin:0 auto;padding:8px 4px;";

  const dateField = view.dateField || "time";
  const f = helpers.fieldById(tab, dateField);
  for (const entry of entries) {
    const date = f ? helpers.displayValue(f, entry.values?.[dateField]) : "";
    const title = helpers.externalTitle(tab, entry);
    const row = document.createElement("div");
    row.style.cssText = "display:flex;gap:14px;padding:12px 10px;border-bottom:1px solid var(--line);cursor:pointer;";
    const d = document.createElement("div");
    d.textContent = date || "无日期";
    d.style.cssText = "flex:0 0 110px;color:var(--text-3);font-size:12px;";
    const t = document.createElement("div");
    t.textContent = title;
    t.style.cssText = "font-weight:650;";
    row.append(d, t);
    row.onclick = () => ctx.emit("open-entry", { tabId: tab.id, entryId: entry.id });
    wrap.appendChild(row);
  }
  if (!entries.length) {
    const empty = document.createElement("div");
    empty.textContent = "当前筛选条件下没有条目。";
    empty.style.cssText = "padding:30px;text-align:center;color:var(--text-3);";
    wrap.appendChild(empty);
  }
  container.appendChild(wrap);
});
```

### 3.3 脚本放哪里、如何加载

- 视图扩展没有单独的“导入 HTML/JS 包”入口；渲染函数是前端脚本，需要加入页面的模块图：
  1. 在 `web/js/` 新建一个 ES Module（例如 `web/js/my-views.js`），在文件里 `window.ToWrite.registerView(...)`（确保 `app.js` 先执行后或使用 `window.addEventListener("load", ...)` / 在 `index.html` 中把脚本放在 `app.js` 之后）。
  2. 在 `web/index.html` 的 `</body>` 前加 `<script type="module" src="/js/my-views.js"></script>`（放在 `/js/app.js` 之后更稳妥）。
  3. 刷新页面后，打开使用该自定义视图的选项卡；如果视图类型未注册，界面会显示“尚未注册渲染器”的提示而不会崩溃。
- 如果只需要临时验证，也可以在打开应用后的控制台中直接调用 `window.ToWrite.registerView("x-timeline", ...)`，然后切到另一个选项卡再切回来触发重绘。
- 内置视图的渲染行为可以在 `web/js/views.js` 中查看并按同样接口替换；但新增视图不需要修改 `views.js`，只需注册脚本。

---

## 四、导入、打包与调试清单

### 4.1 打包规则

- **扩展型选项卡**：`.ocpack.zip`（或 `.towrite-tab.zip` 等任意 `.zip`，只要含 `tab.json` 即可）或单个 `.json` 选项卡定义。zip 压缩包总大小上限约 300 MB；入口文件在根目录或一层子目录都可以。
- **拓展字段类型**：`.zip` 含 `field.json`（根目录或一层子目录）与面板/后端文件；或 `.json` 单文件清单（面板可放在 `html` 字段）。zip 上限 5 MB，单文件上限 2 MB。
- 所有文本文件使用 UTF-8；JSON 必须是合法 JSON（不要有注释、尾随逗号）。
- 扩展 ID / 字段类型 ID 使用小写字母、数字、`-`、`_`，避免与已有 ID 冲突（冲突时选项卡会自动改 ID 并加 ` 2`；字段类型同 ID 重复导入会覆盖）。
- 路径不要用 `../`、绝对路径或 Windows 盘符路径；静态资源引用使用相对路径（如 `style.css`）。
- 导入扩展型选项卡后会自动保存为模板库中的导入模板；删除模板不会卸载已安装的扩展选项卡，卸载扩展也不会删除模板。

### 4.2 制作步骤清单（照着做）

1. **确定类型**：独立面板、需要读写条目 / 资产 → 扩展型选项卡；只是条目表单里的一种输入 → 拓展字段类型；只是条目列表的新展示方式 → 视图扩展接口。
2. **写清单**：按上文字段表写 `tab.json` 或 `field.json`；ID 合法；声明**最小必要权限**（只读哪个选项卡就写哪个 ID，不要滥用 `"*"`）。
3. **写面板 HTML**：使用 `window.lb` 或 `window.twField`；不要引入外部 CDN；不要 `fetch`；所有用户可见错误显示在面板里或调用桥接 toast/error 展示。
4. **写 Python（可选）**：只实现 `handle(method, params, ctx)`；对未知 method 抛 `ValueError`；返回可 JSON 序列化的数据；只使用标准库；不依赖进程内跨调用状态。
5. **打包 / 导入**：扩展型选项卡从“＋ → 载入 JSON 文件”导入；拓展字段从编辑器“添加字段 → 拓展”或“拓展管理”导入。
6. **启用与授权**：扩展型选项卡在“我的工作区 → 拓展管理”中启用（或在扩展页点启用），确认权限清单；拓展字段无需启用，导入即用。
7. **验证**：
   - 面板能显示且无报错；
   - 权限内有数据的条目能读到、浏览器/编辑器操作能写回；
   - `lb.python.call` / `twField.python.call` 返回结构符合预期；
   - 查看/编辑模式行为正确（字段扩展 `mode === "view"` 时不提交修改）；
   - 关闭再打开条目后值仍在（字段扩展值已调用 `setValue` 提交）；
   - 删除模板/卸载扩展/删除字段类型后界面有合理提示，无残留报错。

### 4.3 常见错误对照

| 现象 / 错误 | 常见原因与处理 |
| --- | --- |
| 导入提示“缺少清单”/“没有 tab.json”/“没有 field.json” | zip 内清单不在根目录/一层目录，或文件名不是规定名称。按 4.1 结构重新打包。 |
| 导入后看不到面板 / 显示“扩展尚未启用” | 扩展型选项卡需要先在“拓展管理”里启用并同意权限；字段扩展不需要启用，但需要在编辑器中添加该字段。 |
| `此扩展没有读取「xxx」的权限。` / Promise reject 含“权限” | `permissions.data.read` 未包含该选项卡 ID；修改清单后重新导入并重新启用（权限变化需要确认）。 |
| `Extension ... no_backend` / “这个字段类型没有 Python 后端。” | 清单没有声明 `backend`，或声明的 `main.py` 不存在/路径不对。 |
| `扩展响应超时` / `字段扩展响应超时` | `handle` 运行超过 `timeoutMs`；缩小计算量或加大超时（最大 60 秒）。 |
| `扩展进程异常退出` / `RuntimeError: ...` | `main.py` 抛异常或语法错误；检查错误详情，确保只依赖标准库。 |
| `python.call` 返回乱码或参数错误 | 确保传递和返回的内容是 JSON 可序列化 UTF-8；不要返回 bytes。 |
| 面板一片空白 | 查看面板 HTML 是否有 JS 语法错误；脚本是否放在桥接脚本之后（放到 `</body>` 前）；是否访问了被 CSP 禁止的 `fetch`/外部资源。 |
| 字段面板里调用 `ctx.data` 报“字段扩展不支持宿主数据访问。” | 字段后端是纯计算；需要读选项卡数据请做成扩展型选项卡，或把所需数据由宿主面板/用户输入通过 `params` 传入。 |
| 自定义视图显示“尚未注册渲染器” | 忘记调用 `window.ToWrite.registerView("x-类型", fn)`，或注册脚本没有在页面加载时执行；检查 `window.ToWrite.registeredViewTypes()`。 |
| 自定义视图渲染出错 | 渲染函数抛异常；检查 `ctx` 字段名拼写与 `helpers` 调用，所有 DOM 操作只使用 `ctx.container` 内节点。 |
| 模板示例数据重复/被覆盖 | 模板导入时若已有同名小说文档会自动生成新 ID，不会覆盖已有数据；如需全新示例可重新从模板库载入。 |
| 删除模板后扩展选项卡消失 | 卸载/删除的是模板；已安装的选项卡在“拓展管理”中单独显示，删除模板不影响已安装选项卡，卸载扩展也不会删除模板。 |
| 导出/备份后扩展不工作 | 工作区导出/备份包含 `extensions/`、`field_types/`、`user_templates/`；`secrets.json` 不包含在导出/备份中，含密钥的扩展需要重新填写密钥。 |

### 4.4 工作区里的扩展相关目录

```
工作区/
├─ extensions/<tabId>/        # 已安装扩展型选项卡的面板与 Python 文件（新建空白扩展时会生成 panel.html / style.css / app.js / main.py 四个空白文件）
├─ field_types/<id>/          # 已导入的拓展字段类型（field.json + panel.html + 可选 main.py）
├─ user_templates/            # 通过“载入 JSON 文件”导入并自动保存的模板（zip）
├─ tabs/<tabId>.json          # 选项卡定义（含 views 中的 x-* 自定义视图配置）
└─ secrets.json               # 扩展 secret 设置（仅本机，不随导出/备份分发）
```

> 提示：面板 `panel.html` 为空或不存在时，扩展页会显示“打开资源管理器编辑”按钮（未启用状态下也有同名按钮），点击即可在资源管理器中打开 `extensions/<tabId>/` 编辑扩展文件。

---

## 五、快速验收示例（可直接复制测试）

1. **扩展型选项卡**：按 1.1 创建三个文件 → 打包 `oc-overview.ocpack.zip` → 导入 → 在“OC 概览”启用 → 看到人物卡片与人数统计；修改“OC 档案”中某个人物姓名后点击刷新，面板更新。
2. **拓展字段类型**：按 2.2 创建三个文件（或直接压缩源码 `examples/custom-field-mood/` 的三个文件）→ 编辑器导入 → 添加“心情”字段 → 保存后在条目编辑页点“开心” → 面板显示 Python 返回的说明；切到查看页后只读显示。
3. **视图扩展接口**：在选项卡 JSON 中加入 `views: [{"id":"timeline","type":"x-timeline","name":"时间线","dateField":"time"}]`，按 3.2 注册渲染函数并刷新 → 切到该选项卡显示时间线列表，点击条目可进入条目页。

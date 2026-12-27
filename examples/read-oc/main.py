# -*- coding: utf-8 -*-
"""示例：扩展型选项卡的 Python 后端只负责读取数据。

旧版“人物关系图”扩展的绘制代码已删除，这段读取代码保留下来作为示例：
把 main.py 和 panel.html / tab.json 一起打包成 .ocpack.zip，在 tab.json 里声明
permissions.data.read = ["oc-archive"]，panel.html 通过 window.lb.python.call
调用这里的 handle("summarize", ...) 即可读取 OC 档案的条目。
"""


def handle(method, params, ctx):
    """method: 方法名；params: JSON 参数；ctx: 宿主代理。"""
    if method == "summarize":
        tab = params.get("tab") or "oc-archive"
        rows = ctx.data.query(tab)  # 由宿主校验权限后代读
        names = []
        for row in rows:
            values = row.get("values") or {}
            name = values.get("name")
            if isinstance(name, str) and name.strip():
                names.append(name.strip())
        return {"count": len(rows), "names": names}
    raise ValueError("unknown method: %s" % method)

# -*- coding: utf-8 -*-
"""示例拓展字段的 Python 后端：根据当前值生成一句状态说明。"""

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

// Field type metadata, built-in presets, colors and icons for the tab editor.
import { store } from "./context.js";

export const FIELD_TYPE_META = {
  title: { label: "标题", desc: "直接作用于标题，不显示在内容中；每个选项卡只能有一个", group: "basic", short: "T" },
  display: { label: "展示图", desc: "卡片与列表使用的主图；每个选项卡只能有一个", group: "basic", short: "图" },
  text: { label: "单行文本", desc: "短文字：名称、称呼、一句话概括", group: "basic", short: "Aa" },
  longtext: { label: "多行文本", desc: "长文字，自动换行增高", group: "basic", short: "¶" },
  richtext: { label: "富文本", desc: "带格式的正文：标题、引用、列表、加粗", group: "basic", short: "R" },
  novel: { label: "小说", desc: "全屏小说编辑器：字号、加粗、下划线、颜色等，可导出 TXT", group: "basic", short: "文" },
  number: { label: "数字", desc: "数值，可带单位", group: "basic", short: "#" },
  rating: { label: "评分", desc: "星级或刻度", group: "basic", short: "★" },
  progress: { label: "进度", desc: "0–100 百分比", group: "basic", short: "%" },
  select: { label: "单选", desc: "固定选项选一个", group: "basic", short: "◉" },
  multiselect: { label: "多选标签", desc: "多个标签，可新建", group: "basic", short: "◆" },
  date: { label: "日期", desc: "年月日", group: "basic", short: "日" },
  boolean: { label: "开关", desc: "是 / 否", group: "basic", short: "◐" },
  color: { label: "颜色", desc: "色块", group: "basic", short: "●" },
  link: { label: "链接", desc: "网址", group: "basic", short: "↗" },
  image: { label: "图片", desc: "单张图", group: "media", short: "图" },
  gallery: { label: "图集", desc: "多张图", group: "media", short: "册" },
  file: { label: "附件", desc: "任意文件", group: "media", short: "附" },
  audio: { label: "音频", desc: "音频文件", group: "media", short: "♪" },
  repeater: { label: "重复组", desc: "多条同结构小卡片", group: "advanced", short: "≡" },
  table: { label: "表格", desc: "行列表格", group: "advanced", short: "▦" },
  relation: { label: "关联", desc: "指向其他条目", group: "advanced", short: "→" },
  formula: { label: "公式", desc: "根据其他字段计算", group: "advanced", short: "ƒ" },
  section: { label: "分区标题", desc: "表单分节", group: "advanced", short: "§" },
  note: { label: "提示块", desc: "表单内说明", group: "advanced", short: "!" },
  box: { label: "CSS 盒", desc: "可嵌套字段的布局容器，可调列数、间距、内边距、背景与边框", group: "advanced", short: "▣" },
  spacer: { label: "空白", desc: "不显示任何内容，只占据若干行空白空间，便于排版", group: "basic", short: "␣" },
};

export const BASIC_TYPES = ["title", "display", "text", "longtext", "richtext", "novel", "number", "rating", "progress", "select", "multiselect", "date", "boolean", "color", "link", "spacer"];
export const MEDIA_TYPES = ["image", "gallery", "file", "audio"];
export const ADVANCED_TYPES = ["repeater", "table", "relation", "formula", "box", "section", "note"];
export const ALL_TYPES = [...BASIC_TYPES, ...MEDIA_TYPES, ...ADVANCED_TYPES];

export const TAB_COLORS = ["#7C8F6B", "#547386", "#A0714F", "#8A6F9E", "#B55239", "#5E857D", "#9A7B44", "#6D6F8E"];
export const TAB_ICONS = ["layers", "user", "globe", "book", "graph", "star", "folder", "tag", "puzzle"];

export const FIELD_ICON = {
  title: "T", display: "图",
  text: "Aa", longtext: "¶", richtext: "R", novel: "文", number: "#", rating: "★", progress: "%", select: "◉",
  multiselect: "◆", date: "日", boolean: "◐", color: "●", link: "↗",
  image: "图", gallery: "册", file: "附", audio: "♪",
  repeater: "≡", table: "▦", relation: "→", formula: "ƒ", box: "▣", section: "§", note: "!", spacer: "␣",
};

export const DEFAULT_HOBBY_SUGGESTIONS = ["阅读", "写作", "绘画", "音乐", "旅行", "摄影", "游戏", "运动", "烹饪", "手作", "观星", "收藏"];

export const BUILTIN_PRESETS = [
  // ---------- 人物 ----------
  { id: "name", group: "人物", label: "姓名", type: "title", required: true, placeholder: "角色的常用称呼" },
  { id: "alias", group: "人物", label: "别名", type: "multiselect", suggestions: ["昵称", "代号", "曾用名"] },
  { id: "avatar", group: "人物", label: "头像", type: "display", aspect: "3:4" },
  { id: "portrait", group: "人物", label: "立绘", type: "gallery", span: 2 },
  { id: "gender", group: "人物", label: "性别", type: "select", options: ["女", "男", "非二元", "其他"] },
  { id: "age", group: "人物", label: "年龄", type: "number", unit: "岁", min: 0, max: 9999 },
  { id: "birthday", group: "人物", label: "生日", type: "date", precision: "day" },
  { id: "race", group: "人物", label: "种族", type: "text" },
  { id: "identity", group: "人物", label: "身份", type: "text", placeholder: "职业、头衔或社会角色" },
  { id: "personality", group: "人物", label: "性格", type: "longtext", span: 2, placeholder: "用几句话描述脾气、习惯与矛盾点" },
  { id: "hobbies", group: "人物", label: "爱好", type: "multiselect", span: 2, preset: "hobby", placeholder: "输入后回车，可创建新标签", suggestions: DEFAULT_HOBBY_SUGGESTIONS, max: 12 },
  { id: "talents", group: "人物", label: "特长", type: "multiselect", span: 2, suggestions: ["写作", "绘画", "音乐", "运动", "手工", "推理", "烹饪", "机械", "草药", "观星"] },
  { id: "appearance", group: "人物", label: "外貌", type: "longtext", span: 2 },
  { id: "outfits", group: "人物", label: "服装", type: "gallery", span: 2 },
  { id: "backstory", group: "人物", label: "背景故事", type: "longtext", span: 2 },
  { id: "goals", group: "人物", label: "目标", type: "longtext", span: 1 },
  { id: "fears", group: "人物", label: "恐惧", type: "longtext", span: 1 },
  { id: "catchphrase", group: "人物", label: "口头禅", type: "text" },
  { id: "relations", group: "人物", label: "人际关系", type: "relation", span: 2, target: "", multiple: true, labeled: true, placeholder: "选择人物，并写一句关系" },
  // ---------- 世界 ----------
  { id: "world_name", group: "世界", label: "名称", type: "title", required: true, placeholder: "地点、组织或规则的名称" },
  { id: "world_type", group: "世界", label: "类型", type: "select", options: ["国家", "城市", "地点", "组织", "规则", "其他"] },
  { id: "geography", group: "世界", label: "地理", type: "longtext", span: 2, placeholder: "位置、地貌、交通与标志性建筑" },
  { id: "climate", group: "世界", label: "气候", type: "text" },
  { id: "resources", group: "世界", label: "资源", type: "multiselect", suggestions: ["木材", "矿藏", "水源", "粮食", "香料", "旧书", "钟表", "草药"] },
  { id: "factions", group: "世界", label: "势力", type: "relation", span: 2, target: "", multiple: true },
  { id: "world_history", group: "世界", label: "历史", type: "richtext", span: 2 },
  { id: "world_rules", group: "世界", label: "规则", type: "longtext", span: 2 },
  { id: "taboos", group: "世界", label: "禁忌", type: "longtext", span: 2 },
  { id: "world_images", group: "世界", label: "图像", type: "gallery", span: 2 },
  // ---------- 写作 ----------
  { id: "title", group: "写作", label: "标题", type: "title", required: true, placeholder: "第 2 章 雨夜书店" },
  { id: "volume", group: "写作", label: "卷章", type: "text", placeholder: "第一卷" },
  { id: "status", group: "写作", label: "状态", type: "select", options: ["构思", "草稿", "完成", "搁置"], default: "构思" },
  { id: "wordcount", group: "写作", label: "字数", type: "formula", formula: "len(chapter_body)", span: 1 },
  { id: "chapter_body", group: "写作", label: "正文", type: "richtext", span: 2 },
  { id: "manuscript", group: "写作", label: "小说", type: "novel", span: 2, hideLabel: true },
  { id: "chapter_outline", group: "写作", label: "大纲", type: "longtext", span: 2 },
  { id: "characters", group: "写作", label: "出场人物", type: "relation", span: 2, target: "", multiple: true },
  { id: "place", group: "写作", label: "地点", type: "relation", span: 2, target: "", multiple: false },
  { id: "chapter_time", group: "写作", label: "时间", type: "date", precision: "day" },
  { id: "notes", group: "写作", label: "备注", type: "longtext", span: 2 },
];

export function presetToField(p) {
  const f = { id: p.id, label: p.label, type: p.type };
  for (const k of ["required", "placeholder", "hint", "span", "suggestions", "options", "default", "unit", "min", "max", "aspect", "precision", "formula", "multiple", "labeled", "target", "preset", "max", "showInGalleryNote", "hideInView", "hideLabel", "layout", "rows"]) {
    if (p[k] !== undefined) f[k] = (Array.isArray(p[k]) || (p[k] && typeof p[k] === "object")) ? JSON.parse(JSON.stringify(p[k])) : p[k];
  }
  if (f.span === undefined) f.span = 1;
  return f;
}

export function customTypeId(type) {
  return typeof type === "string" && type.startsWith("x-") ? type.slice(2) : null;
}

export function customFieldType(type) {
  const cid = customTypeId(type);
  if (!cid) return null;
  return (store.fieldTypes || []).find((t) => t.id === cid) || null;
}

export function isKnownFieldType(type) {
  return !!FIELD_TYPE_META[type] || !!customFieldType(type);
}

export function fieldTypeMeta(type) {
  if (FIELD_TYPE_META[type]) return FIELD_TYPE_META[type];
  const ft = customFieldType(type);
  if (ft) return { label: ft.label || type, desc: ft.description || "自定义拓展字段", group: "custom", short: ft.icon || "拓" };
  const cid = customTypeId(type);
  if (cid) return { label: cid, desc: "拓展字段类型尚未安装", group: "custom", short: "?" };
  return { label: type, desc: "", group: "other", short: "?" };
}

export function newFieldOfType(type, id) {
  const meta = fieldTypeMeta(type);
  const f = { id, label: meta.label, type };
  if (type === "title") { f.span = 2; f.required = true; f.placeholder = "给这个条目起个标题"; }
  if (type === "display") { f.span = 1; f.aspect = "3:4"; }
  if (type === "novel") { f.span = 2; f.label = "小说"; f.hideLabel = true; }
  if (type === "spacer") { f.span = 2; f.label = "空白"; f.rows = 1; }
  if (customTypeId(type)) {
    const ft = customFieldType(type);
    f.span = ft && Number(ft.span) >= 2 ? 2 : 1;
    f.label = ft ? (ft.label || meta.label) : meta.label;
    if (ft && ft.hasDefault) f.default = JSON.parse(JSON.stringify(ft.default));
    return f;
  }
  if (type === "box") {
    f.label = "CSS 盒"; f.span = 2; f.fields = [];
    f.layout = { columns: 2, gap: 16, padding: 16, background: "", border: true, radius: 12, showLabel: false };
  }
  if (type === "select" || type === "multiselect") f.options = [];
  if (type === "multiselect") { f.suggestions = []; }
  if (type === "number") { f.unit = ""; }
  if (type === "rating") f.max = 5;
  if (type === "image") f.aspect = "3:4";
  if (type === "relation") { f.target = ""; f.multiple = true; f.labeled = false; }
  if (type === "formula") f.formula = "";
  if (type === "repeater") f.subfields = [{ id: "item", label: "内容", type: "text" }];
  if (type === "table") f.columns = ["列 1", "列 2"];
  if (type === "note") f.text = "在这里写一条提示。";
  if (type === "section") f.span = 2;
  if (["longtext", "richtext", "gallery", "repeater", "table", "image", "file", "audio", "note"].includes(type)) f.span = 2;
  return f;
}

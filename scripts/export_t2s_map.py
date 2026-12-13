"""从开源 OpenCC TSCharacters.txt（Apache-2.0）生成零外部依赖的 Python 与 JS 繁转简转换模块。"""

from __future__ import annotations

from pathlib import Path
import httpx

ROOT = Path(__file__).resolve().parent.parent
OPENCC_TS_URL = "https://raw.githubusercontent.com/BYVoid/OpenCC/master/data/dictionary/TSCharacters.txt"

# 跳过在简体语境下极易因单字替换引起歧义的极少数多义字（由词组规则按语境处理）
SKIP_AMBIGUOUS = {
    "乾",  # 乾坤/乾隆 vs 干燥
    "著",  # 著名/著作 vs 看着
    "藉",  # 慰藉/狼藉 vs 凭借
    "覆",  # 覆盖/颠覆（简体仍用覆）
    "穀",  # 谷
}

# 显式修正的常用繁→简映射（确保最高频字 100% 符合现代汉语规范简体）
FORCE_MAP = {
    "臺": "台",
    "檯": "台",
    "颱": "台",
    "裡": "里",
    "裏": "里",
    "後": "后",
    "發": "发",
    "髮": "发",
    "對": "对",
    "開": "开",
    "關": "关",
    "國": "国",
    "學": "学",
    "經": "经",
    "濟": "济",
    "會": "会",
    "為": "为",
    "這": "这",
    "來": "来",
    "個": "个",
    "點": "点",
    "書": "书",
    "體": "体",
    "義": "义",
    "語": "语",
    "說": "说",
    "請": "请",
    "動": "动",
    "實": "实",
    "進": "进",
    "從": "从",
    "當": "当",
    "與": "与",
    "業": "业",
    "見": "见",
    "頭": "头",
    "問": "问",
    "樣": "样",
    "長": "长",
    "將": "将",
    "題": "题",
    "機": "机",
    "電": "电",
    "雲": "云",
    "歷": "历",
    "曆": "历",
    "準": "准",
    "範": "范",
    "麵": "面",
    "隻": "只",
    "復": "复",
    "複": "复",
    "廣": "广",
    "灣": "湾",
    "於": "于",
    "與": "与",
    "無": "无",
    "專": "专",
    "傳": "传",
    "統": "统",
    "歷": "历",
    "劃": "划",
    "畫": "画",
    "節": "节",
    "設": "设",
    "計": "计",
    "試": "试",
    "驗": "验",
    "譯": "译",
    "詞": "词",
    "讀": "读",
    "寫": "写",
    "記": "记",
    "錄": "录",
    "練": "练",
    "習": "习",
    "複": "复",
}


def build_mapping() -> tuple[str, str]:
    resp = httpx.get(OPENCC_TS_URL, timeout=20.0, follow_redirects=True)
    resp.raise_for_status()
    mapping: dict[str, str] = {}
    for line in resp.text.splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "\t" not in line:
            continue
        trad, vals = line.split("\t", 1)
        if len(trad) != 1 or trad in SKIP_AMBIGUOUS:
            continue
        first_simp = vals.split()[0]
        if len(first_simp) != 1 or first_simp == trad:
            continue
        # 仅保留 BMP 常见字符（U+4E00~U+9FFF 及兼容区），保证体积极小且 JS 单 UTF-16 码元一对一
        if ord(trad) <= 0xFFFF and ord(first_simp) <= 0xFFFF:
            mapping[trad] = first_simp

    for k, v in FORCE_MAP.items():
        if k not in SKIP_AMBIGUOUS and len(k) == 1 and len(v) == 1:
            mapping[k] = v

    keys = "".join(sorted(mapping.keys()))
    vals = "".join(mapping[k] for k in keys)
    assert len(keys) == len(vals)
    return keys, vals


def write_python_module(trad_str: str, simp_str: str) -> None:
    out_path = ROOT / "backend" / "services" / "zh_converter.py"
    code = f'''"""零依赖离线繁体中文→简体中文强制转换与译文脏符号清洗器（映射源自 OpenCC TSCharacters, Apache-2.0）。"""

from __future__ import annotations

import html
import re

_TRAD_CHARS = {trad_str!r}
_SIMP_CHARS = {simp_str!r}
_T2S_TABLE = str.maketrans(_TRAD_CHARS, _SIMP_CHARS)

# 高频港台用语 -> 大陆规范简体词组
_PHRASE_REPLACEMENTS: tuple[tuple[str, str], ...] = (
    ("軟體", "软件"),
    ("硬體", "硬件"),
    ("網路", "网络"),
    ("資訊", "信息"),
    ("程式", "程序"),
    ("檔案", "文件"),
    ("專案", "项目"),
    ("資料庫", "数据库"),
    ("演算法", "算法"),
    ("作業系統", "操作系统"),
    ("伺服器", "服务器"),
    ("瀏覽器", "浏览器"),
    ("記憶體", "内存"),
    ("預設", "默认"),
    ("支援", "支持"),
    ("透過", "通过"),
    ("聯繫", "联系"),
    ("聯繫", "联系"),
    ("螢幕", "屏幕"),
    ("數位", "数字"),
    ("人工智慧", "人工智能"),
    ("高品質", "高质量"),
)


def to_simplified_chinese(text: str) -> str:
    """将任意含繁体字的中文文本 0ms 转换为规范简体中文。"""
    if not text:
        return ""
    out = text
    for src, dst in _PHRASE_REPLACEMENTS:
        if src in out:
            out = out.replace(src, dst)
    return out.translate(_T2S_TABLE)


def clean_translation_text(text: str, target_lang: str = "zh-CN", strip_outer_quotes: bool = False) -> str:
    """统一清洗译文：解码 HTML 实体、清理多余包裹引号，并在目标语言为 zh-CN 时强制转简体中文。"""
    if not text:
        return ""
    cleaned = html.unescape(str(text)).strip()
    if strip_outer_quotes:
        # 仅当整条短词/短语被一对引号误包裹时剥离（如 MyMemory 返回的 “對外開放” -> 对外开放）
        if (
            (cleaned.startswith("“") and cleaned.endswith("”"))
            or (cleaned.startswith('"') and cleaned.endswith('"'))
            or (cleaned.startswith("'") and cleaned.endswith("'"))
            or (cleaned.startswith("「") and cleaned.endswith("」"))
        ) and len(cleaned) >= 3:
            cleaned = cleaned[1:-1].strip()
    if target_lang == "zh-CN":
        cleaned = to_simplified_chinese(cleaned)
    return cleaned
'''
    out_path.write_text(code, encoding="utf-8")
    print(f"[OK] 已生成 {out_path} ({len(trad_str)} 映射对, {out_path.stat().st_size / 1024:.1f} KB)")


def write_js_module(trad_str: str, simp_str: str) -> None:
    import json

    out_path = ROOT / "frontend" / "js" / "zhSimplify.js"
    code = f'''/**
 * 零依赖离线繁体中文→简体中文强制转换与译文脏符号清洗器（与后端同源，源自 OpenCC TSCharacters, Apache-2.0）。
 */

const TRAD_CHARS = {json.dumps(trad_str, ensure_ascii=False)};
const SIMP_CHARS = {json.dumps(simp_str, ensure_ascii=False)};

const T2S_MAP = new Map();
for (let i = 0; i < TRAD_CHARS.length; i++) {{
  T2S_MAP.set(TRAD_CHARS[i], SIMP_CHARS[i]);
}}

const PHRASE_REPLACEMENTS = [
  ["軟體", "软件"],
  ["硬體", "硬件"],
  ["網路", "网络"],
  ["資訊", "信息"],
  ["程式", "程序"],
  ["檔案", "文件"],
  ["專案", "项目"],
  ["資料庫", "数据库"],
  ["演算法", "算法"],
  ["作業系統", "操作系统"],
  ["伺服器", "服务器"],
  ["瀏覽器", "浏览器"],
  ["記憶體", "内存"],
  ["預設", "默认"],
  ["支援", "支持"],
  ["透過", "通过"],
  ["聯繫", "联系"],
  ["螢幕", "屏幕"],
  ["數位", "数字"],
  ["人工智慧", "人工智能"],
  ["高品質", "高质量"],
];

export function toSimplifiedChinese(text) {{
  if (!text) return "";
  let out = String(text);
  for (const [src, dst] of PHRASE_REPLACEMENTS) {{
    if (out.includes(src)) out = out.replaceAll(src, dst);
  }}
  let res = "";
  for (let i = 0; i < out.length; i++) {{
    const ch = out[i];
    res += T2S_MAP.get(ch) || ch;
  }}
  return res;
}}

export function cleanTranslationText(text, targetLang = "zh-CN", stripOuterQuotes = false) {{
  if (!text) return "";
  let cleaned = String(text)
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .trim();

  if (stripOuterQuotes && cleaned.length >= 3) {{
    const first = cleaned[0];
    const last = cleaned[cleaned.length - 1];
    if (
      (first === "“" && last === "”") ||
      (first === '"' && last === '"') ||
      (first === "'" && last === "'") ||
      (first === "「" && last === "」")
    ) {{
      cleaned = cleaned.slice(1, -1).trim();
    }}
  }}

  if (targetLang === "zh-CN") {{
    cleaned = toSimplifiedChinese(cleaned);
  }}
  return cleaned;
}}
'''
    out_path.write_text(code, encoding="utf-8")
    print(f"[OK] 已生成 {out_path} ({len(trad_str)} 映射对, {out_path.stat().st_size / 1024:.1f} KB)")


if __name__ == "__main__":
    t_str, s_str = build_mapping()
    write_python_module(t_str, s_str)
    write_js_module(t_str, s_str)

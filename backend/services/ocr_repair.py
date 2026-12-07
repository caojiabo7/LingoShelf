"""基于本地 31k 离线词典的 OCR PDF 断词重构引擎（同步服务 PDF 原版点词层与流式正文）。

针对扫描双层 PDF 中常见的窄字符（i / l）后误插空格导致的断词（如：
`Chi nese`、`Pol i ti cal`、`bri l l i ant`、`Republ i c`、`terri tory`、`mi dpoi nt`、`Bei j i ng`、`i n`），
结合 31,313 词本地词典 O(1) 校验、英文词形/英美拼写还原、多段（2~6 段）最长合法词合并，
以及专有名词 `i/l` 断词兜底规则，在绝不误粘正常词（如 `From north`、`from the`、`in to`）的前提下，
精准还原完整英文单词及其合并外接矩形。
"""

from __future__ import annotations

import re
from typing import Any, Optional

from backend.db.database import get_db

# 仅允许这些高频真实 2 字母词作为 2 字母合并结果（防止冷门缩写如 al/li/ti/mi 误合）
VALID_2_LETTER_WORDS = frozenset({
    "in", "is", "it", "if", "of", "on", "to", "at", "by", "as", "an", "or",
    "be", "we", "he", "me", "my", "no", "so", "up", "us", "do", "go", "am",
    "pm", "ok", "oh", "hi", "ad", "id", "uk", "un", "tv", "pc", "ai", "vs",
})

# 高频独立完整词与常见中国/世界专有名词补充（确保即使词库精简或大小写不同也能秒认）
EXTRA_KNOWN_WORDS = frozenset({
    "a", "i", "the", "and", "for", "are", "but", "not", "you", "all", "can",
    "her", "was", "one", "our", "out", "its", "has", "had", "did", "his",
    "china", "chinese", "beijing", "beiping", "shanghai", "taiwan", "asia",
    "asian", "pacific", "russia", "canada", "india", "japan", "korea", "ming",
    "qing", "han", "tang", "song", "yuan", "zhou", "shang", "xia", "prc", "cpc",
    "cppcc", "bohai", "diaoyu", "nansha", "pamir", "heilongjiang", "wusulijiang",
    "badaling", "mohe", "zengmu", "confucianism", "taoism", "daoism", "buddhism",
    "kilometres", "kilometre", "centres", "centre", "honour", "colour", "colours",
    "symbolises", "symbolise", "neighbouring", "neighbours", "neighbour",
    "southernmost", "northernmost", "easternmost", "westernmost", "midpoint",
})

# 常见独立短词：本身已合法，防止被贪心吞并进错误组合（如 `a l and` 里的 `a`）
PROTECTED_STANDALONE_WORDS = frozenset({
    "a", "the", "an", "in", "on", "at", "to", "of", "for", "by", "as", "is",
    "it", "its", "be", "or", "and", "but", "not", "from", "with", "that",
    "this", "his", "her", "our", "all", "one", "two", "has", "had", "was",
    "were", "are", "can", "may", "will", "into", "over", "under", "about",
})

_WORD_SET_CACHE: Optional[frozenset[str]] = None
_WORD_SET_COUNT: int = 0

_TRAILING_PUNCT_RE = re.compile(r"^([\"'“(（\[]*)(.*?)([.,;:!?\"'”’）)\]]*)$")
_HARD_BREAK_END_RE = re.compile(r"[.,;:!?)\]）”。！？；：]$")
_ALPHA_FRAGMENT_RE = re.compile(r"^[A-Za-z][A-Za-z'’-]*$")


def get_known_word_set(force_reload: bool = False) -> frozenset[str]:
    """懒加载本地 SQLite 31k 词表为内存 frozenset（O(1) 毫秒级查询）。"""
    global _WORD_SET_CACHE, _WORD_SET_COUNT
    if _WORD_SET_CACHE is not None and not force_reload and _WORD_SET_COUNT >= 1000:
        return _WORD_SET_CACHE

    words: set[str] = set(EXTRA_KNOWN_WORDS) | set(VALID_2_LETTER_WORDS)
    try:
        with get_db() as conn:
            rows = conn.execute("SELECT word FROM local_dict").fetchall()
            for r in rows:
                w = (r["word"] or "").strip().lower()
                if not w or " " in w:
                    continue
                if len(w) == 1:
                    continue
                if len(w) == 2 and w not in VALID_2_LETTER_WORDS:
                    continue
                words.add(w)
            _WORD_SET_COUNT = len(rows)
    except Exception:
        pass

    _WORD_SET_CACHE = frozenset(words)
    return _WORD_SET_CACHE


def _strip_edge_punct(token: str) -> tuple[str, str, str]:
    m = _TRAILING_PUNCT_RE.match(token)
    if not m:
        return "", token, ""
    return m.group(1), m.group(2), m.group(3)


def is_valid_english_word(raw_token: str, known_set: Optional[frozenset[str]] = None) -> bool:
    """判断词（含常见屈折变化、英式拼写、所有格与连字符复合词）是否为合法英文单词。"""
    if known_set is None:
        known_set = get_known_word_set()

    _, core, _ = _strip_edge_punct(raw_token.strip())
    if not core:
        return False

    # 单独大写 I 与 a/A 合法；单独小写 i / l 等永远视为 OCR 断词碎片
    if len(core) == 1:
        return core in ("a", "A", "I")

    # 连字符复合词（如 opening-up, best-preserved, five-star）按段校验
    if "-" in core:
        parts = [p for p in core.split("-") if p]
        if len(parts) >= 2 and all(is_valid_english_word(p, known_set) for p in parts):
            return True

    # 剥离所有格 's / ’s / s'
    norm = core.replace("’", "'")
    if norm.lower().endswith("'s") and len(norm) > 2:
        norm = norm[:-2]
    elif norm.lower().endswith("'") and len(norm) > 2:
        norm = norm[:-1]

    lower = norm.lower()
    if len(lower) == 2:
        return lower in VALID_2_LETTER_WORDS
    if lower in known_set:
        return True

    # 常见屈折变位与英式拼写归一化
    candidates: list[str] = []
    if len(lower) > 3:
        if lower.endswith("ies") and len(lower) > 4:
            candidates.append(lower[:-3] + "y")
        if lower.endswith("ves") and len(lower) > 4:
            candidates.append(lower[:-3] + "f")
            candidates.append(lower[:-3] + "fe")
        if lower.endswith("es"):
            candidates.append(lower[:-2])
        if lower.endswith("s") and not lower.endswith(("ss", "us", "is")):
            candidates.append(lower[:-1])
        if lower.endswith("ied") and len(lower) > 4:
            candidates.append(lower[:-3] + "y")
        if lower.endswith("ed") and len(lower) > 4:
            candidates.append(lower[:-2])
            candidates.append(lower[:-1])
            if len(lower) > 5 and lower[-3] == lower[-4]:
                candidates.append(lower[:-3])
        if lower.endswith("ing") and len(lower) > 5:
            candidates.append(lower[:-3])
            candidates.append(lower[:-3] + "e")
            if len(lower) > 6 and lower[-4] == lower[-5]:
                candidates.append(lower[:-4])
        if lower.endswith("ly") and len(lower) > 4:
            candidates.append(lower[:-2])
            if lower.endswith("ily"):
                candidates.append(lower[:-3] + "y")
        if lower.endswith("er") and len(lower) > 4:
            candidates.append(lower[:-2])
            candidates.append(lower[:-1])
            if len(lower) > 5 and lower[-3] == lower[-4]:
                candidates.append(lower[:-3])
        if lower.endswith("est") and len(lower) > 5:
            candidates.append(lower[:-3])
            candidates.append(lower[:-2])
            if len(lower) > 6 and lower[-4] == lower[-5]:
                candidates.append(lower[:-4])

    # 英式拼写映射（-ise -> -ize, -our -> -or, -re -> -er）
    uk_variants: list[str] = []
    for base in [lower, *candidates]:
        if base.endswith("ise"):
            uk_variants.append(base[:-3] + "ize")
        elif base.endswith("our") and len(base) > 4:
            uk_variants.append(base[:-3] + "or")
        elif base.endswith("re") and len(base) > 4:
            uk_variants.append(base[:-2] + "er")

    for c in candidates + uk_variants:
        if len(c) >= 3 and c in known_set:
            return True

    return False


def _can_join_sequence(
    seg_texts: list[str],
    known_set: frozenset[str],
    next_after_first_is_valid_merge: bool,
    rule_mode: str = "dict",
) -> bool:
    """判断一段连续的 2~6 个词块是否应当合并为同一个完整英文词。
    rule_mode:
      - 'dict': 仅检查规则 A（31k 词典强命中），优先执行，防止吞并后续独立词
      - 'il_fallback': 仅检查规则 B（专有名词 / 拼音 i,l 断词兜底）
    """
    if len(seg_texts) < 2:
        return False

    # 除最后一段外，任何前段末尾都不能是句末/分句标点（如 south, / China. / (PRC)）
    for t in seg_texts[:-1]:
        if _HARD_BREAK_END_RE.search(t):
            return False

    # 除首段外，后续段不能以左引号/左括号开头
    for t in seg_texts[1:]:
        if re.match(r"^[\"'(（\[]", t):
            return False

    # 处理末段紧贴左括号的情形（如 `Chi` + `na(PRC)` -> 仅拿 `na` 参与拼词校验）
    last_seg = seg_texts[-1]
    paren_idx = last_seg.find("(")
    if paren_idx > 0:
        last_check = last_seg[:paren_idx]
    else:
        last_check = last_seg
    check_segs = [*seg_texts[:-1], last_check]

    _, core0, _ = _strip_edge_punct(check_segs[0])
    joined_full = "".join(check_segs)
    _, joined_core, _ = _strip_edge_punct(joined_full)

    if not joined_core or not re.fullmatch(r"[A-Za-z][A-Za-z'’-]*", joined_core):
        return False

    # 除首段外，后续段如果以大写字母开头，不跨词合并
    for t in check_segs[1:]:
        if t and t[0].isupper():
            return False

    # 如果每个片段本身都是合法英文完整词，绝不误合并（防 From+north、in+to、of+the 等）
    each_valid = [is_valid_english_word(t, known_set) for t in check_segs]
    if all(each_valid):
        return False

    # 如果首段本身是高频独立完整词（如 a / the / of），且第二段之后可以自成合法词，禁止吞掉首段
    if core0.lower() in PROTECTED_STANDALONE_WORDS and next_after_first_is_valid_merge:
        return False

    if rule_mode == "dict":
        return is_valid_english_word(joined_core, known_set)

    # 规则 B（专有名词 / 拼音 i/l 断词兜底，如 Bei+j+i+ng, Hei+l+ongj+i+ang, Badal+i+ng）：
    # 严禁吞并已经是完整合法词的末段（防止 capital+of / educational+heart / capital+cities 误粘）
    if each_valid[-1]:
        return False
    all_prev_end_il = all(
        re.search(r"[il]$", t) is not None and not is_valid_english_word(t, known_set)
        for t in check_segs[:-1]
    )
    if all_prev_end_il and len(joined_core) >= 4:
        if any(len(_strip_edge_punct(t)[1]) >= 2 for t in check_segs):
            return True

    return False


def _merge_line_items(
    items: list[dict[str, Any]],
    known_set: frozenset[str],
    has_coords: bool = True,
) -> list[dict[str, Any]]:
    """对同一行按从左到右排列的词项执行两阶段贪心合并：先全窗口匹配 31k 词典（规则 A），再兜底专有名词（规则 B）。"""
    n = len(items)
    if n <= 1:
        return items

    result: list[dict[str, Any]] = []
    i = 0
    while i < n:
        matched_k = 1
        max_k = min(6, n - i)

        # 检查从 i+1 开始能否自成合法合并（用于保护 `a l and` 里的独立词 `a`）
        next_can_merge = False
        if i + 2 <= n:
            for nk in range(min(5, n - (i + 1)), 1, -1):
                sub_texts = [items[j]["text"] for j in range(i + 1, i + 1 + nk)]
                if _can_join_sequence(sub_texts, known_set, False, "dict"):
                    next_can_merge = True
                    break

        # 阶段 1 优先全窗口匹配词典（规则 A）；阶段 2 再尝试专有名词 i/l 兜底（规则 B）
        for mode in ("dict", "il_fallback"):
            for k in range(max_k, 1, -1):
                window = items[i : i + k]
                if has_coords:
                    geo_ok = True
                    for j in range(k - 1):
                        a, b = window[j], window[j + 1]
                        line_h = max(a["y1"] - a["y0"], b["y1"] - b["y0"], 4.0)
                        avg_cw = max(
                            (a["x1"] - a["x0"]) / max(len(a["text"]), 1),
                            (b["x1"] - b["x0"]) / max(len(b["text"]), 1),
                            line_h * 0.3,
                        )
                        gap = b["x0"] - a["x1"]
                        if gap > max(avg_cw * 1.8, line_h * 0.65) or gap < -avg_cw * 1.5:
                            geo_ok = False
                            break
                    if not geo_ok:
                        continue

                seg_texts = [w["text"] for w in window]
                if _can_join_sequence(seg_texts, known_set, next_can_merge, mode):
                    matched_k = k
                    break
            if matched_k > 1:
                break

        if matched_k > 1:
            window = items[i : i + matched_k]
            merged = dict(window[0])
            merged["text"] = "".join(w["text"] for w in window)
            if has_coords:
                merged["x0"] = min(w["x0"] for w in window)
                merged["y0"] = min(w["y0"] for w in window)
                merged["x1"] = max(w["x1"] for w in window)
                merged["y1"] = max(w["y1"] for w in window)
            result.append(merged)
            i += matched_k
        else:
            result.append(items[i])
            i += 1

    return result


def repair_ocr_word_boxes(
    raw_words: list[tuple[Any, ...]],
    known_set: Optional[frozenset[str]] = None,
) -> list[dict[str, Any]]:
    """
    接收 PyMuPDF `page.get_text("words")` 输出的元组列表 `(x0, y0, x1, y1, text, block_no, line_no, word_no)`，
    按行执行 31k 词典驱动的 OCR 断词合并，返回合并后的词框列表。
    """
    if known_set is None:
        known_set = get_known_word_set()

    # 按 (block_no, line_no) 分组并在行内按 x0 排序
    by_line: dict[tuple[int, int], list[dict[str, Any]]] = {}
    order: list[tuple[int, int]] = []
    for w in raw_words:
        x0, y0, x1, y1, text, block_no, line_no, _word_no = w
        clean = str(text).strip()
        if not clean:
            continue
        key = (int(block_no), int(line_no))
        if key not in by_line:
            by_line[key] = []
            order.append(key)
        by_line[key].append(
            {
                "x0": float(x0),
                "y0": float(y0),
                "x1": float(x1),
                "y1": float(y1),
                "text": clean,
                "block_no": int(block_no),
                "line_no": int(line_no),
            }
        )

    out: list[dict[str, Any]] = []
    for key in order:
        line_items = sorted(by_line[key], key=lambda item: item["x0"])
        out.extend(_merge_line_items(line_items, known_set, has_coords=True))
    return out


def repair_ocr_line_text(text: str, known_set: Optional[frozenset[str]] = None) -> str:
    """对一行或一段纯文本执行同构 OCR 断词修复（用于 PDF 流式正文与上下文句子清洗）。"""
    if not text or " " not in text:
        return text
    if known_set is None:
        known_set = get_known_word_set()

    # 先修复明显孤立的撇号/缩写断词如 `Peopl e' s` -> 交给词表引擎处理，同时修复数字小数 `9. 6` -> `9.6`
    cleaned = re.sub(r"(\d)\.\s+(\d)", r"\1.\2", text)
    # 括号内侧冗余空格 `( PRC)` -> `(PRC)`
    cleaned = re.sub(r"\(\s+([A-Za-z0-9])", r"(\1", cleaned)
    cleaned = re.sub(r"([A-Za-z0-9])\s+\)", r"\1)", cleaned)

    tokens = cleaned.split()
    if len(tokens) <= 1:
        return cleaned

    items = [{"text": tk} for tk in tokens]
    merged = _merge_line_items(items, known_set, has_coords=False)
    out = " ".join(it["text"] for it in merged)
    # 清理中文标点或逗号前的多余空格（如 `cul tural ,` -> `cultural,`）
    out = re.sub(r"\s+([,.;:!?])", r"\1", out)
    return out

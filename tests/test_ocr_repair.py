"""测试基于 31k 离线词典的 OCR PDF 多段断词重构引擎与原地重解析接口。"""

from __future__ import annotations

from backend.db.database import init_db
from backend.services.local_dict import ensure_builtin_core_dict
from backend.services.ocr_repair import repair_ocr_line_text, repair_ocr_word_boxes


def test_ocr_line_repair_real_chinese_culture_samples():
    init_db()
    ensure_builtin_core_dict()

    # 来自《中国文化概况》第 10、12 页的真实 OCR 断词文本
    s1 = (
        "The Chi nese cel ebrate 1 October as the Nati onal Day "
        "i n honour of the foundi ng of the Peopl e' s Republ i c of Chi na( PRC) on 1 October 1949."
    )
    out1 = repair_ocr_line_text(s1)
    assert "The Chinese celebrate 1 October as the National Day" in out1
    assert "in honour of the founding of the People's Republic of China (PRC)" in out1

    s2 = (
        "On 27 September 1949, the Fi rst Pl enary Sessi on of the Chi nese "
        "Peopl e' s Pol i ti cal Consul tati ve Conference approved the proposal "
        "for usi ng the red fi ve-star fl ag."
    )
    out2 = repair_ocr_line_text(s2)
    assert "First Plenary Session of the Chinese People's Political Consultative Conference" in out2
    assert "for using the red five-star flag." in out2

    s3 = (
        "Bei j i ng i s not onl y the nati on' s pol i ti cal centre, but al so serves as i ts "
        "economi c, sci enti fi c, cul tural , and educati onal heart. As one of the "
        "famous anci ent capi tal ci ti es i n Chi na, l i ke the Forbi dden Ci ty, "
        "the l argest and best-preserved col l ecti on of anci ent bui l di ngs i n Chi na;"
    )
    out3 = repair_ocr_line_text(s3)
    assert "Beijing is not only the nation's political centre, but also serves as its" in out3
    assert "economic, scientific, cultural, and educational heart." in out3
    assert "ancient capital cities in China, like the Forbidden City," in out3
    assert "the largest and best-preserved collection of ancient buildings in China;" in out3

    s4 = (
        "From north to south, the terri tory of Chi na stretches from the mi dpoi nt "
        "of the Hei l ongj i ang Ri ver, north of the town of Mohe, to the Nansha I sl ands."
    )
    out4 = repair_ocr_line_text(s4)
    assert "From north to south, the territory of China stretches from the midpoint" in out4
    assert "of the Heilongjiang River," in out4
    assert "to the Nansha Islands." in out4

    s5 = "the PRC has a l and area of about 9. 6 mi l l i on square ki l ometres, the gol den bri l l i ant rays."
    out5 = repair_ocr_line_text(s5)
    assert "has a land area of about 9.6 million square kilometres" in out5
    assert "golden brilliant rays." in out5


def test_ocr_word_boxes_merge_and_preserve_real_boundaries():
    init_db()
    ensure_builtin_core_dict()

    # 模拟真实 PDF 第 12 页一行的 PyMuPDF words 元组（包含真词窄距 1.25pt 与 OCR 假空格 2.11pt）
    raw_words = [
        (161.00, 361.33, 181.37, 380.93, "From", 9, 0, 0),
        (182.62, 361.33, 204.72, 380.93, "north", 9, 0, 1),
        (208.56, 361.33, 217.96, 380.93, "to", 9, 0, 2),
        (221.54, 361.33, 245.44, 380.93, "south,", 9, 0, 3),
        (251.80, 361.33, 265.25, 380.93, "the", 9, 0, 4),
        (269.10, 361.33, 288.61, 380.93, "terri", 9, 0, 5),
        (290.72, 361.33, 307.98, 380.93, "tory", 9, 0, 6),
        (312.34, 361.33, 319.89, 380.93, "of", 9, 0, 7),
        (325.31, 361.33, 336.17, 380.93, "Chi", 9, 0, 8),
        (338.28, 361.33, 347.44, 380.93, "na", 9, 0, 9),
        (351.25, 361.33, 390.21, 380.93, "stretches", 9, 0, 10),
        (394.49, 361.33, 414.86, 380.93, "from", 9, 0, 11),
        (416.11, 361.33, 429.56, 380.93, "the", 9, 0, 12),
        (433.41, 361.33, 440.80, 380.93, "mi", 9, 0, 13),
        (442.06, 361.33, 457.24, 380.93, "dpoi", 9, 0, 14),
        (459.35, 361.33, 466.75, 380.93, "nt", 9, 0, 15),
    ]

    repaired = repair_ocr_word_boxes(raw_words)
    texts = [item["text"] for item in repaired]
    assert texts == [
        "From", "north", "to", "south,", "the", "territory", "of",
        "China", "stretches", "from", "the", "midpoint",
    ]

    # 验证合并后的外接矩形精准覆盖原始起止区间
    terr = next(it for it in repaired if it["text"] == "territory")
    assert terr["x0"] == 269.10 and terr["x1"] == 307.98
    midp = next(it for it in repaired if it["text"] == "midpoint")
    assert midp["x0"] == 433.41 and midp["x1"] == 466.75


def test_ocr_glued_words_brackets_hyphens_and_fuzzy_spell_fix():
    from backend.services.local_dict import lookup_local_dict
    from backend.services.ocr_repair import suggest_ocr_spelling_fix

    init_db()
    ensure_builtin_core_dict()

    # 1. 粘连词、左括号、数字+字母与连字符续词
    repaired_line = repair_ocr_line_text(
        "On4 May1919arevol utionary movement wasfirst launched aboutan 18June promulgati on( of Qinghai-Ti bet."
    )
    assert "On 4" in repaired_line
    assert "May 1919" in repaired_line
    assert "was first" in repaired_line
    assert "about an" in repaired_line
    assert "18 June" in repaired_line
    assert "promulgation" in repaired_line
    assert "Qinghai-Tibet." in repaired_line

    # 2. OCR 错字 0ms 模糊纠错
    assert suggest_ocr_spelling_fix("Pacifc") == "Pacific"
    assert suggest_ocr_spelling_fix("berween") == "between"
    assert suggest_ocr_spelling_fix("Overvicw") == "Overview"

    hit = lookup_local_dict("Pacifc")
    assert hit is not None
    assert hit["word"] == "Pacific"
    assert hit.get("ocr_corrected_from") == "Pacifc"
    assert "太平洋" in hit["translation"]

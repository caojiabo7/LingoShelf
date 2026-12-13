"""测试离线繁转简转换器、脏引号清洗与历史繁体缓存自动净化。"""

from __future__ import annotations

from backend.db.database import init_db
from backend.services.translator import _get_cached_translation, _make_cache_key, _save_cached_translation
from backend.services.zh_converter import clean_translation_text, to_simplified_chinese


def test_traditional_to_simplified_and_quote_cleaning():
    assert clean_translation_text("“對外開放”", "zh-CN", strip_outer_quotes=True) == "对外开放"
    assert clean_translation_text("&quot;改革開放&quot;", "zh-CN", strip_outer_quotes=True) == "改革开放"
    assert to_simplified_chinese("臺灣經濟與軟體網路資訊發展") == "台湾经济与软件网络信息发展"
    # 目标语言为繁体时保持原样
    assert clean_translation_text("對外開放", "zh-TW", strip_outer_quotes=True) == "對外開放"


def test_old_traditional_cache_is_auto_purified_on_read():
    init_db()
    key = _make_cache_key("word", "en", "zh-CN", "free_v2", "test-trad-cache-word")
    _save_cached_translation(
        key,
        "word",
        "en",
        "zh-CN",
        "free",
        {
            "word": "test-trad-cache-word",
            "translation": "“對外開放與經濟體制”",
            "context_meaning": "“對外開放”",
            "tip": "高品質資訊",
            "engine": "free",
        },
    )
    loaded = _get_cached_translation(key, target_lang="zh-CN", is_word=True)
    assert loaded is not None
    assert loaded["translation"] == "对外开放与经济体制"
    assert loaded["context_meaning"] == "对外开放"
    assert loaded["tip"] == "高质量信息"

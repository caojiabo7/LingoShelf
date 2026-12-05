"""SM-2 间隔重复算法与多格式导出器单元测试。"""

from __future__ import annotations

from datetime import datetime, timezone

from backend.services.exporter import (
    export_json,
    export_sentences_anki_csv,
    export_sentences_markdown,
    export_vocab_anki_csv,
    export_vocab_markdown,
)
from backend.services.sm2 import compute_sm2


def test_sm2_progression_and_reset():
    now = datetime(2026, 12, 4, 12, 0, 0, tzinfo=timezone.utc)

    # 首次评「良好 (3)」-> 1 天
    r1 = compute_sm2(rating=3, repetitions=0, interval_days=0, ease_factor=2.5, now=now)
    assert r1.repetitions == 1
    assert r1.interval_days == 1
    assert r1.next_review_at.startswith("2026-12-05")

    # 第二次评「良好 (3)」-> 6 天
    r2 = compute_sm2(rating=3, repetitions=r1.repetitions, interval_days=r1.interval_days, ease_factor=r1.ease_factor, now=now)
    assert r2.repetitions == 2
    assert r2.interval_days == 6

    # 第三次评「轻松 (4)」-> 间隔大幅增长，EF 上升
    r3 = compute_sm2(rating=4, repetitions=r2.repetitions, interval_days=r2.interval_days, ease_factor=r2.ease_factor, now=now)
    assert r3.repetitions == 3
    assert r3.interval_days > 6
    assert r3.ease_factor >= r2.ease_factor

    # 评「忘记 (1)」-> 重复次数归零，10 分钟后重试
    r_forget = compute_sm2(rating=1, repetitions=r3.repetitions, interval_days=r3.interval_days, ease_factor=r3.ease_factor, now=now)
    assert r_forget.repetitions == 0
    assert r_forget.next_review_at == "2026-12-04 12:10:00"


def test_exporters():
    vocab = [
        {
            "word": "falsifiability",
            "phonetic": "/ˌfɔːlsɪfaɪəˈbɪləti/",
            "pos": "n.",
            "context_meaning": "可证伪性",
            "source_sentence": "Popper emphasized falsifiability in science.",
            "book_title": "Academic Reading",
            "chapter_index": 0,
            "note": "科学哲学核心词",
            "tags": "学术,哲学",
        }
    ]
    csv_out = export_vocab_anki_csv(vocab)
    assert csv_out.startswith("\ufeffWord,Phonetic,Meaning")
    assert "falsifiability" in csv_out
    assert "可证伪性" in csv_out

    md_out = export_vocab_markdown(vocab)
    assert "# LingoShelf 生词本导出" in md_out
    assert "falsifiability" in md_out

    sentences = [
        {
            "original_text": "You see, but you do not observe.",
            "translated_text": "你只是在看，而没有在观察。",
            "grammar_notes": "see 与 observe 的语义对比",
            "book_title": "Sherlock Holmes",
            "chapter_index": 1,
            "tags": "经典台词",
        }
    ]
    s_csv = export_sentences_anki_csv(sentences)
    assert "You see, but you do not observe." in s_csv
    s_md = export_sentences_markdown(sentences)
    assert "你只是在看，而没有在观察。" in s_md
    assert "Sherlock Holmes" in export_json(sentences)

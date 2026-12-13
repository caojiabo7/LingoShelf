"""电子书解析器与精准分句单元测试。"""

from __future__ import annotations

from pathlib import Path

from backend.services.book_parser import (
    _merge_pdf_text_blocks,
    _truncate_at_word_boundary,
    parse_book_file,
    split_sentences,
)
from backend.services.pdf_renderer import extract_pdf_page_layout, render_pdf_page_png
from backend.services.seed_service import _build_sample_epub, _build_sample_markdown, _build_sample_pdf


def test_split_sentences_preserves_abbreviations_and_decimals():
    text = (
        "Dr. Watson met Mr. Holmes at 3.14 p.m. in the U.S. embassy. "
        "Did he notice the clue? Yes, e.g. the muddy boots!"
    )
    sents = split_sentences(text)
    assert len(sents) == 3
    assert sents[0].startswith("Dr. Watson")
    assert "3.14" in sents[0]
    assert sents[1] == "Did he notice the clue?"
    assert sents[2].startswith("Yes, e.g.")


def test_parse_txt_and_markdown(tmp_path: Path):
    txt_file = tmp_path / "story.txt"
    txt_file.write_text(
        "Chapter 1: Dawn\n\nThe sun rose slowly. Birds sang in the trees.\n\n"
        "Chapter 2: Dusk\n\nNight fell across the quiet valley.\n",
        encoding="utf-8",
    )
    parsed_txt = parse_book_file(txt_file, "story.txt")
    assert parsed_txt.format == "txt"
    assert len(parsed_txt.chapters) == 2
    assert parsed_txt.word_count > 10

    md_file = tmp_path / "tech.md"
    _build_sample_markdown(md_file)
    parsed_md = parse_book_file(md_file, "tech.md")
    assert parsed_md.format == "md"
    assert parsed_md.title == "Essays on Modern Computing & Intelligence"
    assert len(parsed_md.chapters) >= 3
    assert parsed_md.word_count > 100


def test_parse_epub_and_pdf(tmp_path: Path, monkeypatch):
    monkeypatch.setattr("backend.config.DATA_DIR", tmp_path)
    monkeypatch.setattr("backend.config.COVERS_DIR", tmp_path / "covers")
    monkeypatch.setattr("backend.config.PDF_CACHE_DIR", tmp_path / "pdf_cache")
    monkeypatch.setattr("backend.config.UPLOADS_DIR", tmp_path / "uploads")

    epub_file = tmp_path / "holmes.epub"
    _build_sample_epub(epub_file)
    parsed_epub = parse_book_file(epub_file, "holmes.epub")
    assert parsed_epub.format == "epub"
    assert "Sherlock Holmes" in parsed_epub.title
    assert parsed_epub.author == "Arthur Conan Doyle"
    assert len(parsed_epub.chapters) == 3

    pdf_file = tmp_path / "academic.pdf"
    _build_sample_pdf(pdf_file)
    parsed_pdf = parse_book_file(pdf_file, "academic.pdf")
    assert parsed_pdf.format == "pdf"
    assert len(parsed_pdf.chapters) == 2
    assert parsed_pdf.word_count > 80

    png_path = render_pdf_page_png(999, pdf_file, 1)
    assert png_path.exists()
    layout = extract_pdf_page_layout(pdf_file, 1)
    assert layout["total_pages"] == 2
    assert len(layout["words"]) > 30
    assert len(layout["blocks"]) >= 2


def test_merge_pdf_text_blocks_and_word_boundary_truncate():
    entries = [
        {"x0": 72, "y0": 60, "x1": 300, "y1": 78, "line_h": 18, "text": "Geography"},
        {"x0": 72, "y0": 100, "x1": 500, "y1": 114, "line_h": 14, "text": "Located in the east of the Asian continent, on the western"},
        {"x0": 72, "y0": 118, "x1": 500, "y1": 132, "line_h": 14, "text": "shore of the Pacific Ocean, China has a vast land area."},
        {"x0": 72, "y0": 165, "x1": 480, "y1": 179, "line_h": 14, "text": "1. How many neighbouring countries does China have?"},
    ]
    items = _merge_pdf_text_blocks(entries)
    assert len(items) == 3
    assert items[0] == ("heading", "Geography")
    assert items[1][0] == "paragraph"
    assert "western shore of the Pacific Ocean" in items[1][1]
    assert items[2][1].startswith("1. How many")

    # 按词边界截断不应把英文单词截成半截
    truncated = _truncate_at_word_boundary("Chapter One Overview of Chinese Culture and Geography", 32)
    assert not truncated.endswith("Chine…")
    assert truncated.endswith("…")
    assert len(truncated) <= 33

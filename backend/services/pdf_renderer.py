"""基于 PyMuPDF 的 PDF 单页渲染与透明文本层坐标提取服务。"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

import fitz  # PyMuPDF

from backend import config
from backend.services.book_parser import normalize_whitespace


def render_pdf_page_png(book_id: int, pdf_path: Path, page_number: int, zoom: float = 2.0) -> Path:
    """渲染指定 PDF 页为高清 PNG 并缓存到 data/pdf_cache/{book_id}/。"""
    config.ensure_data_dirs()
    book_cache_dir = config.PDF_CACHE_DIR / str(book_id)
    book_cache_dir.mkdir(parents=True, exist_ok=True)
    target_png = book_cache_dir / f"page_{page_number}.png"

    if target_png.exists():
        return target_png

    doc = fitz.open(str(pdf_path))
    try:
        if page_number < 1 or page_number > len(doc):
            raise ValueError(f"页码超出范围: {page_number}")
        page = doc[page_number - 1]
        pix = page.get_pixmap(matrix=fitz.Matrix(zoom, zoom), alpha=False)
        pix.save(str(target_png))
        return target_png
    finally:
        doc.close()


def extract_pdf_page_layout(pdf_path: Path, page_number: int) -> dict[str, Any]:
    """提取指定 PDF 页的宽高比与归一化坐标 [0,1] 的可点击单词层和段落块。"""
    doc = fitz.open(str(pdf_path))
    try:
        if page_number < 1 or page_number > len(doc):
            raise ValueError(f"页码超出范围: {page_number}")

        page = doc[page_number - 1]
        rect = page.rect
        width = float(rect.width) or 1.0
        height = float(rect.height) or 1.0

        # 先构建每个文本块的完整文本，方便点词时直接获取所在上下文句子
        blocks = page.get_text("blocks")
        block_text_map: dict[int, str] = {}
        blocks_out: list[dict[str, Any]] = []
        for idx, b in enumerate(blocks):
            if len(b) < 7 or b[6] != 0:
                continue
            block_no = int(b[5])
            text = normalize_whitespace(re.sub(r"-\s*\n\s*", "", str(b[4])).replace("\n", " "))
            if not text:
                continue
            block_text_map[block_no] = text
            blocks_out.append(
                {
                    "block_no": block_no,
                    "x0": round(b[0] / width, 5),
                    "y0": round(b[1] / height, 5),
                    "x1": round(b[2] / width, 5),
                    "y1": round(b[3] / height, 5),
                    "text": text,
                }
            )

        raw_words = page.get_text("words")
        # 先按块/行/横向坐标排序，合并因 PDF 字距异常被拆成单个字母的相邻碎片
        sorted_words = sorted(raw_words, key=lambda w: (int(w[5]), int(w[6]), float(w[0])))
        merged_words: list[list[Any]] = []
        for w in sorted_words:
            x0, y0, x1, y1, text, block_no, line_no, _word_no = w
            clean_text = str(text).strip()
            if not clean_text:
                continue
            if merged_words:
                prev = merged_words[-1]
                same_line = (
                    prev[5] == int(block_no)
                    and prev[6] == int(line_no)
                    and abs((y0 + y1) / 2 - (prev[1] + prev[3]) / 2) <= max(y1 - y0, prev[3] - prev[1], 4.0) * 0.5
                )
                prev_char_w = max((prev[2] - prev[0]) / max(len(prev[4]), 1), (prev[3] - prev[1]) * 0.35, 2.0)
                gap = float(x0) - float(prev[2])
                if (
                    same_line
                    and re.fullmatch(r"[A-Za-z0-9'-]+", prev[4])
                    and re.fullmatch(r"[A-Za-z0-9'-]+", clean_text)
                    and (len(prev[4]) <= 2 or len(clean_text) <= 2)
                    and -prev_char_w * 0.6 <= gap <= prev_char_w * 0.32
                ):
                    prev[0] = min(prev[0], float(x0))
                    prev[1] = min(prev[1], float(y0))
                    prev[2] = max(prev[2], float(x1))
                    prev[3] = max(prev[3], float(y1))
                    prev[4] = prev[4] + clean_text
                    continue
            merged_words.append([float(x0), float(y0), float(x1), float(y1), clean_text, int(block_no), int(line_no)])

        words_out: list[dict[str, Any]] = []
        for x0, y0, x1, y1, clean_text, block_no, _line_no in merged_words:
            words_out.append(
                {
                    "text": clean_text,
                    "x0": round(x0 / width, 5),
                    "y0": round(y0 / height, 5),
                    "x1": round(x1 / width, 5),
                    "y1": round(y1 / height, 5),
                    "block_no": block_no,
                    "context": block_text_map.get(block_no, clean_text),
                }
            )

        return {
            "page_number": page_number,
            "total_pages": len(doc),
            "width": width,
            "height": height,
            "aspect_ratio": round(width / height, 4),
            "words": words_out,
            "blocks": blocks_out,
        }
    finally:
        doc.close()

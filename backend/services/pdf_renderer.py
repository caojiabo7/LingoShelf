"""基于 PyMuPDF 的 PDF 单页渲染与透明文本层坐标提取服务。"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

import fitz  # PyMuPDF

from backend import config
from backend.services.book_parser import normalize_whitespace
from backend.services.ocr_repair import repair_ocr_line_text, repair_ocr_word_boxes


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
            text = repair_ocr_line_text(text)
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
        repaired = repair_ocr_word_boxes(raw_words)

        words_out: list[dict[str, Any]] = []
        for item in repaired:
            # 过滤纯孤立标点（如单独的 "("），避免遮挡正常词点击
            if item["text"] in ("(", ")", "[", "]", "（", "）"):
                continue
            # 温和收紧 OCR 隐藏字体过高的上沿空白，让选框更精准贴合印刷字符
            raw_h = max(item["y1"] - item["y0"], 4.0)
            tight_y0 = item["y0"] + raw_h * 0.14
            tight_y1 = item["y1"] - raw_h * 0.04
            if tight_y1 <= tight_y0:
                tight_y0, tight_y1 = item["y0"], item["y1"]
            words_out.append(
                {
                    "text": item["text"],
                    "x0": round(item["x0"] / width, 5),
                    "y0": round(tight_y0 / height, 5),
                    "x1": round(item["x1"] / width, 5),
                    "y1": round(tight_y1 / height, 5),
                    "block_no": item["block_no"],
                    "context": block_text_map.get(item["block_no"], item["text"]),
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

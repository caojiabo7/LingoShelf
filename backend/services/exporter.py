"""生词本与重点例句库多格式导出器（Anki CSV / Markdown / JSON）。"""

from __future__ import annotations

import csv
import io
import json
from typing import Any

from backend.services.security import sanitize_csv_cell


def export_vocab_anki_csv(items: list[dict[str, Any]]) -> str:
    """导出为可直接导入 Anki 的 UTF-8 BOM CSV 文件（含防 Excel 公式注入转义）。"""
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(["Word", "Phonetic", "Meaning", "ContextSentence", "BookSource", "Note", "Tags"])
    for item in items:
        meaning = item.get("context_meaning") or item.get("translation") or ""
        if item.get("pos"):
            meaning = f"[{item['pos']}] {meaning}"
        writer.writerow(
            [
                sanitize_csv_cell(item.get("word", "")),
                sanitize_csv_cell(item.get("phonetic", "")),
                sanitize_csv_cell(meaning),
                sanitize_csv_cell(item.get("source_sentence", "")),
                sanitize_csv_cell(item.get("book_title", "")),
                sanitize_csv_cell(item.get("note", "")),
                sanitize_csv_cell(item.get("tags", "")),
            ]
        )
    return "\ufeff" + buf.getvalue()


def export_vocab_markdown(items: list[dict[str, Any]]) -> str:
    """导出为易读的 Markdown 生词笔记。"""
    lines = ["# LingoShelf 生词本导出", "", f"共收录 **{len(items)}** 个单词。", ""]
    for idx, item in enumerate(items, 1):
        phonetic = f" `{item['phonetic']}`" if item.get("phonetic") else ""
        pos = f" *({item['pos']})*" if item.get("pos") else ""
        lines.append(f"## {idx}. {item.get('word', '')}{phonetic}{pos}")
        lines.append(f"- **释义**：{item.get('context_meaning') or item.get('translation') or '—'}")
        if item.get("source_sentence"):
            lines.append(f"- **原句**：> {item['source_sentence']}")
        if item.get("book_title"):
            lines.append(f"- **出处**：《{item['book_title']}》 第 {int(item.get('chapter_index', 0)) + 1} 章")
        if item.get("note"):
            lines.append(f"- **笔记**：{item['note']}")
        if item.get("tags"):
            lines.append(f"- **标签**：`{item['tags']}`")
        lines.append("")
    return "\n".join(lines)


def export_sentences_anki_csv(items: list[dict[str, Any]]) -> str:
    """将重点例句导出为 Anki CSV（含防 Excel 公式注入转义）。"""
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(["OriginalSentence", "Translation", "GrammarNotes", "BookSource", "Tags"])
    for item in items:
        writer.writerow(
            [
                sanitize_csv_cell(item.get("original_text", "")),
                sanitize_csv_cell(item.get("translated_text", "")),
                sanitize_csv_cell(item.get("grammar_notes", "")),
                sanitize_csv_cell(item.get("book_title", "")),
                sanitize_csv_cell(item.get("tags", "")),
            ]
        )
    return "\ufeff" + buf.getvalue()


def export_sentences_markdown(items: list[dict[str, Any]]) -> str:
    """将重点例句导出为 Markdown 精读笔记。"""
    lines = ["# LingoShelf 重点例句摘录", "", f"共收录 **{len(items)}** 条重点例句。", ""]
    for idx, item in enumerate(items, 1):
        lines.append(f"## {idx}. {item.get('book_title') or '例句摘录'}")
        lines.append(f"> {item.get('original_text', '')}")
        lines.append("")
        lines.append(f"- **译文**：{item.get('translated_text') or '—'}")
        if item.get("grammar_notes"):
            lines.append(f"- **解析/笔记**：{item['grammar_notes']}")
        if item.get("book_title"):
            lines.append(f"- **出处**：《{item['book_title']}》 第 {int(item.get('chapter_index', 0)) + 1} 章")
        if item.get("tags"):
            lines.append(f"- **标签**：`{item['tags']}`")
        lines.append("")
    return "\n".join(lines)


def export_json(items: list[dict[str, Any]]) -> str:
    """导出为格式化 JSON 备份。"""
    return json.dumps(items, ensure_ascii=False, indent=2)

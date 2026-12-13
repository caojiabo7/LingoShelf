"""多格式电子书解析器（EPUB / TXT / Markdown / PDF）与精准分句工具。"""

from __future__ import annotations

import json
import posixpath
import re
import uuid
import zipfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Optional

import fitz  # PyMuPDF
from lxml import etree, html as lxml_html
from PIL import Image

from backend import config

# 安全 XML 解析器：禁用外部实体解析与网络访问，防范 XXE 与实体膨胀攻击
SAFE_XML_PARSER = etree.XMLParser(
    resolve_entities=False,
    no_network=True,
    dtd_validation=False,
    load_dtd=False,
)

# 英文常见缩写词，避免误判为句尾标点
ABBREVIATIONS = {
    "mr.", "mrs.", "ms.", "dr.", "prof.", "sr.", "jr.", "st.", "vs.", "etc.",
    "e.g.", "i.e.", "u.s.", "u.k.", "u.s.a.", "no.", "fig.", "vol.", "pp.",
    "p.", "ch.", "sec.", "inc.", "ltd.", "co.", "corp.", "jan.", "feb.", "mar.",
    "apr.", "jun.", "jul.", "aug.", "sep.", "sept.", "oct.", "nov.", "dec.",
    "rev.", "gen.", "col.", "lt.", "sgt.", "capt.", "gov.", "pres.", "al.",
    "a.m.", "p.m.", "ph.d.", "b.c.", "a.d.",
}

CHAPTER_HEADING_RE = re.compile(
    r"^\s*(?:chapter|part|book|section|prologue|epilogue|preface)\b.*$"
    r"|^\s*第[零一二三四五六七八九十百千万0-9]+[章节回卷部篇].*$",
    re.IGNORECASE,
)


@dataclass
class ParsedChapter:
    """解析后的单章结构。"""

    chapter_index: int
    title: str
    paragraphs: list[dict[str, Any]]
    page_number: int = 0

    def to_content_json(self) -> str:
        return json.dumps({"paragraphs": self.paragraphs}, ensure_ascii=False)


@dataclass
class ParsedBook:
    """解析后的完整电子书结构。"""

    title: str
    author: str
    description: str
    format: str
    cover_path: str = ""
    word_count: int = 0
    chapters: list[ParsedChapter] = field(default_factory=list)


def normalize_whitespace(text: str) -> str:
    """规范化空白字符，保留单空格。"""
    text = text.replace("\u00a0", " ").replace("\u200b", "")
    return re.sub(r"\s+", " ", text).strip()


def count_words(text: str) -> int:
    """统计中英文混合词数。"""
    latin_words = re.findall(r"[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*", text)
    cjk_chars = re.findall(r"[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]", text)
    return len(latin_words) + len(cjk_chars)


def split_sentences(text: str) -> list[str]:
    """将段落精准切分为句子列表，保护常见英文缩写与小数。"""
    cleaned = normalize_whitespace(text)
    if not cleaned:
        return []

    sentences: list[str] = []
    start = 0
    length = len(cleaned)
    i = 0

    while i < length:
        ch = cleaned[i]
        is_cjk_end = ch in "。！？；"
        is_western_end = ch in ".!?"

        if is_cjk_end:
            end = i + 1
            while end < length and cleaned[end] in "”’」』）)]\"'":
                end += 1
            seg = cleaned[start:end].strip()
            if seg:
                sentences.append(seg)
            start = end
            i = end
            continue

        if is_western_end:
            # 跳过省略号 ...
            if ch == "." and i + 1 < length and cleaned[i + 1] == ".":
                i += 1
                continue
            # 跳过小数点如 3.14
            if ch == "." and i > 0 and i + 1 < length and cleaned[i - 1].isdigit() and cleaned[i + 1].isdigit():
                i += 1
                continue

            # 判断末尾紧跟右引号/括号
            end = i + 1
            while end < length and cleaned[end] in "\"'”’)]":
                end += 1

            # 若后方紧跟非空白字符（例如 U.S.A. 或网址），不断句
            if end < length and not cleaned[end].isspace():
                i += 1
                continue

            # 检查是否为缩写词
            if ch == ".":
                token_start = i - 1
                while token_start >= start and (cleaned[token_start].isalpha() or cleaned[token_start] == "."):
                    token_start -= 1
                token = cleaned[token_start + 1 : i + 1].lower()
                if token in ABBREVIATIONS or (len(token) == 2 and token[0].isalpha()):
                    i += 1
                    continue

            seg = cleaned[start:end].strip()
            if seg:
                sentences.append(seg)
            start = end
            while start < length and cleaned[start].isspace():
                start += 1
            i = start
            continue

        i += 1

    if start < length:
        tail = cleaned[start:].strip()
        if tail:
            sentences.append(tail)

    return sentences or [cleaned]


def build_paragraphs_structure(raw_items: list[tuple[str, str]]) -> tuple[list[dict[str, Any]], int]:
    """将 (type, text) 列表构造成带全局句子编号的段落结构，并统计词数。"""
    paragraphs: list[dict[str, Any]] = []
    sentence_idx = 0
    total_words = 0

    for p_type, raw_text in raw_items:
        text = normalize_whitespace(raw_text)
        if not text:
            continue
        sents = [text] if p_type == "heading" else split_sentences(text)
        sent_objs = []
        for s in sents:
            sent_objs.append({"index": sentence_idx, "text": s})
            sentence_idx += 1
            total_words += count_words(s)
        paragraphs.append(
            {
                "index": len(paragraphs),
                "type": p_type,
                "text": text,
                "sentences": sent_objs,
            }
        )
    return paragraphs, total_words


def decode_text_bytes(raw: bytes) -> str:
    """自动检测并解码文本字节。"""
    for enc in ("utf-8-sig", "utf-8", "gb18030", "latin-1"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace")


def parse_txt(file_path: Path, default_title: str) -> ParsedBook:
    """解析 TXT 电子书并自动分章。"""
    content = decode_text_bytes(file_path.read_bytes())
    lines = content.splitlines()

    raw_chapters: list[tuple[str, list[tuple[str, str]]]] = []
    current_title = "正文"
    current_items: list[tuple[str, str]] = []
    buffer: list[str] = []

    def flush_buffer() -> None:
        if buffer:
            joined = normalize_whitespace(" ".join(buffer))
            if joined:
                current_items.append(("paragraph", joined))
            buffer.clear()

    for line in lines:
        stripped = line.strip()
        if not stripped:
            flush_buffer()
            continue

        if len(stripped) <= 90 and CHAPTER_HEADING_RE.match(stripped):
            flush_buffer()
            if current_items:
                raw_chapters.append((current_title, current_items))
                current_items = []
            current_title = stripped
            current_items.append(("heading", stripped))
        else:
            buffer.append(stripped)

    flush_buffer()
    if current_items:
        raw_chapters.append((current_title, current_items))

    # 如果未检测到章节且段落较多，按每 24 段切分为多节以便阅读
    if len(raw_chapters) == 1 and len(raw_chapters[0][1]) > 28:
        items = raw_chapters[0][1]
        raw_chapters = []
        chunk_size = 24
        for idx in range(0, len(items), chunk_size):
            part_num = idx // chunk_size + 1
            raw_chapters.append((f"第 {part_num} 节", items[idx : idx + chunk_size]))

    chapters: list[ParsedChapter] = []
    total_words = 0
    for idx, (chap_title, items) in enumerate(raw_chapters):
        paragraphs, words = build_paragraphs_structure(items)
        if not paragraphs:
            continue
        total_words += words
        chapters.append(ParsedChapter(chapter_index=len(chapters), title=chap_title, paragraphs=paragraphs))

    if not chapters:
        paragraphs, total_words = build_paragraphs_structure([("paragraph", content or "（空白文档）")])
        chapters.append(ParsedChapter(chapter_index=0, title="正文", paragraphs=paragraphs))

    return ParsedBook(
        title=default_title,
        author="未知作者",
        description=f"TXT 文本书籍，共 {len(chapters)} 节，约 {total_words} 词。",
        format="txt",
        word_count=total_words,
        chapters=chapters,
    )


def _strip_markdown_inline(text: str) -> str:
    """清理常见 Markdown 内联标记，保留自然可读正文。"""
    text = re.sub(r"!\[([^\]]*)\]\([^)]+\)", r"\1", text)
    text = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", text)
    text = re.sub(r"`([^`]+)`", r"\1", text)
    text = re.sub(r"(\*\*|__)(.*?)\1", r"\2", text)
    text = re.sub(r"(\*|_)(.*?)\1", r"\2", text)
    return normalize_whitespace(text)


def parse_markdown(file_path: Path, default_title: str) -> ParsedBook:
    """解析 Markdown 电子书，按一级/二级标题智能分章。"""
    content = decode_text_bytes(file_path.read_bytes())
    lines = content.splitlines()

    book_title = default_title
    raw_chapters: list[tuple[str, list[tuple[str, str]]]] = []
    current_title = "正文"
    current_items: list[tuple[str, str]] = []
    buffer: list[str] = []
    in_code_block = False

    def flush_buffer() -> None:
        if buffer:
            joined = _strip_markdown_inline(" ".join(buffer))
            if joined:
                current_items.append(("paragraph", joined))
            buffer.clear()

    for line in lines:
        stripped = line.strip()
        if stripped.startswith("```"):
            flush_buffer()
            in_code_block = not in_code_block
            continue
        if in_code_block:
            continue
        if not stripped:
            flush_buffer()
            continue

        h_match = re.match(r"^(#{1,4})\s+(.+)$", stripped)
        if h_match:
            flush_buffer()
            level = len(h_match.group(1))
            heading_text = _strip_markdown_inline(h_match.group(2))
            if level == 1 and book_title == default_title and not raw_chapters and not current_items:
                book_title = heading_text
                current_title = heading_text
                current_items.append(("heading", heading_text))
            elif level <= 2:
                if current_items:
                    raw_chapters.append((current_title, current_items))
                    current_items = []
                current_title = heading_text
                current_items.append(("heading", heading_text))
            else:
                current_items.append(("heading", heading_text))
            continue

        # 列表项或引用块独立成段
        if re.match(r"^([-*+]|\d+\.)\s+", stripped):
            flush_buffer()
            item_text = _strip_markdown_inline(re.sub(r"^([-*+]|\d+\.)\s+", "", stripped))
            if item_text:
                current_items.append(("paragraph", item_text))
            continue
        if stripped.startswith(">"):
            flush_buffer()
            quote_text = _strip_markdown_inline(stripped.lstrip(">").strip())
            if quote_text:
                current_items.append(("paragraph", quote_text))
            continue

        buffer.append(stripped)

    flush_buffer()
    if current_items:
        raw_chapters.append((current_title, current_items))

    chapters: list[ParsedChapter] = []
    total_words = 0
    for chap_title, items in raw_chapters:
        paragraphs, words = build_paragraphs_structure(items)
        if not paragraphs:
            continue
        total_words += words
        chapters.append(ParsedChapter(chapter_index=len(chapters), title=chap_title, paragraphs=paragraphs))

    if not chapters:
        paragraphs, total_words = build_paragraphs_structure([("paragraph", content or "（空白文档）")])
        chapters.append(ParsedChapter(chapter_index=0, title="正文", paragraphs=paragraphs))

    return ParsedBook(
        title=book_title,
        author="未知作者",
        description=f"Markdown 书籍，共 {len(chapters)} 章，约 {total_words} 词。",
        format="md",
        word_count=total_words,
        chapters=chapters,
    )


def _save_cover_bytes(image_bytes: bytes, ext_hint: str = ".png") -> str:
    """将封面图片规范缩放后保存到 data/covers，返回文件名。"""
    config.ensure_data_dirs()
    filename = f"cover_{uuid.uuid4().hex[:12]}.jpg"
    dest = config.COVERS_DIR / filename
    try:
        from io import BytesIO

        img = Image.open(BytesIO(image_bytes)).convert("RGB")
        img.thumbnail((480, 680))
        img.save(dest, format="JPEG", quality=86)
        return filename
    except Exception:
        return ""


def parse_epub(file_path: Path, default_title: str) -> ParsedBook:
    """使用 zipfile + lxml 原生解析 EPUB2/EPUB3 电子书。"""
    title = default_title
    author = "未知作者"
    description = ""
    cover_filename = ""
    chapters: list[ParsedChapter] = []
    total_words = 0

    with zipfile.ZipFile(file_path, "r") as zf:
        # Zip Bomb 防护：校验解压后总体积与成员数量上限
        infos = zf.infolist()
        if len(infos) > 5000:
            raise ValueError("EPUB 内部文件数量异常过多，已拒绝解析")
        total_uncompressed = sum(info.file_size for info in infos)
        max_uncompressed = config.MAX_EPUB_UNCOMPRESSED_MB * 1024 * 1024
        if total_uncompressed > max_uncompressed:
            raise ValueError(f"EPUB 解压体积超过安全限制（{config.MAX_EPUB_UNCOMPRESSED_MB} MB）")

        names = set(zf.namelist())
        opf_path = ""

        if "META-INF/container.xml" in names:
            container_xml = etree.fromstring(zf.read("META-INF/container.xml"), parser=SAFE_XML_PARSER)
            rootfile = container_xml.find(".//{*}rootfile")
            if rootfile is not None:
                opf_path = rootfile.attrib.get("full-path", "")

        if not opf_path:
            for candidate in names:
                if candidate.lower().endswith(".opf"):
                    opf_path = candidate
                    break

        opf_dir = posixpath.dirname(opf_path) if opf_path else ""
        manifest: dict[str, dict[str, str]] = {}
        spine_ids: list[str] = []
        cover_item_id = ""
        toc_map: dict[str, str] = {}

        if opf_path and opf_path in names:
            opf_root = etree.fromstring(zf.read(opf_path), parser=SAFE_XML_PARSER)

            # 元数据提取
            t_el = opf_root.find(".//{*}metadata/{*}title")
            if t_el is not None and t_el.text and t_el.text.strip():
                title = normalize_whitespace(t_el.text)
            c_el = opf_root.find(".//{*}metadata/{*}creator")
            if c_el is not None and c_el.text and c_el.text.strip():
                author = normalize_whitespace(c_el.text)
            d_el = opf_root.find(".//{*}metadata/{*}description")
            if d_el is not None and d_el.text and d_el.text.strip():
                description = normalize_whitespace(d_el.text)[:300]

            for meta in opf_root.findall(".//{*}metadata/{*}meta"):
                if meta.attrib.get("name", "").lower() == "cover":
                    cover_item_id = meta.attrib.get("content", "")

            for item in opf_root.findall(".//{*}manifest/{*}item"):
                item_id = item.attrib.get("id", "")
                href = item.attrib.get("href", "")
                media_type = item.attrib.get("media-type", "")
                props = item.attrib.get("properties", "")
                full_href = posixpath.normpath(posixpath.join(opf_dir, href)) if opf_dir else href
                manifest[item_id] = {
                    "href": full_href,
                    "media_type": media_type,
                    "properties": props,
                }
                if "cover-image" in props and not cover_item_id:
                    cover_item_id = item_id

            for itemref in opf_root.findall(".//{*}spine/{*}itemref"):
                idref = itemref.attrib.get("idref", "")
                if idref:
                    spine_ids.append(idref)

            # 提取封面图片
            if cover_item_id and cover_item_id in manifest:
                cover_href = manifest[cover_item_id]["href"]
                if cover_href in names:
                    cover_filename = _save_cover_bytes(zf.read(cover_href))

            # 尝试解析 NCX 目录映射
            for item in manifest.values():
                if item["href"].lower().endswith(".ncx") and item["href"] in names:
                    try:
                        ncx_root = etree.fromstring(zf.read(item["href"]), parser=SAFE_XML_PARSER)
                        ncx_dir = posixpath.dirname(item["href"])
                        for nav_point in ncx_root.findall(".//{*}navPoint"):
                            label_el = nav_point.find(".//{*}navLabel/{*}text")
                            content_el = nav_point.find(".//{*}content")
                            if label_el is not None and content_el is not None and label_el.text:
                                src = content_el.attrib.get("src", "").split("#")[0]
                                full_src = posixpath.normpath(posixpath.join(ncx_dir, src)) if ncx_dir else src
                                if full_src not in toc_map:
                                    toc_map[full_src] = normalize_whitespace(label_el.text)
                    except Exception:
                        pass

        # 确定要遍历的 HTML 文档列表
        doc_paths: list[str] = []
        for idref in spine_ids:
            info = manifest.get(idref)
            if info and info["href"] in names:
                doc_paths.append(info["href"])

        if not doc_paths:
            doc_paths = sorted(
                n for n in names if n.lower().endswith((".xhtml", ".html", ".htm"))
            )

        for doc_path in doc_paths:
            try:
                raw_html = zf.read(doc_path)
                tree = lxml_html.fromstring(raw_html)
            except Exception:
                continue

            # 移除 script / style
            for bad in tree.xpath(".//script | .//style | .//noscript"):
                parent = bad.getparent()
                if parent is not None:
                    parent.remove(bad)

            body = tree.find(".//body")
            target = body if body is not None else tree

            items: list[tuple[str, str]] = []
            extracted_heading = ""

            for el in target.iter():
                tag = el.tag.lower() if isinstance(el.tag, str) else ""
                if tag in ("h1", "h2", "h3", "h4"):
                    txt = normalize_whitespace("".join(el.itertext()))
                    if txt:
                        if not extracted_heading:
                            extracted_heading = txt
                        items.append(("heading", txt))
                elif tag in ("p", "li", "blockquote"):
                    # 避免重复抓取嵌套段落
                    if tag == "li" and el.find(".//p") is not None:
                        continue
                    txt = normalize_whitespace("".join(el.itertext()))
                    if txt:
                        items.append(("paragraph", txt))

            # 兜底：若页面仅用 div 排版
            if not items:
                fallback_text = normalize_whitespace("".join(target.itertext()))
                if fallback_text:
                    items.append(("paragraph", fallback_text))

            paragraphs, words = build_paragraphs_structure(items)
            if not paragraphs or words == 0:
                continue

            chap_title = toc_map.get(doc_path) or extracted_heading or f"第 {len(chapters) + 1} 章"
            total_words += words
            chapters.append(
                ParsedChapter(
                    chapter_index=len(chapters),
                    title=chap_title[:120],
                    paragraphs=paragraphs,
                )
            )

    if not description:
        description = f"EPUB 电子书，共 {len(chapters)} 章，约 {total_words} 词。"

    return ParsedBook(
        title=title,
        author=author,
        description=description,
        format="epub",
        cover_path=cover_filename,
        word_count=total_words,
        chapters=chapters,
    )


def _truncate_at_word_boundary(text: str, max_len: int = 32) -> str:
    """按英文词边界温和截断标题，避免将完整单词截断在半截。"""
    s = normalize_whitespace(text)
    if len(s) <= max_len:
        return s
    cut = s[:max_len]
    # 若刚好落在英文单词内部，退回到上一个空格
    if max_len < len(s) and s[max_len - 1].isalnum() and s[max_len].isalnum():
        last_space = cut.rfind(" ")
        if last_space >= max_len // 2:
            cut = cut[:last_space]
    return cut.rstrip(" ,;:-") + "…"


_PDF_LIST_START_RE = re.compile(
    r"^(?:[①②③④⑤⑥⑦⑧⑨⑩•●▪■◆◇]|(?:\(?\d{1,2}[.)、]\s+)|(?:Chapter|Unit|Section|Part|Lesson)\b)",
    re.IGNORECASE,
)
_PDF_SENTENCE_END_RE = re.compile(r"(?:[.!?:;。！？：；][\"'”’)\]]*)$")


def _ends_with_strong_sentence_punct(text: str) -> bool:
    """判断文本末尾是否为真正的句末标点（排除常见英文缩写）。"""
    s = text.strip()
    if not s or not _PDF_SENTENCE_END_RE.search(s):
        return False
    m = re.search(r"([A-Za-z.]+)\.$", s)
    if m and (m.group(0).lower() in ABBREVIATIONS or len(m.group(1)) == 1):
        return False
    return True


def _merge_pdf_text_blocks(raw_entries: list[dict[str, Any]]) -> list[tuple[str, str]]:
    """将 PDF 中被视觉硬换行切碎的同一自然段合并回连贯段落。"""
    merged_entries: list[dict[str, Any]] = []

    for cur in raw_entries:
        text = cur["text"]
        if not text:
            continue
        if not merged_entries:
            is_head = len(text) <= 72 and not _ends_with_strong_sentence_punct(text) and not text.endswith((",", ";"))
            merged_entries.append({**cur, "type": "heading" if is_head else "paragraph"})
            continue

        prev = merged_entries[-1]
        line_h = max(prev["line_h"], cur["line_h"], 11.0)
        gap_y = cur["y0"] - prev["y1"]
        same_column = gap_y >= -line_h * 0.8 and gap_y <= line_h * 2.1

        starts_list = bool(_PDF_LIST_START_RE.match(text))
        starts_lower = bool(re.match(r"^[a-z,;)\]]", text))
        prev_ends_hyphen = prev["text"].endswith("-")
        prev_sentence_done = _ends_with_strong_sentence_punct(prev["text"])
        indented_new_para = (cur["x0"] - prev["x0"]) > line_h * 1.15
        tight_gap = gap_y <= line_h * 0.72

        should_merge = False
        if same_column and not starts_list:
            if prev_ends_hyphen:
                should_merge = True
            elif starts_lower:
                should_merge = True
            elif not prev_sentence_done and prev["type"] != "heading":
                should_merge = True
            elif not prev_sentence_done and prev["type"] == "heading" and (len(prev["text"]) >= 48 or prev["text"].endswith(",")):
                should_merge = True
            elif tight_gap and not indented_new_para and prev["type"] != "heading" and len(prev["text"]) >= 48:
                should_merge = True

        if should_merge:
            if prev["type"] == "heading":
                prev["type"] = "paragraph"
            if prev_ends_hyphen and re.match(r"^[A-Za-z]", text):
                prev["text"] = prev["text"][:-1] + text
            else:
                prev["text"] = normalize_whitespace(prev["text"] + " " + text)
            prev["x0"] = min(prev["x0"], cur["x0"])
            prev["x1"] = max(prev["x1"], cur["x1"])
            prev["y1"] = max(prev["y1"], cur["y1"])
            prev["line_h"] = (prev["line_h"] + cur["line_h"]) / 2.0
        else:
            merged_entries.append({**cur, "type": "paragraph"})

    return [(e["type"], e["text"]) for e in merged_entries]


def parse_pdf(file_path: Path, default_title: str) -> ParsedBook:
    """使用 PyMuPDF 解析 PDF 电子书，生成首页封面并逐页提取段落与句子。"""
    doc = fitz.open(str(file_path))
    try:
        meta = doc.metadata or {}
        title = normalize_whitespace(meta.get("title") or "") or default_title
        author = normalize_whitespace(meta.get("author") or "") or "未知作者"
        subject = normalize_whitespace(meta.get("subject") or "")
        if subject.lower() in ("(unspecified)", "unspecified", "none"):
            subject = ""

        cover_filename = ""
        if len(doc) > 0:
            pix = doc[0].get_pixmap(matrix=fitz.Matrix(1.2, 1.2), alpha=False)
            cover_filename = _save_cover_bytes(pix.tobytes("png"))

        chapters: list[ParsedChapter] = []
        total_words = 0

        from backend.services.ocr_repair import repair_ocr_line_text

        for page_idx in range(len(doc)):
            page = doc[page_idx]
            blocks = page.get_text("blocks")
            # 按从上到下、从左到右排序
            blocks.sort(key=lambda b: (round(b[1], 1), round(b[0], 1)))

            raw_entries: list[dict[str, Any]] = []
            for block in blocks:
                if len(block) < 7 or block[6] != 0:  # 仅处理文本块
                    continue
                raw_block = str(block[4]).strip()
                if not raw_block:
                    continue
                line_cnt = max(1, len([ln for ln in raw_block.splitlines() if ln.strip()]))
                line_h = max(8.0, (float(block[3]) - float(block[1])) / line_cnt)
                # 合并连字符断词、块内软换行并自动修复扫描双层 PDF 的 OCR 断词
                raw_block = re.sub(r"-\s*\n\s*", "", raw_block)
                merged = normalize_whitespace(raw_block.replace("\n", " "))
                if not merged:
                    continue
                merged = repair_ocr_line_text(merged)
                raw_entries.append(
                    {
                        "x0": float(block[0]),
                        "y0": float(block[1]),
                        "x1": float(block[2]),
                        "y1": float(block[3]),
                        "line_h": line_h,
                        "text": merged,
                    }
                )

            items = _merge_pdf_text_blocks(raw_entries)
            paragraphs, words = build_paragraphs_structure(items)
            total_words += words
            first_heading = next((p["text"] for p in paragraphs if p["type"] == "heading"), "")
            page_title = f"第 {page_idx + 1} 页" + (
                f" · {_truncate_at_word_boundary(first_heading, 32)}" if first_heading else ""
            )
            chapters.append(
                ParsedChapter(
                    chapter_index=page_idx,
                    title=page_title,
                    paragraphs=paragraphs,
                    page_number=page_idx + 1,
                )
            )

        description = subject or f"PDF 文档，共 {len(doc)} 页，约 {total_words} 词。支持原版文本层划词与流式阅读切换。"
        return ParsedBook(
            title=title,
            author=author,
            description=description,
            format="pdf",
            cover_path=cover_filename,
            word_count=total_words,
            chapters=chapters,
        )
    finally:
        doc.close()


def parse_book_file(file_path: Path, original_filename: str) -> ParsedBook:
    """按文件扩展名分发到对应的电子书解析器。"""
    ext = Path(original_filename).suffix.lower()
    default_title = Path(original_filename).stem.replace("_", " ").strip() or "未命名书籍"

    if ext == ".epub":
        return parse_epub(file_path, default_title)
    if ext == ".txt":
        return parse_txt(file_path, default_title)
    if ext in (".md", ".markdown"):
        return parse_markdown(file_path, default_title)
    if ext == ".pdf":
        return parse_pdf(file_path, default_title)

    raise ValueError(f"不支持的文件格式: {ext}")

"""首次启动数据初始化：默认管理员账号与 3 本多格式精选公版示例书。"""

from __future__ import annotations

import os
import secrets
import zipfile
from pathlib import Path
from typing import Optional

from PIL import Image, ImageDraw
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.platypus import PageBreak, Paragraph, SimpleDocTemplate, Spacer

from backend import config
from backend.db.database import get_db
from backend.services.auth_service import hash_password
from backend.services.book_parser import parse_book_file


def _create_sample_cover(filename: str, bg_color: tuple[int, int, int], title_lines: list[str], subtitle: str) -> str:
    """生成简洁学术风书籍封面图片。"""
    config.ensure_data_dirs()
    dest = config.COVERS_DIR / filename
    img = Image.new("RGB", (420, 580), color=bg_color)
    draw = ImageDraw.Draw(img)
    # 装饰边框
    draw.rectangle([24, 24, 396, 556], outline=(255, 255, 255), width=2)
    draw.rectangle([34, 34, 386, 546], outline=(220, 230, 245), width=1)
    y = 140
    for line in title_lines:
        draw.text((54, y), line, fill=(255, 255, 255))
        y += 32
    draw.line([(54, y + 18), (220, y + 18)], fill=(210, 225, 255), width=2)
    draw.text((54, y + 38), subtitle, fill=(226, 236, 250))
    draw.text((54, 496), "LINGOSHELF PUBLIC LIBRARY", fill=(200, 215, 240))
    img.save(dest, format="JPEG", quality=88)
    return filename


def _build_sample_epub(dest: Path) -> None:
    """构建标准 EPUB3 示例书（公版福尔摩斯精选章节）。"""
    ch1 = """<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Chapter I: A Scandal in Bohemia</title></head><body>
<h1>Chapter I: A Scandal in Bohemia</h1>
<p>To Sherlock Holmes she is always the woman. I have seldom heard him mention her under any other name. In his eyes she eclipses and predominates the whole of her sex.</p>
<p>It was not that he felt any emotion akin to love for Irene Adler. All emotions, and that one particularly, were abhorrent to his cold, precise, but admirably balanced mind. He was, I take it, the most perfect reasoning and observing machine that the world has seen.</p>
<p>Grit in a sensitive instrument, or a crack in one of his own high-power lenses, would not be more disturbing than a strong emotion in a nature such as his. And yet there was but one woman to him, and that woman was the late Irene Adler, of dubious and questionable memory.</p>
</body></html>"""

    ch2 = """<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Chapter II: The Science of Deduction</title></head><body>
<h1>Chapter II: The Science of Deduction</h1>
<p>I had seen little of Holmes lately. My marriage had drifted us away from each other. My own complete happiness, and the home-centred interests which rise up around the man who first finds himself master of his own establishment, were sufficient to absorb all my attention.</p>
<p>One night—it was on the twentieth of March, 1888—I was returning from a journey to a patient, when my way led me through Baker Street. As I passed the well-remembered door, I was seized with a keen desire to see Holmes again, and to know how he was employing his extraordinary powers.</p>
<p>"You see, but you do not observe," Holmes remarked calmly. "The distinction is clear. For example, you have frequently seen the steps which lead up from the hall to this room, yet you cannot tell how many there are. Now I know that there are seventeen steps, because I have both seen and observed."</p>
</body></html>"""

    ch3 = """<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Chapter III: A Curious Letter</title></head><body>
<h1>Chapter III: A Curious Letter</h1>
<p>"It is a capital mistake to theorize before one has data," Holmes said while examining the heavy stationery under the lamp. "Insensibly one begins to twist facts to suit theories, instead of theories to suit facts."</p>
<p>The paper was thick, opaque, and unmistakably continental in origin. Its watermark revealed the initials of a prominent Bohemian mill, while the phrasing betrayed a writer accustomed to thinking in German before composing in English.</p>
<p>Within five minutes, before our mysterious visitor had even knocked upon the outer door, Holmes had already deduced both his nationality and his urgent purpose.</p>
</body></html>"""

    opf = """<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">lingoshelf-sample-holmes</dc:identifier>
    <dc:title>The Adventures of Sherlock Holmes (Selected)</dc:title>
    <dc:creator>Arthur Conan Doyle</dc:creator>
    <dc:description>公版侦探文学精选节选（EPUB 格式），适合练习英式文学表达、精准观察词汇与长难句精读。</dc:description>
    <dc:language>en</dc:language>
  </metadata>
  <manifest>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch3" href="ch3.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
    <itemref idref="ch3"/>
  </spine>
</package>"""

    container = """<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>"""

    with zipfile.ZipFile(dest, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED)
        zf.writestr("META-INF/container.xml", container)
        zf.writestr("OEBPS/content.opf", opf)
        zf.writestr("OEBPS/ch1.xhtml", ch1)
        zf.writestr("OEBPS/ch2.xhtml", ch2)
        zf.writestr("OEBPS/ch3.xhtml", ch3)


def _build_sample_markdown(dest: Path) -> None:
    """构建科技外刊风格 Markdown 示例书。"""
    content = """# Essays on Modern Computing & Intelligence

## 1. From Mechanical Calculation to Universal Machines

Long before silicon microchips transformed daily life, mathematicians wondered whether human reasoning could be reduced to a finite set of mechanical rules. In 1936, Alan Turing proposed an abstract device consisting of an infinite tape and a simple head capable of reading, writing, and shifting symbols.

Remarkably, this minimalist model proved powerful enough to simulate any algorithmic process. Turing demonstrated that software and data need not remain separate: a single universal machine could read the description of another machine and faithfully execute its instructions.

## 2. Information, Entropy, and Communication

Twelve years later, Claude Shannon published a landmark paper that founded modern information theory. Rather than asking what a message means emotionally, Shannon measured how much uncertainty a message resolves.

By quantifying information in binary digits—or bits—engineers gained a rigorous mathematical framework for compression and error correction. Every wireless transmission, streaming video, and cloud database today relies directly on these foundational insights.

## 3. Reading Actively in the Age of AI

Modern language models can summarize an entire book in seconds, yet genuine fluency still emerges from active engagement with authentic sentences. When a reader pauses to inspect an unfamiliar idiom, compares nuanced translations, and revisits key examples over spaced intervals, passive exposure turns into durable mastery.
"""
    dest.write_text(content, encoding="utf-8")


def _build_sample_pdf(dest: Path) -> None:
    """使用 ReportLab 生成排版清晰的英文学术阅读示例 PDF。"""
    doc = SimpleDocTemplate(
        str(dest),
        pagesize=A4,
        leftMargin=60,
        rightMargin=60,
        topMargin=64,
        bottomMargin=64,
        title="Academic Reading: Critical Thinking & Scientific Method",
        author="LingoShelf Editorial",
    )
    styles = getSampleStyleSheet()
    title_style = ParagraphStyle(
        "DocTitle",
        parent=styles["Title"],
        fontSize=19,
        leading=26,
        spaceAfter=16,
    )
    h2_style = ParagraphStyle(
        "SecHeading",
        parent=styles["Heading2"],
        fontSize=14,
        leading=20,
        spaceBefore=12,
        spaceAfter=10,
    )
    body_style = ParagraphStyle(
        "AcademicBody",
        parent=styles["Normal"],
        fontSize=11.5,
        leading=18,
        spaceAfter=12,
    )

    story = [
        Paragraph("Critical Thinking &amp; the Scientific Method", title_style),
        Paragraph("Section 1. Hypothesis, Evidence, and Falsifiability", h2_style),
        Paragraph(
            "Scientific progress rarely follows a straight line from observation to certainty. "
            "Instead, researchers formulate testable hypotheses that make risky predictions about "
            "the natural world. Philosopher Karl Popper argued that a theory earns scientific status "
            "not because it can always be confirmed, but because it specifies clear conditions under "
            "which empirical evidence could prove it false.",
            body_style,
        ),
        Paragraph(
            "In experimental design, controlling confounding variables is essential. When two phenomena "
            "correlate consistently, an uncritical observer may leap prematurely to causation. Rigorous "
            "inquiry demands randomized controls, transparent methodology, and independent replication "
            "before tentative findings mature into reliable consensus.",
            body_style,
        ),
        PageBreak(),
        Paragraph("Section 2. Reading Academic Prose Effectively", h2_style),
        Paragraph(
            "Scholarly papers compress dense arguments into compact sentences filled with hedging "
            "expressions such as 'suggests', 'appears consistent with', and 'under specific constraints'. "
            "Recognizing these epistemic markers helps readers distinguish cautious claims from "
            "established theorems.",
            body_style,
        ),
        Paragraph(
            "A productive strategy for non-native scholars is to collect recurring academic verbs and "
            "transition frames in context rather than memorizing isolated word lists. Reviewing authentic "
            "sentences alongside precise translations accelerates both comprehension and academic writing.",
            body_style,
        ),
    ]
    doc.build(story)


def ensure_seed_data() -> Optional[dict[str, str]]:
    """
    确保默认管理员账号和预置公版示例书存在。
    若本次新建了管理员账号，返回其凭证供启动日志提示一次。
    """
    config.ensure_data_dirs()
    created_admin_info: Optional[dict[str, str]] = None

    with get_db() as conn:
        admin_row = conn.execute("SELECT id, username FROM users WHERE role = 'admin' LIMIT 1").fetchone()
        if admin_row:
            admin_id = int(admin_row["id"])
        else:
            admin_username = os.getenv("LINGOSHELF_ADMIN_USERNAME", "admin").strip() or "admin"
            env_pwd = os.getenv("LINGOSHELF_ADMIN_PASSWORD", "").strip()
            admin_password = env_pwd if env_pwd else f"Admin-{secrets.token_urlsafe(8)}"
            pwd_hash = hash_password(admin_password)
            cur = conn.execute(
                """
                INSERT INTO users (username, password_hash, role, preferred_target_lang)
                VALUES (?, ?, 'admin', 'zh-CN')
                """,
                (admin_username, pwd_hash),
            )
            admin_id = int(cur.lastrowid)
            created_admin_info = {
                "username": admin_username,
                "password": admin_password,
                "from_env": "yes" if env_pwd else "no",
            }

        # 检查是否已有公共书库记录；已有则不重复灌入
        book_count = conn.execute("SELECT COUNT(*) AS cnt FROM books").fetchone()["cnt"]
        if book_count > 0:
            return created_admin_info

    # 生成 3 本多格式示例书并解析入库
    samples = [
        {
            "filename": "sample_sherlock_holmes.epub",
            "builder": _build_sample_epub,
            "category": "经典文学",
            "difficulty": "原著",
            "source_lang": "en",
            "cover": _create_sample_cover(
                "sample_cover_holmes.jpg",
                (30, 58, 95),
                ["The Adventures of", "Sherlock Holmes", "(Selected)"],
                "Arthur Conan Doyle  |  EPUB",
            ),
        },
        {
            "filename": "sample_modern_computing.md",
            "builder": _build_sample_markdown,
            "category": "科技与科学",
            "difficulty": "进阶",
            "source_lang": "en",
            "cover": _create_sample_cover(
                "sample_cover_computing.jpg",
                (17, 94, 89),
                ["Essays on Modern", "Computing &", "Intelligence"],
                "Tech Reader  |  MARKDOWN",
            ),
        },
        {
            "filename": "sample_academic_method.pdf",
            "builder": _build_sample_pdf,
            "category": "学术阅读",
            "difficulty": "学术",
            "source_lang": "en",
            "cover": _create_sample_cover(
                "sample_cover_academic.jpg",
                (79, 70, 129),
                ["Critical Thinking &", "Scientific Method", "Academic Sample"],
                "LingoShelf Editorial  |  PDF",
            ),
        },
    ]

    with get_db() as conn:
        for sample in samples:
            file_path = config.UPLOADS_DIR / sample["filename"]
            sample["builder"](file_path)
            parsed = parse_book_file(file_path, sample["filename"])
            cover_path = parsed.cover_path or sample["cover"]
            cur = conn.execute(
                """
                INSERT INTO books
                (title, author, description, category, source_lang, difficulty, format,
                 visibility, owner_id, file_path, cover_path, total_chapters, word_count)
                VALUES (?, ?, ?, ?, ?, ?, ?, 'public', ?, ?, ?, ?, ?)
                """,
                (
                    parsed.title,
                    parsed.author,
                    parsed.description,
                    sample["category"],
                    sample["source_lang"],
                    sample["difficulty"],
                    parsed.format,
                    admin_id,
                    sample["filename"],
                    cover_path,
                    len(parsed.chapters),
                    parsed.word_count,
                ),
            )
            book_id = int(cur.lastrowid)
            for chap in parsed.chapters:
                conn.execute(
                    """
                    INSERT INTO book_chapters (book_id, chapter_index, title, content_json, page_number)
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    (
                        book_id,
                        chap.chapter_index,
                        chap.title,
                        chap.to_content_json(),
                        chap.page_number,
                    ),
                )

    return created_admin_info

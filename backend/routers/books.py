"""电子书库、上传解析、章节阅读、PDF 页面/文本层与阅读进度路由。"""

from __future__ import annotations

import json
import re
import shutil
import uuid
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Response, UploadFile, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from backend import config
from backend.db.database import get_db
from backend.services.auth_service import (
    get_current_user_optional,
    get_effective_llm_config,
    require_user,
)
from backend.services.bilingual_exporter import (
    build_bilingual_chapters,
    render_bilingual_epub_bytes,
    render_bilingual_html,
)
from backend.services.book_parser import parse_book_file
from backend.services.local_dict import format_exam_tags
from backend.services.pdf_renderer import extract_pdf_page_layout, render_pdf_page_png
from backend.services.translator import simple_lemma, translate_paragraphs_batch

router = APIRouter(prefix="/api", tags=["books"])


class ProgressPayload(BaseModel):
    chapter_index: int = Field(..., ge=0)
    scroll_ratio: float = Field(0.0, ge=0.0, le=1.0)


class BookUpdatePayload(BaseModel):
    title: Optional[str] = Field(None, min_length=1, max_length=200)
    author: Optional[str] = Field(None, max_length=120)
    description: Optional[str] = Field(None, max_length=1000)
    category: Optional[str] = None
    difficulty: Optional[str] = None
    source_lang: Optional[str] = None
    visibility: Optional[str] = None


class PretranslatePayload(BaseModel):
    target_lang: str = Field("zh-CN", max_length=16)


class PasteBookPayload(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)
    content: str = Field(..., min_length=10, max_length=500000)
    author: str = Field("网络摘录", max_length=120)
    description: str = Field("", max_length=1000)
    category: str = Field("外刊精选", max_length=40)
    source_lang: str = Field("en", max_length=16)
    difficulty: str = Field("进阶", max_length=20)
    visibility: str = Field("private", max_length=16)


def _can_read_book(book: dict, user: Optional[dict]) -> bool:
    if book["visibility"] == "public":
        return True
    if not user:
        return False
    return user["role"] == "admin" or int(book["owner_id"] or 0) == int(user["id"])


def _can_manage_book(book: dict, user: dict) -> bool:
    return user["role"] == "admin" or int(book["owner_id"] or 0) == int(user["id"])


def _get_book_or_404(book_id: int) -> dict:
    with get_db() as conn:
        row = conn.execute("SELECT * FROM books WHERE id = ?", (book_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="电子书不存在")
        return dict(row)


def _format_book_item(row: dict, progress_map: dict[int, dict]) -> dict:
    bid = int(row["id"])
    prog = progress_map.get(bid)
    return {
        "id": bid,
        "title": row["title"],
        "author": row["author"],
        "description": row["description"],
        "category": row["category"],
        "source_lang": row["source_lang"],
        "difficulty": row["difficulty"],
        "format": row["format"],
        "visibility": row["visibility"],
        "owner_id": row["owner_id"],
        "cover_url": f"/api/covers/{row['cover_path']}" if row["cover_path"] else "",
        "total_chapters": row["total_chapters"],
        "word_count": row["word_count"],
        "created_at": row["created_at"],
        "progress": prog,
    }


@router.get("/covers/{filename}")
def get_cover_image(
    filename: str,
    user: Optional[dict] = Depends(get_current_user_optional),
):
    """安全返回书籍封面图片（防止路径穿越并校验私有书封面读取权限）。"""
    safe_name = Path(filename).name
    covers_root = config.COVERS_DIR.resolve()
    target = (covers_root / safe_name).resolve()
    if not target.is_relative_to(covers_root) or not target.exists():
        raise HTTPException(status_code=404, detail="封面不存在")

    # 若封面关联了某本私有书，则校验当前用户权限
    with get_db() as conn:
        book_row = conn.execute(
            "SELECT visibility, owner_id FROM books WHERE cover_path = ? LIMIT 1",
            (safe_name,),
        ).fetchone()
    if book_row and not _can_read_book(dict(book_row), user):
        raise HTTPException(status_code=403, detail="无权访问此封面")

    return FileResponse(str(target), media_type="image/jpeg")


@router.get("/books")
def list_books(
    scope: str = Query("all", pattern="^(all|public|private)$"),
    category: str = Query(""),
    fmt: str = Query("", alias="format"),
    difficulty: str = Query(""),
    q: str = Query(""),
    user: Optional[dict] = Depends(get_current_user_optional),
) -> dict:
    """获取书库列表（支持公共/个人切换、分类、格式、难度与关键词搜索）。"""
    conditions = []
    params: list = []

    if scope == "public":
        conditions.append("visibility = 'public'")
    elif scope == "private":
        if not user:
            return {"items": [], "counts": {"public": 0, "private": 0}}
        conditions.append("visibility = 'private' AND owner_id = ?")
        params.append(user["id"])
    else:
        if user:
            if user["role"] == "admin":
                conditions.append("(visibility = 'public' OR owner_id = ?)")
                params.append(user["id"])
            else:
                conditions.append("(visibility = 'public' OR (visibility = 'private' AND owner_id = ?))")
                params.append(user["id"])
        else:
            conditions.append("visibility = 'public'")

    if category:
        conditions.append("category = ?")
        params.append(category)
    if fmt:
        conditions.append("format = ?")
        params.append(fmt.lower())
    if difficulty:
        conditions.append("difficulty = ?")
        params.append(difficulty)
    if q.strip():
        kw = f"%{q.strip()}%"
        conditions.append("(title LIKE ? OR author LIKE ? OR description LIKE ?)")
        params.extend([kw, kw, kw])

    where_sql = " AND ".join(conditions) if conditions else "1=1"

    with get_db() as conn:
        rows = conn.execute(
            f"SELECT * FROM books WHERE {where_sql} ORDER BY visibility DESC, created_at DESC, id DESC",
            params,
        ).fetchall()

        public_cnt = conn.execute("SELECT COUNT(*) AS c FROM books WHERE visibility = 'public'").fetchone()["c"]
        private_cnt = 0
        progress_map: dict[int, dict] = {}
        if user:
            private_cnt = conn.execute(
                "SELECT COUNT(*) AS c FROM books WHERE visibility = 'private' AND owner_id = ?",
                (user["id"],),
            ).fetchone()["c"]
            prog_rows = conn.execute(
                "SELECT book_id, chapter_index, scroll_ratio, updated_at FROM reading_progress WHERE user_id = ?",
                (user["id"],),
            ).fetchall()
            for pr in prog_rows:
                progress_map[int(pr["book_id"])] = {
                    "chapter_index": pr["chapter_index"],
                    "scroll_ratio": pr["scroll_ratio"],
                    "updated_at": pr["updated_at"],
                }

    items = [_format_book_item(dict(r), progress_map) for r in rows]

    recent_book = None
    if user:
        with get_db() as conn:
            rec = conn.execute(
                """
                SELECT b.*, rp.chapter_index AS rp_chapter, rp.scroll_ratio AS rp_ratio, rp.updated_at AS rp_updated
                FROM reading_progress rp
                JOIN books b ON b.id = rp.book_id
                WHERE rp.user_id = ?
                  AND (b.visibility = 'public' OR b.owner_id = ?)
                ORDER BY rp.updated_at DESC
                LIMIT 1
                """,
                (user["id"], user["id"]),
            ).fetchone()
            if rec:
                d = dict(rec)
                recent_book = _format_book_item(
                    d,
                    {
                        int(d["id"]): {
                            "chapter_index": d["rp_chapter"],
                            "scroll_ratio": d["rp_ratio"],
                            "updated_at": d["rp_updated"],
                        }
                    },
                )

    return {
        "items": items,
        "counts": {"public": public_cnt, "private": private_cnt},
        "recent_book": recent_book,
    }


@router.post("/books/upload", status_code=status.HTTP_201_CREATED)
async def upload_book(
    file: UploadFile = File(...),
    title: str = Form(""),
    author: str = Form(""),
    description: str = Form(""),
    category: str = Form("其他资料"),
    source_lang: str = Form("en"),
    difficulty: str = Form("进阶"),
    visibility: str = Form("private"),
    user: dict = Depends(require_user),
) -> dict:
    """上传并解析电子书（EPUB / TXT / Markdown / PDF）。"""
    original_name = file.filename or "book.txt"
    ext = Path(original_name).suffix.lower()
    if ext not in config.ALLOWED_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=f"不支持的文件格式 {ext}，目前支持：{', '.join(sorted(config.ALLOWED_EXTENSIONS))}",
        )

    # 分块流式读取上传文件，超限时立刻中断，防止大文件打爆内存
    max_bytes = config.MAX_UPLOAD_SIZE_MB * 1024 * 1024
    chunks: list[bytes] = []
    total_size = 0
    while True:
        chunk = await file.read(1024 * 1024)
        if not chunk:
            break
        total_size += len(chunk)
        if total_size > max_bytes:
            raise HTTPException(status_code=413, detail=f"文件超过 {config.MAX_UPLOAD_SIZE_MB} MB 大小限制")
        chunks.append(chunk)

    if total_size == 0:
        raise HTTPException(status_code=400, detail="上传文件为空")
    raw_bytes = b"".join(chunks)

    # 权限校验：仅管理员可发布到公共书库
    final_visibility = "public" if (visibility == "public" and user["role"] == "admin") else "private"

    config.ensure_data_dirs()
    stored_filename = f"{uuid.uuid4().hex[:16]}{ext}"
    stored_path = config.UPLOADS_DIR / stored_filename
    stored_path.write_bytes(raw_bytes)

    try:
        parsed = parse_book_file(stored_path, original_name)
    except Exception as exc:
        stored_path.unlink(missing_ok=True)
        raise HTTPException(status_code=422, detail=f"电子书解析失败：{exc}") from exc

    final_title = title.strip() or parsed.title
    final_author = author.strip() or parsed.author
    final_desc = description.strip() or parsed.description

    with get_db() as conn:
        cur = conn.execute(
            """
            INSERT INTO books
            (title, author, description, category, source_lang, difficulty, format,
             visibility, owner_id, file_path, cover_path, total_chapters, word_count)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                final_title,
                final_author,
                final_desc,
                category.strip() or "其他资料",
                source_lang.strip() or "en",
                difficulty.strip() or "进阶",
                parsed.format,
                final_visibility,
                user["id"],
                stored_filename,
                parsed.cover_path,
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

        row = conn.execute("SELECT * FROM books WHERE id = ?", (book_id,)).fetchone()

    return {"book": _format_book_item(dict(row), {})}


@router.post("/books/paste", status_code=status.HTTP_201_CREATED)
def create_book_from_paste(
    payload: PasteBookPayload,
    user: dict = Depends(require_user),
) -> dict:
    """将粘贴的英文文章/论文片段直接解析生成电子书入库（支持 Markdown 标题分章）。"""
    final_visibility = "public" if (payload.visibility == "public" and user["role"] == "admin") else "private"
    config.ensure_data_dirs()
    stored_filename = f"paste_{uuid.uuid4().hex[:14]}.md"
    stored_path = config.UPLOADS_DIR / stored_filename
    stored_path.write_text(payload.content, encoding="utf-8")

    try:
        parsed = parse_book_file(stored_path, f"{payload.title}.md")
    except Exception as exc:
        stored_path.unlink(missing_ok=True)
        raise HTTPException(status_code=422, detail=f"文本解析失败：{exc}") from exc

    final_title = payload.title.strip()
    final_author = payload.author.strip() or "网络摘录"
    final_desc = payload.description.strip() or parsed.description

    with get_db() as conn:
        cur = conn.execute(
            """
            INSERT INTO books
            (title, author, description, category, source_lang, difficulty, format,
             visibility, owner_id, file_path, cover_path, total_chapters, word_count)
            VALUES (?, ?, ?, ?, ?, ?, 'md', ?, ?, ?, '', ?, ?)
            """,
            (
                final_title,
                final_author,
                final_desc,
                payload.category.strip() or "外刊精选",
                payload.source_lang.strip() or "en",
                payload.difficulty.strip() or "进阶",
                final_visibility,
                user["id"],
                stored_filename,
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
                (book_id, chap.chapter_index, chap.title, chap.to_content_json(), chap.page_number),
            )
        row = conn.execute("SELECT * FROM books WHERE id = ?", (book_id,)).fetchone()

    return {"book": _format_book_item(dict(row), {})}


@router.get("/books/{book_id}")
def get_book_detail(
    book_id: int,
    user: Optional[dict] = Depends(get_current_user_optional),
) -> dict:
    """获取电子书元数据、目录大纲与当前用户阅读进度。"""
    book = _get_book_or_404(book_id)
    if not _can_read_book(book, user):
        raise HTTPException(status_code=403, detail="无权访问此私有电子书")

    with get_db() as conn:
        chap_rows = conn.execute(
            """
            SELECT chapter_index, title, page_number
            FROM book_chapters
            WHERE book_id = ?
            ORDER BY chapter_index ASC
            """,
            (book_id,),
        ).fetchall()

        progress = None
        if user:
            pr = conn.execute(
                "SELECT chapter_index, scroll_ratio, updated_at FROM reading_progress WHERE user_id = ? AND book_id = ?",
                (user["id"], book_id),
            ).fetchone()
            if pr:
                progress = dict(pr)

    book_data = _format_book_item(book, {book_id: progress} if progress else {})
    return {
        "book": book_data,
        "chapters": [dict(c) for c in chap_rows],
    }


@router.get("/books/{book_id}/chapters/{chapter_index}")
def get_book_chapter(
    book_id: int,
    chapter_index: int,
    user: Optional[dict] = Depends(get_current_user_optional),
) -> dict:
    """获取指定章节的段落与精准分句结构。"""
    book = _get_book_or_404(book_id)
    if not _can_read_book(book, user):
        raise HTTPException(status_code=403, detail="无权访问此私有电子书")

    with get_db() as conn:
        row = conn.execute(
            """
            SELECT chapter_index, title, content_json, page_number
            FROM book_chapters
            WHERE book_id = ? AND chapter_index = ?
            """,
            (book_id, chapter_index),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="章节不存在")

    content = json.loads(row["content_json"])
    paragraphs = content.get("paragraphs", [])

    # 轻量计算本章词汇掌握画像（LingQ 风格：不重复词数 / 已收藏数 / 已认识数）
    unique_lemmas: set[str] = set()
    for p in paragraphs:
        for m in re.finditer(r"[A-Za-z]{3,}", p.get("text", "")):
            unique_lemmas.add(simple_lemma(m.group(0)))

    saved_in_chap = 0
    known_in_chap = 0
    if user and unique_lemmas:
        with get_db() as conn:
            vrows = conn.execute("SELECT LOWER(lemma) AS l FROM vocab_items WHERE user_id = ?", (user["id"],)).fetchall()
            krows = conn.execute("SELECT LOWER(lemma) AS l FROM known_words WHERE user_id = ?", (user["id"],)).fetchall()
        saved_set = {r["l"] for r in vrows if r["l"]}
        known_set = {r["l"] for r in krows if r["l"]}
        saved_in_chap = len(unique_lemmas & saved_set)
        known_in_chap = len(unique_lemmas & known_set)

    return {
        "book_id": book_id,
        "chapter_index": row["chapter_index"],
        "title": row["title"],
        "page_number": row["page_number"],
        "paragraphs": paragraphs,
        "stats": {
            "unique_words": len(unique_lemmas),
            "saved_count": saved_in_chap,
            "known_count": known_in_chap,
        },
    }


@router.get("/books/{book_id}/export-bilingual")
async def export_bilingual_book(
    book_id: int,
    fmt: str = Query("epub", pattern="^(epub|html)$"),
    target_lang: str = Query("zh-CN"),
    chapter_index: Optional[int] = Query(None),
    auto_translate: bool = Query(True),
    user: Optional[dict] = Depends(get_current_user_optional),
):
    """一键导出整本或单章离线双语对照电子书（EPUB / 单文件 HTML）。"""
    book = _get_book_or_404(book_id)
    if not _can_read_book(book, user):
        raise HTTPException(status_code=403, detail="无权访问此电子书")

    with get_db() as conn:
        if chapter_index is not None:
            rows = conn.execute(
                "SELECT chapter_index, title, content_json FROM book_chapters WHERE book_id = ? AND chapter_index = ?",
                (book_id, chapter_index),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT chapter_index, title, content_json FROM book_chapters WHERE book_id = ? ORDER BY chapter_index ASC",
                (book_id,),
            ).fetchall()

    if not rows:
        raise HTTPException(status_code=404, detail="未找到可导出的章节")

    llm_cfg = get_effective_llm_config(user)
    # 安全防刷：未登录游客导出双语书时仅复用缓存，禁止触发批量大模型扣费
    allow_auto_translate = auto_translate and bool(user)
    enriched = await build_bilingual_chapters(
        book=book,
        chapters=[dict(r) for r in rows],
        target_lang=target_lang,
        llm_cfg=llm_cfg,
        auto_translate=allow_auto_translate,
    )

    safe_stem = re.sub(r"[^A-Za-z0-9_-]+", "_", book["title"])[:40].strip("_") or f"book_{book_id}"
    suffix = f"_ch{chapter_index + 1}" if chapter_index is not None else ""

    if fmt == "html":
        html_str = render_bilingual_html(book, enriched, target_lang)
        return Response(
            content=html_str.encode("utf-8"),
            media_type="text/html; charset=utf-8",
            headers={"Content-Disposition": f'attachment; filename="{safe_stem}{suffix}_bilingual.html"'},
        )

    epub_bytes = render_bilingual_epub_bytes(book, enriched, target_lang)
    return Response(
        content=epub_bytes,
        media_type="application/epub+zip",
        headers={"Content-Disposition": f'attachment; filename="{safe_stem}{suffix}_bilingual.epub"'},
    )


@router.get("/books/{book_id}/pdf/page/{page_number}/image")
def get_pdf_page_image(
    book_id: int,
    page_number: int,
    user: Optional[dict] = Depends(get_current_user_optional),
):
    """返回 PDF 指定页的高清渲染图像。"""
    book = _get_book_or_404(book_id)
    if not _can_read_book(book, user):
        raise HTTPException(status_code=403, detail="无权访问此电子书")
    if book["format"] != "pdf":
        raise HTTPException(status_code=400, detail="该书籍不是 PDF 格式")

    pdf_path = config.UPLOADS_DIR / book["file_path"]
    if not pdf_path.exists():
        raise HTTPException(status_code=404, detail="PDF 源文件缺失")

    try:
        png_path = render_pdf_page_png(book_id, pdf_path, page_number)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    return FileResponse(str(png_path), media_type="image/png")


@router.get("/books/{book_id}/pdf/page/{page_number}/layout")
def get_pdf_page_layout(
    book_id: int,
    page_number: int,
    user: Optional[dict] = Depends(get_current_user_optional),
) -> dict:
    """返回 PDF 指定页的透明可点词/划句坐标层。"""
    book = _get_book_or_404(book_id)
    if not _can_read_book(book, user):
        raise HTTPException(status_code=403, detail="无权访问此电子书")
    if book["format"] != "pdf":
        raise HTTPException(status_code=400, detail="该书籍不是 PDF 格式")

    pdf_path = config.UPLOADS_DIR / book["file_path"]
    if not pdf_path.exists():
        raise HTTPException(status_code=404, detail="PDF 源文件缺失")

    try:
        return extract_pdf_page_layout(pdf_path, page_number)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.put("/books/{book_id}/progress")
def save_reading_progress(
    book_id: int,
    payload: ProgressPayload,
    user: dict = Depends(require_user),
) -> dict:
    """保存当前用户的阅读进度。"""
    book = _get_book_or_404(book_id)
    if not _can_read_book(book, user):
        raise HTTPException(status_code=403, detail="无权访问此电子书")

    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO reading_progress (user_id, book_id, chapter_index, scroll_ratio, updated_at)
            VALUES (?, ?, ?, ?, datetime('now'))
            ON CONFLICT(user_id, book_id) DO UPDATE SET
                chapter_index = excluded.chapter_index,
                scroll_ratio = excluded.scroll_ratio,
                updated_at = datetime('now')
            """,
            (user["id"], book_id, payload.chapter_index, payload.scroll_ratio),
        )
    return {"ok": True}


@router.put("/books/{book_id}")
def update_book_meta(
    book_id: int,
    payload: BookUpdatePayload,
    user: dict = Depends(require_user),
) -> dict:
    """编辑书籍元数据（所有者或管理员可用，仅管理员可修改公开状态）。"""
    book = _get_book_or_404(book_id)
    if not _can_manage_book(book, user):
        raise HTTPException(status_code=403, detail="无权修改此书籍")

    new_visibility = book["visibility"]
    if payload.visibility in ("public", "private"):
        if payload.visibility == "public" and user["role"] != "admin":
            raise HTTPException(status_code=403, detail="仅管理员可将书籍发布到公共书库")
        new_visibility = payload.visibility

    with get_db() as conn:
        conn.execute(
            """
            UPDATE books
            SET title = ?, author = ?, description = ?, category = ?,
                difficulty = ?, source_lang = ?, visibility = ?
            WHERE id = ?
            """,
            (
                payload.title.strip() if payload.title else book["title"],
                payload.author.strip() if payload.author is not None else book["author"],
                payload.description.strip() if payload.description is not None else book["description"],
                payload.category.strip() if payload.category else book["category"],
                payload.difficulty.strip() if payload.difficulty else book["difficulty"],
                payload.source_lang.strip() if payload.source_lang else book["source_lang"],
                new_visibility,
                book_id,
            ),
        )
        updated = dict(conn.execute("SELECT * FROM books WHERE id = ?", (book_id,)).fetchone())

    return {"book": _format_book_item(updated, {})}


@router.delete("/books/{book_id}")
def delete_book(book_id: int, user: dict = Depends(require_user)) -> dict:
    """删除电子书及相关文件缓存。"""
    book = _get_book_or_404(book_id)
    if not _can_manage_book(book, user):
        raise HTTPException(status_code=403, detail="无权删除此书籍")

    with get_db() as conn:
        conn.execute("DELETE FROM books WHERE id = ?", (book_id,))

    # 清理上传源文件与 PDF 缓存（封面若为示例公共文件保留也可，自定义封面删除）
    src_file = config.UPLOADS_DIR / book["file_path"]
    src_file.unlink(missing_ok=True)
    pdf_cache = config.PDF_CACHE_DIR / str(book_id)
    if pdf_cache.exists():
        shutil.rmtree(pdf_cache, ignore_errors=True)
    if book["cover_path"] and book["cover_path"].startswith("cover_"):
        (config.COVERS_DIR / book["cover_path"]).unlink(missing_ok=True)

    return {"ok": True}


@router.post("/books/{book_id}/chapters/{chapter_index}/pretranslate")
async def pretranslate_chapter(
    book_id: int,
    chapter_index: int,
    payload: PretranslatePayload,
    user: dict = Depends(require_user),
) -> dict:
    """一键预翻译整章段落并持久化到 translation_cache，供后续所有读者秒开双语对照。"""
    book = _get_book_or_404(book_id)
    if not _can_read_book(book, user):
        raise HTTPException(status_code=403, detail="无权访问此电子书")

    with get_db() as conn:
        row = conn.execute(
            "SELECT content_json FROM book_chapters WHERE book_id = ? AND chapter_index = ?",
            (book_id, chapter_index),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="章节不存在")

    paragraphs = json.loads(row["content_json"]).get("paragraphs", [])
    texts = [p["text"] for p in paragraphs if p.get("text", "").strip()]
    if not texts:
        return {"ok": True, "total": 0, "cached_before": 0, "translated_now": 0}

    llm_cfg = get_effective_llm_config(user)
    results = await translate_paragraphs_batch(
        texts=texts,
        source_lang=book["source_lang"] or "en",
        target_lang=payload.target_lang or "zh-CN",
        llm_cfg=llm_cfg,
    )
    cached_before = sum(1 for r in results if r.get("cached"))
    translated_now = len(results) - cached_before
    return {
        "ok": True,
        "total": len(results),
        "cached_before": cached_before,
        "translated_now": translated_now,
    }


@router.get("/books/{book_id}/chapters/{chapter_index}/vocab-preview")
def get_chapter_vocab_preview(
    book_id: int,
    chapter_index: int,
    level: str = Query("advanced", pattern="^(all|cet4|advanced)$"),
    limit: int = Query(30, ge=5, le=80),
    user: Optional[dict] = Depends(get_current_user_optional),
) -> dict:
    """
    基于本地 ECDICT 离线 0ms 扫描本章高阶/考纲难词，供读者读前预习或一键批量收藏。
    level:
      - advanced: 优先筛选 CET-6 / 考研 / TOEFL / IELTS / GRE 词汇（排除纯中高考基础词）
      - cet4: 包含 CET-4 及以上全部考纲词
      - all: 本章所有在词典中命中的长词/实词
    """
    book = _get_book_or_404(book_id)
    if not _can_read_book(book, user):
        raise HTTPException(status_code=403, detail="无权访问此电子书")

    with get_db() as conn:
        row = conn.execute(
            "SELECT title, content_json FROM book_chapters WHERE book_id = ? AND chapter_index = ?",
            (book_id, chapter_index),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="章节不存在")

        saved_lemmas: set[str] = set()
        if user:
            vrows = conn.execute(
                "SELECT LOWER(word) AS w, LOWER(lemma) AS l FROM vocab_items WHERE user_id = ?",
                (user["id"],),
            ).fetchall()
            for vr in vrows:
                if vr["w"]:
                    saved_lemmas.add(vr["w"])
                if vr["l"]:
                    saved_lemmas.add(vr["l"])

        paragraphs = json.loads(row["content_json"]).get("paragraphs", [])
        token_re = re.compile(r"[A-Za-z]{4,}")
        occ_map: dict[str, dict] = {}
        for p in paragraphs:
            for s in p.get("sentences", []):
                s_text = s.get("text", "")
                s_idx = int(s.get("index", 0))
                for m in token_re.finditer(s_text):
                    raw_w = m.group(0)
                    lw = raw_w.lower()
                    lem = simple_lemma(lw)
                    key = lem
                    if key not in occ_map:
                        occ_map[key] = {
                            "raw_word": raw_w,
                            "lower": lw,
                            "lemma": lem,
                            "count": 1,
                            "sentence": s_text,
                            "sentence_index": s_idx,
                        }
                    else:
                        occ_map[key]["count"] += 1

        if not occ_map:
            return {"chapter_title": row["title"], "items": [], "total_scanned": 0}

        # 一次性批量查询 local_dict
        query_words = list({k for k in occ_map.keys()} | {v["lower"] for v in occ_map.values()})
        dict_map: dict[str, dict] = {}
        for i in range(0, len(query_words), 400):
            chunk = query_words[i : i + 400]
            placeholders = ",".join("?" for _ in chunk)
            drows = conn.execute(
                f"SELECT word, phonetic, pos, translation, exam_tags, collins FROM local_dict WHERE word IN ({placeholders})",
                chunk,
            ).fetchall()
            for dr in drows:
                dict_map[dr["word"]] = dict(dr)

    advanced_tags = {"cet6", "ky", "toefl", "ielts", "gre"}
    basic_tags = {"zk", "gk"}
    cet4_plus_tags = advanced_tags | {"cet4"}

    scored_items: list[tuple[int, dict]] = []
    for key, info in occ_map.items():
        d = dict_map.get(info["lower"]) or dict_map.get(info["lemma"])
        if not d:
            continue
        raw_tag_set = set((d.get("exam_tags") or "").lower().split())
        if level == "advanced":
            if not (raw_tag_set & advanced_tags):
                continue
            # 过滤特别基础的中考高频词（除非含 GRE/IELTS/TOEFL 且无 zk）
            if "zk" in raw_tag_set and not ("gre" in raw_tag_set):
                continue
        elif level == "cet4":
            if not (raw_tag_set & cet4_plus_tags):
                continue
            if raw_tag_set <= basic_tags:
                continue

        # 按考纲含金量 + 章节复现次数综合排序
        weight = 0
        if "gre" in raw_tag_set:
            weight += 5
        if "ielts" in raw_tag_set or "toefl" in raw_tag_set:
            weight += 4
        if "cet6" in raw_tag_set or "ky" in raw_tag_set:
            weight += 3
        if "cet4" in raw_tag_set:
            weight += 1
        if "zk" in raw_tag_set or "gk" in raw_tag_set:
            weight -= 2
        weight += min(info["count"], 3)

        phonetic = (d.get("phonetic") or "").strip()
        if phonetic and not phonetic.startswith("/"):
            phonetic = f"/{phonetic}/"
        trans = "；".join(
            line.strip() for line in (d.get("translation") or "").replace("\\n", "\n").splitlines()[:2] if line.strip()
        )
        word_key = d["word"].lower()
        is_saved = (word_key in saved_lemmas) or (info["lower"] in saved_lemmas)

        scored_items.append(
            (
                weight,
                {
                    "word": info["raw_word"],
                    "lemma": word_key,
                    "phonetic": phonetic,
                    "pos": (d.get("pos") or "").split(":")[0] + "." if d.get("pos") else "",
                    "translation": trans,
                    "exam_tags": format_exam_tags(d.get("exam_tags") or ""),
                    "count": info["count"],
                    "source_sentence": info["sentence"],
                    "sentence_index": info["sentence_index"],
                    "is_saved": is_saved,
                },
            )
        )

    scored_items.sort(key=lambda x: (-x[0], -x[1]["count"], x[1]["lemma"]))
    return {
        "chapter_title": row["title"],
        "total_scanned": len(occ_map),
        "items": [item for _, item in scored_items[:limit]],
    }


@router.post("/books/{book_id}/reparse")
def reparse_book(book_id: int, user: dict = Depends(require_user)) -> dict:
    """原地重新解析已导入的电子书（主要用于修复老 PDF 的 OCR 断词，保留原有进度与生词关联）。"""
    with get_db() as conn:
        book = conn.execute("SELECT * FROM books WHERE id = ?", (book_id,)).fetchone()
        if not book:
            raise HTTPException(status_code=404, detail="书籍不存在")
        if user["role"] != "admin" and book["owner_id"] != user["id"]:
            raise HTTPException(status_code=403, detail="无权重新解析该书籍")
        file_path_str = (book["file_path"] or "").strip()
        if not file_path_str:
            raise HTTPException(status_code=400, detail="该书籍无原始文件，无法重新解析")
        stored_path = config.UPLOADS_DIR / Path(file_path_str).name
        if not stored_path.exists():
            stored_path = Path(file_path_str)
        if not stored_path.exists():
            raise HTTPException(status_code=404, detail="未找到原始电子书文件，请重新上传")

    try:
        parsed = parse_book_file(stored_path, f"{book['title']}.{book['format']}")
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"重新解析失败：{exc}") from exc

    with get_db() as conn:
        conn.execute("DELETE FROM book_chapters WHERE book_id = ?", (book_id,))
        for chap in parsed.chapters:
            conn.execute(
                """
                INSERT INTO book_chapters (book_id, chapter_index, title, content_json, page_number)
                VALUES (?, ?, ?, ?, ?)
                """,
                (book_id, chap.chapter_index, chap.title, chap.to_content_json(), chap.page_number),
            )
        conn.execute(
            "UPDATE books SET total_chapters = ?, word_count = ? WHERE id = ?",
            (len(parsed.chapters), parsed.word_count, book_id),
        )

    return {
        "ok": True,
        "book_id": book_id,
        "total_chapters": len(parsed.chapters),
        "word_count": parsed.word_count,
    }


class BookmarkCreatePayload(BaseModel):
    chapter_index: int = Field(0, ge=0)
    page_number: int = Field(0, ge=0)
    kind: str = Field("bookmark", pattern="^(bookmark|highlight)$")
    quote: str = Field("", max_length=1200)
    note: str = Field("", max_length=1200)
    color: str = Field("amber", pattern="^(amber|green|blue)$")
    rect_json: str = Field("", max_length=2000)


@router.get("/books/{book_id}/bookmarks")
def list_book_bookmarks(
    book_id: int,
    user: Optional[dict] = Depends(get_current_user_optional),
) -> dict:
    """获取当前用户在指定书籍中的所有书签与高亮批注。"""
    book = _get_book_or_404(book_id)
    if not _can_read_book(book, user):
        raise HTTPException(status_code=403, detail="无权访问此电子书")
    if not user:
        return {"items": []}

    with get_db() as conn:
        rows = conn.execute(
            """
            SELECT id, book_id, chapter_index, page_number, kind, quote, note, color, rect_json, created_at
            FROM bookmarks
            WHERE user_id = ? AND book_id = ?
            ORDER BY chapter_index ASC, id DESC
            """,
            (user["id"], book_id),
        ).fetchall()
    return {"items": [dict(r) for r in rows]}


@router.post("/books/{book_id}/bookmarks", status_code=status.HTTP_201_CREATED)
def create_book_bookmark(
    book_id: int,
    payload: BookmarkCreatePayload,
    user: dict = Depends(require_user),
) -> dict:
    """新增一条书签或 PDF/流式高亮批注。"""
    book = _get_book_or_404(book_id)
    if not _can_read_book(book, user):
        raise HTTPException(status_code=403, detail="无权访问此电子书")

    with get_db() as conn:
        cur = conn.execute(
            """
            INSERT INTO bookmarks (user_id, book_id, chapter_index, page_number, kind, quote, note, color, rect_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                user["id"],
                book_id,
                payload.chapter_index,
                payload.page_number,
                payload.kind,
                payload.quote.strip(),
                payload.note.strip(),
                payload.color,
                payload.rect_json.strip(),
            ),
        )
        row = conn.execute("SELECT * FROM bookmarks WHERE id = ?", (cur.lastrowid,)).fetchone()
    return {"item": dict(row)}


@router.delete("/books/{book_id}/bookmarks/{bookmark_id}")
def delete_book_bookmark(
    book_id: int,
    bookmark_id: int,
    user: dict = Depends(require_user),
) -> dict:
    """删除当前用户的指定书签或高亮批注。"""
    with get_db() as conn:
        cur = conn.execute(
            "DELETE FROM bookmarks WHERE id = ? AND book_id = ? AND user_id = ?",
            (bookmark_id, book_id, user["id"]),
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="书签不存在")
    return {"ok": True}

"""重点例句库管理与多格式导出路由。"""

from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import BaseModel, Field

from backend.db.database import get_db
from backend.services.auth_service import require_user
from backend.services.exporter import export_json, export_sentences_anki_csv, export_sentences_markdown

router = APIRouter(prefix="/api/sentences", tags=["sentences"])


class SentenceCreatePayload(BaseModel):
    original_text: str = Field(..., min_length=1, max_length=3000)
    translated_text: str = ""
    target_lang: str = "zh-CN"
    grammar_notes: str = ""
    book_id: Optional[int] = None
    book_title: str = ""
    chapter_index: int = 0
    sentence_index: int = 0
    tags: str = ""


class SentenceUpdatePayload(BaseModel):
    translated_text: Optional[str] = None
    grammar_notes: Optional[str] = None
    tags: Optional[str] = None


@router.get("")
def list_sentences(
    q: str = Query(""),
    tag: str = Query(""),
    book_id: Optional[int] = Query(None),
    user: dict = Depends(require_user),
) -> dict:
    """获取当前用户的重点例句列表。"""
    conditions = ["user_id = ?"]
    params: list = [user["id"]]

    if q.strip():
        kw = f"%{q.strip()}%"
        conditions.append("(original_text LIKE ? OR translated_text LIKE ? OR grammar_notes LIKE ?)")
        params.extend([kw, kw, kw])
    if tag.strip():
        conditions.append("tags LIKE ?")
        params.append(f"%{tag.strip()}%")
    if book_id is not None:
        conditions.append("book_id = ?")
        params.append(book_id)

    where_sql = " AND ".join(conditions)
    with get_db() as conn:
        rows = conn.execute(
            f"SELECT * FROM sentence_items WHERE {where_sql} ORDER BY created_at DESC, id DESC",
            params,
        ).fetchall()
    return {"items": [dict(r) for r in rows]}


@router.post("", status_code=status.HTTP_201_CREATED)
def create_sentence(payload: SentenceCreatePayload, user: dict = Depends(require_user)) -> dict:
    """收藏重点例句（保留原书出处与句子定位）。"""
    book_title = payload.book_title.strip()
    if payload.book_id and not book_title:
        with get_db() as conn:
            b = conn.execute("SELECT title FROM books WHERE id = ?", (payload.book_id,)).fetchone()
            if b:
                book_title = b["title"]

    with get_db() as conn:
        cur = conn.execute(
            """
            INSERT INTO sentence_items
            (user_id, original_text, translated_text, target_lang, grammar_notes,
             book_id, book_title, chapter_index, sentence_index, tags)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                user["id"],
                payload.original_text.strip(),
                payload.translated_text.strip(),
                payload.target_lang.strip() or "zh-CN",
                payload.grammar_notes.strip(),
                payload.book_id,
                book_title,
                payload.chapter_index,
                payload.sentence_index,
                payload.tags.strip(),
            ),
        )
        row = conn.execute("SELECT * FROM sentence_items WHERE id = ?", (cur.lastrowid,)).fetchone()
    return {"item": dict(row)}


@router.put("/{item_id}")
def update_sentence(item_id: int, payload: SentenceUpdatePayload, user: dict = Depends(require_user)) -> dict:
    """编辑重点例句的译文、笔记或标签。"""
    with get_db() as conn:
        row = conn.execute(
            "SELECT * FROM sentence_items WHERE id = ? AND user_id = ?",
            (item_id, user["id"]),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="例句记录不存在")
        cur = dict(row)
        conn.execute(
            """
            UPDATE sentence_items
            SET translated_text = ?, grammar_notes = ?, tags = ?
            WHERE id = ? AND user_id = ?
            """,
            (
                payload.translated_text if payload.translated_text is not None else cur["translated_text"],
                payload.grammar_notes if payload.grammar_notes is not None else cur["grammar_notes"],
                payload.tags if payload.tags is not None else cur["tags"],
                item_id,
                user["id"],
            ),
        )
        updated = conn.execute("SELECT * FROM sentence_items WHERE id = ?", (item_id,)).fetchone()
    return {"item": dict(updated)}


@router.delete("/{item_id}")
def delete_sentence(item_id: int, user: dict = Depends(require_user)) -> dict:
    """删除重点例句。"""
    with get_db() as conn:
        cur = conn.execute("DELETE FROM sentence_items WHERE id = ? AND user_id = ?", (item_id, user["id"]))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="例句记录不存在")
    return {"ok": True}


@router.get("/books-filter")
def list_sentence_books(user: dict = Depends(require_user)) -> dict:
    """返回当前用户重点例句关联过的书籍列表（供按书筛选下拉使用）。"""
    with get_db() as conn:
        rows = conn.execute(
            """
            SELECT book_id, COALESCE(NULLIF(book_title, ''), '未关联书籍') AS book_title, COUNT(*) AS cnt
            FROM sentence_items
            WHERE user_id = ? AND book_id IS NOT NULL
            GROUP BY book_id, book_title
            ORDER BY cnt DESC
            """,
            (user["id"],),
        ).fetchall()
    return {"items": [dict(r) for r in rows]}


@router.get("/export")
def export_sentences(
    fmt: str = Query("markdown", pattern="^(anki_csv|markdown|json)$"),
    q: str = Query(""),
    tag: str = Query(""),
    book_id: Optional[int] = Query(None),
    user: dict = Depends(require_user),
):
    """导出重点例句（支持按筛选条件导出）为 Anki CSV / Markdown / JSON。"""
    conditions = ["user_id = ?"]
    params: list = [user["id"]]
    if q.strip():
        kw = f"%{q.strip()}%"
        conditions.append("(original_text LIKE ? OR translated_text LIKE ? OR grammar_notes LIKE ?)")
        params.extend([kw, kw, kw])
    if tag.strip():
        conditions.append("tags LIKE ?")
        params.append(f"%{tag.strip()}%")
    if book_id is not None:
        conditions.append("book_id = ?")
        params.append(book_id)

    with get_db() as conn:
        rows = conn.execute(
            f"SELECT * FROM sentence_items WHERE {' AND '.join(conditions)} ORDER BY created_at DESC",
            params,
        ).fetchall()
    items = [dict(r) for r in rows]

    if fmt == "anki_csv":
        content = export_sentences_anki_csv(items)
        return Response(
            content=content.encode("utf-8"),
            media_type="text/csv; charset=utf-8",
            headers={"Content-Disposition": 'attachment; filename="lingoshelf_sentences_anki.csv"'},
        )
    if fmt == "markdown":
        content = export_sentences_markdown(items)
        return Response(
            content=content.encode("utf-8"),
            media_type="text/markdown; charset=utf-8",
            headers={"Content-Disposition": 'attachment; filename="lingoshelf_sentences.md"'},
        )
    content = export_json(items)
    return Response(
        content=content.encode("utf-8"),
        media_type="application/json; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="lingoshelf_sentences.json"'},
    )

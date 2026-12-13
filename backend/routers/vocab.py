"""生词本管理、原文高亮词表索引与多格式导出路由。"""

from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import BaseModel, Field

from backend.db.database import get_db
from backend.services.auth_service import get_current_user_optional, require_user
from backend.services.exporter import export_json, export_vocab_anki_csv, export_vocab_markdown
from backend.services.local_dict import lookup_local_dict
from backend.services.translator import normalize_word, simple_lemma

router = APIRouter(prefix="/api/vocab", tags=["vocab"])


class VocabCreatePayload(BaseModel):
    word: str = Field(..., min_length=1, max_length=100)
    lemma: str = ""
    phonetic: str = ""
    audio_url: str = ""
    pos: str = ""
    translation: str = ""
    context_meaning: str = ""
    source_sentence: str = ""
    target_lang: str = "zh-CN"
    book_id: Optional[int] = None
    book_title: str = ""
    chapter_index: int = 0
    sentence_index: int = 0
    tags: str = ""
    note: str = ""


class VocabUpdatePayload(BaseModel):
    translation: Optional[str] = None
    context_meaning: Optional[str] = None
    tags: Optional[str] = None
    note: Optional[str] = None


class VocabBatchImportPayload(BaseModel):
    words: list[str] = Field(..., min_length=1, max_length=500)
    tags: str = ""
    target_lang: str = "zh-CN"


@router.get("/books-filter")
def list_vocab_books(user: dict = Depends(require_user)) -> dict:
    """返回当前用户生词本关联过的书籍列表（供按书筛选下拉使用）。"""
    with get_db() as conn:
        rows = conn.execute(
            """
            SELECT book_id, COALESCE(NULLIF(book_title, ''), '未关联书籍') AS book_title, COUNT(*) AS cnt
            FROM vocab_items
            WHERE user_id = ? AND book_id IS NOT NULL
            GROUP BY book_id, book_title
            ORDER BY cnt DESC
            """,
            (user["id"],),
        ).fetchall()
    return {"items": [dict(r) for r in rows]}


@router.post("/batch-import", status_code=status.HTTP_201_CREATED)
def batch_import_vocab(payload: VocabBatchImportPayload, user: dict = Depends(require_user)) -> dict:
    """批量导入生词表，利用本地 ECDICT 词典 0ms 自动补全音标、词性、释义与考纲标签。"""
    imported = 0
    matched_dict = 0
    user_tags = [t.strip() for t in payload.tags.split(",") if t.strip()]

    with get_db() as conn:
        for raw in payload.words:
            clean = normalize_word(raw)
            if not clean or len(clean) > 80:
                continue
            hit = lookup_local_dict(clean)
            if hit:
                matched_dict += 1
                lemma = hit["lemma"]
                phonetic = hit["phonetic"]
                pos = hit["pos"]
                translation = hit["translation"]
                merged_tags = ",".join(dict.fromkeys([*user_tags, *hit.get("exam_tags", [])[:2]]))
            else:
                lemma = simple_lemma(clean)
                phonetic = ""
                pos = ""
                translation = ""
                merged_tags = ",".join(user_tags)

            conn.execute(
                """
                INSERT INTO vocab_items
                (user_id, word, lemma, phonetic, pos, translation, context_meaning, target_lang, tags)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(user_id, lemma, target_lang) DO UPDATE SET
                    phonetic = CASE WHEN vocab_items.phonetic = '' THEN excluded.phonetic ELSE vocab_items.phonetic END,
                    pos = CASE WHEN vocab_items.pos = '' THEN excluded.pos ELSE vocab_items.pos END,
                    translation = CASE WHEN vocab_items.translation = '' THEN excluded.translation ELSE vocab_items.translation END,
                    context_meaning = CASE WHEN vocab_items.context_meaning = '' THEN excluded.context_meaning ELSE vocab_items.context_meaning END,
                    tags = CASE WHEN vocab_items.tags = '' THEN excluded.tags ELSE vocab_items.tags END
                """,
                (
                    user["id"],
                    clean,
                    lemma,
                    phonetic,
                    pos,
                    translation,
                    translation,
                    payload.target_lang or "zh-CN",
                    merged_tags,
                ),
            )
            imported += 1

    return {"ok": True, "imported": imported, "matched_dict": matched_dict}


@router.get("")
def list_vocab(
    q: str = Query(""),
    tag: str = Query(""),
    book_id: Optional[int] = Query(None),
    due_only: bool = Query(False),
    user: dict = Depends(require_user),
) -> dict:
    """分页/筛选获取当前用户的生词本。"""
    conditions = ["user_id = ?"]
    params: list = [user["id"]]

    if q.strip():
        kw = f"%{q.strip()}%"
        conditions.append("(word LIKE ? OR translation LIKE ? OR context_meaning LIKE ? OR source_sentence LIKE ? OR note LIKE ?)")
        params.extend([kw, kw, kw, kw, kw])
    if tag.strip():
        conditions.append("tags LIKE ?")
        params.append(f"%{tag.strip()}%")
    if book_id is not None:
        conditions.append("book_id = ?")
        params.append(book_id)
    if due_only:
        conditions.append("next_review_at <= datetime('now')")

    where_sql = " AND ".join(conditions)
    with get_db() as conn:
        rows = conn.execute(
            f"SELECT * FROM vocab_items WHERE {where_sql} ORDER BY created_at DESC, id DESC",
            params,
        ).fetchall()
    return {"items": [dict(r) for r in rows]}


@router.get("/words-index")
def get_vocab_words_index(user: Optional[dict] = Depends(get_current_user_optional)) -> dict:
    """返回已收藏单词集合及其 SM-2 掌握度等级（new/learning/mastered），供阅读器分级高亮。"""
    if not user:
        return {"words": [], "lemmas": [], "levels": {}}
    with get_db() as conn:
        rows = conn.execute(
            "SELECT word, lemma, repetitions FROM vocab_items WHERE user_id = ?",
            (user["id"],),
        ).fetchall()

    words_set: set[str] = set()
    lemmas_set: set[str] = set()
    levels: dict[str, str] = {}
    rank = {"new": 1, "learning": 2, "mastered": 3}

    for r in rows:
        reps = int(r["repetitions"] or 0)
        lvl = "mastered" if reps >= 3 else ("learning" if reps == 2 else "new")
        w = (r["word"] or "").lower()
        lm = (r["lemma"] or "").lower()
        if w:
            words_set.add(w)
            if w not in levels or rank[lvl] > rank[levels[w]]:
                levels[w] = lvl
        if lm:
            lemmas_set.add(lm)
            if lm not in levels or rank[lvl] > rank[levels[lm]]:
                levels[lm] = lvl

    return {"words": sorted(words_set), "lemmas": sorted(lemmas_set), "levels": levels}


@router.post("", status_code=status.HTTP_201_CREATED)
def upsert_vocab(payload: VocabCreatePayload, user: dict = Depends(require_user)) -> dict:
    """加入或更新生词本（按词元 + 目标语言自动去重合并）。"""
    clean_word = normalize_word(payload.word)
    lemma = (payload.lemma.strip() or simple_lemma(clean_word)).lower()

    book_title = payload.book_title.strip()
    if payload.book_id and not book_title:
        with get_db() as conn:
            b = conn.execute("SELECT title FROM books WHERE id = ?", (payload.book_id,)).fetchone()
            if b:
                book_title = b["title"]

    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO vocab_items
            (user_id, word, lemma, phonetic, audio_url, pos, translation, context_meaning,
             source_sentence, target_lang, book_id, book_title, chapter_index, sentence_index, tags, note)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id, lemma, target_lang) DO UPDATE SET
                word = excluded.word,
                phonetic = CASE WHEN excluded.phonetic != '' THEN excluded.phonetic ELSE vocab_items.phonetic END,
                audio_url = CASE WHEN excluded.audio_url != '' THEN excluded.audio_url ELSE vocab_items.audio_url END,
                pos = CASE WHEN excluded.pos != '' THEN excluded.pos ELSE vocab_items.pos END,
                translation = CASE WHEN excluded.translation != '' THEN excluded.translation ELSE vocab_items.translation END,
                context_meaning = CASE WHEN excluded.context_meaning != '' THEN excluded.context_meaning ELSE vocab_items.context_meaning END,
                source_sentence = CASE WHEN excluded.source_sentence != '' THEN excluded.source_sentence ELSE vocab_items.source_sentence END,
                book_id = COALESCE(excluded.book_id, vocab_items.book_id),
                book_title = CASE WHEN excluded.book_title != '' THEN excluded.book_title ELSE vocab_items.book_title END,
                chapter_index = excluded.chapter_index,
                sentence_index = excluded.sentence_index,
                tags = CASE WHEN excluded.tags != '' THEN excluded.tags ELSE vocab_items.tags END,
                note = CASE WHEN excluded.note != '' THEN excluded.note ELSE vocab_items.note END
            """,
            (
                user["id"],
                clean_word,
                lemma,
                payload.phonetic.strip(),
                payload.audio_url.strip(),
                payload.pos.strip(),
                payload.translation.strip(),
                payload.context_meaning.strip() or payload.translation.strip(),
                payload.source_sentence.strip(),
                payload.target_lang.strip() or "zh-CN",
                payload.book_id,
                book_title,
                payload.chapter_index,
                payload.sentence_index,
                payload.tags.strip(),
                payload.note.strip(),
            ),
        )
        row = conn.execute(
            "SELECT * FROM vocab_items WHERE user_id = ? AND lemma = ? AND target_lang = ?",
            (user["id"], lemma, payload.target_lang.strip() or "zh-CN"),
        ).fetchone()
        from backend.routers.review import record_study_activity
        record_study_activity(conn, user["id"], vocab_added=1)

    return {"item": dict(row)}


@router.put("/{item_id}")
def update_vocab(item_id: int, payload: VocabUpdatePayload, user: dict = Depends(require_user)) -> dict:
    """更新生词笔记、标签或释义。"""
    with get_db() as conn:
        row = conn.execute(
            "SELECT * FROM vocab_items WHERE id = ? AND user_id = ?",
            (item_id, user["id"]),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="生词记录不存在")
        cur = dict(row)
        conn.execute(
            """
            UPDATE vocab_items
            SET translation = ?, context_meaning = ?, tags = ?, note = ?
            WHERE id = ? AND user_id = ?
            """,
            (
                payload.translation if payload.translation is not None else cur["translation"],
                payload.context_meaning if payload.context_meaning is not None else cur["context_meaning"],
                payload.tags if payload.tags is not None else cur["tags"],
                payload.note if payload.note is not None else cur["note"],
                item_id,
                user["id"],
            ),
        )
        updated = conn.execute("SELECT * FROM vocab_items WHERE id = ?", (item_id,)).fetchone()
    return {"item": dict(updated)}


@router.delete("/{item_id}")
def delete_vocab(item_id: int, user: dict = Depends(require_user)) -> dict:
    """删除指定生词。"""
    with get_db() as conn:
        cur = conn.execute("DELETE FROM vocab_items WHERE id = ? AND user_id = ?", (item_id, user["id"]))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="生词记录不存在")
    return {"ok": True}


@router.get("/export")
def export_vocab(
    fmt: str = Query("anki_csv", pattern="^(anki_csv|markdown|json)$"),
    q: str = Query(""),
    tag: str = Query(""),
    book_id: Optional[int] = Query(None),
    user: dict = Depends(require_user),
):
    """导出用户生词本（支持按当前筛选条件导出）为 Anki CSV / Markdown / JSON。"""
    conditions = ["user_id = ?"]
    params: list = [user["id"]]
    if q.strip():
        kw = f"%{q.strip()}%"
        conditions.append("(word LIKE ? OR translation LIKE ? OR context_meaning LIKE ? OR source_sentence LIKE ? OR note LIKE ?)")
        params.extend([kw, kw, kw, kw, kw])
    if tag.strip():
        conditions.append("tags LIKE ?")
        params.append(f"%{tag.strip()}%")
    if book_id is not None:
        conditions.append("book_id = ?")
        params.append(book_id)

    with get_db() as conn:
        rows = conn.execute(
            f"SELECT * FROM vocab_items WHERE {' AND '.join(conditions)} ORDER BY created_at DESC",
            params,
        ).fetchall()
    items = [dict(r) for r in rows]

    if fmt == "anki_csv":
        content = export_vocab_anki_csv(items)
        return Response(
            content=content.encode("utf-8"),
            media_type="text/csv; charset=utf-8",
            headers={"Content-Disposition": 'attachment; filename="lingoshelf_vocab_anki.csv"'},
        )
    if fmt == "markdown":
        content = export_vocab_markdown(items)
        return Response(
            content=content.encode("utf-8"),
            media_type="text/markdown; charset=utf-8",
            headers={"Content-Disposition": 'attachment; filename="lingoshelf_vocab.md"'},
        )
    content = export_json(items)
    return Response(
        content=content.encode("utf-8"),
        media_type="application/json; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="lingoshelf_vocab.json"'},
    )

"""SM-2 间隔重复闪卡复习与学习统计路由。"""

from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from backend.db.database import get_db
from backend.services.auth_service import require_user
from backend.services.sm2 import compute_sm2

router = APIRouter(prefix="/api/review", tags=["review"])


class ReviewSubmitPayload(BaseModel):
    item_type: str = Field(..., pattern="^(vocab|sentence)$")
    item_id: int
    rating: int = Field(..., ge=1, le=4)


@router.get("/summary")
def get_review_summary(user: dict = Depends(require_user)) -> dict:
    """获取当前用户的词汇/例句总数与今日待复习统计。"""
    uid = user["id"]
    with get_db() as conn:
        vocab_total = conn.execute("SELECT COUNT(*) AS c FROM vocab_items WHERE user_id = ?", (uid,)).fetchone()["c"]
        vocab_due = conn.execute(
            "SELECT COUNT(*) AS c FROM vocab_items WHERE user_id = ? AND next_review_at <= datetime('now')",
            (uid,),
        ).fetchone()["c"]
        vocab_mastered = conn.execute(
            "SELECT COUNT(*) AS c FROM vocab_items WHERE user_id = ? AND repetitions >= 3",
            (uid,),
        ).fetchone()["c"]

        sent_total = conn.execute("SELECT COUNT(*) AS c FROM sentence_items WHERE user_id = ?", (uid,)).fetchone()["c"]
        sent_due = conn.execute(
            "SELECT COUNT(*) AS c FROM sentence_items WHERE user_id = ? AND next_review_at <= datetime('now')",
            (uid,),
        ).fetchone()["c"]
        sent_mastered = conn.execute(
            "SELECT COUNT(*) AS c FROM sentence_items WHERE user_id = ? AND repetitions >= 3",
            (uid,),
        ).fetchone()["c"]

    return {
        "vocab_total": vocab_total,
        "vocab_due": vocab_due,
        "vocab_mastered": vocab_mastered,
        "sentence_total": sent_total,
        "sentence_due": sent_due,
        "sentence_mastered": sent_mastered,
        "total_due": vocab_due + sent_due,
    }


@router.get("/queue")
def get_review_queue(
    kind: str = Query("all", pattern="^(all|vocab|sentence)$"),
    include_upcoming: bool = Query(False),
    book_id: Optional[int] = Query(None),
    limit: int = Query(30, ge=1, le=100),
    user: dict = Depends(require_user),
) -> dict:
    """获取闪卡复习队列（默认优先返回已到期卡片）。"""
    uid = user["id"]
    cards: list[dict] = []

    with get_db() as conn:
        if kind in ("all", "vocab"):
            conds = ["user_id = ?"]
            params: list = [uid]
            if not include_upcoming:
                conds.append("next_review_at <= datetime('now')")
            if book_id is not None:
                conds.append("book_id = ?")
                params.append(book_id)
            rows = conn.execute(
                f"""
                SELECT * FROM vocab_items
                WHERE {' AND '.join(conds)}
                ORDER BY next_review_at ASC, id ASC
                LIMIT ?
                """,
                [*params, limit],
            ).fetchall()
            for r in rows:
                d = dict(r)
                d["item_type"] = "vocab"
                cards.append(d)

        if kind in ("all", "sentence"):
            conds = ["user_id = ?"]
            params = [uid]
            if not include_upcoming:
                conds.append("next_review_at <= datetime('now')")
            if book_id is not None:
                conds.append("book_id = ?")
                params.append(book_id)
            rows = conn.execute(
                f"""
                SELECT * FROM sentence_items
                WHERE {' AND '.join(conds)}
                ORDER BY next_review_at ASC, id ASC
                LIMIT ?
                """,
                [*params, limit],
            ).fetchall()
            for r in rows:
                d = dict(r)
                d["item_type"] = "sentence"
                cards.append(d)

    cards.sort(key=lambda x: x.get("next_review_at", ""))
    return {"items": cards[:limit]}


@router.post("/submit")
def submit_review(payload: ReviewSubmitPayload, user: dict = Depends(require_user)) -> dict:
    """提交单张卡片的 SM-2 复习评分并更新下次复习时间。"""
    table = "vocab_items" if payload.item_type == "vocab" else "sentence_items"

    with get_db() as conn:
        row = conn.execute(
            f"SELECT id, repetitions, interval_days, ease_factor FROM {table} WHERE id = ? AND user_id = ?",
            (payload.item_id, user["id"]),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="复习条目不存在")

        result = compute_sm2(
            rating=payload.rating,
            repetitions=int(row["repetitions"]),
            interval_days=int(row["interval_days"]),
            ease_factor=float(row["ease_factor"]),
        )

        conn.execute(
            f"""
            UPDATE {table}
            SET repetitions = ?, interval_days = ?, ease_factor = ?, next_review_at = ?
            WHERE id = ? AND user_id = ?
            """,
            (
                result.repetitions,
                result.interval_days,
                result.ease_factor,
                result.next_review_at,
                payload.item_id,
                user["id"],
            ),
        )

    return {
        "ok": True,
        "repetitions": result.repetitions,
        "interval_days": result.interval_days,
        "ease_factor": result.ease_factor,
        "next_review_at": result.next_review_at,
    }

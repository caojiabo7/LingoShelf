"""SM-2 间隔重复闪卡复习与学习统计路由。"""

from __future__ import annotations

from datetime import date, timedelta
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from backend.db.database import get_db
from backend.services.auth_service import require_user
from backend.services.sm2 import compute_sm2

router = APIRouter(prefix="/api/review", tags=["review"])


def record_study_activity(
    conn,
    user_id: int,
    *,
    reading_seconds: int = 0,
    review_count: int = 0,
    vocab_added: int = 0,
    study_date: Optional[str] = None,
) -> None:
    """累计当日学习打卡指标（阅读时长 / 复习次数 / 收录生词数）。"""
    day_str = study_date or date.today().isoformat()
    conn.execute(
        """
        INSERT INTO study_daily_logs (user_id, study_date, reading_seconds, review_count, vocab_added, updated_at)
        VALUES (?, ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(user_id, study_date) DO UPDATE SET
            reading_seconds = study_daily_logs.reading_seconds + excluded.reading_seconds,
            review_count = study_daily_logs.review_count + excluded.review_count,
            vocab_added = study_daily_logs.vocab_added + excluded.vocab_added,
            updated_at = datetime('now')
        """,
        (user_id, day_str, max(0, int(reading_seconds)), max(0, int(review_count)), max(0, int(vocab_added))),
    )


class StudyPingPayload(BaseModel):
    seconds: int = Field(30, ge=5, le=120)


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
        record_study_activity(conn, user["id"], review_count=1)

    return {
        "ok": True,
        "repetitions": result.repetitions,
        "interval_days": result.interval_days,
        "ease_factor": result.ease_factor,
        "next_review_at": result.next_review_at,
    }


@router.post("/ping")
def ping_reading_time(payload: StudyPingPayload, user: dict = Depends(require_user)) -> dict:
    """阅读器轻量心跳：记录活跃阅读时长（单次封顶 120 秒）。"""
    with get_db() as conn:
        record_study_activity(conn, user["id"], reading_seconds=payload.seconds)
    return {"ok": True}


@router.get("/stats")
def get_study_stats(user: dict = Depends(require_user)) -> dict:
    """获取学习数据看板：连续打卡天数、阅读时长、词汇掌握分布与近 30 天热力图。"""
    uid = user["id"]
    today = date.today()
    today_str = today.isoformat()
    start_30 = (today - timedelta(days=29)).isoformat()

    with get_db() as conn:
        vocab_new = conn.execute(
            "SELECT COUNT(*) AS c FROM vocab_items WHERE user_id = ? AND repetitions <= 1", (uid,)
        ).fetchone()["c"]
        vocab_learning = conn.execute(
            "SELECT COUNT(*) AS c FROM vocab_items WHERE user_id = ? AND repetitions = 2", (uid,)
        ).fetchone()["c"]
        vocab_mastered = conn.execute(
            "SELECT COUNT(*) AS c FROM vocab_items WHERE user_id = ? AND repetitions >= 3", (uid,)
        ).fetchone()["c"]
        known_count = conn.execute("SELECT COUNT(*) AS c FROM known_words WHERE user_id = ?", (uid,)).fetchone()["c"]
        sentence_total = conn.execute("SELECT COUNT(*) AS c FROM sentence_items WHERE user_id = ?", (uid,)).fetchone()["c"]
        bookmark_total = conn.execute("SELECT COUNT(*) AS c FROM bookmarks WHERE user_id = ?", (uid,)).fetchone()["c"]

        all_logs = conn.execute(
            """
            SELECT study_date, reading_seconds, review_count, vocab_added
            FROM study_daily_logs
            WHERE user_id = ?
            ORDER BY study_date DESC
            """,
            (uid,),
        ).fetchall()

    log_map = {r["study_date"]: dict(r) for r in all_logs}
    active_dates = {
        d
        for d, row in log_map.items()
        if (row["reading_seconds"] > 0 or row["review_count"] > 0 or row["vocab_added"] > 0)
    }

    # 计算连续打卡天数（若今日尚未打卡，允许从昨日顺延统计不断档）
    streak = 0
    cursor = today if today_str in active_dates else (today - timedelta(days=1))
    while cursor.isoformat() in active_dates:
        streak += 1
        cursor -= timedelta(days=1)

    total_reading_seconds = sum(int(r["reading_seconds"] or 0) for r in all_logs)
    total_reviews = sum(int(r["review_count"] or 0) for r in all_logs)
    today_row = log_map.get(today_str, {"reading_seconds": 0, "review_count": 0, "vocab_added": 0})

    heatmap: list[dict] = []
    for offset in range(29, -1, -1):
        d_str = (today - timedelta(days=offset)).isoformat()
        row = log_map.get(d_str)
        r_sec = int(row["reading_seconds"]) if row else 0
        rev = int(row["review_count"]) if row else 0
        v_add = int(row["vocab_added"]) if row else 0
        r_min = round(r_sec / 60.0, 1)
        score = int(r_min) + rev * 2 + v_add * 2
        level = 0 if score == 0 else (1 if score < 6 else (2 if score < 16 else (3 if score < 30 else 4)))
        heatmap.append(
            {
                "date": d_str,
                "reading_minutes": r_min,
                "reviews": rev,
                "vocab_added": v_add,
                "level": level,
            }
        )

    return {
        "streak_days": streak,
        "total_active_days": len(active_dates),
        "total_reading_minutes": round(total_reading_seconds / 60.0, 1),
        "today_reading_minutes": round(int(today_row["reading_seconds"]) / 60.0, 1),
        "today_reviews": int(today_row["review_count"]),
        "today_vocab_added": int(today_row["vocab_added"]),
        "total_reviews": total_reviews,
        "vocab_distribution": {
            "new": vocab_new,
            "learning": vocab_learning,
            "mastered": vocab_mastered,
            "known": known_count,
        },
        "sentence_total": sentence_total,
        "bookmark_total": bookmark_total,
        "heatmap": heatmap,
        "range_start": start_30,
        "range_end": today_str,
    }

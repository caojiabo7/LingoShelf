"""跨端学习记录无损合并同步路由（支持标准 WebDAV 如坚果云 + 同 Wi-Fi 局域网配对直连）。"""

from __future__ import annotations

import json
import secrets
import socket
import threading
import time
from datetime import datetime, timezone
from typing import Any, Optional

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field

from backend.db.database import get_db
from backend.services.auth_service import decrypt_json_blob, encrypt_json_blob, mask_api_key, require_user
from backend.services.security import get_client_ip, rate_limiter, validate_llm_base_url

router = APIRouter(prefix="/api/sync", tags=["sync"])

# 局域网 6 位一次性配对码存储（内存态，默认 5 分钟过期）
_LAN_PAIR_LOCK = threading.Lock()
_LAN_PAIR_CODES: dict[str, dict[str, Any]] = {}
_LAN_PAIR_TTL_SECONDS = 300


def _norm_book_title(title: str) -> str:
    return " ".join(str(title or "").strip().lower().split())


def _detect_lan_url(request: Request) -> str:
    from backend.routers.glossary import _detect_lan_ip

    port = request.url.port or (443 if request.url.scheme == "https" else 80)
    lan_ip = _detect_lan_ip()
    scheme = request.url.scheme or "http"
    return f"{scheme}://{lan_ip}:{port}"


def export_user_sync_snapshot(conn, user_id: int) -> dict[str, Any]:
    """导出当前用户的跨端学习记录快照（不含重型电子书原文件，按书名关联跨设备书籍）。"""
    book_rows = conn.execute(
        "SELECT id, title, format FROM books WHERE visibility = 'public' OR owner_id = ?",
        (user_id,),
    ).fetchall()
    book_title_by_id = {int(r["id"]): str(r["title"]) for r in book_rows}

    vocab_rows = conn.execute(
        """
        SELECT word, lemma, phonetic, audio_url, pos, translation, context_meaning,
               source_sentence, target_lang, book_id, book_title, chapter_index,
               sentence_index, tags, note, repetitions, interval_days, ease_factor,
               next_review_at, created_at
        FROM vocab_items WHERE user_id = ?
        """,
        (user_id,),
    ).fetchall()
    vocab_list = []
    for r in vocab_rows:
        d = dict(r)
        if not d.get("book_title") and d.get("book_id") in book_title_by_id:
            d["book_title"] = book_title_by_id[d["book_id"]]
        d.pop("book_id", None)
        vocab_list.append(d)

    sent_rows = conn.execute(
        """
        SELECT original_text, translated_text, target_lang, grammar_notes,
               book_id, book_title, chapter_index, sentence_index, tags,
               repetitions, interval_days, ease_factor, next_review_at, created_at
        FROM sentence_items WHERE user_id = ?
        """,
        (user_id,),
    ).fetchall()
    sent_list = []
    for r in sent_rows:
        d = dict(r)
        if not d.get("book_title") and d.get("book_id") in book_title_by_id:
            d["book_title"] = book_title_by_id[d["book_id"]]
        d.pop("book_id", None)
        sent_list.append(d)

    prog_rows = conn.execute(
        """
        SELECT rp.book_id, b.title AS book_title, rp.chapter_index, rp.scroll_ratio, rp.updated_at
        FROM reading_progress rp
        JOIN books b ON b.id = rp.book_id
        WHERE rp.user_id = ?
        """,
        (user_id,),
    ).fetchall()
    progress_list = [
        {
            "book_title": r["book_title"],
            "chapter_index": int(r["chapter_index"]),
            "scroll_ratio": float(r["scroll_ratio"]),
            "updated_at": str(r["updated_at"]),
        }
        for r in prog_rows
    ]

    bm_rows = conn.execute(
        """
        SELECT bm.chapter_index, bm.page_number, bm.kind, bm.quote, bm.note, bm.color, bm.rect_json, bm.created_at,
               b.title AS book_title
        FROM bookmarks bm
        JOIN books b ON b.id = bm.book_id
        WHERE bm.user_id = ?
        """,
        (user_id,),
    ).fetchall()
    bookmark_list = [dict(r) for r in bm_rows]

    known_rows = conn.execute(
        "SELECT lemma, word, created_at FROM known_words WHERE user_id = ?", (user_id,)
    ).fetchall()
    glossary_rows = conn.execute(
        "SELECT term, term_lower, translation, domain, note, created_at FROM glossary_terms WHERE user_id = ?",
        (user_id,),
    ).fetchall()
    log_rows = conn.execute(
        "SELECT study_date, reading_seconds, review_count, vocab_added, updated_at FROM study_daily_logs WHERE user_id = ?",
        (user_id,),
    ).fetchall()

    return {
        "schema": "lingoshelf_sync_v1",
        "exported_at": datetime.now(timezone.utc).isoformat(),
        "vocab": vocab_list,
        "sentences": sent_list,
        "progress": progress_list,
        "bookmarks": bookmark_list,
        "known_words": [dict(r) for r in known_rows],
        "glossary": [dict(r) for r in glossary_rows],
        "study_logs": [dict(r) for r in log_rows],
    }


def merge_user_sync_snapshot(conn, user_id: int, incoming: dict[str, Any]) -> dict[str, int]:
    """将远端同步快照按自然键无损合并到当前用户数据库，返回各维度新增/更新统计。"""
    if not isinstance(incoming, dict):
        raise ValueError("同步快照格式无效")

    book_rows = conn.execute(
        "SELECT id, title FROM books WHERE visibility = 'public' OR owner_id = ?",
        (user_id,),
    ).fetchall()
    book_id_by_norm_title = {_norm_book_title(r["title"]): int(r["id"]) for r in book_rows}

    stats = {
        "vocab_merged": 0,
        "sentences_merged": 0,
        "progress_merged": 0,
        "bookmarks_merged": 0,
        "known_merged": 0,
        "glossary_merged": 0,
        "logs_merged": 0,
    }

    # 1. 合并生词（保留复习次数更高 / 下次复习时间更晚的进度，互补笔记与标签）
    for v in incoming.get("vocab") or []:
        word = str(v.get("word") or "").strip()
        lemma = str(v.get("lemma") or word).strip().lower()
        target_lang = str(v.get("target_lang") or "zh-CN").strip() or "zh-CN"
        if not word or not lemma:
            continue
        book_title = str(v.get("book_title") or "").strip()
        mapped_book_id = book_id_by_norm_title.get(_norm_book_title(book_title)) if book_title else None

        existing = conn.execute(
            "SELECT * FROM vocab_items WHERE user_id = ? AND lemma = ? AND target_lang = ?",
            (user_id, lemma, target_lang),
        ).fetchone()
        inc_reps = int(v.get("repetitions") or 0)
        inc_interval = int(v.get("interval_days") or 0)
        inc_ease = float(v.get("ease_factor") or 2.5)
        inc_next = str(v.get("next_review_at") or datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"))

        if not existing:
            conn.execute(
                """
                INSERT INTO vocab_items
                (user_id, word, lemma, phonetic, audio_url, pos, translation, context_meaning,
                 source_sentence, target_lang, book_id, book_title, chapter_index, sentence_index,
                 tags, note, repetitions, interval_days, ease_factor, next_review_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    user_id,
                    word,
                    lemma,
                    str(v.get("phonetic") or ""),
                    str(v.get("audio_url") or ""),
                    str(v.get("pos") or ""),
                    str(v.get("translation") or ""),
                    str(v.get("context_meaning") or v.get("translation") or ""),
                    str(v.get("source_sentence") or ""),
                    target_lang,
                    mapped_book_id,
                    book_title,
                    int(v.get("chapter_index") or 0),
                    int(v.get("sentence_index") or 0),
                    str(v.get("tags") or ""),
                    str(v.get("note") or ""),
                    inc_reps,
                    inc_interval,
                    inc_ease,
                    inc_next,
                ),
            )
            stats["vocab_merged"] += 1
        else:
            take_sm2 = inc_reps > int(existing["repetitions"]) or (
                inc_reps == int(existing["repetitions"]) and inc_next > str(existing["next_review_at"])
            )
            new_note = existing["note"] or str(v.get("note") or "")
            new_tags = existing["tags"] or str(v.get("tags") or "")
            if take_sm2 or new_note != existing["note"] or new_tags != existing["tags"]:
                conn.execute(
                    """
                    UPDATE vocab_items
                    SET repetitions = ?, interval_days = ?, ease_factor = ?, next_review_at = ?,
                        note = ?, tags = ?
                    WHERE id = ?
                    """,
                    (
                        inc_reps if take_sm2 else existing["repetitions"],
                        inc_interval if take_sm2 else existing["interval_days"],
                        inc_ease if take_sm2 else existing["ease_factor"],
                        inc_next if take_sm2 else existing["next_review_at"],
                        new_note,
                        new_tags,
                        existing["id"],
                    ),
                )
                stats["vocab_merged"] += 1

    # 2. 合并重点例句
    existing_sents = {
        (str(r["original_text"]).strip(), str(r["target_lang"])): dict(r)
        for r in conn.execute("SELECT * FROM sentence_items WHERE user_id = ?", (user_id,)).fetchall()
    }
    for s in incoming.get("sentences") or []:
        orig = str(s.get("original_text") or "").strip()
        target_lang = str(s.get("target_lang") or "zh-CN").strip() or "zh-CN"
        if not orig:
            continue
        book_title = str(s.get("book_title") or "").strip()
        mapped_book_id = book_id_by_norm_title.get(_norm_book_title(book_title)) if book_title else None
        key = (orig, target_lang)
        inc_reps = int(s.get("repetitions") or 0)
        inc_interval = int(s.get("interval_days") or 0)
        inc_ease = float(s.get("ease_factor") or 2.5)
        inc_next = str(s.get("next_review_at") or datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"))
        if key not in existing_sents:
            conn.execute(
                """
                INSERT INTO sentence_items
                (user_id, original_text, translated_text, target_lang, grammar_notes,
                 book_id, book_title, chapter_index, sentence_index, tags,
                 repetitions, interval_days, ease_factor, next_review_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    user_id,
                    orig,
                    str(s.get("translated_text") or ""),
                    target_lang,
                    str(s.get("grammar_notes") or ""),
                    mapped_book_id,
                    book_title,
                    int(s.get("chapter_index") or 0),
                    int(s.get("sentence_index") or 0),
                    str(s.get("tags") or ""),
                    inc_reps,
                    inc_interval,
                    inc_ease,
                    inc_next,
                ),
            )
            stats["sentences_merged"] += 1
        else:
            ex = existing_sents[key]
            if inc_reps > int(ex["repetitions"]):
                conn.execute(
                    """
                    UPDATE sentence_items
                    SET repetitions = ?, interval_days = ?, ease_factor = ?, next_review_at = ?
                    WHERE id = ?
                    """,
                    (inc_reps, inc_interval, inc_ease, inc_next, ex["id"]),
                )
                stats["sentences_merged"] += 1

    # 3. 合并阅读进度（按书名映射到本地同本书，取更新时间较新者）
    for p in incoming.get("progress") or []:
        btitle = str(p.get("book_title") or "").strip()
        bid = book_id_by_norm_title.get(_norm_book_title(btitle))
        if not bid:
            continue
        inc_ch = max(0, int(p.get("chapter_index") or 0))
        inc_ratio = max(0.0, min(1.0, float(p.get("scroll_ratio") or 0.0)))
        inc_upd = str(p.get("updated_at") or "")
        ex = conn.execute(
            "SELECT chapter_index, updated_at FROM reading_progress WHERE user_id = ? AND book_id = ?",
            (user_id, bid),
        ).fetchone()
        if not ex or inc_upd > str(ex["updated_at"]) or inc_ch > int(ex["chapter_index"]):
            conn.execute(
                """
                INSERT INTO reading_progress (user_id, book_id, chapter_index, scroll_ratio, updated_at)
                VALUES (?, ?, ?, ?, COALESCE(NULLIF(?, ''), datetime('now')))
                ON CONFLICT(user_id, book_id) DO UPDATE SET
                    chapter_index = excluded.chapter_index,
                    scroll_ratio = excluded.scroll_ratio,
                    updated_at = excluded.updated_at
                """,
                (user_id, bid, inc_ch, inc_ratio, inc_upd),
            )
            stats["progress_merged"] += 1

    # 4. 合并书签与高亮批注（按书名 + 章节 + kind + quote 去重并集）
    existing_bms = {
        (int(r["book_id"]), int(r["chapter_index"]), str(r["kind"]), str(r["quote"]).strip(), str(r["note"]).strip())
        for r in conn.execute(
            "SELECT book_id, chapter_index, kind, quote, note FROM bookmarks WHERE user_id = ?", (user_id,)
        ).fetchall()
    }
    for bm in incoming.get("bookmarks") or []:
        btitle = str(bm.get("book_title") or "").strip()
        bid = book_id_by_norm_title.get(_norm_book_title(btitle))
        if not bid:
            continue
        ch_idx = max(0, int(bm.get("chapter_index") or 0))
        page_num = max(0, int(bm.get("page_number") or 0))
        kind = bm.get("kind") if bm.get("kind") in ("bookmark", "highlight") else "bookmark"
        color = bm.get("color") if bm.get("color") in ("amber", "green", "blue") else "amber"
        quote = str(bm.get("quote") or "").strip()
        note = str(bm.get("note") or "").strip()
        rect_json = str(bm.get("rect_json") or "").strip()
        bkey = (bid, ch_idx, kind, quote, note)
        if bkey not in existing_bms:
            conn.execute(
                """
                INSERT INTO bookmarks (user_id, book_id, chapter_index, page_number, kind, quote, note, color, rect_json)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (user_id, bid, ch_idx, page_num, kind, quote, note, color, rect_json),
            )
            existing_bms.add(bkey)
            stats["bookmarks_merged"] += 1

    # 5. 合并已知词与专业术语
    for kw in incoming.get("known_words") or []:
        lemma = str(kw.get("lemma") or "").strip().lower()
        word = str(kw.get("word") or lemma).strip()
        if not lemma:
            continue
        cur = conn.execute(
            "INSERT OR IGNORE INTO known_words (user_id, lemma, word) VALUES (?, ?, ?)",
            (user_id, lemma, word),
        )
        if cur.rowcount > 0:
            stats["known_merged"] += 1

    for gl in incoming.get("glossary") or []:
        term = str(gl.get("term") or "").strip()
        term_lower = term.lower()
        trans = str(gl.get("translation") or "").strip()
        if not term or not trans:
            continue
        cur = conn.execute(
            """
            INSERT OR IGNORE INTO glossary_terms (user_id, term, term_lower, translation, domain, note)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (user_id, term, term_lower, trans, str(gl.get("domain") or "通用"), str(gl.get("note") or "")),
        )
        if cur.rowcount > 0:
            stats["glossary_merged"] += 1

    # 6. 合并每日学习打卡日志（按日期取各指标最大值，不丢打卡）
    for lg in incoming.get("study_logs") or []:
        sdate = str(lg.get("study_date") or "").strip()[:10]
        if len(sdate) != 10:
            continue
        r_sec = max(0, int(lg.get("reading_seconds") or 0))
        rev_c = max(0, int(lg.get("review_count") or 0))
        v_add = max(0, int(lg.get("vocab_added") or 0))
        conn.execute(
            """
            INSERT INTO study_daily_logs (user_id, study_date, reading_seconds, review_count, vocab_added, updated_at)
            VALUES (?, ?, ?, ?, ?, datetime('now'))
            ON CONFLICT(user_id, study_date) DO UPDATE SET
                reading_seconds = MAX(study_daily_logs.reading_seconds, excluded.reading_seconds),
                review_count = MAX(study_daily_logs.review_count, excluded.review_count),
                vocab_added = MAX(study_daily_logs.vocab_added, excluded.vocab_added),
                updated_at = datetime('now')
            """,
            (user_id, sdate, r_sec, rev_c, v_add),
        )
        stats["logs_merged"] += 1

    return stats


class WebDavConfigPayload(BaseModel):
    url: str = Field("", max_length=400)
    username: str = Field("", max_length=200)
    password: str = Field("", max_length=200)
    remote_path: str = Field("lingoshelf_sync_v1.json", max_length=200)
    clear_password: bool = False


class LanExchangePayload(BaseModel):
    code: str = Field(..., min_length=6, max_length=6)
    snapshot: dict[str, Any] = Field(default_factory=dict)


def _get_user_webdav_cfg(conn, user_id: int) -> dict[str, str]:
    row = conn.execute("SELECT webdav_config_encrypted FROM users WHERE id = ?", (user_id,)).fetchone()
    raw = decrypt_json_blob(row["webdav_config_encrypted"] if row else "")
    return {
        "url": str(raw.get("url") or "").strip(),
        "username": str(raw.get("username") or "").strip(),
        "password": str(raw.get("password") or "").strip(),
        "remote_path": str(raw.get("remote_path") or "lingoshelf_sync_v1.json").strip() or "lingoshelf_sync_v1.json",
    }


def _build_webdav_target_url(base_url: str, remote_path: str) -> str:
    clean_base = base_url.rstrip("/")
    clean_path = remote_path.lstrip("/")
    if clean_base.lower().endswith(".json"):
        return clean_base
    return f"{clean_base}/{clean_path}"


@router.get("/webdav/config")
def get_webdav_config(user: dict = Depends(require_user)) -> dict:
    """获取当前用户已脱敏的 WebDAV 云同步配置。"""
    with get_db() as conn:
        cfg = _get_user_webdav_cfg(conn, user["id"])
    return {
        "url": cfg["url"],
        "username": cfg["username"],
        "remote_path": cfg["remote_path"],
        "has_password": bool(cfg["password"]),
        "password_masked": mask_api_key(cfg["password"]) if cfg["password"] else "",
    }


@router.put("/webdav/config")
def save_webdav_config(payload: WebDavConfigPayload, user: dict = Depends(require_user)) -> dict:
    """保存并加密 WebDAV 云同步配置（支持坚果云、Nextcloud、Alist 等标准 WebDAV）。"""
    clean_url = payload.url.strip()
    if clean_url:
        try:
            clean_url = validate_llm_base_url(clean_url)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=f"WebDAV 地址不合法：{exc}") from exc

    with get_db() as conn:
        old = _get_user_webdav_cfg(conn, user["id"])
        new_pwd = "" if payload.clear_password else (payload.password.strip() or old["password"])
        merged = {
            "url": clean_url,
            "username": payload.username.strip(),
            "password": new_pwd,
            "remote_path": payload.remote_path.strip() or "lingoshelf_sync_v1.json",
        }
        conn.execute(
            "UPDATE users SET webdav_config_encrypted = ? WHERE id = ?",
            (encrypt_json_blob(merged), user["id"]),
        )
    return {
        "ok": True,
        "url": merged["url"],
        "username": merged["username"],
        "remote_path": merged["remote_path"],
        "has_password": bool(merged["password"]),
        "password_masked": mask_api_key(merged["password"]) if merged["password"] else "",
    }


@router.post("/webdav/sync")
async def run_webdav_sync(user: dict = Depends(require_user)) -> dict:
    """执行标准 WebDAV 双向无损合并同步（先拉取云端合并，再写回最新快照）。"""
    with get_db() as conn:
        cfg = _get_user_webdav_cfg(conn, user["id"])

    if not cfg["url"] or not cfg["username"] or not cfg["password"]:
        raise HTTPException(status_code=400, detail="请先完整填写并保存 WebDAV 地址、账号与应用密码")

    try:
        safe_base = validate_llm_base_url(cfg["url"])
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=f"WebDAV 地址校验失败：{exc}") from exc

    target_url = _build_webdav_target_url(safe_base, cfg["remote_path"])
    remote_found = False
    merge_stats = {
        "vocab_merged": 0,
        "sentences_merged": 0,
        "progress_merged": 0,
        "bookmarks_merged": 0,
        "known_merged": 0,
        "glossary_merged": 0,
        "logs_merged": 0,
    }

    try:
        async with httpx.AsyncClient(
            auth=(cfg["username"], cfg["password"]),
            timeout=20.0,
            follow_redirects=True,
        ) as client:
            get_resp = await client.get(target_url)
            if get_resp.status_code in (401, 403):
                raise HTTPException(status_code=400, detail="WebDAV 认证失败，请检查账号或应用专用密码")
            if get_resp.status_code == 200 and get_resp.content:
                try:
                    remote_data = get_resp.json()
                    remote_found = True
                except ValueError as exc:
                    raise HTTPException(status_code=422, detail="云端同步文件不是合法的 JSON 格式") from exc
                with get_db() as conn:
                    merge_stats = merge_user_sync_snapshot(conn, user["id"], remote_data)
            elif get_resp.status_code not in (404, 204):
                raise HTTPException(status_code=502, detail=f"读取 WebDAV 失败（HTTP {get_resp.status_code}）")

            with get_db() as conn:
                latest_snapshot = export_user_sync_snapshot(conn, user["id"])

            put_resp = await client.put(
                target_url,
                content=json.dumps(latest_snapshot, ensure_ascii=False, indent=2).encode("utf-8"),
                headers={"Content-Type": "application/json; charset=utf-8"},
            )
            if put_resp.status_code in (401, 403):
                raise HTTPException(status_code=400, detail="WebDAV 无写入权限，请确认目标目录存在且应用密码有效")
            if put_resp.status_code == 409:
                raise HTTPException(status_code=400, detail="WebDAV 父目录不存在，请先在网盘中创建目标目录")
            if put_resp.status_code not in (200, 201, 204):
                raise HTTPException(status_code=502, detail=f"上传至 WebDAV 失败（HTTP {put_resp.status_code}）")
    except HTTPException:
        raise
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail=f"连接 WebDAV 服务器失败：{exc}") from exc

    return {
        "ok": True,
        "remote_found": remote_found,
        "merged": merge_stats,
        "synced_counts": {
            "vocab": len(latest_snapshot["vocab"]),
            "sentences": len(latest_snapshot["sentences"]),
            "progress": len(latest_snapshot["progress"]),
            "bookmarks": len(latest_snapshot["bookmarks"]),
            "study_logs": len(latest_snapshot["study_logs"]),
        },
    }


@router.get("/snapshot/export")
def export_snapshot_api(user: dict = Depends(require_user)) -> dict:
    """导出当前账号的学习记录合并快照 JSON。"""
    with get_db() as conn:
        return export_user_sync_snapshot(conn, user["id"])


@router.post("/snapshot/merge")
def merge_snapshot_api(snapshot: dict[str, Any], user: dict = Depends(require_user)) -> dict:
    """将上传的学习快照无损合并到当前账号。"""
    try:
        with get_db() as conn:
            merged = merge_user_sync_snapshot(conn, user["id"], snapshot)
            latest = export_user_sync_snapshot(conn, user["id"])
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"ok": True, "merged": merged, "snapshot": latest}


@router.post("/lan/pair")
def create_lan_pair_code(request: Request, user: dict = Depends(require_user)) -> dict:
    """生成 5 分钟有效的 6 位同 Wi-Fi 局域网配对码，供手机离线 App 免网盘直连合并。"""
    rate_limiter.check(f"lan_pair:{user['id']}", max_requests=10, window_seconds=60)
    now = time.time()
    code = f"{secrets.randbelow(1000000):06d}"
    with _LAN_PAIR_LOCK:
        # 顺手清理已过期配对码
        expired = [k for k, v in _LAN_PAIR_CODES.items() if v["expires_at"] <= now]
        for k in expired:
            _LAN_PAIR_CODES.pop(k, None)
        _LAN_PAIR_CODES[code] = {
            "user_id": user["id"],
            "expires_at": now + _LAN_PAIR_TTL_SECONDS,
        }
    return {
        "code": code,
        "expires_in": _LAN_PAIR_TTL_SECONDS,
        "lan_url": _detect_lan_url(request),
    }


def _cors_headers(request: Request) -> dict[str, str]:
    origin = request.headers.get("origin") or "*"
    return {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
    }


@router.options("/lan/exchange")
def lan_exchange_preflight(request: Request) -> Response:
    return Response(status_code=204, headers=_cors_headers(request))


@router.post("/lan/exchange")
def lan_exchange_sync(payload: LanExchangePayload, request: Request) -> JSONResponse:
    """手机离线 App 凭 6 位局域网配对码与本机双向合并学习记录（无需第三方网盘）。"""
    client_ip = get_client_ip(request)
    rate_limiter.check(f"lan_exchange:{client_ip}", max_requests=8, window_seconds=60)

    now = time.time()
    code = payload.code.strip()
    with _LAN_PAIR_LOCK:
        record = _LAN_PAIR_CODES.get(code)
        if not record or record["expires_at"] <= now:
            _LAN_PAIR_CODES.pop(code, None)
            return JSONResponse(
                status_code=403,
                content={"detail": "配对码无效或已过期，请在电脑端重新生成"},
                headers=_cors_headers(request),
            )
        user_id = int(record["user_id"])
        # 配对码一次性使用，防止重放
        _LAN_PAIR_CODES.pop(code, None)

    try:
        with get_db() as conn:
            merged = merge_user_sync_snapshot(conn, user_id, payload.snapshot or {})
            latest = export_user_sync_snapshot(conn, user_id)
    except ValueError as exc:
        return JSONResponse(
            status_code=400,
            content={"detail": str(exc)},
            headers=_cors_headers(request),
        )

    return JSONResponse(
        status_code=200,
        content={"ok": True, "merged": merged, "snapshot": latest},
        headers=_cors_headers(request),
    )

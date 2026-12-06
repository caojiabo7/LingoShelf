"""专业术语库（Glossary）、已知词汇（Known Words）、跨书语境索引（Concordance）与局域网连接路由。"""

from __future__ import annotations

import json
import os
import re
import socket
import threading
import time
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from pydantic import BaseModel, Field
from reportlab.graphics import renderSVG
from reportlab.graphics.barcode import qr
from reportlab.graphics.shapes import Drawing

from backend import config
from backend.db.database import get_db
from backend.services.auth_service import get_current_user_optional, require_user
from backend.services.security import get_client_ip
from backend.services.translator import normalize_word, simple_lemma

router = APIRouter(prefix="/api", tags=["glossary_study"])


class GlossaryCreatePayload(BaseModel):
    term: str = Field(..., min_length=1, max_length=120)
    translation: str = Field(..., min_length=1, max_length=200)
    domain: str = Field("通用", max_length=40)
    note: str = Field("", max_length=500)


class KnownWordTogglePayload(BaseModel):
    word: str = Field(..., min_length=1, max_length=80)
    lemma: str = ""
    known: bool = True


# ==================== 专业术语库（吸收小绿鲸） ====================

@router.get("/glossary")
def list_glossary(
    q: str = Query(""),
    domain: str = Query(""),
    user: dict = Depends(require_user),
) -> dict:
    conditions = ["user_id = ?"]
    params: list = [user["id"]]
    if q.strip():
        kw = f"%{q.strip()}%"
        conditions.append("(term LIKE ? OR translation LIKE ? OR note LIKE ?)")
        params.extend([kw, kw, kw])
    if domain.strip():
        conditions.append("domain = ?")
        params.append(domain.strip())

    with get_db() as conn:
        rows = conn.execute(
            f"SELECT * FROM glossary_terms WHERE {' AND '.join(conditions)} ORDER BY created_at DESC, id DESC",
            params,
        ).fetchall()
    return {"items": [dict(r) for r in rows]}


@router.post("/glossary", status_code=status.HTTP_201_CREATED)
def upsert_glossary_term(payload: GlossaryCreatePayload, user: dict = Depends(require_user)) -> dict:
    term = payload.term.strip()
    term_lower = term.lower()
    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO glossary_terms (user_id, term, term_lower, translation, domain, note)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id, term_lower) DO UPDATE SET
                term = excluded.term,
                translation = excluded.translation,
                domain = excluded.domain,
                note = excluded.note
            """,
            (
                user["id"],
                term,
                term_lower,
                payload.translation.strip(),
                payload.domain.strip() or "通用",
                payload.note.strip(),
            ),
        )
        row = conn.execute(
            "SELECT * FROM glossary_terms WHERE user_id = ? AND term_lower = ?",
            (user["id"], term_lower),
        ).fetchone()
    return {"item": dict(row)}


@router.delete("/glossary/{term_id}")
def delete_glossary_term(term_id: int, user: dict = Depends(require_user)) -> dict:
    with get_db() as conn:
        cur = conn.execute("DELETE FROM glossary_terms WHERE id = ? AND user_id = ?", (term_id, user["id"]))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="术语不存在")
    return {"ok": True}


# ==================== 已知词汇追踪（吸收 LingQ / Lector） ====================

@router.get("/known-words")
def get_known_words(user: Optional[dict] = Depends(get_current_user_optional)) -> dict:
    if not user:
        return {"count": 0, "lemmas": []}
    with get_db() as conn:
        rows = conn.execute(
            "SELECT lemma FROM known_words WHERE user_id = ? ORDER BY created_at DESC",
            (user["id"],),
        ).fetchall()
    lemmas = [r["lemma"] for r in rows]
    return {"count": len(lemmas), "lemmas": lemmas}


@router.post("/known-words/toggle")
def toggle_known_word(payload: KnownWordTogglePayload, user: dict = Depends(require_user)) -> dict:
    clean = normalize_word(payload.word)
    lemma = (payload.lemma.strip() or simple_lemma(clean)).lower()
    with get_db() as conn:
        if payload.known:
            conn.execute(
                "INSERT OR IGNORE INTO known_words (user_id, lemma, word) VALUES (?, ?, ?)",
                (user["id"], lemma, clean),
            )
            # 若该词已在生词本中，直接将其掌握次数提升到已掌握，保持体验统一
            conn.execute(
                """
                UPDATE vocab_items
                SET repetitions = CASE WHEN repetitions < 3 THEN 3 ELSE repetitions END,
                    interval_days = CASE WHEN interval_days < 14 THEN 14 ELSE interval_days END,
                    next_review_at = datetime('now', '+14 days')
                WHERE user_id = ? AND (LOWER(lemma) = ? OR LOWER(word) = ?)
                """,
                (user["id"], lemma, clean.lower()),
            )
        else:
            conn.execute(
                "DELETE FROM known_words WHERE user_id = ? AND lemma = ?",
                (user["id"], lemma),
            )
        total = conn.execute("SELECT COUNT(*) AS c FROM known_words WHERE user_id = ?", (user["id"],)).fetchone()["c"]
    return {"ok": True, "known": payload.known, "lemma": lemma, "known_count": total}


# ==================== 跨书真实语境索引 Concordance（吸收 Jorkens） ====================

@router.get("/concordance")
def search_concordance(
    word: str = Query(..., min_length=2, max_length=60),
    limit: int = Query(25, ge=1, le=60),
    user: Optional[dict] = Depends(get_current_user_optional),
) -> dict:
    """跨用户有权限阅读的所有电子书，检索目标词汇出现的全部真实原句。"""
    clean = normalize_word(word)
    if len(clean) < 2:
        return {"word": clean, "items": []}

    lemma = simple_lemma(clean)
    # 构造匹配词元及常见变形的词边界正则
    forms = sorted({re.escape(clean), re.escape(lemma)}, key=len, reverse=True)
    pattern = re.compile(rf"\b(?:{'|'.join(forms)})(?:s|es|ed|ing|d)?\b", re.IGNORECASE)

    with get_db() as conn:
        if user:
            books_rows = conn.execute(
                """
                SELECT id, title FROM books
                WHERE visibility = 'public' OR owner_id = ?
                ORDER BY created_at DESC
                """,
                (user["id"],),
            ).fetchall()
        else:
            books_rows = conn.execute(
                "SELECT id, title FROM books WHERE visibility = 'public' ORDER BY created_at DESC"
            ).fetchall()

        book_map = {int(r["id"]): r["title"] for r in books_rows}
        if not book_map:
            return {"word": clean, "items": []}

        placeholders = ",".join("?" for _ in book_map)
        chap_rows = conn.execute(
            f"""
            SELECT book_id, chapter_index, title, content_json
            FROM book_chapters
            WHERE book_id IN ({placeholders})
            ORDER BY book_id DESC, chapter_index ASC
            """,
            list(book_map.keys()),
        ).fetchall()

    matches: list[dict] = []
    for cr in chap_rows:
        if len(matches) >= limit:
            break
        raw_json = cr["content_json"]
        # 快速粗过滤避免无意义 JSON 解析
        if lemma.lower() not in raw_json.lower() and clean.lower() not in raw_json.lower():
            continue
        try:
            paragraphs = json.loads(raw_json).get("paragraphs", [])
        except ValueError:
            continue
        for p in paragraphs:
            for s in p.get("sentences", []):
                txt = s.get("text", "")
                if pattern.search(txt):
                    matches.append(
                        {
                            "book_id": int(cr["book_id"]),
                            "book_title": book_map.get(int(cr["book_id"]), ""),
                            "chapter_index": int(cr["chapter_index"]),
                            "chapter_title": cr["title"],
                            "sentence_index": int(s.get("index", 0)),
                            "sentence": txt,
                        }
                    )
                    if len(matches) >= limit:
                        break
            if len(matches) >= limit:
                break

    return {"word": clean, "total": len(matches), "items": matches}


# ==================== 局域网扫码连接信息（手机/平板直连电脑） ====================

def _is_real_lan_ipv4(ip: str) -> bool:
    """判断是否为真实局域网私有 IPv4（排除回环、链路本地及 198.18.x.x 代理 TUN 虚拟网卡）。"""
    if not ip or ip.startswith(("127.", "169.254.", "198.18.", "198.19.")):
        return False
    if ip.startswith("192.168.") or ip.startswith("10."):
        return True
    if ip.startswith("172."):
        parts = ip.split(".")
        if len(parts) == 4 and parts[1].isdigit() and 16 <= int(parts[1]) <= 31:
            return True
    return False


def _detect_lan_ip() -> str:
    """探测本机真实 Wi-Fi/以太网局域网 IP 地址，自动避开代理 TUN 虚拟网卡。"""
    candidates: list[str] = []
    try:
        infos = socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET)
        for info in infos:
            ip = info[4][0]
            if ip not in candidates:
                candidates.append(ip)
    except Exception:
        pass
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))
            ip = s.getsockname()[0]
            if ip not in candidates:
                candidates.append(ip)
    except Exception:
        pass

    # 优先返回 192.168.x.x，其次 10.x.x.x / 172.16-31.x.x
    for ip in candidates:
        if ip.startswith("192.168."):
            return ip
    for ip in candidates:
        if _is_real_lan_ipv4(ip):
            return ip
    for ip in candidates:
        if ip and not ip.startswith("127."):
            return ip
    return "127.0.0.1"


@router.get("/system/network-info")
def get_network_info(request: Request) -> dict:
    """返回当前服务端口与局域网访问 URL，供电脑端展示手机/平板扫码连接弹窗。"""
    port = request.url.port or 8000
    scheme = request.url.scheme or "http"
    lan_ip = _detect_lan_ip()
    lan_url = f"{scheme}://{lan_ip}:{port}"
    return {
        "lan_ip": lan_ip,
        "port": port,
        "lan_url": lan_url,
        "local_url": f"{scheme}://127.0.0.1:{port}",
        "is_lan_ready": lan_ip != "127.0.0.1",
    }


@router.get("/system/lan-qr.svg")
def get_lan_qr_svg(request: Request):
    """零外网依赖，仅对当前服务探测到的本机局域网 URL 生成二维码（拒绝外部任意 URL 滥用）。"""
    port = request.url.port or 8000
    scheme = request.url.scheme or "http"
    target_url = f"{scheme}://{_detect_lan_ip()}:{port}"

    qr_widget = qr.QrCodeWidget(target_url)
    bounds = qr_widget.getBounds()
    w = bounds[2] - bounds[0]
    h = bounds[3] - bounds[1]
    size = 200.0
    drawing = Drawing(size, size, transform=[size / w, 0, 0, size / h, 0, 0])
    drawing.add(qr_widget)
    svg_str = renderSVG.drawToString(drawing)
    return Response(content=svg_str.encode("utf-8"), media_type="image/svg+xml")


@router.post("/system/shutdown")
def shutdown_desktop_app(request: Request) -> dict:
    """
    桌面独立软件模式专属优雅退出接口：
    仅当 LINGOSHELF_DESKTOP_MODE=1 且请求来自本机回环地址时生效，解决无黑框软件退出后台进程问题。
    """
    if not config.ALLOW_DESKTOP_SHUTDOWN:
        raise HTTPException(status_code=403, detail="当前运行模式未开放远程退出接口")
    client_ip = get_client_ip(request)
    if client_ip not in ("127.0.0.1", "::1", "localhost"):
        raise HTTPException(status_code=403, detail="仅允许在本机退出桌面软件")

    def _exit_later() -> None:
        time.sleep(0.35)
        os._exit(0)

    threading.Thread(target=_exit_later, daemon=True).start()
    return {"ok": True, "message": "LingoShelf 后台服务正在安全退出"}

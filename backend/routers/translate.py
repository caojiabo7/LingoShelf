"""查词、句译、段落双语批量翻译与大模型连通性测试路由。"""

from __future__ import annotations

from typing import Optional
import io
import re

from fastapi import APIRouter, Depends, File, HTTPException, Request, UploadFile
from pydantic import BaseModel, Field

from backend import config
from backend.db.database import get_db
from backend.services.auth_service import (
    decrypt_llm_config,
    get_current_user_optional,
    get_effective_llm_config,
    require_admin,
    require_user,
)
from backend.services.local_dict import (
    download_and_import_ecdict,
    get_local_dict_stats,
    import_ecdict_csv_lines,
)
from backend.services.security import get_client_ip, rate_limiter, validate_llm_base_url
from backend.services.translator import (
    lookup_word,
    normalize_word,
    simple_lemma,
    test_llm_connection,
    translate_paragraphs_batch,
    translate_sentence,
)

router = APIRouter(prefix="/api/translate", tags=["translate"])


class WordLookupPayload(BaseModel):
    word: str = Field(..., min_length=1, max_length=80)
    context_sentence: str = Field("", max_length=1200)
    source_lang: str = Field("en", max_length=16)
    target_lang: str = Field("zh-CN", max_length=16)
    force_ai: bool = False


class SentenceTranslatePayload(BaseModel):
    text: str = Field(..., min_length=1, max_length=3000)
    source_lang: str = Field("en", max_length=16)
    target_lang: str = Field("zh-CN", max_length=16)
    detail: bool = True


class BatchParagraphPayload(BaseModel):
    texts: list[str] = Field(..., min_length=1, max_length=25)
    source_lang: str = Field("en", max_length=16)
    target_lang: str = Field("zh-CN", max_length=16)


class TestLLMPayload(BaseModel):
    base_url: str = ""
    api_key: str = ""
    model: str = ""


def _compute_mastery_level(repetitions: int) -> str:
    if repetitions >= 3:
        return "mastered"
    if repetitions == 2:
        return "learning"
    return "new"


def _find_saved_vocab_record(user_id: int, word: str, lemma: str) -> Optional[dict]:
    """查询用户是否曾收藏过该词，供阅读器展示跨书生词重逢提示。"""
    candidates = list({normalize_word(word).lower(), (lemma or simple_lemma(word)).lower()})
    placeholders = ",".join("?" for _ in candidates)
    with get_db() as conn:
        row = conn.execute(
            f"""
            SELECT id, word, lemma, book_id, book_title, chapter_index, sentence_index,
                   source_sentence, context_meaning, note, repetitions, next_review_at
            FROM vocab_items
            WHERE user_id = ? AND (LOWER(word) IN ({placeholders}) OR LOWER(lemma) IN ({placeholders}))
            ORDER BY created_at DESC
            LIMIT 1
            """,
            [user_id, *candidates, *candidates],
        ).fetchone()
    if not row:
        return None
    d = dict(row)
    d["mastery_level"] = _compute_mastery_level(int(d.get("repetitions") or 0))
    return d


def _match_user_glossary_for_text(user_id: int, text: str) -> list[dict]:
    """扫描一段文本中命中的用户自定义专业术语（使用词边界正则，避免短词如 AI/cat 子串误命中）。"""
    with get_db() as conn:
        rows = conn.execute(
            "SELECT id, term, term_lower, translation, domain, note FROM glossary_terms WHERE user_id = ?",
            (user_id,),
        ).fetchall()
    hits = []
    for r in rows:
        t = (r["term_lower"] or "").strip()
        if not t:
            continue
        # 英文/数字术语严格按词边界匹配，避免 AI 误中 wait、cat 误中 education
        if re.fullmatch(r"[A-Za-z0-9 _'-]+", t):
            pat = re.compile(rf"(?<![A-Za-z0-9]){re.escape(t)}(?![A-Za-z0-9])", re.IGNORECASE)
            if pat.search(text):
                hits.append(dict(r))
        elif t in text.lower():
            hits.append(dict(r))
    return hits[:12]


def _is_word_known(user_id: int, word: str, lemma: str) -> bool:
    candidates = list({normalize_word(word).lower(), (lemma or simple_lemma(word)).lower()})
    placeholders = ",".join("?" for _ in candidates)
    with get_db() as conn:
        row = conn.execute(
            f"SELECT 1 FROM known_words WHERE user_id = ? AND lemma IN ({placeholders}) LIMIT 1",
            [user_id, *candidates],
        ).fetchone()
    return bool(row)


@router.post("/word")
async def api_lookup_word(
    payload: WordLookupPayload,
    request: Request,
    user: Optional[dict] = Depends(get_current_user_optional),
) -> dict:
    """查询单词释义、音标、考纲标签、专业术语匹配、已知状态与跨书重逢历史。"""
    rate_limiter.check(f"word:{user['id'] if user else get_client_ip(request)}", max_requests=180, window_seconds=60)
    llm_cfg = get_effective_llm_config(user) if user else {}
    result = await lookup_word(
        word=payload.word,
        context_sentence=payload.context_sentence,
        source_lang=payload.source_lang,
        target_lang=payload.target_lang,
        llm_cfg=llm_cfg,
        force_ai=payload.force_ai and bool(user),
    )
    if user:
        uid = int(user["id"])
        w = result.get("word") or payload.word
        lm = result.get("lemma") or ""
        result["saved_record"] = _find_saved_vocab_record(uid, w, lm)
        result["is_known"] = _is_word_known(uid, w, lm)
        # 检查是否命中专业术语库
        with get_db() as conn:
            g_row = conn.execute(
                "SELECT id, term, translation, domain, note FROM glossary_terms WHERE user_id = ? AND term_lower IN (?, ?) LIMIT 1",
                (uid, normalize_word(w).lower(), (lm or simple_lemma(w)).lower()),
            ).fetchone()
        result["glossary_match"] = dict(g_row) if g_row else None
    else:
        result["saved_record"] = None
        result["is_known"] = False
        result["glossary_match"] = None
    return result


@router.post("/sentence")
async def api_translate_sentence(
    payload: SentenceTranslatePayload,
    request: Request,
    user: Optional[dict] = Depends(get_current_user_optional),
) -> dict:
    """翻译单句或选中文本（含限流保护、专业术语表约束与语法拆解）。"""
    limit = 90 if user else 30
    rate_limiter.check(f"sent:{user['id'] if user else get_client_ip(request)}", max_requests=limit, window_seconds=60)
    llm_cfg = get_effective_llm_config(user) if user else {}
    glossary_hints = _match_user_glossary_for_text(int(user["id"]), payload.text) if user else []
    return await translate_sentence(
        text=payload.text,
        source_lang=payload.source_lang,
        target_lang=payload.target_lang,
        detail=payload.detail,
        llm_cfg=llm_cfg,
        glossary_hints=glossary_hints,
    )


@router.post("/paragraphs")
async def api_translate_paragraphs(
    payload: BatchParagraphPayload,
    request: Request,
    user: Optional[dict] = Depends(get_current_user_optional),
) -> dict:
    """批量翻译段落（用于逐段双语对照模式，游客不消耗站长全局大模型额度）。"""
    limit = 40 if user else 12
    rate_limiter.check(f"para:{user['id'] if user else get_client_ip(request)}", max_requests=limit, window_seconds=60)
    llm_cfg = get_effective_llm_config(user) if user else {}
    items = await translate_paragraphs_batch(
        texts=payload.texts,
        source_lang=payload.source_lang,
        target_lang=payload.target_lang,
        llm_cfg=llm_cfg,
    )
    return {"items": items}


@router.post("/test-llm")
async def api_test_llm(
    payload: TestLLMPayload,
    request: Request,
    user: dict = Depends(require_user),
) -> dict:
    """测试表单中或已保存的大模型配置连通性（含 SSRF 地址校验与限流）。"""
    rate_limiter.check(f"test_llm:{user['id']}", max_requests=10, window_seconds=60)
    saved = decrypt_llm_config(user.get("llm_config_encrypted", ""))
    cfg = {
        "base_url": payload.base_url.strip() or saved["base_url"],
        "api_key": payload.api_key.strip() or saved["api_key"],
        "model": payload.model.strip() or saved["model"],
    }
    if not cfg["base_url"] or not cfg["model"]:
        raise HTTPException(status_code=400, detail="请先填写 Base URL 和 Model")
    try:
        cfg["base_url"] = validate_llm_base_url(cfg["base_url"])
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return await test_llm_connection(cfg)


@router.get("/dict/status")
def api_local_dict_status() -> dict:
    """查询本地离线英汉词典状态与词条数量。"""
    return get_local_dict_stats()


@router.post("/dict/download-ecdict")
async def api_download_ecdict(user: dict = Depends(require_admin)) -> dict:
    """仅管理员可触发：从开源 ECDICT 下载并导入高频+考纲核心英汉词库。"""
    try:
        res = await download_and_import_ecdict(core_only=True)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"下载 ECDICT 词库失败：{exc}") from exc
    stats = get_local_dict_stats()
    return {"ok": True, **res, **stats}


@router.post("/dict/upload-csv")
async def api_upload_ecdict_csv(
    file: UploadFile = File(...),
    user: dict = Depends(require_admin),
) -> dict:
    """仅管理员可触发：手动上传本地 ECDICT 格式 CSV 词典文件导入（带大小限制）。"""
    max_bytes = config.MAX_DICT_CSV_SIZE_MB * 1024 * 1024
    chunks: list[bytes] = []
    total_size = 0
    while True:
        chunk = await file.read(1024 * 1024)
        if not chunk:
            break
        total_size += len(chunk)
        if total_size > max_bytes:
            raise HTTPException(status_code=413, detail=f"词典 CSV 超过 {config.MAX_DICT_CSV_SIZE_MB} MB 限制")
        chunks.append(chunk)
    if total_size == 0:
        raise HTTPException(status_code=400, detail="上传文件为空")
    text = b"".join(chunks).decode("utf-8-sig", errors="replace")
    res = import_ecdict_csv_lines(io.StringIO(text), core_only=False)
    stats = get_local_dict_stats()
    return {"ok": True, **res, **stats}

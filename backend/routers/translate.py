"""查词、句译、段落双语批量翻译与大模型连通性测试路由。"""

from __future__ import annotations

from typing import Optional
import io

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from pydantic import BaseModel, Field

from backend.db.database import get_db
from backend.services.auth_service import (
    decrypt_llm_config,
    get_current_user_optional,
    get_effective_llm_config,
    require_user,
)
from backend.services.local_dict import (
    download_and_import_ecdict,
    get_local_dict_stats,
    import_ecdict_csv_lines,
)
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
    """扫描一段英文文本中命中的用户自定义专业术语。"""
    lowered = text.lower()
    with get_db() as conn:
        rows = conn.execute(
            "SELECT id, term, term_lower, translation, domain, note FROM glossary_terms WHERE user_id = ?",
            (user_id,),
        ).fetchall()
    hits = []
    for r in rows:
        if r["term_lower"] and r["term_lower"] in lowered:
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
    user: Optional[dict] = Depends(get_current_user_optional),
) -> dict:
    """查询单词释义、音标、考纲标签、专业术语匹配、已知状态与跨书重逢历史。"""
    llm_cfg = get_effective_llm_config(user)
    result = await lookup_word(
        word=payload.word,
        context_sentence=payload.context_sentence,
        source_lang=payload.source_lang,
        target_lang=payload.target_lang,
        llm_cfg=llm_cfg,
        force_ai=payload.force_ai,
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
    user: Optional[dict] = Depends(get_current_user_optional),
) -> dict:
    """翻译单句或选中文本（自动携带命中的用户专业术语表 + 语法拆解）。"""
    llm_cfg = get_effective_llm_config(user)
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
    user: Optional[dict] = Depends(get_current_user_optional),
) -> dict:
    """批量翻译段落（用于逐段双语对照模式）。"""
    llm_cfg = get_effective_llm_config(user)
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
    user: dict = Depends(require_user),
) -> dict:
    """测试表单中或已保存的大模型配置连通性。"""
    saved = decrypt_llm_config(user.get("llm_config_encrypted", ""))
    cfg = {
        "base_url": payload.base_url.strip() or saved["base_url"],
        "api_key": payload.api_key.strip() or saved["api_key"],
        "model": payload.model.strip() or saved["model"],
    }
    if not cfg["base_url"] or not cfg["model"]:
        raise HTTPException(status_code=400, detail="请先填写 Base URL 和 Model")
    return await test_llm_connection(cfg)


@router.get("/dict/status")
def api_local_dict_status() -> dict:
    """查询本地离线英汉词典状态与词条数量。"""
    return get_local_dict_stats()


@router.post("/dict/download-ecdict")
async def api_download_ecdict(user: dict = Depends(require_user)) -> dict:
    """一键从开源 ECDICT 下载并导入高频+考纲核心英汉词库。"""
    try:
        res = await download_and_import_ecdict(core_only=True)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"下载 ECDICT 词库失败：{exc}") from exc
    stats = get_local_dict_stats()
    return {"ok": True, **res, **stats}


@router.post("/dict/upload-csv")
async def api_upload_ecdict_csv(
    file: UploadFile = File(...),
    user: dict = Depends(require_user),
) -> dict:
    """手动上传本地 ECDICT 格式 CSV 词典文件导入。"""
    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="上传文件为空")
    text = raw.decode("utf-8-sig", errors="replace")
    res = import_ecdict_csv_lines(io.StringIO(text), core_only=False)
    stats = get_local_dict_stats()
    return {"ok": True, **res, **stats}

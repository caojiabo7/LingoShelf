"""混合可配置多语种翻译与查词引擎（缓存优先 + OpenAI 兼容大模型 + 免费词典/翻译降级）。"""

from __future__ import annotations

import asyncio
import hashlib
import json
import re
from typing import Any, Optional

import httpx

from backend import config
from backend.db.database import get_db
from backend.services.local_dict import lookup_local_dict
from backend.services.security import validate_llm_base_url
from backend.services.zh_converter import clean_translation_text

# MyMemory 使用的语言代码映射
MYMEMORY_LANG_MAP = {
    "zh-CN": "zh-CN",
    "zh-TW": "zh-TW",
    "en": "en",
    "ja": "ja",
    "ko": "ko",
    "fr": "fr",
    "de": "de",
    "es": "es",
    "ru": "ru",
}


def normalize_word(raw_word: str) -> str:
    """清理单词两端的标点与空白。"""
    cleaned = re.sub(r"^[^A-Za-z0-9\u00c0-\u024f]+|[^A-Za-z0-9\u00c0-\u024f]+$", "", raw_word.strip())
    return cleaned or raw_word.strip()


def simple_lemma(word: str) -> str:
    """轻量英文词形归一化（供生词本去重和原文高亮匹配）。"""
    w = normalize_word(word).lower()
    if len(w) <= 3:
        return w
    if w.endswith("ies") and len(w) > 4:
        return w[:-3] + "y"
    if w.endswith("es") and (w.endswith(("shes", "ches", "xes", "zes", "sses"))):
        return w[:-2]
    if w.endswith("s") and not w.endswith(("ss", "us", "is")):
        return w[:-1]
    return w


def _make_cache_key(
    kind: str,
    source_lang: str,
    target_lang: str,
    engine: str,
    text: str,
    context: str = "",
) -> str:
    payload = f"{kind}|{source_lang}|{target_lang}|{engine}|{text.strip().lower()}|{context.strip()[:180].lower()}"
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def _sanitize_result_dict(data: dict[str, Any], target_lang: str, is_word: bool = False) -> tuple[dict[str, Any], bool]:
    """对翻译结果执行目标语种清洗（zh-CN 强制繁转简、去 HTML 实体与词条外层脏引号），返回 (结果, 是否有变化)。"""
    changed = False
    for field in ("translation", "context_meaning", "grammar_notes", "tip"):
        val = data.get(field)
        if isinstance(val, str) and val:
            strip_q = is_word and field in ("translation", "context_meaning")
            cleaned = clean_translation_text(val, target_lang=target_lang, strip_outer_quotes=strip_q)
            if cleaned != val:
                data[field] = cleaned
                changed = True
    if isinstance(data.get("key_phrases"), list):
        new_kp = [
            clean_translation_text(str(x), target_lang=target_lang, strip_outer_quotes=False)
            for x in data["key_phrases"]
        ]
        if new_kp != data["key_phrases"]:
            data["key_phrases"] = new_kp
            changed = True
    return data, changed


def _get_cached_translation(cache_key: str, target_lang: str = "zh-CN", is_word: bool = False) -> Optional[dict[str, Any]]:
    with get_db() as conn:
        row = conn.execute(
            "SELECT result_json, engine, kind FROM translation_cache WHERE cache_key = ?",
            (cache_key,),
        ).fetchone()
        if not row:
            return None
        try:
            data = json.loads(row["result_json"])
            word_flag = is_word or row["kind"] == "word"
            data, changed = _sanitize_result_dict(data, target_lang=target_lang, is_word=word_flag)
            if changed:
                conn.execute(
                    "UPDATE translation_cache SET result_json = ? WHERE cache_key = ?",
                    (json.dumps({k: v for k, v in data.items() if k != "cached"}, ensure_ascii=False), cache_key),
                )
            data["cached"] = True
            data["engine"] = row["engine"]
            return data
        except ValueError:
            return None


def _save_cached_translation(
    cache_key: str,
    kind: str,
    source_lang: str,
    target_lang: str,
    engine: str,
    result: dict[str, Any],
) -> None:
    to_store = {k: v for k, v in result.items() if k != "cached"}
    with get_db() as conn:
        conn.execute(
            """
            INSERT OR REPLACE INTO translation_cache
            (cache_key, kind, source_lang, target_lang, engine, result_json)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (
                cache_key,
                kind,
                source_lang,
                target_lang,
                engine,
                json.dumps(to_store, ensure_ascii=False),
            ),
        )


def _extract_json_object(raw_text: str) -> dict[str, Any]:
    """从大模型响应中健壮提取 JSON 对象。"""
    text = raw_text.strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text)
        text = re.sub(r"\s*```$", "", text)
    try:
        return json.loads(text)
    except ValueError:
        match = re.search(r"\{[\s\S]*\}", text)
        if match:
            return json.loads(match.group(0))
        raise


def _has_valid_llm(llm_cfg: Optional[dict[str, str]]) -> bool:
    return bool(llm_cfg and llm_cfg.get("base_url") and llm_cfg.get("model"))


async def _call_openai_compat(
    llm_cfg: dict[str, str],
    system_prompt: str,
    user_prompt: str,
    timeout: float = 25.0,
) -> str:
    """调用 OpenAI 兼容的 Chat Completions 接口（兼容 DeepSeek / OpenAI / Gemini / Ollama 等，含 SSRF 校验）。"""
    safe_base = validate_llm_base_url(llm_cfg["base_url"]).rstrip("/")
    if not safe_base.endswith("/chat/completions"):
        endpoint = f"{safe_base}/chat/completions"
    else:
        endpoint = safe_base

    headers = {"Content-Type": "application/json"}
    if llm_cfg.get("api_key"):
        headers["Authorization"] = f"Bearer {llm_cfg['api_key']}"

    payload = {
        "model": llm_cfg["model"],
        "temperature": 0.2,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
    }

    async with httpx.AsyncClient(timeout=timeout) as client:
        resp = await client.post(endpoint, headers=headers, json=payload)
        resp.raise_for_status()
        data = resp.json()
        return data["choices"][0]["message"]["content"]


async def _fetch_free_dictionary(word: str) -> dict[str, Any]:
    """调用 Free Dictionary API 获取音标、真人发音音频、词性与英英释义。"""
    url = f"https://api.dictionaryapi.dev/api/v2/entries/en/{word.lower()}"
    try:
        async with httpx.AsyncClient(timeout=6.0) as client:
            resp = await client.get(url)
            if resp.status_code != 200:
                return {}
            entries = resp.json()
            if not isinstance(entries, list) or not entries:
                return {}

            entry = entries[0]
            phonetic = entry.get("phonetic", "") or ""
            audio_url = ""
            for ph in entry.get("phonetics", []) or []:
                if not phonetic and ph.get("text"):
                    phonetic = ph["text"]
                if not audio_url and ph.get("audio"):
                    audio_url = ph["audio"]

            meanings_out: list[dict[str, Any]] = []
            primary_pos = ""
            for m in entry.get("meanings", [])[:3]:
                pos = m.get("partOfSpeech", "")
                if not primary_pos:
                    primary_pos = pos
                defs = [d.get("definition", "") for d in m.get("definitions", [])[:2] if d.get("definition")]
                examples = [d.get("example", "") for d in m.get("definitions", [])[:2] if d.get("example")]
                meanings_out.append({"pos": pos, "definitions": defs, "examples": examples})

            return {
                "phonetic": phonetic,
                "audio_url": audio_url,
                "pos": primary_pos,
                "en_meanings": meanings_out,
            }
    except Exception:
        return {}


async def _fetch_youdao_suggest(word: str) -> tuple[str, str]:
    """调用有道词典免鉴权接口获取纯简体中文释义（国内直连极快，专治连字符复合词与短语）。"""
    q = word.strip()
    if not q or len(q) > 60:
        return "", ""
    try:
        async with httpx.AsyncClient(timeout=5.0, follow_redirects=True) as client:
            resp = await client.get(
                "https://dict.youdao.com/suggest",
                params={"q": q, "num": "3", "doctype": "json"},
                headers={"User-Agent": "Mozilla/5.0"},
            )
            if resp.status_code != 200:
                return "", ""
            data = resp.json()
            entries = (data.get("data") or {}).get("entries") or []
            if not entries:
                return "", ""
            q_lower = q.lower()
            chosen = next((e for e in entries if str(e.get("entry") or "").strip().lower() == q_lower), None)
            if not chosen:
                # 若无精确匹配，仅在词形非常接近时采用首条（防止无关联词误匹配）
                first = entries[0]
                first_entry = str(first.get("entry") or "").strip().lower()
                if first_entry.replace("-", " ") == q_lower.replace("-", " "):
                    chosen = first
            if not chosen:
                return "", ""
            explain = clean_translation_text(str(chosen.get("explain") or ""), "zh-CN", strip_outer_quotes=True)
            pos = ""
            m = re.match(r"^\s*([a-zA-Z]{1,4}\.)\s*", explain)
            if m:
                pos = m.group(1)
            return explain, pos
    except Exception:
        return "", ""


async def _fetch_google_clients5_translate(text: str, source_lang: str, target_lang: str) -> str:
    """调用 Google Chrome 词典扩展免鉴权简体翻译通道（无 429 限流，返回纯净简体中文）。"""
    src = "en" if source_lang.startswith("en") else (source_lang or "auto")
    tgt = target_lang or "zh-CN"
    if src == tgt:
        return text

    chunks = _split_for_free_api(text, max_len=600)
    results: list[str] = []
    async with httpx.AsyncClient(timeout=8.0, follow_redirects=True) as client:
        for chunk in chunks:
            resp = await client.get(
                "https://clients5.google.com/translate_a/t",
                params={"client": "dict-chrome-ex", "sl": src, "tl": tgt, "q": chunk},
                headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36"},
            )
            resp.raise_for_status()
            data = resp.json()
            seg = ""
            if isinstance(data, list) and data:
                if isinstance(data[0], str):
                    seg = "".join(x for x in data if isinstance(x, str))
                elif isinstance(data[0], list):
                    seg = "".join(str(x[0]) for x in data if isinstance(x, list) and x)
            if not seg:
                raise ValueError("Empty response from clients5")
            results.append(seg.strip())

    joined = " ".join(r for r in results if r).strip()
    return clean_translation_text(joined, target_lang=tgt, strip_outer_quotes=(len(text.split()) <= 2))


async def _fetch_free_translate_chain(text: str, source_lang: str, target_lang: str, is_word: bool = False) -> tuple[str, str]:
    """免费翻译优选链：Google clients5（简体优先） -> MyMemory（强制繁转简清洗兜底）。"""
    try:
        tr = await _fetch_google_clients5_translate(text, source_lang, target_lang)
        if tr:
            return clean_translation_text(tr, target_lang, strip_outer_quotes=is_word), "free_cn"
    except Exception:
        pass
    tr = await _fetch_mymemory_translate(text, source_lang, target_lang)
    return clean_translation_text(tr, target_lang, strip_outer_quotes=is_word), "free"


async def _fetch_mymemory_translate(text: str, source_lang: str, target_lang: str) -> str:
    """调用 MyMemory 免费翻译 API（零配置开箱即用）。"""
    src = MYMEMORY_LANG_MAP.get(source_lang, source_lang or "en")
    tgt = MYMEMORY_LANG_MAP.get(target_lang, target_lang or "zh-CN")
    if src == tgt:
        return text

    # MyMemory 单次查询限制约 500 字符，超长自动分段
    chunks = _split_for_free_api(text, max_len=420)
    results: list[str] = []

    async with httpx.AsyncClient(timeout=12.0) as client:
        for chunk in chunks:
            translated = ""
            last_exc: Optional[Exception] = None
            for attempt in range(2):
                try:
                    resp = await client.get(
                        "https://api.mymemory.translated.net/get",
                        params={"q": chunk, "langpair": f"{src}|{tgt}"},
                    )
                    resp.raise_for_status()
                    data = resp.json()
                    translated = (data.get("responseData") or {}).get("translatedText") or ""
                    if translated:
                        break
                except Exception as exc:
                    last_exc = exc
                    if attempt == 0:
                        await asyncio.sleep(0.6)
            if not translated and last_exc is not None:
                raise last_exc
            results.append(translated.strip())

    return " ".join(r for r in results if r).strip()


def _split_for_free_api(text: str, max_len: int = 420) -> list[str]:
    cleaned = text.strip()
    if len(cleaned) <= max_len:
        return [cleaned]
    parts = re.split(r"(?<=[.!?。！？])\s+", cleaned)
    chunks: list[str] = []
    buf = ""
    for p in parts:
        if len(buf) + len(p) + 1 <= max_len:
            buf = f"{buf} {p}".strip()
        else:
            if buf:
                chunks.append(buf)
            buf = p[:max_len]
    if buf:
        chunks.append(buf)
    return chunks


def _lang_display_name(code: str) -> str:
    info = config.LANGUAGE_MAP.get(code)
    return f"{info['name']} ({info['english']})" if info else code


async def lookup_word(
    word: str,
    context_sentence: str = "",
    source_lang: str = "en",
    target_lang: str = "zh-CN",
    llm_cfg: Optional[dict[str, str]] = None,
    force_ai: bool = False,
) -> dict[str, Any]:
    """查询单词释义：英译简中默认 0ms 优先命中本地离线词典，支持按需大模型语境深析与在线降级。"""
    clean_word = normalize_word(word)
    lemma = simple_lemma(clean_word)
    use_llm = _has_valid_llm(llm_cfg)

    # 1. 本地离线英汉词典 0ms 秒查（英->简中且未强制要求 AI 深析时优先返回，大幅提速且省额度）
    local_hit = None
    if source_lang.startswith("en"):
        local_hit = lookup_local_dict(clean_word)
        if local_hit and target_lang == "zh-CN" and not force_ai:
            local_hit["can_ai_deep_analyze"] = use_llm
            return local_hit

    engine_tag = f"llm:{llm_cfg['model']}" if use_llm and llm_cfg else "free_v2"
    cache_key = _make_cache_key("word", source_lang, target_lang, engine_tag, clean_word, context_sentence if use_llm else "")
    cached = _get_cached_translation(cache_key, target_lang=target_lang, is_word=True)
    if cached:
        if local_hit and not cached.get("exam_tags"):
            cached["exam_tags"] = local_hit.get("exam_tags", [])
        cached["can_ai_deep_analyze"] = use_llm
        return cached

    # 英文同时查询免费词典以获取音标与真人音频
    dict_task = _fetch_free_dictionary(clean_word) if source_lang.startswith("en") else None

    if use_llm and llm_cfg:
        tgt_label = _lang_display_name(target_lang)
        sys_prompt = (
            "你是一位专业的双语词汇与语言学习导师。请严格返回单个合法 JSON 对象，不要包含额外说明。"
            'JSON 字段固定为：{"lemma": "词元", "phonetic": "音标", "pos": "词性简写如 n./v./adj.", '
            '"translation": "常用释义", "context_meaning": "结合所给原句的最贴切语境释义", '
            '"tip": "简短词根/搭配/用法提示（不超过40字）"}。'
        )
        user_prompt = (
            f"单词: {clean_word}\n"
            f"源语言: {source_lang}\n"
            f"目标语言: {tgt_label}\n"
            f"所在原句: {context_sentence or '（无上下文）'}\n"
            "请输出 JSON："
        )
        try:
            llm_raw, dict_info = await asyncio.gather(
                _call_openai_compat(llm_cfg, sys_prompt, user_prompt),
                dict_task if dict_task else asyncio.sleep(0, result={}),
            )
            parsed = _extract_json_object(llm_raw)
            result = {
                "word": clean_word,
                "lemma": str(parsed.get("lemma") or (local_hit["lemma"] if local_hit else lemma)).strip().lower(),
                "phonetic": str(parsed.get("phonetic") or dict_info.get("phonetic") or (local_hit["phonetic"] if local_hit else "")).strip(),
                "audio_url": str(dict_info.get("audio_url") or ""),
                "pos": str(parsed.get("pos") or dict_info.get("pos") or (local_hit["pos"] if local_hit else "")).strip(),
                "translation": str(parsed.get("translation") or "").strip(),
                "context_meaning": str(parsed.get("context_meaning") or parsed.get("translation") or "").strip(),
                "tip": str(parsed.get("tip") or "").strip(),
                "exam_tags": local_hit.get("exam_tags", []) if local_hit else [],
                "en_meanings": dict_info.get("en_meanings", []),
                "engine": engine_tag,
                "cached": False,
                "can_ai_deep_analyze": False,
            }
            result, _ = _sanitize_result_dict(result, target_lang=target_lang, is_word=True)
            _save_cached_translation(cache_key, "word", source_lang, target_lang, engine_tag, result)
            return result
        except Exception as exc:
            # 大模型异常时自动降级到本地词典或免费层
            fallback_note = f"大模型调用失败，已自动降级（{exc.__class__.__name__}）"
            if local_hit and target_lang == "zh-CN":
                local_hit["warning"] = fallback_note
                return local_hit
            dict_info = await _fetch_free_dictionary(clean_word) if source_lang.startswith("en") else {}
            return await _lookup_word_free(clean_word, lemma, source_lang, target_lang, dict_info, warning=fallback_note)

    dict_info = await dict_task if dict_task else {}
    res = await _lookup_word_free(clean_word, lemma, source_lang, target_lang, dict_info)
    if local_hit and not res.get("exam_tags"):
        res["exam_tags"] = local_hit.get("exam_tags", [])
    res["can_ai_deep_analyze"] = use_llm
    return res


async def _lookup_word_free(
    clean_word: str,
    lemma: str,
    source_lang: str,
    target_lang: str,
    dict_info: dict[str, Any],
    warning: str = "",
) -> dict[str, Any]:
    """免费查词优选链：有道简体词典 -> Google clients5 -> MyMemory（全链路强制繁转简清洗）。"""
    cache_key = _make_cache_key("word", source_lang, target_lang, "free_v2", clean_word)
    cached = _get_cached_translation(cache_key, target_lang=target_lang, is_word=True)
    if cached:
        if warning:
            cached["warning"] = warning
        return cached

    translated = ""
    extra_pos = ""
    used_engine = "free"
    network_error = ""

    # 1. 英译简中优先查有道词典（国内免梯子直连、纯正简体中文、对 opening-up 等复合词极准）
    if source_lang.startswith("en") and target_lang == "zh-CN":
        yd_explain, yd_pos = await _fetch_youdao_suggest(clean_word)
        if yd_explain:
            translated = yd_explain
            extra_pos = yd_pos
            used_engine = "youdao_dict"

    # 2. 未命中再走 Google clients5 -> MyMemory（强制繁转简清洗）
    if not translated:
        try:
            translated, used_engine = await _fetch_free_translate_chain(
                clean_word, source_lang, target_lang, is_word=True
            )
        except Exception as exc:
            network_error = f"免费翻译接口暂不可用（{exc.__class__.__name__}），建议在「设置」中配置大模型 API 或本地 Ollama。"

    # 3. 若完全断网且为连字符复合词（如 opening-up），自动拆分本地 31k 词典子词兜底
    if not translated and "-" in clean_word and source_lang.startswith("en") and target_lang == "zh-CN":
        sub_parts = [p for p in clean_word.split("-") if p]
        sub_hits = []
        for sp in sub_parts:
            sh = lookup_local_dict(sp)
            if sh and sh.get("translation"):
                sub_hits.append(f"{sp}: {sh['translation'].splitlines()[0]}")
        if sub_hits:
            translated = " + ".join(sub_hits)
            used_engine = "local_dict"

    en_meanings = dict_info.get("en_meanings", [])
    first_en_def = ""
    if en_meanings and en_meanings[0].get("definitions"):
        first_en_def = en_meanings[0]["definitions"][0]

    result: dict[str, Any] = {
        "word": clean_word,
        "lemma": lemma,
        "phonetic": dict_info.get("phonetic", ""),
        "audio_url": dict_info.get("audio_url", ""),
        "pos": dict_info.get("pos", "") or extra_pos,
        "translation": translated or first_en_def or "暂无释义（可配置大模型获取深度解析）",
        "context_meaning": translated or first_en_def or "",
        "tip": first_en_def[:120] if first_en_def else "配置 OpenAI 兼容大模型可解锁语境精准释义与词根提示",
        "en_meanings": en_meanings,
        "engine": used_engine,
        "cached": False,
    }
    if warning or network_error:
        result["warning"] = warning or network_error

    result, _ = _sanitize_result_dict(result, target_lang=target_lang, is_word=True)
    if translated or first_en_def:
        _save_cached_translation(cache_key, "word", source_lang, target_lang, used_engine, result)
    return result


async def translate_sentence(
    text: str,
    source_lang: str = "en",
    target_lang: str = "zh-CN",
    detail: bool = True,
    llm_cfg: Optional[dict[str, str]] = None,
    glossary_hints: Optional[list[dict[str, str]]] = None,
) -> dict[str, Any]:
    """翻译单句或段落，支持专业术语表（Glossary）约束、大模型语法拆解与免费接口降级。"""
    cleaned = text.strip()
    if not cleaned:
        return {
            "original": "",
            "translation": "",
            "grammar_notes": "",
            "key_phrases": [],
            "glossary_hits": [],
            "engine": "none",
            "cached": False,
        }

    hints = glossary_hints or []
    hints_sig = "|".join(f"{h['term'].lower()}={h['translation']}" for h in hints) if hints else ""

    kind = "sentence" if detail else "paragraph"
    use_llm = _has_valid_llm(llm_cfg)
    engine_tag = f"llm:{llm_cfg['model']}" if use_llm and llm_cfg else "free_v2"
    cache_key = _make_cache_key(kind, source_lang, target_lang, engine_tag, cleaned, hints_sig)

    cached = _get_cached_translation(cache_key, target_lang=target_lang, is_word=False)
    if cached:
        cached["glossary_hits"] = hints
        return cached

    if use_llm and llm_cfg:
        tgt_label = _lang_display_name(target_lang)
        glossary_rule = ""
        if hints:
            pairs = "；".join(f"{h['term']} -> {h['translation']}" for h in hints[:12])
            glossary_rule = f"\n必须严格遵守以下专业术语译法：{pairs}。"

        if detail:
            sys_prompt = (
                "你是一位精通文学与学术翻译的双语导师。请严格返回单个合法 JSON 对象，字段如下："
                '{"translation": "自然准确的地道译文", '
                '"grammar_notes": "简洁点出核心句式结构或理解难点（1~3句，用目标语言说明）", '
                '"key_phrases": ["短语1: 释义", "短语2: 释义"]}。'
                + glossary_rule
            )
            user_prompt = f"源语言: {source_lang}\n目标语言: {tgt_label}\n原文: {cleaned}\n请输出 JSON："
        else:
            sys_prompt = (
                f"请将用户提供的文本自然准确地翻译为{tgt_label}。只返回译文正文，不要添加任何解释或前缀。"
                + glossary_rule
            )
            user_prompt = cleaned

        try:
            llm_raw = await _call_openai_compat(llm_cfg, sys_prompt, user_prompt)
            if detail:
                parsed = _extract_json_object(llm_raw)
                result = {
                    "original": cleaned,
                    "translation": str(parsed.get("translation") or "").strip(),
                    "grammar_notes": str(parsed.get("grammar_notes") or "").strip(),
                    "key_phrases": [str(x) for x in (parsed.get("key_phrases") or [])][:5],
                    "glossary_hits": hints,
                    "engine": engine_tag,
                    "cached": False,
                }
            else:
                result = {
                    "original": cleaned,
                    "translation": llm_raw.strip(),
                    "grammar_notes": "",
                    "key_phrases": [],
                    "glossary_hits": hints,
                    "engine": engine_tag,
                    "cached": False,
                }
            result, _ = _sanitize_result_dict(result, target_lang=target_lang, is_word=False)
            _save_cached_translation(cache_key, kind, source_lang, target_lang, engine_tag, result)
            return result
        except Exception as exc:
            warning = f"大模型调用失败，已自动降级到免费引擎（{exc.__class__.__name__}）"
            res = await _translate_sentence_free(cleaned, kind, source_lang, target_lang, warning=warning)
            res["glossary_hits"] = hints
            return res

    res = await _translate_sentence_free(cleaned, kind, source_lang, target_lang)
    res["glossary_hits"] = hints
    return res


async def _translate_sentence_free(
    cleaned: str,
    kind: str,
    source_lang: str,
    target_lang: str,
    warning: str = "",
) -> dict[str, Any]:
    cache_key = _make_cache_key(kind, source_lang, target_lang, "free_v2", cleaned)
    cached = _get_cached_translation(cache_key, target_lang=target_lang, is_word=False)
    if cached:
        if warning:
            cached["warning"] = warning
        return cached

    translated = ""
    used_engine = "free"
    err_msg = ""
    try:
        translated, used_engine = await _fetch_free_translate_chain(cleaned, source_lang, target_lang, is_word=False)
    except Exception as exc:
        err_msg = f"免费翻译服务暂不可达（{exc.__class__.__name__}），请检查网络或在「设置」中配置大模型 API。"

    result: dict[str, Any] = {
        "original": cleaned,
        "translation": translated or "（暂无法获取译文，请在「设置」中配置大模型 API）",
        "grammar_notes": "提示：配置 OpenAI 兼容大模型（如 DeepSeek / OpenAI / Ollama）即可解锁长难句语法拆解与关键短语提炼。",
        "key_phrases": [],
        "engine": used_engine,
        "cached": False,
    }
    if warning or err_msg:
        result["warning"] = warning or err_msg

    result, _ = _sanitize_result_dict(result, target_lang=target_lang, is_word=False)
    if translated:
        _save_cached_translation(cache_key, kind, source_lang, target_lang, used_engine, result)
    return result


async def translate_paragraphs_batch(
    texts: list[str],
    source_lang: str = "en",
    target_lang: str = "zh-CN",
    llm_cfg: Optional[dict[str, str]] = None,
) -> list[dict[str, Any]]:
    """并发批量翻译多个段落（免费层控制并发防限流，大模型高并发）。"""
    concurrency = 4 if _has_valid_llm(llm_cfg) else 2
    sem = asyncio.Semaphore(concurrency)

    async def _run(item: str) -> dict[str, Any]:
        async with sem:
            return await translate_sentence(
                item,
                source_lang=source_lang,
                target_lang=target_lang,
                detail=False,
                llm_cfg=llm_cfg,
            )

    return await asyncio.gather(*(_run(t) for t in texts))


async def test_llm_connection(llm_cfg: dict[str, str]) -> dict[str, Any]:
    """测试用户配置的大模型 API 是否连通可用。"""
    if not _has_valid_llm(llm_cfg):
        return {"ok": False, "message": "请先填写 Base URL 和 Model 名称"}
    try:
        reply = await _call_openai_compat(
            llm_cfg,
            system_prompt="You are a helpful translator.",
            user_prompt='Translate "Hello, reader!" into Simplified Chinese. Reply with translation only.',
            timeout=15.0,
        )
        return {"ok": True, "message": f"连接成功！测试译文：{reply.strip()[:80]}"}
    except Exception as exc:
        return {"ok": False, "message": f"连接失败：{exc}"}

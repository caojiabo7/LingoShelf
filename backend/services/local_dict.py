"""本地离线英汉词典引擎（基于 SQLite + 开源 ECDICT 格式，0ms 查词与考纲标签）。"""

from __future__ import annotations

import csv
import gzip
import io
import re
import sqlite3
import tempfile
from pathlib import Path
from typing import Any, Iterable, Optional

import httpx

from backend import config
from backend.db.database import get_db

ECDICT_CSV_URL = "https://raw.githubusercontent.com/skywind3000/ECDICT/master/ecdict.csv"

EXAM_TAG_LABELS = {
    "zk": "中考",
    "gk": "高考",
    "cet4": "CET-4",
    "cet6": "CET-6",
    "ky": "考研",
    "toefl": "TOEFL",
    "ielts": "IELTS",
    "gre": "GRE",
}

# 内置轻量高频核心种子词（保障完全断网环境下也具备即时离线查词体验）
BUILTIN_SEED_WORDS: list[tuple[str, str, str, str, str, str, int]] = [
    ("emotion", "i'məuʃən", "n.", "a strong feeling such as love, fear or anger", "n. 情感，情绪，激动", "gk cet4 ky toefl ielts", 4),
    ("deduction", "di'dʌkʃən", "n.", "the process of using information to reach a conclusion", "n. 推论，演绎；扣除", "cet6 ky toefl ielts gre", 2),
    ("observe", "əb'zə:v", "v.", "to see or notice somebody or something carefully", "vt. 观察，注意到；遵守；评论", "gk cet4 ky toefl ielts", 4),
    ("distinction", "dis'tiŋkʃən", "n.", "a clear difference or contrast between things", "n. 区别，差别；卓越，荣誉", "gk cet4 cet6 ky toefl ielts", 3),
    ("extraordinary", "ik'strɔ:dnri", "adj.", "unexpected, surprising, or strange; very unusual", "adj. 非凡的，特别的，离奇的", "gk cet4 ky toefl", 3),
    ("hypothesis", "hai'pɔθisis", "n.", "an idea or explanation that has not yet been proved", "n. 假设，假说", "cet6 ky toefl ielts gre", 2),
    ("empirical", "im'pirikl", "adj.", "based on experiments or experience rather than ideas", "adj. 经验主义的，以实验为依据的", "cet6 ky toefl ielts gre", 2),
    ("correlation", ",kɔri'leiʃən", "n.", "a connection between two things in which one changes with the other", "n. 相关性，相互关系", "cet6 ky toefl ielts gre", 2),
    ("consensus", "kən'sensəs", "n.", "an opinion that all members of a group agree with", "n. 共识，一致意见", "cet6 ky toefl ielts gre", 3),
    ("curiosity", ",kjuəri'ɔsiti", "n.", "a strong desire to know about something", "n. 好奇心，求知欲", "gk cet4 ky toefl", 3),
    ("algorithm", "'ælgəriðəm", "n.", "a set of rules followed in problem-solving operations", "n. 算法，运算法则", "cet6 toefl ielts", 2),
    ("entropy", "'entrəpi", "n.", "lack of order or predictability; measure of uncertainty", "n. 熵；信息熵；混乱度", "toefl gre", 1),
    ("fluency", "'flu:ənsi", "n.", "the quality of being able to speak or write smoothly", "n. 流利，流畅", "cet6 ielts", 1),
    ("eclipse", "i'klips", "v./n.", "to make less important; obscuring of light from a celestial body", "vt. 使黯然失色；超越\nn. 日食，月食", "cet6 ky toefl gre", 2),
    ("predominate", "pri'dɔmineit", "v.", "to be the strongest or main element", "vi. 占主导地位，占优势", "cet6 ky toefl gre", 1),
    ("abhorrent", "æb'hɔrənt", "adj.", "inspiring disgust and loathing; repugnant", "adj. 可恶的，令人厌恶的", "gre", 1),
    ("dubious", "'dju:bjəs", "adj.", "hesitating or doubting; not to be relied upon", "adj. 可疑的，怀疑的，靠不住的", "cet6 ky toefl ielts gre", 2),
    ("opaque", "əu'peik", "adj.", "not able to be seen through; hard to understand", "adj. 不透明的；晦涩难懂的", "cet6 toefl ielts gre", 2),
    ("watermark", "'wɔ:təmɑ:k", "n.", "a faint design made in some paper during manufacture", "n. 水印", "toefl", 1),
    ("falsifiability", "ˌfɔːlsɪfaɪəˈbɪləti", "n.", "the capacity for a proposition or theory to be proven wrong", "n. 可证伪性", "gre", 0),
]


def format_exam_tags(raw_tags: str) -> list[str]:
    """将 ECDICT 的空格分隔考纲代号转换为中文/标准徽章列表。"""
    if not raw_tags:
        return []
    out: list[str] = []
    for token in raw_tags.lower().split():
        label = EXAM_TAG_LABELS.get(token)
        if label and label not in out:
            out.append(label)
    return out


def _extract_primary_pos(pos_raw: str, translation: str) -> str:
    if pos_raw:
        # ECDICT pos 形如 "n:80/v:20"
        m = re.match(r"([a-zA-Z]+)", pos_raw.strip())
        if m:
            return m.group(1) + "."
    if translation:
        m = re.match(r"^\s*([a-zA-Z]{1,4}\.)", translation)
        if m:
            return m.group(1)
    return ""


def _candidate_forms(word: str) -> list[str]:
    """生成候选词形以支持英文常见变位/复数毫秒级命中。"""
    w = word.strip()
    lower = w.lower()
    candidates = [w, lower]
    if len(lower) > 3:
        if lower.endswith("ies") and len(lower) > 4:
            candidates.append(lower[:-3] + "y")
        if lower.endswith("es"):
            candidates.append(lower[:-2])
        if lower.endswith("s") and not lower.endswith(("ss", "us", "is")):
            candidates.append(lower[:-1])
        if lower.endswith("ied") and len(lower) > 4:
            candidates.append(lower[:-3] + "y")
        if lower.endswith("ed") and len(lower) > 4:
            candidates.append(lower[:-2])
            candidates.append(lower[:-1])
            if len(lower) > 5 and lower[-3] == lower[-4]:
                candidates.append(lower[:-3])
        if lower.endswith("ing") and len(lower) > 5:
            candidates.append(lower[:-3])
            candidates.append(lower[:-3] + "e")
            if len(lower) > 6 and lower[-4] == lower[-5]:
                candidates.append(lower[:-4])
    # 去重保序
    seen = set()
    uniq = []
    for c in candidates:
        if c and c not in seen:
            seen.add(c)
            uniq.append(c)
    return uniq


def ensure_builtin_core_dict() -> None:
    """
    首次启动时初始化本地离线英汉词典：
    优先从安装包内置的纯净 31k 词库模板 assets/seed_dict.sqlite.gz 秒速导入（零联网依赖）；
    若模板不存在则回退灌入内置核心种子词。
    """
    with get_db() as conn:
        cnt = conn.execute("SELECT COUNT(*) AS c FROM local_dict").fetchone()["c"]
        if cnt >= 1000:
            return

        seed_gz = config.SEED_DICT_GZ
        if seed_gz.exists():
            tmp_path: Optional[Path] = None
            try:
                with tempfile.NamedTemporaryFile(suffix=".sqlite", delete=False) as tf:
                    tmp_path = Path(tf.name)
                    with gzip.open(seed_gz, "rb") as gz_in:
                        tf.write(gz_in.read())
                src = sqlite3.connect(str(tmp_path))
                try:
                    rows = src.execute(
                        "SELECT word, phonetic, pos, definition, translation, exam_tags, collins FROM local_dict"
                    ).fetchall()
                finally:
                    src.close()
                if rows:
                    conn.executemany(
                        """
                        INSERT OR IGNORE INTO local_dict
                        (word, phonetic, pos, definition, translation, exam_tags, collins)
                        VALUES (?, ?, ?, ?, ?, ?, ?)
                        """,
                        rows,
                    )
                    return
            except Exception:
                pass
            finally:
                if tmp_path and tmp_path.exists():
                    tmp_path.unlink(missing_ok=True)

        if cnt == 0:
            conn.executemany(
                """
                INSERT OR IGNORE INTO local_dict
                (word, phonetic, pos, definition, translation, exam_tags, collins)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                BUILTIN_SEED_WORDS,
            )


def get_local_dict_stats() -> dict[str, Any]:
    """返回本地离线词典词条总数。"""
    with get_db() as conn:
        total = conn.execute("SELECT COUNT(*) AS c FROM local_dict").fetchone()["c"]
        tagged = conn.execute("SELECT COUNT(*) AS c FROM local_dict WHERE exam_tags != ''").fetchone()["c"]
    return {
        "total_words": total,
        "exam_tagged_words": tagged,
        "ready": total >= 1000,
    }


def lookup_local_dict(raw_word: str) -> Optional[dict[str, Any]]:
    """0ms 查询本地 SQLite 离线英汉词典（含英文变位还原与 OCR 单字母错字模糊纠错）。"""
    candidates = _candidate_forms(raw_word)
    if not candidates:
        return None

    placeholders = ",".join("?" for _ in candidates)
    with get_db() as conn:
        rows = conn.execute(
            f"SELECT * FROM local_dict WHERE word IN ({placeholders})",
            candidates,
        ).fetchall()

    ocr_corrected_from = ""
    if not rows:
        # 尝试 OCR 错字 0ms 模糊纠错（如 Pacifc -> Pacific, berween -> between, Overvicw -> Overview）
        from backend.services.ocr_repair import suggest_ocr_spelling_fix

        fixed = suggest_ocr_spelling_fix(raw_word)
        if fixed and fixed.lower() != raw_word.strip().lower():
            fixed_cands = _candidate_forms(fixed)
            ph2 = ",".join("?" for _ in fixed_cands)
            with get_db() as conn:
                rows = conn.execute(
                    f"SELECT * FROM local_dict WHERE word IN ({ph2})",
                    fixed_cands,
                ).fetchall()
            if rows:
                ocr_corrected_from = raw_word.strip()
                raw_word = fixed
                candidates = fixed_cands

    if not rows:
        return None

    row_map = {r["word"]: dict(r) for r in rows}
    chosen = None
    for cand in candidates:
        if cand in row_map:
            chosen = row_map[cand]
            break
    if not chosen:
        chosen = dict(rows[0])

    phonetic = chosen["phonetic"].strip()
    if phonetic and not phonetic.startswith("/"):
        phonetic = f"/{phonetic}/"

    translation_clean = chosen["translation"].replace("\\n", "\n").strip()
    definition_clean = chosen["definition"].replace("\\n", "\n").strip()
    first_trans_line = "；".join(
        line.strip() for line in translation_clean.splitlines()[:2] if line.strip()
    )

    out = {
        "word": raw_word.strip(),
        "lemma": chosen["word"].lower(),
        "phonetic": phonetic,
        "audio_url": "",
        "pos": _extract_primary_pos(chosen["pos"], translation_clean),
        "translation": first_trans_line or translation_clean,
        "context_meaning": first_trans_line or translation_clean,
        "full_translation": translation_clean,
        "tip": definition_clean.splitlines()[0][:140] if definition_clean else "",
        "exam_tags": format_exam_tags(chosen["exam_tags"]),
        "collins": int(chosen["collins"] or 0),
        "engine": "local_dict",
        "cached": True,
    }
    if ocr_corrected_from:
        out["ocr_corrected_from"] = ocr_corrected_from
    return out


def import_ecdict_csv_lines(lines: Iterable[str], core_only: bool = True) -> dict[str, int]:
    """
    解析标准 ECDICT CSV 流并批量写入 SQLite `local_dict`。
    core_only=True 时筛选：含考纲标签、柯林斯星级>=1、牛津核心词、或 BNC/当代词频前 25000 的高频词（约 4~5 万词）。
    """
    reader = csv.DictReader(lines)
    batch: list[tuple[str, str, str, str, str, str, int]] = []
    imported = 0
    scanned = 0

    with get_db() as conn:
        for row in reader:
            scanned += 1
            word = (row.get("word") or "").strip()
            translation = (row.get("translation") or "").strip()
            if not word or not translation or " " in word:
                continue

            tag = (row.get("tag") or "").strip()
            collins = int(row.get("collins") or 0) if str(row.get("collins") or "").isdigit() else 0
            oxford = str(row.get("oxford") or "").strip() == "1"
            bnc = int(row.get("bnc") or 0) if str(row.get("bnc") or "").isdigit() else 0
            frq = int(row.get("frq") or 0) if str(row.get("frq") or "").isdigit() else 0

            if core_only:
                is_core = (
                    bool(tag)
                    or collins >= 1
                    or oxford
                    or (0 < bnc <= 25000)
                    or (0 < frq <= 25000)
                )
                if not is_core:
                    continue

            batch.append(
                (
                    word.lower(),
                    (row.get("phonetic") or "").strip(),
                    (row.get("pos") or "").strip(),
                    (row.get("definition") or "").strip(),
                    translation,
                    tag,
                    collins,
                )
            )
            if len(batch) >= 2000:
                conn.executemany(
                    """
                    INSERT OR REPLACE INTO local_dict
                    (word, phonetic, pos, definition, translation, exam_tags, collins)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    batch,
                )
                imported += len(batch)
                batch.clear()

        if batch:
            conn.executemany(
                """
                INSERT OR REPLACE INTO local_dict
                (word, phonetic, pos, definition, translation, exam_tags, collins)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                batch,
            )
            imported += len(batch)

    return {"scanned": scanned, "imported": imported}


async def download_and_import_ecdict(core_only: bool = True) -> dict[str, int]:
    """从开源 ECDICT 仓库下载 CSV 并导入本地高频核心英汉词库。"""
    async with httpx.AsyncClient(timeout=90.0, follow_redirects=True) as client:
        resp = await client.get(ECDICT_CSV_URL)
        resp.raise_for_status()
        text = resp.content.decode("utf-8-sig", errors="replace")
    return import_ecdict_csv_lines(io.StringIO(text), core_only=core_only)

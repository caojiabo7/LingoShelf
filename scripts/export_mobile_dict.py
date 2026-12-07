"""将内置 31k SQLite 离线英汉词库导出为供手机/平板离线引擎使用的紧凑 gzip JSON。"""

from __future__ import annotations

import gzip
import json
import sqlite3
import tempfile
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
SEED_GZ = ROOT_DIR / "assets" / "seed_dict.sqlite.gz"
OUTPUT_GZ = ROOT_DIR / "frontend" / "assets" / "ecdict_core.json.gz"


def export_mobile_dict() -> dict[str, int]:
    if not SEED_GZ.exists():
        raise FileNotFoundError(f"未找到词库模板: {SEED_GZ}")

    OUTPUT_GZ.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = None
    entries: dict[str, list] = {}
    tagged_count = 0

    try:
        with tempfile.NamedTemporaryFile(suffix=".sqlite", delete=False) as tf:
            tmp_path = Path(tf.name)
            with gzip.open(SEED_GZ, "rb") as gz_in:
                tf.write(gz_in.read())

        conn = sqlite3.connect(str(tmp_path))
        try:
            cur = conn.execute(
                "SELECT word, phonetic, pos, definition, translation, exam_tags, collins "
                "FROM local_dict ORDER BY word"
            )
            for word, phonetic, pos, definition, translation, exam_tags, collins in cur:
                w = (word or "").strip().lower()
                trans = (translation or "").replace("\\n", "\n").strip()
                if not w or not trans:
                    continue
                def_clean = (definition or "").replace("\\n", "\n").strip()
                def_first = def_clean.splitlines()[0][:140] if def_clean else ""
                tags = (exam_tags or "").strip()
                if tags:
                    tagged_count += 1
                # 紧凑数组：[phonetic, pos, tip, translation, exam_tags, collins]
                entries[w] = [
                    (phonetic or "").strip(),
                    (pos or "").strip(),
                    def_first,
                    trans,
                    tags,
                    int(collins or 0),
                ]
        finally:
            conn.close()
    finally:
        if tmp_path and tmp_path.exists():
            tmp_path.unlink(missing_ok=True)

    payload = json.dumps(entries, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    with gzip.open(OUTPUT_GZ, "wb", compresslevel=9) as gz_out:
        gz_out.write(payload)

    return {
        "total_words": len(entries),
        "exam_tagged_words": tagged_count,
        "raw_bytes": len(payload),
        "gz_bytes": OUTPUT_GZ.stat().st_size,
    }


if __name__ == "__main__":
    stats = export_mobile_dict()
    print(
        f"[OK] 已生成 {OUTPUT_GZ} | "
        f"词条: {stats['total_words']} (含考纲标签 {stats['exam_tagged_words']}) | "
        f"原始: {stats['raw_bytes'] / 1024 / 1024:.2f} MB | "
        f"压缩后: {stats['gz_bytes'] / 1024 / 1024:.2f} MB"
    )

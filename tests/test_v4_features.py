"""LingoShelf v4 专项测试：专业术语库、已知词、跨书语境索引、双语 EPUB/HTML 导出与 PWA 路由。"""

from __future__ import annotations

import importlib
import io
import zipfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient


@pytest.fixture()
def v4_client(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("LINGOSHELF_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("LINGOSHELF_ADMIN_USERNAME", "admin")
    monkeypatch.setenv("LINGOSHELF_ADMIN_PASSWORD", "AdminTest123!")

    import backend.config as cfg
    import backend.db.database as db_mod
    import backend.services.translator as trans_mod
    import backend.main as main_mod

    importlib.reload(cfg)
    importlib.reload(db_mod)

    async def fake_mt(text: str, source_lang: str, target_lang: str):
        return f"译文:{text[:32]}"

    monkeypatch.setattr(trans_mod, "_fetch_google_clients5_translate", fake_mt)
    monkeypatch.setattr(trans_mod, "_fetch_mymemory_translate", fake_mt)

    app = main_mod.create_app()
    with TestClient(app) as tc:
        yield tc


def test_v4_glossary_known_concordance_export_and_pwa(v4_client: TestClient):
    # 1. PWA Manifest、Service Worker 与局域网扫码接口
    r_man = v4_client.get("/manifest.webmanifest")
    assert r_man.status_code == 200
    assert r_man.json()["short_name"] == "LingoShelf"

    r_sw = v4_client.get("/sw.js")
    assert r_sw.status_code == 200
    assert "CACHE_NAME" in r_sw.text

    r_net = v4_client.get("/api/system/network-info")
    assert r_net.status_code == 200
    assert "lan_url" in r_net.json()

    r_qr = v4_client.get("/api/system/lan-qr.svg")
    assert r_qr.status_code == 200
    assert "<svg" in r_qr.text

    # 2. 注册用户
    r_reg = v4_client.post("/api/auth/register", json={"username": "scholar", "password": "Password123"})
    assert r_reg.status_code == 201

    # 3. 专业术语库 CRUD + 查词/句译自动命中术语
    r_g = v4_client.post(
        "/api/glossary",
        json={"term": "emotion", "translation": "情感反应（心理学）", "domain": "心理学", "note": "专有名词"},
    )
    assert r_g.status_code == 201
    term_id = r_g.json()["item"]["id"]

    r_word = v4_client.post(
        "/api/translate/word",
        json={"word": "emotion", "context_sentence": "All emotions were abhorrent.", "target_lang": "zh-CN"},
    )
    assert r_word.status_code == 200
    assert r_word.json()["glossary_match"]["translation"] == "情感反应（心理学）"

    r_sent = v4_client.post(
        "/api/translate/sentence",
        json={"text": "All emotion was abhorrent to his mind.", "target_lang": "zh-CN"},
    )
    assert r_sent.status_code == 200
    assert any(h["term"] == "emotion" for h in r_sent.json()["glossary_hits"])

    # 4. 已知词汇追踪（LingQ 风格）+ 章节词汇画像
    r_kn = v4_client.post("/api/known-words/toggle", json={"word": "emotion", "known": True})
    assert r_kn.status_code == 200
    assert r_kn.json()["known_count"] == 1

    r_books = v4_client.get("/api/books")
    epub_book = next(b for b in r_books.json()["items"] if b["format"] == "epub")

    r_ch = v4_client.get(f"/api/books/{epub_book['id']}/chapters/0")
    assert r_ch.status_code == 200
    assert r_ch.json()["stats"]["unique_words"] > 20
    assert r_ch.json()["stats"]["known_count"] >= 1

    # 5. 跨书语境索引 Concordance
    r_conc = v4_client.get("/api/concordance?word=Holmes")
    assert r_conc.status_code == 200
    assert r_conc.json()["total"] >= 2

    # 6. 整书/单章离线双语 EPUB & HTML 导出
    r_epub = v4_client.get(f"/api/books/{epub_book['id']}/export-bilingual?fmt=epub&chapter_index=0&target_lang=zh-CN")
    assert r_epub.status_code == 200
    assert r_epub.headers["content-type"] == "application/epub+zip"
    with zipfile.ZipFile(io.BytesIO(r_epub.content)) as zf:
        names = set(zf.namelist())
        assert "OEBPS/content.opf" in names
        assert "OEBPS/ch1.xhtml" in names
        assert "译文:" in zf.read("OEBPS/ch1.xhtml").decode("utf-8")

    r_html = v4_client.get(f"/api/books/{epub_book['id']}/export-bilingual?fmt=html&chapter_index=0&target_lang=zh-CN")
    assert r_html.status_code == 200
    assert "切换 上下 / 左右分栏" in r_html.text
    assert "译文:" in r_html.text

    # 删除术语
    r_del = v4_client.delete(f"/api/glossary/{term_id}")
    assert r_del.status_code == 200

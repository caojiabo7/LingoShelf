"""LingoShelf FastAPI 端到端集成测试。"""

from __future__ import annotations

import importlib
from pathlib import Path

import pytest
from fastapi.testclient import TestClient


@pytest.fixture()
def client(tmp_path: Path, monkeypatch):
    """使用独立临时数据目录启动隔离的 FastAPI 测试客户端，并 mock 外部翻译网络调用。"""
    monkeypatch.setenv("LINGOSHELF_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("LINGOSHELF_ADMIN_USERNAME", "admin")
    monkeypatch.setenv("LINGOSHELF_ADMIN_PASSWORD", "AdminTest123!")

    import backend.config as cfg
    import backend.db.database as db_mod
    import backend.services.translator as trans_mod
    import backend.main as main_mod

    importlib.reload(cfg)
    importlib.reload(db_mod)

    # Mock 免费外网接口，确保离线测试稳定且可验证缓存命中
    dict_calls = {"count": 0}
    mt_calls = {"count": 0}

    async def fake_dict(word: str):
        dict_calls["count"] += 1
        return {
            "phonetic": "/dɪˈdʌkʃən/",
            "audio_url": "",
            "pos": "noun",
            "en_meanings": [{"pos": "noun", "definitions": ["the action of deducing"], "examples": []}],
        }

    async def fake_mt(text: str, source_lang: str, target_lang: str):
        mt_calls["count"] += 1
        return f"[{target_lang}] {text}"

    async def fake_youdao(word: str):
        return "", ""

    monkeypatch.setattr(trans_mod, "_fetch_free_dictionary", fake_dict)
    monkeypatch.setattr(trans_mod, "_fetch_youdao_suggest", fake_youdao)
    monkeypatch.setattr(trans_mod, "_fetch_google_clients5_translate", fake_mt)
    monkeypatch.setattr(trans_mod, "_fetch_mymemory_translate", fake_mt)

    app = main_mod.create_app()
    with TestClient(app) as tc:
        tc.fake_counts = {"dict": dict_calls, "mt": mt_calls}  # type: ignore[attr-defined]
        yield tc


def test_full_reader_and_learning_flow(client: TestClient):
    # 1. 首页 HTML 与系统元信息
    r_home = client.get("/")
    assert r_home.status_code == 200
    assert "LingoShelf" in r_home.text

    r_meta = client.get("/api/meta")
    assert r_meta.status_code == 200
    assert any(l["code"] == "zh-CN" for l in r_meta.json()["languages"])

    # 2. 游客浏览预置的 3 本公共书库（EPUB / MD / PDF）
    r_books = client.get("/api/books")
    assert r_books.status_code == 200
    books = r_books.json()["items"]
    assert len(books) == 3
    formats = {b["format"] for b in books}
    assert formats == {"epub", "md", "pdf"}

    epub_book = next(b for b in books if b["format"] == "epub")
    pdf_book = next(b for b in books if b["format"] == "pdf")

    # 游客可直读章节与 PDF 页面/文本层
    r_chap = client.get(f"/api/books/{epub_book['id']}/chapters/0")
    assert r_chap.status_code == 200
    assert len(r_chap.json()["paragraphs"]) > 0

    r_pdf_img = client.get(f"/api/books/{pdf_book['id']}/pdf/page/1/image")
    assert r_pdf_img.status_code == 200
    assert r_pdf_img.headers["content-type"] == "image/png"

    r_pdf_layout = client.get(f"/api/books/{pdf_book['id']}/pdf/page/1/layout")
    assert r_pdf_layout.status_code == 200
    assert len(r_pdf_layout.json()["words"]) > 10

    # 3. 游客查词：内置 31k 离线词典 0ms 命中 + 考纲标签，以及词典外词汇走在线缓存
    r_dict_st = client.get("/api/translate/dict/status")
    assert r_dict_st.status_code == 200
    assert r_dict_st.json()["total_words"] >= 30000

    r_local = client.post(
        "/api/translate/word",
        json={"word": "emotion", "context_sentence": "All emotions were abhorrent.", "target_lang": "zh-CN"},
    )
    assert r_local.status_code == 200
    assert r_local.json()["engine"] == "local_dict"
    assert "IELTS" in r_local.json()["exam_tags"]

    r_word1 = client.post(
        "/api/translate/word",
        json={"word": "lingoshelfium", "context_sentence": "A coined word lingoshelfium.", "target_lang": "zh-CN"},
    )
    assert r_word1.status_code == 200
    assert r_word1.json()["cached"] is False
    assert r_word1.json()["phonetic"] == "/dɪˈdʌkʃən/"

    r_word2 = client.post(
        "/api/translate/word",
        json={"word": "lingoshelfium", "context_sentence": "A coined word lingoshelfium.", "target_lang": "zh-CN"},
    )
    assert r_word2.status_code == 200
    assert r_word2.json()["cached"] is True

    # 4. 游客无法直接保存生词（返回 401）
    r_unauth = client.post("/api/vocab", json={"word": "deduction"})
    assert r_unauth.status_code == 401

    # 5. 注册普通用户并自动登录
    r_reg = client.post("/api/auth/register", json={"username": "alice", "password": "Password123"})
    assert r_reg.status_code == 201
    assert r_reg.json()["user"]["username"] == "alice"
    assert r_reg.json()["user"]["role"] == "user"

    # 6. 配置个人 LLM 并确认返回给前端的 API Key 已脱敏
    r_pref = client.put(
        "/api/auth/preferences",
        json={
            "preferred_target_lang": "ja",
            "llm_base_url": "https://api.example.com/v1",
            "llm_model": "demo-model",
            "llm_api_key": "sk-super-secret-token-9876",
        },
    )
    assert r_pref.status_code == 200
    llm_info = r_pref.json()["user"]["llm_config"]
    assert llm_info["has_api_key"] is True
    assert "super-secret" not in llm_info["api_key_masked"]
    assert llm_info["api_key_masked"].endswith("9876")

    # 7. 上传个人私有电子书（即使请求传 public，普通用户仍强制为 private）
    r_up = client.post(
        "/api/books/upload",
        files={"file": ("my_notes.md", b"# My Notes\n\nCuriosity drives discovery.\n", "text/markdown")},
        data={"category": "科技与科学", "visibility": "public"},
    )
    assert r_up.status_code == 201
    private_book = r_up.json()["book"]
    assert private_book["visibility"] == "private"

    # 8. 收藏生词、查看正文高亮词表、收藏重点例句
    r_v = client.post(
        "/api/vocab",
        json={
            "word": "Curiosity",
            "translation": "好奇心",
            "context_meaning": "求知欲；好奇心",
            "source_sentence": "Curiosity drives discovery.",
            "book_id": private_book["id"],
            "chapter_index": 0,
            "sentence_index": 1,
            "tags": "核心词",
        },
    )
    assert r_v.status_code == 201
    vocab_id = r_v.json()["item"]["id"]

    r_idx = client.get("/api/vocab/words-index")
    assert "curiosity" in r_idx.json()["words"]
    assert r_idx.json()["levels"]["curiosity"] == "new"

    # 验证跨书生词重逢提示（查 Curiosity 返回之前收录的出处与原句）
    r_reunion = client.post(
        "/api/translate/word",
        json={"word": "Curiosity", "context_sentence": "Curiosity in another book.", "target_lang": "zh-CN"},
    )
    assert r_reunion.status_code == 200
    assert r_reunion.json()["saved_record"] is not None
    assert r_reunion.json()["saved_record"]["source_sentence"] == "Curiosity drives discovery."

    # 保存阅读进度并验证首页返回 recent_book，且单章预翻译缓存生效
    r_prog = client.put(f"/api/books/{epub_book['id']}/progress", json={"chapter_index": 1, "scroll_ratio": 0.4})
    assert r_prog.status_code == 200
    r_books_logged = client.get("/api/books")
    assert r_books_logged.json()["recent_book"]["id"] == epub_book["id"]

    # 清除用户的假 LLM 配置以测试免费引擎单章预翻译缓存
    client.put("/api/auth/preferences", json={"llm_base_url": "", "llm_model": "", "clear_api_key": True})
    r_pre1 = client.post(f"/api/books/{private_book['id']}/chapters/0/pretranslate", json={"target_lang": "zh-CN"})
    assert r_pre1.status_code == 200
    assert r_pre1.json()["total"] >= 1
    r_pre2 = client.post(f"/api/books/{private_book['id']}/chapters/0/pretranslate", json={"target_lang": "zh-CN"})
    assert r_pre2.status_code == 200
    assert r_pre2.json()["translated_now"] == 0
    assert r_pre2.json()["cached_before"] == r_pre2.json()["total"]

    r_s = client.post(
        "/api/sentences",
        json={
            "original_text": "Curiosity drives discovery.",
            "translated_text": "好奇心驱动探索发现。",
            "grammar_notes": "简洁主谓宾金句",
            "book_id": private_book["id"],
            "chapter_index": 0,
            "sentence_index": 1,
            "tags": "金句",
        },
    )
    assert r_s.status_code == 201
    sent_id = r_s.json()["item"]["id"]

    # 9. SM-2 闪卡复习统计、队列与评分提交
    r_sum = client.get("/api/review/summary")
    assert r_sum.status_code == 200
    assert r_sum.json()["vocab_total"] == 1
    assert r_sum.json()["sentence_total"] == 1
    assert r_sum.json()["total_due"] == 2

    r_q = client.get("/api/review/queue")
    assert len(r_q.json()["items"]) == 2

    r_sub = client.post("/api/review/submit", json={"item_type": "vocab", "item_id": vocab_id, "rating": 3})
    assert r_sub.status_code == 200
    assert r_sub.json()["interval_days"] == 1

    r_sub2 = client.post("/api/review/submit", json={"item_type": "sentence", "item_id": sent_id, "rating": 4})
    assert r_sub2.status_code == 200
    assert r_sub2.json()["interval_days"] == 3

    # 10. 导出接口验证 + 本轮新增的粘贴建书、考纲难词预习与生词批量导入验证
    r_exp_csv = client.get(f"/api/vocab/export?fmt=anki_csv&book_id={private_book['id']}")
    assert r_exp_csv.status_code == 200
    assert "Curiosity" in r_exp_csv.text

    r_exp_md = client.get(f"/api/sentences/export?fmt=markdown&book_id={private_book['id']}")
    assert r_exp_md.status_code == 200
    assert "好奇心驱动探索发现" in r_exp_md.text

    r_paste = client.post(
        "/api/books/paste",
        json={
            "title": "Short Tech Essay",
            "author": "Web Clip",
            "content": "# Section One\n\nEmpirical hypothesis and falsifiability shape extraordinary deduction.",
            "category": "外刊精选",
        },
    )
    assert r_paste.status_code == 201
    pasted_book_id = r_paste.json()["book"]["id"]

    r_preview = client.get(f"/api/books/{pasted_book_id}/chapters/0/vocab-preview?level=advanced")
    assert r_preview.status_code == 200
    preview_lemmas = {it["lemma"] for it in r_preview.json()["items"]}
    assert "hypothesis" in preview_lemmas or "empirical" in preview_lemmas

    r_batch = client.post(
        "/api/vocab/batch-import",
        json={"words": ["hypothesis", "consensus", "empirical"], "tags": "备考导入"},
    )
    assert r_batch.status_code == 201
    assert r_batch.json()["imported"] == 3
    assert r_batch.json()["matched_dict"] == 3

    r_vb = client.get("/api/vocab/books-filter")
    assert r_vb.status_code == 200
    assert any(b["book_id"] == private_book["id"] for b in r_vb.json()["items"])

    r_sb = client.get("/api/sentences/books-filter")
    assert r_sb.status_code == 200
    assert any(b["book_id"] == private_book["id"] for b in r_sb.json()["items"])

    # 11. 退出后以管理员登录并管理公共书库
    client.post("/api/auth/logout")
    r_priv_blocked = client.get(f"/api/books/{private_book['id']}")
    assert r_priv_blocked.status_code == 403

    r_admin = client.post("/api/auth/login", json={"username": "admin", "password": "AdminTest123!"})
    assert r_admin.status_code == 200
    assert r_admin.json()["user"]["role"] == "admin"

    r_upd = client.put(f"/api/books/{epub_book['id']}", json={"category": "外刊精选", "visibility": "public"})
    assert r_upd.status_code == 200
    assert r_upd.json()["book"]["category"] == "外刊精选"

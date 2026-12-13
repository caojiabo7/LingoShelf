"""第三阶段（P2）新能力测试：书签与 PDF 高亮批注、学习打卡统计、WebDAV 与局域网无损合并同步。"""

from __future__ import annotations

import json
from pathlib import Path

from fastapi.testclient import TestClient

from backend.main import create_app


def _setup_client(tmp_path: Path, monkeypatch) -> TestClient:
    monkeypatch.setattr("backend.config.DATA_DIR", tmp_path)
    monkeypatch.setattr("backend.config.DB_PATH", tmp_path / "test_p2.db")
    monkeypatch.setattr("backend.config.UPLOADS_DIR", tmp_path / "uploads")
    monkeypatch.setattr("backend.config.COVERS_DIR", tmp_path / "covers")
    monkeypatch.setattr("backend.config.PDF_CACHE_DIR", tmp_path / "pdf_cache")
    monkeypatch.setattr("backend.config.SECRET_KEY_FILE", tmp_path / ".secret_key")
    monkeypatch.setattr("backend.config.ALLOW_PRIVATE_LLM", False)
    return TestClient(create_app())


def test_bookmarks_study_stats_and_lan_webdav_sync(tmp_path: Path, monkeypatch):
    with _setup_client(tmp_path, monkeypatch) as client:
        # 1. 注册用户并获取一本内置书
        reg = client.post("/api/auth/register", json={"username": "p2_learner", "password": "password123"})
        assert reg.status_code == 201

        books = client.get("/api/books").json()["items"]
        assert len(books) >= 1
        book = books[0]
        bid = book["id"]

        # 2. 书签与 PDF 高亮批注 CRUD
        bm1 = client.post(
            f"/api/books/{bid}/bookmarks",
            json={
                "chapter_index": 0,
                "page_number": 1,
                "kind": "highlight",
                "quote": "To Sherlock Holmes she is always the woman.",
                "note": "开篇名句",
                "color": "green",
                "rect_json": json.dumps({"x0": 0.1, "y0": 0.2, "x1": 0.5, "y1": 0.24}),
            },
        )
        assert bm1.status_code == 201
        bm_id = bm1.json()["item"]["id"]

        bm_list = client.get(f"/api/books/{bid}/bookmarks").json()["items"]
        assert len(bm_list) == 1
        assert bm_list[0]["color"] == "green"
        assert bm_list[0]["kind"] == "highlight"

        # 3. 学习时长心跳 + 收录生词 + 学习看板统计
        ping = client.post("/api/review/ping", json={"seconds": 60})
        assert ping.status_code == 200

        sv = client.post(
            "/api/vocab",
            json={
                "word": "predominates",
                "lemma": "predominate",
                "translation": "占主导地位",
                "book_id": bid,
                "book_title": book["title"],
            },
        )
        assert sv.status_code == 201

        stats = client.get("/api/review/stats").json()
        assert stats["streak_days"] >= 1
        assert stats["today_reading_minutes"] >= 1.0
        assert stats["today_vocab_added"] >= 1
        assert stats["bookmark_total"] == 1
        assert len(stats["heatmap"]) == 30
        assert stats["heatmap"][-1]["level"] >= 1

        # 4. WebDAV 配置安全校验（拒绝内网 SSRF 地址；合法外网地址加密脱敏保存）
        bad_dav = client.put(
            "/api/sync/webdav/config",
            json={"url": "http://127.0.0.1:9999/dav", "username": "u", "password": "secret-password-123"},
        )
        assert bad_dav.status_code == 400

        import socket as _sock
        orig_getaddrinfo = _sock.getaddrinfo
        monkeypatch.setattr(
            "backend.services.security.socket.getaddrinfo",
            lambda host, port, *a, **kw: [(_sock.AF_INET, _sock.SOCK_STREAM, 6, "", ("121.40.10.20", int(port)))]
            if host == "dav.jianguoyun.com"
            else orig_getaddrinfo(host, port, *a, **kw),
        )

        ok_dav = client.put(
            "/api/sync/webdav/config",
            json={
                "url": "https://dav.jianguoyun.com/dav/LingoShelf",
                "username": "reader@example.com",
                "password": "app-secret-password-999",
                "remote_path": "lingoshelf_sync_v1.json",
            },
        )
        assert ok_dav.status_code == 200
        dav_cfg = client.get("/api/sync/webdav/config").json()
        assert dav_cfg["has_password"] is True
        assert "app-secret-password-999" not in json.dumps(dav_cfg)

        # 5. 同 Wi-Fi 局域网 6 位配对码直连双向无损合并（一次性消费防重放）
        pair_res = client.post("/api/sync/lan/pair")
        assert pair_res.status_code == 200
        code = pair_res.json()["code"]
        assert len(code) == 6

        incoming_from_phone = {
            "schema": "lingoshelf_sync_v1",
            "vocab": [
                {
                    "word": "eclipse",
                    "lemma": "eclipse",
                    "translation": "使黯然失色",
                    "target_lang": "zh-CN",
                    "book_title": book["title"],
                    "repetitions": 3,
                    "interval_days": 10,
                }
            ],
            "bookmarks": [
                {
                    "book_title": book["title"],
                    "chapter_index": 1,
                    "page_number": 2,
                    "kind": "bookmark",
                    "quote": "Chapter II",
                    "note": "手机端打的书签",
                    "color": "blue",
                }
            ],
            "study_logs": [
                {"study_date": "2026-12-01", "reading_seconds": 600, "review_count": 5, "vocab_added": 2}
            ],
        }
        ex_res = client.post("/api/sync/lan/exchange", json={"code": code, "snapshot": incoming_from_phone})
        assert ex_res.status_code == 200
        ex_data = ex_res.json()
        assert ex_data["merged"]["vocab_merged"] == 1
        assert ex_data["merged"]["bookmarks_merged"] == 1
        assert ex_data["merged"]["logs_merged"] == 1
        # 返回快照应同时包含电脑原词 predominates 与手机新词 eclipse
        returned_lemmas = {v["lemma"] for v in ex_data["snapshot"]["vocab"]}
        assert {"predominate", "eclipse"} <= returned_lemmas

        # 同一配对码二次重放必须被拒绝
        replay = client.post("/api/sync/lan/exchange", json={"code": code, "snapshot": {}})
        assert replay.status_code == 403

        # 6. 删除书签验证
        del_res = client.delete(f"/api/books/{bid}/bookmarks/{bm_id}")
        assert del_res.status_code == 200

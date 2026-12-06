"""v1.0.1 安全加固与核心 Bug 修复专项回归测试。"""

from __future__ import annotations

import importlib
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.services.exporter import export_vocab_anki_csv
from backend.services.security import rate_limiter, sanitize_csv_cell, validate_llm_base_url


@pytest.fixture()
def sec_client(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("LINGOSHELF_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("LINGOSHELF_ADMIN_USERNAME", "admin")
    monkeypatch.setenv("LINGOSHELF_ADMIN_PASSWORD", "AdminTest123!")
    monkeypatch.setenv("LINGOSHELF_ALLOW_PRIVATE_LLM", "false")
    monkeypatch.setenv("LINGOSHELF_DESKTOP_MODE", "0")

    import backend.config as cfg
    import backend.db.database as db_mod
    import backend.services.translator as trans_mod
    import backend.main as main_mod

    importlib.reload(cfg)
    importlib.reload(db_mod)
    rate_limiter.clear()

    async def fake_mt(text: str, source_lang: str, target_lang: str):
        return f"译:{text}"

    monkeypatch.setattr(trans_mod, "_fetch_mymemory_translate", fake_mt)

    app = main_mod.create_app()
    with TestClient(app) as tc:
        yield tc


def test_csv_formula_injection_sanitization():
    assert sanitize_csv_cell("=HYPERLINK(\"http://evil\")").startswith("'")
    assert sanitize_csv_cell("+1+1").startswith("'")
    assert sanitize_csv_cell("-cmd").startswith("'")
    assert sanitize_csv_cell("@SUM(A1)").startswith("'")
    assert sanitize_csv_cell("normal_word") == "normal_word"

    csv_out = export_vocab_anki_csv(
        [{"word": "=cmd|test", "phonetic": "", "context_meaning": "+bad", "note": "@note"}]
    )
    assert "'=cmd|test" in csv_out
    assert "'+bad" in csv_out
    assert "'@note" in csv_out


def test_ssrf_and_permissions_and_session_invalidation_and_glossary_boundary(sec_client: TestClient):
    # 1. 非桌面模式下，/api/system/shutdown 必须拒绝
    r_shut = sec_client.post("/api/system/shutdown")
    assert r_shut.status_code == 403

    # 2. 注册普通用户
    r_reg = sec_client.post("/api/auth/register", json={"username": "bob", "password": "OldPassword1"})
    assert r_reg.status_code == 201
    old_cookie = sec_client.cookies.get("lingoshelf_session")
    assert old_cookie

    # 3. 公网模式下（ALLOW_PRIVATE_LLM=false），阻止内网/元数据/非法协议 SSRF
    for bad_url in (
        "http://127.0.0.1:11434/v1",
        "http://169.254.169.254/latest/meta-data",
        "http://localhost:8000/v1",
        "file:///etc/passwd",
    ):
        r_bad = sec_client.put(
            "/api/auth/preferences",
            json={"llm_base_url": bad_url, "llm_model": "test"},
        )
        assert r_bad.status_code == 400, f"应当拦截危险 URL: {bad_url}"

    # 4. 普通用户禁止篡改全站离线词典（返回 403）
    r_dict_up = sec_client.post(
        "/api/translate/dict/upload-csv",
        files={"file": ("evil.csv", b"word,translation\nhello,hacked\n", "text/csv")},
    )
    assert r_dict_up.status_code == 403

    r_dict_dl = sec_client.post("/api/translate/dict/download-ecdict")
    assert r_dict_dl.status_code == 403

    # 5. 专业术语词边界精准匹配：cat / AI 不应误命中 education / wait
    sec_client.post("/api/glossary", json={"term": "AI", "translation": "人工智能", "domain": "CS"})
    sec_client.post("/api/glossary", json={"term": "cat", "translation": "猫科", "domain": "生物"})

    r_no_hit = sec_client.post(
        "/api/translate/sentence",
        json={"text": "Wait for higher education.", "target_lang": "zh-CN"},
    )
    assert r_no_hit.status_code == 200
    assert r_no_hit.json()["glossary_hits"] == []

    r_exact_hit = sec_client.post(
        "/api/translate/sentence",
        json={"text": "This AI observes a cat.", "target_lang": "zh-CN"},
    )
    assert r_exact_hit.status_code == 200
    hit_terms = {h["term"] for h in r_exact_hit.json()["glossary_hits"]}
    assert hit_terms == {"AI", "cat"}

    # 6. 修改密码后，旧会话 Cookie 必须立刻失效
    r_pwd = sec_client.put(
        "/api/auth/password",
        json={"old_password": "OldPassword1", "new_password": "NewPassword2"},
    )
    assert r_pwd.status_code == 200
    new_cookie = sec_client.cookies.get("lingoshelf_session")
    assert new_cookie and new_cookie != old_cookie

    # 用旧 Cookie 请求 /api/auth/me 应判定失效（user=None）
    sec_client.cookies.set("lingoshelf_session", old_cookie)
    r_old_me = sec_client.get("/api/auth/me")
    assert r_old_me.status_code == 200
    assert r_old_me.json()["user"] is None

    # 换回新 Cookie 正常有效
    sec_client.cookies.set("lingoshelf_session", new_cookie)
    r_new_me = sec_client.get("/api/auth/me")
    assert r_new_me.status_code == 200
    assert r_new_me.json()["user"]["username"] == "bob"

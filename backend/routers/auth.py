"""用户认证、偏好与系统元数据路由。"""

from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel, Field

from backend import config
from backend.db.database import get_db
from backend.services.auth_service import (
    create_session_token,
    decrypt_llm_config,
    encrypt_llm_config,
    get_current_user_optional,
    get_user_by_id,
    hash_password,
    require_user,
    serialize_user_public,
    verify_password,
)

router = APIRouter(prefix="/api", tags=["auth"])


class AuthPayload(BaseModel):
    username: str = Field(..., min_length=2, max_length=32)
    password: str = Field(..., min_length=6, max_length=128)


class PreferencesPayload(BaseModel):
    preferred_target_lang: Optional[str] = None
    llm_base_url: Optional[str] = None
    llm_api_key: Optional[str] = None
    llm_model: Optional[str] = None
    clear_api_key: bool = False


class ChangePasswordPayload(BaseModel):
    old_password: str = Field(..., min_length=1)
    new_password: str = Field(..., min_length=6, max_length=128)


def _set_auth_cookie(response: Response, user_id: int) -> None:
    token = create_session_token(user_id)
    response.set_cookie(
        key=config.SESSION_COOKIE_NAME,
        value=token,
        max_age=config.SESSION_MAX_AGE,
        httponly=True,
        samesite="lax",
        path="/",
    )


@router.get("/meta")
def get_system_meta() -> dict:
    """返回站点全局元信息（支持语种、书库分类、难度与文件格式）。"""
    env_llm = config.get_env_llm_config()
    return {
        "app_name": "LingoShelf",
        "languages": config.SUPPORTED_LANGUAGES,
        "categories": config.BOOK_CATEGORIES,
        "difficulties": config.BOOK_DIFFICULTIES,
        "allowed_extensions": sorted(config.ALLOWED_EXTENSIONS),
        "max_upload_size_mb": config.MAX_UPLOAD_SIZE_MB,
        "has_global_llm": bool(env_llm.get("base_url") and env_llm.get("model")),
    }


@router.get("/auth/me")
def get_me(user: Optional[dict] = Depends(get_current_user_optional)) -> dict:
    """返回当前登录状态与用户公开信息。"""
    if not user:
        return {"user": None}
    return {"user": serialize_user_public(user)}


@router.post("/auth/register", status_code=status.HTTP_201_CREATED)
def register(payload: AuthPayload, response: Response) -> dict:
    """注册新读者账号并自动登录。"""
    username = payload.username.strip()
    if not username or any(c.isspace() for c in username):
        raise HTTPException(status_code=400, detail="用户名不能包含空格")

    pwd_hash = hash_password(payload.password)
    with get_db() as conn:
        exists = conn.execute("SELECT id FROM users WHERE username = ?", (username,)).fetchone()
        if exists:
            raise HTTPException(status_code=409, detail="该用户名已被注册")
        cur = conn.execute(
            """
            INSERT INTO users (username, password_hash, role, preferred_target_lang)
            VALUES (?, ?, 'user', 'zh-CN')
            """,
            (username, pwd_hash),
        )
        user_id = int(cur.lastrowid)

    user = get_user_by_id(user_id)
    _set_auth_cookie(response, user_id)
    return {"user": serialize_user_public(user)}


@router.post("/auth/login")
def login(payload: AuthPayload, response: Response) -> dict:
    """用户名密码登录。"""
    username = payload.username.strip()
    with get_db() as conn:
        row = conn.execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()
        if not row or not verify_password(payload.password, row["password_hash"]):
            raise HTTPException(status_code=401, detail="用户名或密码错误")
        user = dict(row)

    _set_auth_cookie(response, int(user["id"]))
    return {"user": serialize_user_public(user)}


@router.post("/auth/logout")
def logout(response: Response) -> dict:
    """退出当前登录会话。"""
    response.delete_cookie(key=config.SESSION_COOKIE_NAME, path="/")
    return {"ok": True}


@router.put("/auth/preferences")
def update_preferences(payload: PreferencesPayload, user: dict = Depends(require_user)) -> dict:
    """更新用户目标语言偏好与个人 OpenAI 兼容大模型配置。"""
    target_lang = user["preferred_target_lang"]
    if payload.preferred_target_lang:
        if payload.preferred_target_lang not in config.LANGUAGE_MAP:
            raise HTTPException(status_code=400, detail="不支持的目标语言代码")
        target_lang = payload.preferred_target_lang

    current_llm = decrypt_llm_config(user.get("llm_config_encrypted", ""))
    new_base_url = current_llm["base_url"] if payload.llm_base_url is None else payload.llm_base_url.strip()
    new_model = current_llm["model"] if payload.llm_model is None else payload.llm_model.strip()

    if payload.clear_api_key:
        new_api_key = ""
    elif payload.llm_api_key is not None and payload.llm_api_key.strip():
        new_api_key = payload.llm_api_key.strip()
    else:
        new_api_key = current_llm["api_key"]

    encrypted = encrypt_llm_config(
        {
            "base_url": new_base_url,
            "api_key": new_api_key,
            "model": new_model,
        }
    )

    with get_db() as conn:
        conn.execute(
            """
            UPDATE users
            SET preferred_target_lang = ?, llm_config_encrypted = ?
            WHERE id = ?
            """,
            (target_lang, encrypted, user["id"]),
        )

    updated = get_user_by_id(int(user["id"]))
    return {"user": serialize_user_public(updated)}


@router.put("/auth/password")
def change_password(payload: ChangePasswordPayload, user: dict = Depends(require_user)) -> dict:
    """修改当前登录用户密码。"""
    if not verify_password(payload.old_password, user["password_hash"]):
        raise HTTPException(status_code=400, detail="原密码不正确")
    new_hash = hash_password(payload.new_password)
    with get_db() as conn:
        conn.execute("UPDATE users SET password_hash = ? WHERE id = ?", (new_hash, user["id"]))
    return {"ok": True}

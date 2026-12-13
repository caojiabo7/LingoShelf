"""用户认证、密码哈希、会话签名与 LLM 配置加密服务。"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
from typing import Any, Optional

from cryptography.fernet import Fernet, InvalidToken
from fastapi import Depends, HTTPException, Request, status
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer

from backend import config
from backend.db.database import get_db


def hash_password(password: str) -> str:
    """使用 scrypt 对明文密码加盐哈希。"""
    salt = secrets.token_bytes(16)
    derived = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=2**14,
        r=8,
        p=1,
        dklen=32,
    )
    return f"scrypt${salt.hex()}${derived.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    """校验明文密码与存储哈希是否匹配。"""
    try:
        algo, salt_hex, hash_hex = stored_hash.split("$", 2)
        if algo != "scrypt":
            return False
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(hash_hex)
        derived = hashlib.scrypt(
            password.encode("utf-8"),
            salt=salt,
            n=2**14,
            r=8,
            p=1,
            dklen=32,
        )
        return hmac.compare_digest(derived, expected)
    except Exception:
        return False


def _get_serializer() -> URLSafeTimedSerializer:
    return URLSafeTimedSerializer(config.get_secret_key(), salt="lingoshelf-auth")


def _get_fernet() -> Fernet:
    """从站点密钥派生 Fernet 密钥，用于本地加密存储用户 API Key。"""
    digest = hashlib.sha256(config.get_secret_key().encode("utf-8")).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def create_session_token(user_id: int, token_version: int = 1) -> str:
    """签发带时间戳与版本号的会话 Token（改密后旧版 Token 自动失效）。"""
    return _get_serializer().dumps({"uid": user_id, "tv": int(token_version)})


def decode_session_token(token: str) -> Optional[tuple[int, int]]:
    """解析会话 Token，返回 (user_id, token_version)，过期或无效返回 None。"""
    try:
        data = _get_serializer().loads(token, max_age=config.SESSION_MAX_AGE)
        return int(data["uid"]), int(data.get("tv", 1))
    except (BadSignature, SignatureExpired, KeyError, ValueError, TypeError):
        return None


def encrypt_json_blob(data: dict[str, Any]) -> str:
    """使用站点 Fernet 密钥加密任意 JSON 配置字典（如 WebDAV 凭证）。"""
    raw = json.dumps(data, ensure_ascii=False).encode("utf-8")
    return _get_fernet().encrypt(raw).decode("utf-8")


def decrypt_json_blob(encrypted: str) -> dict[str, Any]:
    """解密由 encrypt_json_blob 加密的配置字典。"""
    if not encrypted:
        return {}
    try:
        raw = _get_fernet().decrypt(encrypted.encode("utf-8"))
        val = json.loads(raw.decode("utf-8"))
        return val if isinstance(val, dict) else {}
    except (InvalidToken, ValueError, TypeError):
        return {}


def encrypt_llm_config(llm_cfg: dict[str, Any]) -> str:
    """加密用户的 LLM 配置字典。"""
    raw = json.dumps(llm_cfg, ensure_ascii=False).encode("utf-8")
    return _get_fernet().encrypt(raw).decode("utf-8")


def decrypt_llm_config(encrypted: str) -> dict[str, Any]:
    """解密用户的 LLM 配置；若为空或解密失败则返回默认空字典。"""
    if not encrypted:
        return {"base_url": "", "api_key": "", "model": ""}
    try:
        raw = _get_fernet().decrypt(encrypted.encode("utf-8"))
        data = json.loads(raw.decode("utf-8"))
        return {
            "base_url": str(data.get("base_url", "")).strip(),
            "api_key": str(data.get("api_key", "")).strip(),
            "model": str(data.get("model", "")).strip(),
        }
    except (InvalidToken, ValueError, TypeError):
        return {"base_url": "", "api_key": "", "model": ""}


def mask_api_key(api_key: str) -> str:
    """脱敏展示 API Key，防止明文泄漏到前端。"""
    key = (api_key or "").strip()
    if not key:
        return ""
    if len(key) <= 8:
        return "****"
    return f"{key[:4]}****{key[-4:]}"


def get_effective_llm_config(user: Optional[dict[str, Any]]) -> dict[str, str]:
    """获取当前请求生效的 LLM 配置（优先用户个人配置，其次环境变量全局配置）。"""
    if user:
        user_cfg = decrypt_llm_config(user.get("llm_config_encrypted", ""))
        if user_cfg.get("base_url") and user_cfg.get("model"):
            return user_cfg
    return config.get_env_llm_config()


def serialize_user_public(user_row: dict[str, Any]) -> dict[str, Any]:
    """将数据库用户记录转换为可安全返回给前端的用户对象。"""
    llm_cfg = decrypt_llm_config(user_row.get("llm_config_encrypted", ""))
    return {
        "id": user_row["id"],
        "username": user_row["username"],
        "role": user_row["role"],
        "preferred_target_lang": user_row["preferred_target_lang"],
        "llm_config": {
            "base_url": llm_cfg["base_url"],
            "model": llm_cfg["model"],
            "has_api_key": bool(llm_cfg["api_key"]),
            "api_key_masked": mask_api_key(llm_cfg["api_key"]),
        },
        "created_at": user_row["created_at"],
    }


def get_user_by_id(user_id: int) -> Optional[dict[str, Any]]:
    with get_db() as conn:
        row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
        return dict(row) if row else None


def get_current_user_optional(request: Request) -> Optional[dict[str, Any]]:
    """可选登录依赖：校验签名 Cookie 与 token_version，游客或已改密旧会话返回 None。"""
    token = request.cookies.get(config.SESSION_COOKIE_NAME)
    if not token:
        return None
    decoded = decode_session_token(token)
    if not decoded:
        return None
    user_id, tv = decoded
    user = get_user_by_id(user_id)
    if not user:
        return None
    if int(user.get("token_version") or 1) != tv:
        return None
    return user


def require_user(user: Optional[dict[str, Any]] = Depends(get_current_user_optional)) -> dict[str, Any]:
    """强制登录依赖：未登录返回 401。"""
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="请先登录账号后再执行此操作",
        )
    return user


def require_admin(user: dict[str, Any] = Depends(require_user)) -> dict[str, Any]:
    """管理员权限依赖：非管理员返回 403。"""
    if user.get("role") != "admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="需要管理员权限",
        )
    return user

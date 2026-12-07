"""全局配置与常量定义。"""

from __future__ import annotations

import os
import secrets
import sys
from pathlib import Path
from dotenv import load_dotenv

# 兼容源码运行与 PyInstaller 打包后的路径解析
if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
    BUNDLE_DIR = Path(sys._MEIPASS).resolve()
    BASE_DIR = Path(sys.executable).resolve().parent
else:
    BUNDLE_DIR = Path(__file__).resolve().parent.parent
    BASE_DIR = BUNDLE_DIR

load_dotenv(BASE_DIR / ".env")

FRONTEND_DIR = BUNDLE_DIR / "frontend"
SCHEMA_FILE = BUNDLE_DIR / "backend" / "db" / "schema.sql"
SEED_DICT_GZ = BUNDLE_DIR / "assets" / "seed_dict.sqlite.gz"


def _resolve_default_data_dir() -> Path:
    """
    解析默认用户数据目录：
    1. 若设置了 LINGOSHELF_DATA_DIR 环境变量，优先使用；
    2. 若以打包版（.exe）运行且同级不存在 portable.mode，则存入系统可写用户目录（Windows 下为 %LOCALAPPDATA%\\LingoShelf\\data），
       防止安装到 C:\\Program Files\\ 后因无写权限报错；
    3. 源码开发模式或绿色便携模式使用项目/程序同级 data/ 目录。
    """
    env_dir = os.getenv("LINGOSHELF_DATA_DIR", "").strip()
    if env_dir:
        return Path(env_dir).resolve()
    if getattr(sys, "frozen", False):
        if (BASE_DIR / "portable.mode").exists():
            return (BASE_DIR / "data").resolve()
        if sys.platform == "darwin":
            return (Path.home() / "Library" / "Application Support" / "LingoShelf" / "data").resolve()
        if sys.platform.startswith("linux"):
            xdg = os.getenv("XDG_DATA_HOME", "").strip()
            base = Path(xdg) if xdg else (Path.home() / ".local" / "share")
            return (base / "LingoShelf" / "data").resolve()
        local_app_data = os.getenv("LOCALAPPDATA", "").strip()
        if local_app_data:
            return (Path(local_app_data) / "LingoShelf" / "data").resolve()
        return (Path.home() / ".lingoshelf" / "data").resolve()
    return (BASE_DIR / "data").resolve()


DATA_DIR = _resolve_default_data_dir()
DB_PATH = DATA_DIR / "lingoshelf.db"
UPLOADS_DIR = DATA_DIR / "uploads"
COVERS_DIR = DATA_DIR / "covers"
PDF_CACHE_DIR = DATA_DIR / "pdf_cache"
SECRET_KEY_FILE = DATA_DIR / ".secret_key"

APP_VERSION = "1.1.3"
HOST = os.getenv("LINGOSHELF_HOST", "127.0.0.1")
PORT = int(os.getenv("LINGOSHELF_PORT", "8000"))

# 桌面本地模式默认允许连本地 Ollama；公网服务器部署建议在 .env 设为 false 防止 SSRF
ALLOW_PRIVATE_LLM = os.getenv("LINGOSHELF_ALLOW_PRIVATE_LLM", "true").strip().lower() in ("1", "true", "yes", "on")
# 仅在桌面独立软件模式（desktop_app.py）下开启网页内“退出后台进程”能力，公网服务器绝不暴露
ALLOW_DESKTOP_SHUTDOWN = os.getenv("LINGOSHELF_DESKTOP_MODE", "0").strip().lower() in ("1", "true", "yes", "on")

SESSION_COOKIE_NAME = "lingoshelf_session"
SESSION_MAX_AGE = 60 * 60 * 24 * 14  # 14 天

# 上传与解压安全限制
MAX_UPLOAD_SIZE_MB = 50
MAX_DICT_CSV_SIZE_MB = 80
MAX_EPUB_UNCOMPRESSED_MB = 150
ALLOWED_EXTENSIONS = {".epub", ".txt", ".md", ".markdown", ".pdf"}

# 支持的语言列表（ISO 码 -> 显示名称）
SUPPORTED_LANGUAGES = [
    {"code": "zh-CN", "name": "简体中文", "english": "Simplified Chinese"},
    {"code": "zh-TW", "name": "繁體中文", "english": "Traditional Chinese"},
    {"code": "en", "name": "英语 (English)", "english": "English"},
    {"code": "ja", "name": "日语 (日本語)", "english": "Japanese"},
    {"code": "ko", "name": "韩语 (한국어)", "english": "Korean"},
    {"code": "fr", "name": "法语 (Français)", "english": "French"},
    {"code": "de", "name": "德语 (Deutsch)", "english": "German"},
    {"code": "es", "name": "西班牙语 (Español)", "english": "Spanish"},
    {"code": "ru", "name": "俄语 (Русский)", "english": "Russian"},
]

LANGUAGE_MAP = {item["code"]: item for item in SUPPORTED_LANGUAGES}

# 默认书库分类与难度
BOOK_CATEGORIES = [
    "经典文学",
    "科技与科学",
    "学术阅读",
    "外刊精选",
    "社科人文",
    "其他资料",
]

BOOK_DIFFICULTIES = [
    "入门",
    "进阶",
    "学术",
    "原著",
]


def ensure_data_dirs() -> None:
    """确保运行时数据子目录存在。"""
    for path in (DATA_DIR, UPLOADS_DIR, COVERS_DIR, PDF_CACHE_DIR):
        path.mkdir(parents=True, exist_ok=True)


def get_secret_key() -> str:
    """获取或生成本地持久化会话密钥，避免在代码中硬编码。"""
    env_key = os.getenv("LINGOSHELF_SECRET_KEY", "").strip()
    if env_key:
        return env_key
    ensure_data_dirs()
    if SECRET_KEY_FILE.exists():
        stored = SECRET_KEY_FILE.read_text(encoding="utf-8").strip()
        if stored:
            return stored
    generated = secrets.token_urlsafe(48)
    SECRET_KEY_FILE.write_text(generated, encoding="utf-8")
    return generated


def get_env_llm_config() -> dict:
    """读取环境变量中的全局默认大模型配置（可选）。"""
    return {
        "base_url": os.getenv("LINGOSHELF_LLM_BASE_URL", "").strip(),
        "api_key": os.getenv("LINGOSHELF_LLM_API_KEY", "").strip(),
        "model": os.getenv("LINGOSHELF_LLM_MODEL", "").strip(),
    }

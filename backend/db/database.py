"""SQLite 数据库连接与初始化管理。"""

from __future__ import annotations

import sqlite3
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

from backend import config

SCHEMA_PATH = config.SCHEMA_FILE


def get_connection() -> sqlite3.Connection:
    """创建一个配置好 RowFactory 与外键约束的 SQLite 连接。"""
    config.ensure_data_dirs()
    conn = sqlite3.connect(str(config.DB_PATH), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA journal_mode = WAL;")
    return conn


@contextmanager
def get_db() -> Iterator[sqlite3.Connection]:
    """提供带自动提交与回滚的数据库事务上下文。"""
    conn = get_connection()
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db() -> None:
    """执行建表脚本初始化数据库结构，并对已有旧库自动执行增量列迁移。"""
    schema_sql = SCHEMA_PATH.read_text(encoding="utf-8")
    with get_db() as conn:
        conn.executescript(schema_sql)
        # 兼容旧版数据库平滑升级：补齐 users.token_version 与 webdav_config_encrypted 列
        cols = {r["name"] for r in conn.execute("PRAGMA table_info(users)").fetchall()}
        if "token_version" not in cols:
            conn.execute("ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 1")
        if "webdav_config_encrypted" not in cols:
            conn.execute("ALTER TABLE users ADD COLUMN webdav_config_encrypted TEXT NOT NULL DEFAULT ''")

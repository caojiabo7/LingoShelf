"""LingoShelf FastAPI 主应用组装与启动生命周期。"""

from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from backend import config
from backend.db.database import init_db
from backend.routers import auth, books, glossary, review, sentences, sync, translate, vocab
from backend.services.local_dict import ensure_builtin_core_dict
from backend.services.seed_service import ensure_seed_data


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """应用启动时初始化数据库、内置核心词典与示例书库。"""
    init_db()
    ensure_builtin_core_dict()
    admin_info = ensure_seed_data()
    if admin_info:
        print("=" * 64)
        print("[LingoShelf] 首次启动已自动初始化管理员账号：")
        print(f"  用户名: {admin_info['username']}")
        if admin_info["from_env"] == "no":
            print(f"  初始密码: {admin_info['password']}  (请登录后在「设置」中及时修改)")
        else:
            print("  初始密码: 已使用环境变量 LINGOSHELF_ADMIN_PASSWORD")
        print("=" * 64)
    yield


def create_app() -> FastAPI:
    app = FastAPI(
        title="LingoShelf - 外文电子书翻译学习平台",
        version="1.2.0",
        lifespan=lifespan,
    )

    # 注册业务 API 路由
    app.include_router(auth.router)
    app.include_router(books.router)
    app.include_router(translate.router)
    app.include_router(vocab.router)
    app.include_router(sentences.router)
    app.include_router(review.router)
    app.include_router(glossary.router)
    app.include_router(sync.router)

    # 挂载前端静态资源（零 CDN 依赖）
    if config.FRONTEND_DIR.exists():
        app.mount("/static", StaticFiles(directory=str(config.FRONTEND_DIR)), name="static")

    @app.get("/manifest.webmanifest", include_in_schema=False)
    def serve_manifest():
        return FileResponse(
            str(config.FRONTEND_DIR / "manifest.webmanifest"),
            media_type="application/manifest+json",
        )

    @app.get("/sw.js", include_in_schema=False)
    def serve_service_worker():
        return FileResponse(
            str(config.FRONTEND_DIR / "sw.js"),
            media_type="application/javascript",
            headers={"Service-Worker-Allowed": "/"},
        )

    @app.get("/", include_in_schema=False)
    def serve_index():
        return FileResponse(str(config.FRONTEND_DIR / "index.html"))

    return app


app = create_app()

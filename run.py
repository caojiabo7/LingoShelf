"""LingoShelf 一键启动入口脚本。"""

from __future__ import annotations

import uvicorn

from backend import config


def main() -> None:
    print(f"[LingoShelf] 正在启动服务：http://{config.HOST}:{config.PORT}")
    uvicorn.run(
        "backend.main:app",
        host=config.HOST,
        port=config.PORT,
        reload=False,
    )


if __name__ == "__main__":
    main()

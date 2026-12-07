"""LingoShelf 独立桌面软件启动器（无黑框静默后台 + 单实例防重复 + 独立应用窗口 + 局域网同步）。"""

from __future__ import annotations

import os
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.request
import webbrowser
from pathlib import Path

# 桌面软件模式：开启本机优雅退出接口与本地 Ollama 兼容
os.environ.setdefault("LINGOSHELF_DESKTOP_MODE", "1")
os.environ.setdefault("LINGOSHELF_ALLOW_PRIVATE_LLM", "true")

from backend import config


def _setup_noconsole_logging() -> None:
    """在 PyInstaller --noconsole 模式下，将 stdout/stderr 安全重定向到日志文件，避免 NoneType 写入报错。"""
    if sys.stdout is None or sys.stderr is None:
        config.ensure_data_dirs()
        log_file = config.DATA_DIR / "app.log"
        fp = open(log_file, "a", encoding="utf-8", buffering=1)
        if sys.stdout is None:
            sys.stdout = fp  # type: ignore[assignment]
        if sys.stderr is None:
            sys.stderr = fp  # type: ignore[assignment]


_setup_noconsole_logging()

import uvicorn  # noqa: E402
from backend.main import app  # noqa: E402
from backend.routers.glossary import _detect_lan_ip  # noqa: E402


def is_lingoshelf_running(port: int) -> bool:
    """检测指定端口是否已有 LingoShelf 实例在运行。"""
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/meta", timeout=0.8) as resp:
            if resp.status == 200:
                body = resp.read().decode("utf-8", errors="ignore")
                return "LingoShelf" in body
    except Exception:
        return False
    return False


def find_available_port(preferred: int = 8000) -> int:
    """优先使用默认端口，若被其他程序占用则顺延查找空闲端口。"""
    for port in range(preferred, preferred + 30):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind(("0.0.0.0", port))
                return port
            except OSError:
                continue
    return preferred


def wait_server_ready(url: str, timeout: float = 15.0) -> bool:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(f"{url}/api/meta", timeout=1.0) as resp:
                if resp.status == 200:
                    return True
        except Exception:
            time.sleep(0.2)
    return False


def launch_app_window(url: str) -> None:
    """跨平台优先以独立应用窗口模式打开（无浏览器地址栏），失败则回退系统默认浏览器。"""
    if sys.platform == "darwin":
        candidates = [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
            "/Applications/Chromium.app/Contents/MacOS/Chromium",
        ]
    elif sys.platform.startswith("linux"):
        candidates = [
            shutil.which("google-chrome"),
            shutil.which("google-chrome-stable"),
            shutil.which("chromium"),
            shutil.which("chromium-browser"),
            shutil.which("microsoft-edge"),
        ]
    else:
        candidates = [
            shutil.which("msedge"),
            r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
            r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
            shutil.which("chrome"),
            r"C:\Program Files\Google\Chrome\Application\chrome.exe",
            r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        ]
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    for exe in candidates:
        if exe and Path(exe).exists():
            try:
                subprocess.Popen(
                    [exe, f"--app={url}", "--window-size=1280,860"],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    creationflags=creationflags,
                )
                return
            except Exception:
                continue
    webbrowser.open(url)


def main() -> None:
    headless = "--headless" in sys.argv
    preferred_port = int(os.getenv("LINGOSHELF_PORT", "8000"))

    # 单实例检测：如果已有 LingoShelf 后台在运行，直接秒开窗口并退出当前重复进程
    if not headless and is_lingoshelf_running(preferred_port):
        launch_app_window(f"http://127.0.0.1:{preferred_port}")
        return

    port = find_available_port(preferred_port)
    local_url = f"http://127.0.0.1:{port}"
    lan_ip = _detect_lan_ip()
    allow_lan = os.getenv("LINGOSHELF_LAN_SHARE", "1").strip().lower() not in ("0", "false", "no", "off")
    bind_host = "0.0.0.0" if allow_lan else "127.0.0.1"

    print(f"[LingoShelf] 启动服务: local={local_url}, bind={bind_host}, lan=http://{lan_ip}:{port}")

    # log_config=None 避免 --noconsole 模式下 uvicorn 默认 formatter 访问 isatty() 报错
    config_uv = uvicorn.Config(
        app,
        host=bind_host,
        port=port,
        log_level="warning",
        log_config=None,
    )
    server = uvicorn.Server(config_uv)

    if not headless:
        def _opener() -> None:
            if wait_server_ready(local_url):
                launch_app_window(local_url)

        threading.Thread(target=_opener, daemon=True).start()

    server.run()


if __name__ == "__main__":
    main()

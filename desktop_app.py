"""LingoShelf 独立桌面软件启动器（Windows 无地址栏独立应用窗口 + 局域网手机/平板同步）。"""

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

import uvicorn

from backend.main import app
from backend.routers.glossary import _detect_lan_ip


def find_available_port(preferred: int = 8000) -> int:
    """优先使用默认端口，若已被占用则顺延查找空闲端口。"""
    for port in range(preferred, preferred + 30):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind(("0.0.0.0", port))
                return port
            except OSError:
                continue
    return preferred


def detect_lan_ip() -> str:
    return _detect_lan_ip()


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
    """优先以 Edge / Chrome 独立软件窗口模式打开（无浏览器地址栏），失败则回退默认浏览器。"""
    candidates = [
        shutil.which("msedge"),
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        shutil.which("chrome"),
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    ]
    for exe in candidates:
        if exe and Path(exe).exists():
            try:
                subprocess.Popen(
                    [exe, f"--app={url}", "--window-size=1280,860"],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
                return
            except Exception:
                continue
    webbrowser.open(url)


def main() -> None:
    # 支持通过 --headless 参数做自动化启动冒烟测试
    headless = "--headless" in sys.argv
    preferred_port = int(os.getenv("LINGOSHELF_PORT", "8000"))
    port = find_available_port(preferred_port)
    local_url = f"http://127.0.0.1:{port}"
    lan_ip = detect_lan_ip()

    print("=" * 64)
    print("  LingoShelf 全端外文精读学习软件 已启动")
    print(f"  电脑本地访问: {local_url}")
    print(f"  手机/平板同 Wi-Fi 访问: http://{lan_ip}:{port}")
    print("  (保持本窗口运行即可持续使用；按 Ctrl+C 退出服务)")
    print("=" * 64)

    config_uv = uvicorn.Config(
        app,
        host="0.0.0.0",
        port=port,
        log_level="warning",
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

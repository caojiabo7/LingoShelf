"""构建 Linux 通用可执行镜像（LingoShelf-Linux-x64-1.1.0.AppImage）。"""

from __future__ import annotations

import os
import shutil
import stat
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
APP_VERSION = "1.1.2"


def main() -> None:
    sep = os.pathsep
    seed_dict_gz = ROOT / "assets" / "seed_dict.sqlite.gz"

    cmd = [
        sys.executable,
        "-m",
        "PyInstaller",
        "--noconfirm",
        "--clean",
        "--onedir",
        "--name",
        "LingoShelf",
        "--add-data",
        f"{ROOT / 'frontend'}{sep}frontend",
        "--add-data",
        f"{ROOT / 'backend' / 'db' / 'schema.sql'}{sep}backend/db",
        "--hidden-import",
        "uvicorn.logging",
        "--hidden-import",
        "uvicorn.loops",
        "--hidden-import",
        "uvicorn.loops.auto",
        "--hidden-import",
        "uvicorn.protocols",
        "--hidden-import",
        "uvicorn.protocols.http",
        "--hidden-import",
        "uvicorn.protocols.http.auto",
        "--hidden-import",
        "uvicorn.protocols.websockets",
        "--hidden-import",
        "uvicorn.protocols.websockets.auto",
        "--hidden-import",
        "uvicorn.lifespan",
        "--hidden-import",
        "uvicorn.lifespan.on",
        "--hidden-import",
        "reportlab.graphics.barcode.qr",
        "--hidden-import",
        "reportlab.graphics.renderSVG",
        "--collect-submodules",
        "reportlab.graphics.barcode",
        "--exclude-module",
        "matplotlib",
        "--exclude-module",
        "pandas",
        "--exclude-module",
        "numpy",
        "--exclude-module",
        "tkinter",
    ]
    if seed_dict_gz.exists():
        cmd.extend(["--add-data", f"{seed_dict_gz}{sep}assets"])
    cmd.append(str(ROOT / "desktop_app.py"))

    print("[Linux Build] 1/2 正在使用 PyInstaller 构建独立目录...")
    subprocess.run(cmd, cwd=str(ROOT), check=True)

    dist_dir = ROOT / "dist" / "LingoShelf"
    appdir = ROOT / "build" / "LingoShelf.AppDir"
    if appdir.exists():
        shutil.rmtree(appdir)
    usr_bin = appdir / "usr" / "bin"
    usr_bin.mkdir(parents=True, exist_ok=True)
    shutil.copytree(dist_dir, usr_bin / "LingoShelf", symlinks=True)

    # 写入 AppRun 入口脚本
    apprun = appdir / "AppRun"
    apprun.write_text(
        '#!/bin/sh\nHERE="$(dirname "$(readlink -f "${0}")")"\nexec "$HERE/usr/bin/LingoShelf/LingoShelf" "$@"\n',
        encoding="utf-8",
    )
    apprun.chmod(apprun.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)

    # 写入 .desktop 与图标
    desktop_file = appdir / "lingoshelf.desktop"
    desktop_file.write_text(
        "[Desktop Entry]\n"
        "Type=Application\n"
        "Name=LingoShelf\n"
        "Comment=Bilingual eBook Reader and Vocabulary Learning Platform\n"
        "Exec=LingoShelf\n"
        "Icon=lingoshelf\n"
        "Categories=Education;Office;\n"
        "Terminal=false\n",
        encoding="utf-8",
    )
    icon_src = ROOT / "frontend" / "icons" / "icon-512.png"
    if icon_src.exists():
        shutil.copyfile(icon_src, appdir / "lingoshelf.png")
        shutil.copyfile(icon_src, appdir / ".DirIcon")

    release_dir = ROOT / "release"
    release_dir.mkdir(parents=True, exist_ok=True)
    out_appimage = release_dir / f"LingoShelf-Linux-x64-{APP_VERSION}.AppImage"
    if out_appimage.exists():
        out_appimage.unlink()

    appimagetool = os.getenv("APPIMAGETOOL", "").strip() or shutil.which("appimagetool")
    if not appimagetool:
        raise RuntimeError("未找到 appimagetool，请安装或设置 APPIMAGETOOL 环境变量")

    env = os.environ.copy()
    env["ARCH"] = "x86_64"
    print(f"[Linux Build] 2/2 正在使用 {appimagetool} 封装 AppImage...")
    subprocess.run(
        [appimagetool, "--appimage-extract-and-run", str(appdir), str(out_appimage)],
        env=env,
        check=True,
    )
    print(f"[Linux Build] AppImage 已生成：{out_appimage} ({out_appimage.stat().st_size / 1024 / 1024:.2f} MB)")


if __name__ == "__main__":
    main()

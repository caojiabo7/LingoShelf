"""构建 macOS 标准安装包（LingoShelf-macOS-1.1.0.dmg）。"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
APP_VERSION = "1.1.0"


def build_icns(png_path: Path, out_icns: Path) -> bool:
    """在 macOS 上利用 sips + iconutil 将 512px PNG 转为 .icns 图标。"""
    if not png_path.exists() or not shutil.which("sips") or not shutil.which("iconutil"):
        return False
    iconset = out_icns.parent / "LingoShelf.iconset"
    if iconset.exists():
        shutil.rmtree(iconset)
    iconset.mkdir(parents=True, exist_ok=True)
    sizes = [
        ("icon_16x16.png", 16),
        ("icon_16x16@2x.png", 32),
        ("icon_32x32.png", 32),
        ("icon_32x32@2x.png", 64),
        ("icon_128x128.png", 128),
        ("icon_128x128@2x.png", 256),
        ("icon_256x256.png", 256),
        ("icon_256x256@2x.png", 512),
        ("icon_512x512.png", 512),
    ]
    for name, sz in sizes:
        subprocess.run(
            ["sips", "-z", str(sz), str(sz), str(png_path), "--out", str(iconset / name)],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    subprocess.run(["iconutil", "-c", "icns", str(iconset), "-o", str(out_icns)], check=True)
    shutil.rmtree(iconset, ignore_errors=True)
    return out_icns.exists()


def main() -> None:
    sep = os.pathsep
    seed_dict_gz = ROOT / "assets" / "seed_dict.sqlite.gz"
    png_icon = ROOT / "frontend" / "icons" / "icon-512.png"
    build_dir = ROOT / "build"
    build_dir.mkdir(parents=True, exist_ok=True)
    icns_path = build_dir / "LingoShelf.icns"
    has_icns = build_icns(png_icon, icns_path)

    cmd = [
        sys.executable,
        "-m",
        "PyInstaller",
        "--noconfirm",
        "--clean",
        "--onedir",
        "--windowed",
        "--name",
        "LingoShelf",
        "--osx-bundle-identifier",
        "com.lingoshelf.desktop",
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
    if has_icns:
        cmd.extend(["--icon", str(icns_path)])
    cmd.append(str(ROOT / "desktop_app.py"))

    print("[macOS Build] 1/2 正在构建 LingoShelf.app...")
    subprocess.run(cmd, cwd=str(ROOT), check=True)

    app_bundle = ROOT / "dist" / "LingoShelf.app"
    if not app_bundle.exists():
        raise FileNotFoundError(f"未找到构建产物 {app_bundle}")

    # 2/2 打包标准拖放式 DMG
    print("[macOS Build] 2/2 正在封装 DMG 磁盘镜像...")
    dmg_stage = build_dir / "dmg_stage"
    if dmg_stage.exists():
        shutil.rmtree(dmg_stage)
    dmg_stage.mkdir(parents=True)
    shutil.copytree(app_bundle, dmg_stage / "LingoShelf.app", symlinks=True)
    os.symlink("/Applications", dmg_stage / "Applications")

    release_dir = ROOT / "release"
    release_dir.mkdir(parents=True, exist_ok=True)
    dmg_out = release_dir / f"LingoShelf-macOS-{APP_VERSION}.dmg"
    if dmg_out.exists():
        dmg_out.unlink()

    subprocess.run(
        [
            "hdiutil",
            "create",
            "-volname",
            "LingoShelf",
            "-srcfolder",
            str(dmg_stage),
            "-ov",
            "-format",
            "UDZO",
            str(dmg_out),
        ],
        check=True,
    )
    print(f"[macOS Build] DMG 已生成：{dmg_out} ({dmg_out.stat().st_size / 1024 / 1024:.2f} MB)")


if __name__ == "__main__":
    main()

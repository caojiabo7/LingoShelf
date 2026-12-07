"""一键构建 LingoShelf 标准 Windows 安装包（Setup.exe）与绿色便携压缩包（Portable.zip）。"""

from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(__file__).resolve().parent
APP_VERSION = "1.1.1"


def find_iscc() -> Path | None:
    """查找 Inno Setup 6 编译器 ISCC.exe。"""
    which_hit = shutil.which("ISCC") or shutil.which("iscc")
    if which_hit:
        return Path(which_hit)
    candidates = [
        Path(r"C:\Program Files (x86)\Inno Setup 6\ISCC.exe"),
        Path(r"C:\Program Files\Inno Setup 6\ISCC.exe"),
        Path.home() / "AppData" / "Local" / "Programs" / "Inno Setup 6" / "ISCC.exe",
    ]
    for p in candidates:
        if p.exists():
            return p
    return None


def main() -> None:
    icon_path = ROOT / "frontend" / "icons" / "icon.ico"
    seed_dict_gz = ROOT / "assets" / "seed_dict.sqlite.gz"

    cmd = [
        sys.executable,
        "-m",
        "PyInstaller",
        "--noconfirm",
        "--clean",
        "--onedir",
        "--noconsole",
        "--name",
        "LingoShelf",
        "--add-data",
        f"{ROOT / 'frontend'};frontend",
        "--add-data",
        f"{ROOT / 'backend' / 'db' / 'schema.sql'};backend/db",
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
        cmd.extend(["--add-data", f"{seed_dict_gz};assets"])
    if icon_path.exists():
        cmd.extend(["--icon", str(icon_path)])

    cmd.append(str(ROOT / "desktop_app.py"))

    print("[Build] 1/3 正在使用 PyInstaller 构建独立运行目录...")
    subprocess.run(cmd, cwd=str(ROOT), check=True)

    dist_dir = ROOT / "dist" / "LingoShelf"
    release_dir = ROOT / "release"
    release_dir.mkdir(parents=True, exist_ok=True)

    # 2/3 生成绿色便携版 ZIP（内含 portable.mode，数据存入程序同级 data/）
    print("[Build] 2/3 正在打包绿色便携版 ZIP...")
    portable_stage = ROOT / "build" / "portable_stage" / "LingoShelf"
    if portable_stage.parent.exists():
        shutil.rmtree(portable_stage.parent, ignore_errors=True)
    shutil.copytree(dist_dir, portable_stage)
    (portable_stage / "portable.mode").write_text("portable\n", encoding="utf-8")
    zip_base = release_dir / f"LingoShelf-Windows-x64-Portable-{APP_VERSION}"
    zip_path = shutil.make_archive(str(zip_base), "zip", root_dir=str(portable_stage.parent), base_dir="LingoShelf")
    print(f"[Build] 便携版已生成：{zip_path}")

    # 3/3 使用 Inno Setup 6 编译标准 Windows 安装向导 Setup.exe
    iscc = find_iscc()
    iss_file = ROOT / "installer" / "LingoShelf.iss"
    if iscc and iss_file.exists():
        print(f"[Build] 3/3 正在使用 Inno Setup ({iscc}) 编译标准 Windows 安装包...")
        subprocess.run([str(iscc), str(iss_file)], cwd=str(ROOT), check=True)
        setup_exe = release_dir / f"LingoShelf-Windows-x64-Setup-{APP_VERSION}.exe"
        print(f"[Build] 标准安装包已生成：{setup_exe} ({setup_exe.stat().st_size / 1024 / 1024:.2f} MB)")
    else:
        print("[Build] 提示：未检测到 Inno Setup (ISCC.exe)，已跳过 Setup.exe 编译，仅生成便携版 ZIP。")


if __name__ == "__main__":
    main()

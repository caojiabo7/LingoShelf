# LingoShelf 一键推送代码并发布 v1.0.0 安装包到 GitHub Releases
$ErrorActionPreference = "Stop"
$env:Path = [System.Environment]::GetEnvironmentVariable("Path","Machine") + ";" + [System.Environment]::GetEnvironmentVariable("Path","User")

Write-Host "=== 1/3 检查 GitHub 登录状态 ===" -ForegroundColor Cyan
gh auth status 2>$null
if ($LASTEXITCODE -ne 0) {
    Write-Host "尚未登录 GitHub，将打开官方浏览器完成授权..." -ForegroundColor Yellow
    gh auth login --hostname github.com --git-protocol https --web
}

Write-Host "=== 2/3 创建公开仓库并推送代码 ===" -ForegroundColor Cyan
$hasOrigin = git remote get-url origin 2>$null
if (-not $hasOrigin) {
    gh repo create LingoShelf --public --source=. --remote=origin --push --description "跨电脑/手机/平板的外文电子书双语精读、0ms 离线查词、PDF 框选翻译与 SM-2 闪卡学习软件"
} else {
    git push -u origin main
}

Write-Host "=== 3/3 发布 GitHub Release v1.0.0 并上传 Windows 安装包 ===" -ForegroundColor Cyan
$setupFile = "release\LingoShelf-Setup-1.0.0.exe"
$zipFile = "release\LingoShelf-Portable-1.0.0.zip"
if (-not (Test-Path $setupFile)) {
    Write-Host "未检测到安装包，正在自动构建..." -ForegroundColor Yellow
    .\.venv\Scripts\python.exe build_desktop.py
}

gh release create v1.0.0 $setupFile $zipFile `
    --title "LingoShelf v1.0.0 (Windows 安装包 & 绿色便携版)" `
    --notes "## 下载说明`n- **LingoShelf-Setup-1.0.0.exe**：Windows 标准安装向导（推荐），双击安装自动生成桌面快捷方式，内置 31,313 词离线英汉词典，免装 Python。`n- **LingoShelf-Portable-1.0.0.zip**：绿色便携版，解压即用。`n- 电脑打开软件后，点击右上角「手机连接」即可通过局域网二维码在手机/平板安装为全屏 PWA 应用。"

Write-Host "全部发布完成！正在打开你的 GitHub 仓库页面..." -ForegroundColor Green
gh repo view --web

# LingoShelf · 跨电脑 / 手机 / 平板的外文双语精读学习软件

集 **Windows 标准安装软件（Setup.exe）+ 绿色便携版 + 全平台可安装 PWA 手机/平板 App + 局域网扫码直连** 于一体的外文电子书双语精读与词汇学习软件。

## 核心特性

- **多格式阅读与离线双语书导出**：
  - 完整支持 **EPUB / PDF / Markdown / TXT** 导入与 **粘贴外刊/文章 3 秒直读**；
  - PDF 零外网 CDN 依赖，提供高清原版页面 + **鼠标拖拽拉框精准翻译** + 一键切流式双语；
  - 支持 **上下逐段对照 / 宽屏左右平行分栏**、**双语防剧透模糊模式**，并支持一键导出**离线双语对照 EPUB / 单文件 HTML**（发到 Kindle / 微信读书离线阅读）。
- **0ms 离线词典、专业术语库与全库语境**：
  - 内置 **31,313 词开源 ECDICT 核心英汉词典**（新电脑安装完即可离线 0ms 查词 + 显示中高考/CET-4/CET-6/考研/TOEFL/IELTS/GRE 考纲徽章）；
  - 支持配置任意 OpenAI 兼容大模型（DeepSeek / OpenAI / Gemini / 本地 Ollama）解锁语境深析与长难句语法拆解；
  - **个人专业术语库（Glossary）**：查词与大模型句译自动遵循你的学科固定译法；
  - **跨书真实语境索引（Concordance）**：一键搜遍全书架所有书里包含该词的真实句子。
- **科学记忆闭环**：
  - 顶部「点词 / 点句」一键切换，句子译文原地行内展开；
  - 已知词汇量追踪 + 章节词汇画像 + **本章考纲难词离线预习**；
  - SM-2 间隔重复闪卡（支持 **看词翻卡 / ⌨️ 听音拼写**）、正文逐句连读播放条，支持按书筛选、批量导入词表与导出 **Anki CSV / Markdown / JSON**。

## 下载与安装（普通用户，免装 Python）

### 1. Windows 电脑安装
前往本仓库右侧 **[Releases](../../releases)** 页面下载最新版：
- **标准安装包（推荐）**：下载 `LingoShelf-Setup-x.x.x.exe`，双击按向导安装即可自动生成桌面与开始菜单快捷方式，数据保存在 `%LOCALAPPDATA%\LingoShelf\data`；
- **绿色便携版**：下载 `LingoShelf-Portable-x.x.x.zip`，解压到任意目录或 U 盘，双击 `LingoShelf.exe` 直接运行（数据保存在同级 `data/` 目录）。

### 2. 手机 & 平板端（免费免上架，安装为全屏 App）
1. 电脑打开 `LingoShelf`，确保手机/平板与电脑连在**同一个 Wi-Fi**；
2. 点击软件右上角 **「📱 手机连接」**，用手机/平板扫描二维码直连（与电脑数据实时同步）；
3. **安装到桌面变成全屏独立 App**：
   - **iPhone / iPad**：Safari 打开后点底部「分享」→「添加到主屏幕」；
   - **Android 手机 / 平板**：Chrome / Edge 打开后点菜单 →「安装应用」。

---

## 开发者从源码运行与自行打包

```powershell
# 1. 创建虚拟环境并安装依赖
python -m venv .venv
.\.venv\Scripts\pip install -r requirements.txt

# 2. 启动桌面独立窗口版（或用 run.py 启动纯 Web 版）
.\.venv\Scripts\python.exe desktop_app.py

# 3. 运行自动化测试
.\.venv\Scripts\pytest -v

# 4. 构建标准 Windows Setup.exe 安装包与绿色 ZIP（需安装 PyInstaller 与 Inno Setup 6）
.\.venv\Scripts\python.exe build_desktop.py
```

## 开源协议

本项目基于 [MIT License](LICENSE) 开源；内置精简离线词库源自开源项目 [ECDICT](https://github.com/skywind3000/ECDICT)（MIT License）。

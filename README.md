# LingoShelf · 全平台外文电子书双语精读学习软件

覆盖 **Windows / macOS / Linux 电脑** + **Android 手机 & 平板（独立离线 APK）** + **iPhone / iPad** 的外文双语精读与词汇学习平台。内置 **31,313 词离线英汉词典**，下载安装即用，零 Python 环境依赖。

---

## 📦 全平台安装包下载对照表（免配置环境，按设备直下）

前往本仓库 **[Releases 页面](../../releases/latest)**，按你的设备选择对应安装包：

| 适用设备 / 操作系统 | 安装包文件名 | 安装与运行方式 |
| :--- | :--- | :--- |
| 💻 **Windows 电脑（标准安装，推荐）** | `LingoShelf-Windows-x64-Setup-1.1.3.exe` | 双击向导一键安装，自动建桌面图标与开始菜单，支持控制面板卸载 |
| 💻 **Windows 电脑（绿色便携版）** | `LingoShelf-Windows-x64-Portable-1.1.3.zip` | 解压到任意文件夹或 U 盘，双击 `LingoShelf.exe` 直接运行 |
| 🍎 **macOS 电脑（MacBook / iMac）** | `LingoShelf-macOS-1.1.3.dmg` | 双击打开，将 `LingoShelf.app` 拖入 `Applications`（首次打开右键 → 打开） |
| 🐧 **Linux 电脑（x86_64 通用）** | `LingoShelf-Linux-x64-1.1.3.AppImage` | `chmod +x LingoShelf-Linux-x64-1.1.3.AppImage` 后双击运行 |
| 📱 **Android 手机 & 安卓平板（直接安装）** | `LingoShelf-Android-Phone-Tablet-1.1.3.apk` | **正式签名包，下载后直接点击安装**；**完全独立离线运行**（不依赖电脑开机），内置 31k 词库 + EPUB/PDF 解析 + JSON 备份迁移 |
| 🍏 **iPhone & iPad（侧载安装包）** | `LingoShelf-iOS-iPadOS-Unsigned-1.1.3.ipa` | 通过 AltStore / Sideloadly / 爱思助手免费自签名安装；**或免签名方式**：连接电脑局域网地址，用 Safari 点「分享 → 添加到主屏幕」 |

> **提示**：电脑端软件右上角还保留了「📱 手机连接」二维码功能，适合手机与电脑在同一 Wi-Fi 下实时共享同一份书库数据；若希望手机脱离电脑随时随地离线学习，直接安装上方的 **Android `.apk`** 或 **iOS `.ipa`** 即可，并可通过「设置 → 导出/恢复全量 JSON 备份」自由迁移数据。

---

## 核心特性

- **多格式阅读与离线双语书导出**：
  - 完整支持 **EPUB / PDF / Markdown / TXT** 导入与 **粘贴外刊/文章 3 秒直读**；
  - PDF 零外网 CDN 依赖，提供高清原版页面 + **拖拽拉框精准翻译** + 一键切流式双语；
  - 支持 **上下逐段对照 / 宽屏左右平行分栏**、**双语防剧透模糊模式**，支持一键导出**离线双语对照 EPUB / HTML**。
- **0ms 离线词典、专业术语库与全库语境**：
  - 内置 **31,313 词开源 ECDICT 核心英汉词典**（断网 0ms 查词 + 中高考/CET-4/CET-6/考研/TOEFL/IELTS/GRE 考纲徽章）；
  - 支持配置任意 OpenAI 兼容大模型（DeepSeek / OpenAI / Gemini / 本地 Ollama）解锁语境深析与长难句语法拆解；
  - **个人专业术语库（Glossary）**与**跨书真实语境索引（Concordance）**。
- **科学记忆闭环**：
  - 顶部「点词 / 点句」一键切换，句子译文原地行内展开；
  - 已知词汇量追踪 + **本章考纲难词离线预习**；
  - SM-2 间隔重复闪卡（支持 **看词翻卡 / ⌨️ 听音拼写**）、正文逐句连读播放条，支持批量导入词表与导出 **Anki CSV / Markdown / JSON**。

---

## 开发者从源码运行与自行打包

```powershell
# 1. 创建虚拟环境并安装依赖
python -m venv .venv
.\.venv\Scripts\pip install -r requirements.txt

# 2. 启动桌面独立窗口版（浏览器访问 ?offline=1 可预览手机独立离线引擎）
.\.venv\Scripts\python.exe desktop_app.py

# 3. 导出移动端紧凑离线词典（< 2 MB）
.\.venv\Scripts\python.exe scripts/export_mobile_dict.py

# 4. 运行自动化测试
.\.venv\Scripts\pytest -v

# 5. 构建 Windows 安装包（需 PyInstaller + Inno Setup 6）
.\.venv\Scripts\python.exe build_desktop.py
```

### Android 持久化签名配置（可选，供跨版本覆盖升级）

仓库工作流支持读取以下 4 个 GitHub Actions Secrets 来固定 Android 签名（不配置时将自动生成规范 Release 签名保证每次可正常安装）：
- `ANDROID_KEYSTORE_BASE64`（`.keystore` 文件的 Base64 编码）
- `ANDROID_KEYSTORE_PASSWORD`
- `ANDROID_KEY_ALIAS`
- `ANDROID_KEY_PASSWORD`

## 开源协议

本项目基于 [MIT License](LICENSE) 开源；内置精简离线词库源自开源项目 [ECDICT](https://github.com/skywind3000/ECDICT)（MIT License）。

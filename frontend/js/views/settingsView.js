/**
 * 个人偏好、OpenAI 兼容大模型配置、修改密码与管理员书库管理视图。
 */

import { api, isOfflineMode, showToast } from "../api.js";
import { escapeHtml } from "../utils.js";

const LLM_PRESETS = [
  { label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" },
  { label: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  { label: "Gemini (兼容)", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-2.5-flash" },
  { label: "本地 Ollama", baseUrl: "http://127.0.0.1:11434/v1", model: "qwen2.5:7b" },
];

export async function renderSettingsView(container, app) {
  const languages = app.meta?.languages || [];
  const currentTheme = document.body.getAttribute("data-theme") || "day";

  if (!app.user) {
    container.innerHTML = `
      <div class="page-container">
        <div class="page-header">
          <div>
            <h1>外观与学习设置</h1>
            <span style="font-size:13px;color:var(--text-muted);">游客模式可直接切换本地阅读主题与默认翻译语言，登录后可解锁大模型精译与专属术语库</span>
          </div>
          <button class="btn btn-sm btn-primary" id="set-login-top-btn">登录 / 注册</button>
        </div>

        <div class="settings-grid">
          <section class="card">
            <h3 style="margin:0 0 12px;">🎨 本地阅读外观与偏好</h3>
            <div class="form-group">
              <label>全局界面与阅读主题</label>
              <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <button type="button" class="btn btn-sm ${currentTheme === "day" ? "btn-primary" : "btn-secondary"}" data-theme-pick="day">日间白</button>
                <button type="button" class="btn btn-sm ${currentTheme === "sepia" ? "btn-primary" : "btn-secondary"}" data-theme-pick="sepia">护眼纸张</button>
                <button type="button" class="btn btn-sm ${currentTheme === "night" ? "btn-primary" : "btn-secondary"}" data-theme-pick="night">暗夜模式</button>
              </div>
            </div>
            <div class="form-group" style="margin-top:16px;">
              <label>默认翻译目标语言</label>
              <select id="guest-target-lang" class="select">
                ${languages
                  .map(
                    (l) =>
                      `<option value="${escapeHtml(l.code)}" ${l.code === app.targetLang ? "selected" : ""}>${escapeHtml(l.name)}</option>`
                  )
                  .join("")}
              </select>
            </div>
            <hr style="border:none;border-top:1px solid var(--border-color);margin:18px 0;" />
            <div>
              <h4 style="margin:0 0 6px;">本地离线英汉词典（0ms 秒查）</h4>
              <p id="dict-status-text" style="margin:0;font-size:13px;color:var(--text-muted);">正在检测本地词典状态...</p>
            </div>
          </section>

          <section class="card">
            <h3 style="margin:0 0 8px;">✨ 登录后解锁更多进阶能力</h3>
            <p style="margin:0 0 14px;font-size:13.5px;color:var(--text-secondary);line-height:1.7;">
              当前为游客预览态，你已可直接免费阅读公共书库与 0ms 点词查词。登录账号后还可：
            </p>
            <ul style="margin:0 0 18px;padding-left:20px;font-size:13.5px;color:var(--text-secondary);line-height:1.8;">
              <li>导入自己的 EPUB / PDF / Markdown / TXT 电子书与外刊文章</li>
              <li>收录生词与重点例句，使用 SM-2 闪卡间隔复习</li>
              <li>配置 DeepSeek / OpenAI / Gemini / Ollama 等大模型语境精译</li>
              <li>维护个人学科专业术语库（Glossary）</li>
            </ul>
            <button class="btn btn-primary" id="set-login-btn">立即登录 / 注册</button>
          </section>
        </div>
      </div>
    `;

    const syncGuestThemeBtns = () => {
      const cur = document.body.getAttribute("data-theme") || "day";
      container.querySelectorAll("[data-theme-pick]").forEach((btn) => {
        const active = btn.getAttribute("data-theme-pick") === cur;
        btn.classList.toggle("btn-primary", active);
        btn.classList.toggle("btn-secondary", !active);
      });
    };
    container.querySelectorAll("[data-theme-pick]").forEach((btn) => {
      btn.addEventListener("click", () => {
        app.setTheme(btn.getAttribute("data-theme-pick"));
        syncGuestThemeBtns();
        showToast("已切换主题", "info");
      });
    });
    container.querySelector("#guest-target-lang")?.addEventListener("change", (e) => {
      app.setTargetLang(e.target.value, false);
      showToast("已切换默认目标翻译语言", "info");
    });
    container.querySelector("#set-login-btn")?.addEventListener("click", () => app.openAuthModal("login"));
    container.querySelector("#set-login-top-btn")?.addEventListener("click", () => app.openAuthModal("login"));
    api.getDictStatus().then((st) => {
      const el = container.querySelector("#dict-status-text");
      if (el) el.textContent = `当前本地词库共 ${st.total_words.toLocaleString()} 个词条（含 ${st.exam_tagged_words.toLocaleString()} 个考纲标注词）。`;
    }).catch(() => {});
    return;
  }

  const user = app.user;
  const llm = user.llm_config || {};
  const offline = isOfflineMode();

  container.innerHTML = `
    <div class="page-container">
      <div class="page-header">
        <div>
          <h1>学习与引擎设置</h1>
          <span style="font-size:13px;color:var(--text-muted);">
            ${
              offline
                ? `📱 独立离线模式（数据全部保存在本机，无需连接电脑） · <span id="known-words-stat">已认识词统计加载中...</span>`
                : `当前账号：${escapeHtml(user.username)}（${user.role === "admin" ? "管理员" : "普通读者"}） · <span id="known-words-stat">已认识词统计加载中...</span>`
            }
          </span>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          ${
            offline
              ? ""
              : `<button class="btn btn-sm btn-secondary" id="btn-settings-mobile-connect">📱 手机 / 平板扫码连接</button>`
          }
          ${
            app.meta?.can_shutdown
              ? `<button class="btn btn-sm btn-danger" id="btn-desktop-quit" title="彻底退出 LingoShelf 桌面后台进程">⏻ 退出软件</button>`
              : ""
          }
        </div>
      </div>

      <div class="settings-grid">
        <section class="card">
          <h3 style="margin:0 0 6px;">混合翻译引擎配置（OpenAI 兼容大模型）</h3>
          <p style="margin:0 0 14px;font-size:13px;color:var(--text-muted);">
            留空时默认使用免费词典与免费翻译开箱即用；配置任意兼容 OpenAI 接口的模型后，自动升级为<strong>上下文语境释义 + 语法拆解 + 地道长难句译文</strong>。API Key 将加密保存在本地数据库。
          </p>

          <div class="preset-row">
            ${LLM_PRESETS.map(
              (p, i) => `<button type="button" class="pill" data-preset="${i}">快捷填入：${escapeHtml(p.label)}</button>`
            ).join("")}
          </div>

          <form id="pref-form">
            <div class="form-group">
              <label>默认翻译目标语言</label>
              <select name="preferred_target_lang" class="select">
                ${languages
                  .map(
                    (l) =>
                      `<option value="${escapeHtml(l.code)}" ${l.code === user.preferred_target_lang ? "selected" : ""}>${escapeHtml(l.name)}</option>`
                  )
                  .join("")}
              </select>
            </div>
            <div class="form-group">
              <label>API Base URL（留空则使用免费引擎）</label>
              <input type="url" name="llm_base_url" id="llm-base-url" class="input" value="${escapeHtml(llm.base_url || "")}" placeholder="例如 https://api.deepseek.com/v1" />
            </div>
            <div class="form-group">
              <label>Model 模型名称</label>
              <input type="text" name="llm_model" id="llm-model" class="input" value="${escapeHtml(llm.model || "")}" placeholder="例如 deepseek-chat / gpt-4o-mini / qwen2.5:7b" />
            </div>
            <div class="form-group">
              <label>API Key ${llm.has_api_key ? `（已保存：${escapeHtml(llm.api_key_masked)}，留空保持不变）` : "（本地 Ollama 可留空）"}</label>
              <input type="password" name="llm_api_key" id="llm-api-key" class="input" placeholder="${llm.has_api_key ? "留空保留当前 Key，输入新 Key 可覆盖" : "sk-..."}" autocomplete="off" />
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;">
              <button type="submit" class="btn btn-primary">保存设置</button>
              <button type="button" class="btn btn-secondary" id="btn-test-llm">测试大模型连通性</button>
              ${llm.has_api_key ? '<button type="button" class="btn btn-ghost" id="btn-clear-key">清除已存 Key</button>' : ""}
            </div>
            <div id="llm-test-result" style="margin-top:10px;font-size:13px;"></div>
          </form>
        </section>

        <section class="card">
          ${
            offline
              ? `
                <h3 style="margin:0 0 8px;">💾 离线数据备份与跨端迁移</h3>
                <p style="margin:0 0 12px;font-size:13px;color:var(--text-muted);">
                  手机/平板独立模式下，你的电子书、生词本、重点例句、专业术语和复习记录均保存在本机离线数据库中。你可以随时导出 JSON 备份用于换机或备份防丢。
                </p>
                <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                  <button type="button" class="btn btn-primary btn-sm" id="btn-export-backup">📤 导出全量 JSON 备份</button>
                  <label class="btn btn-secondary btn-sm" style="cursor:pointer;">
                    📥 从 JSON 备份恢复
                    <input type="file" id="backup-json-input" accept=".json,application/json" class="hidden" />
                  </label>
                </div>
              `
              : `
                <h3 style="margin:0 0 12px;">账号安全与外观</h3>
                <form id="pwd-form">
                  <div class="form-group">
                    <label>当前密码</label>
                    <input type="password" name="old_password" class="input" required />
                  </div>
                  <div class="form-group">
                    <label>新密码（至少 6 位）</label>
                    <input type="password" name="new_password" class="input" minlength="6" required />
                  </div>
                  <button type="submit" class="btn btn-secondary">修改密码</button>
                </form>
              `
          }

          <hr style="border:none;border-top:1px solid var(--border-color);margin:20px 0;" />

          <div class="form-group">
            <label>全局界面与阅读主题</label>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button type="button" class="btn btn-sm ${currentTheme === "day" ? "btn-primary" : "btn-secondary"}" data-theme-pick="day">日间白</button>
              <button type="button" class="btn btn-sm ${currentTheme === "sepia" ? "btn-primary" : "btn-secondary"}" data-theme-pick="sepia">护眼纸张</button>
              <button type="button" class="btn btn-sm ${currentTheme === "night" ? "btn-primary" : "btn-secondary"}" data-theme-pick="night">暗夜模式</button>
            </div>
          </div>

          <hr style="border:none;border-top:1px solid var(--border-color);margin:20px 0;" />

          <div>
            <h4 style="margin:0 0 6px;">本地离线英汉词典（0ms 秒查 + 考纲标注）</h4>
            <p id="dict-status-text" style="margin:0 0 10px;font-size:13px;color:var(--text-muted);">正在检测本地词典状态...</p>
            ${
              offline
                ? `<div style="font-size:12px;color:var(--text-muted);">已随 App 内置 31,313 词离线英汉核心词库，断网也可 0ms 查词与考纲预习。</div>`
                : user.role === "admin"
                ? `
                  <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                    <button type="button" class="btn btn-sm btn-secondary" id="btn-download-ecdict">一键同步 ECDICT 核心词库</button>
                    <label class="btn btn-sm btn-ghost" style="cursor:pointer;">
                      导入本地 CSV 词库
                      <input type="file" id="dict-csv-input" accept=".csv" class="hidden" />
                    </label>
                  </div>
                `
                : `<div style="font-size:12px;color:var(--text-muted);">词典由站点管理员统一维护，当前已全局生效。</div>`
            }
          </div>
        </section>
      </div>

      <section class="card" style="margin-top:20px;">
        <h3 style="margin:0 0 6px;">☁️ 跨端数据同步（WebDAV 云盘 &amp; 同 Wi-Fi 局域网直连）</h3>
        <p style="margin:0 0 14px;font-size:13px;color:var(--text-muted);">
          采用<strong>无损智能合并</strong>策略同步生词本、重点例句、阅读进度、书签批注、术语库与每日打卡记录（按书名自动跨设备对齐，绝不覆盖丢失记录）。
        </p>

        <div class="sync-two-col">
          <div class="sync-panel">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;">
              <strong>方式一：标准 WebDAV 云同步</strong>
              <button type="button" class="pill" id="btn-webdav-jianguoyun">填入坚果云模板</button>
            </div>
            <form id="webdav-form">
              <div class="form-group">
                <label>WebDAV 目录地址</label>
                <input type="url" name="url" id="webdav-url" class="input" placeholder="如 https://dav.jianguoyun.com/dav/LingoShelf" />
              </div>
              <div class="form-row">
                <div class="form-group">
                  <label>账号 / 邮箱</label>
                  <input type="text" name="username" id="webdav-username" class="input" placeholder="name@example.com" />
                </div>
                <div class="form-group">
                  <label>应用专用密码 <span id="webdav-pwd-mask" style="font-weight:400;color:var(--text-muted);"></span></label>
                  <input type="password" name="password" id="webdav-password" class="input" placeholder="留空保留已存密码" autocomplete="off" />
                </div>
              </div>
              <div class="form-group">
                <label>同步文件名</label>
                <input type="text" name="remote_path" id="webdav-remote-path" class="input" value="lingoshelf_sync_v1.json" />
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <button type="submit" class="btn btn-sm btn-secondary">保存 WebDAV 配置</button>
                <button type="button" class="btn btn-sm btn-primary" id="btn-run-webdav-sync">☁️ 立即双向合并同步</button>
              </div>
              <div id="webdav-sync-status" style="margin-top:8px;font-size:12.5px;color:var(--text-muted);"></div>
            </form>
          </div>

          <div class="sync-panel">
            <strong style="display:block;margin-bottom:8px;">方式二：同 Wi-Fi 局域网配对直连（免网盘）</strong>
            ${
              offline
                ? `
                  <p style="margin:0 0 10px;font-size:12.5px;color:var(--text-secondary);line-height:1.6;">
                    在电脑端 LingoShelf「设置 → 跨端同步」点击生成 6 位配对码，然后在下方输入电脑局域网地址与配对码，即可免网盘一键双向合并。
                  </p>
                  <form id="lan-sync-form">
                    <div class="form-group">
                      <label>电脑端局域网地址</label>
                      <input type="url" name="lan_url" id="lan-peer-url" class="input" placeholder="例如 http://192.168.1.8:8000" value="${escapeHtml(localStorage.getItem("lingoshelf_last_lan_url") || "")}" required />
                    </div>
                    <div class="form-group">
                      <label>电脑端 6 位配对码</label>
                      <input type="text" name="code" id="lan-pair-code-input" class="input" maxlength="6" pattern="\\d{6}" placeholder="输入 6 位数字配对码" required />
                    </div>
                    <button type="submit" class="btn btn-sm btn-primary" id="btn-lan-sync-now">⚡ 与电脑双向合并同步</button>
                    <div id="lan-sync-status" style="margin-top:8px;font-size:12.5px;color:var(--text-muted);"></div>
                  </form>
                `
                : `
                  <p style="margin:0 0 10px;font-size:12.5px;color:var(--text-secondary);line-height:1.6;">
                    当手机/平板离线版 App 与当前电脑处于同一 Wi-Fi 时，点击下方生成一次性 6 位配对码（5 分钟有效），在手机端输入即可免第三方网盘直连合并学习记录。
                  </p>
                  <button type="button" class="btn btn-sm btn-primary" id="btn-gen-lan-pair">🔗 生成 6 位局域网配对码</button>
                  <div id="lan-pair-result" class="lan-pair-box hidden"></div>
                `
            }
          </div>
        </div>
      </section>

      <section class="card" style="margin-top:20px;">
        <h3 style="margin:0 0 6px;">🔬 个人专业术语库（Glossary）</h3>
        <p style="margin:0 0 14px;font-size:13px;color:var(--text-muted);">
          定制学科专有名词译法（如 <code>transformer → Transformer 架构</code>、<code>falsifiability → 可证伪性</code>）。阅读点词与大模型句译时将自动匹配并优先遵循这里的专业译法。
        </p>
        <form id="glossary-add-form" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px;">
          <input type="text" name="term" class="input" style="flex:1;min-width:150px;" placeholder="英文术语，如 transformer" required />
          <input type="text" name="translation" class="input" style="flex:1;min-width:150px;" placeholder="专属中文译法，如 Transformer 架构" required />
          <input type="text" name="domain" class="input" style="width:120px;" placeholder="学科如 AI/生物" value="专业" />
          <button type="submit" class="btn btn-primary">+ 添加术语</button>
        </form>
        <div id="glossary-list-wrap" style="font-size:13.5px;color:var(--text-muted);">正在加载术语库...</div>
      </section>

      ${
        !offline && user.role === "admin"
          ? `
        <section class="card" style="margin-top:20px;">
          <h3 style="margin:0 0 12px;">管理员 · 公共书库管理</h3>
          <div id="admin-books-wrap">加载书库列表中...</div>
        </section>
      `
          : ""
      }
    </div>
  `;

  // 快捷预设填入
  container.querySelectorAll("[data-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const p = LLM_PRESETS[Number(btn.getAttribute("data-preset"))];
      container.querySelector("#llm-base-url").value = p.baseUrl;
      container.querySelector("#llm-model").value = p.model;
      showToast(`已填入 ${p.label} 默认接口地址与模型`, "info");
    });
  });

  // 保存偏好
  container.querySelector("#pref-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    try {
      const res = await api.updatePreferences({
        preferred_target_lang: fd.get("preferred_target_lang"),
        llm_base_url: fd.get("llm_base_url"),
        llm_model: fd.get("llm_model"),
        llm_api_key: fd.get("llm_api_key"),
      });
      app.user = res.user;
      app.setTargetLang(res.user.preferred_target_lang, false);
      showToast("翻译引擎与语言偏好已保存", "success");
      renderSettingsView(container, app);
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  container.querySelector("#btn-clear-key")?.addEventListener("click", async () => {
    try {
      const res = await api.updatePreferences({ clear_api_key: true });
      app.user = res.user;
      showToast("已清除保存的 API Key", "success");
      renderSettingsView(container, app);
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  container.querySelector("#btn-test-llm").addEventListener("click", async () => {
    const outEl = container.querySelector("#llm-test-result");
    outEl.style.color = "var(--text-muted)";
    outEl.textContent = "正在发送测试翻译请求...";
    try {
      const res = await api.testLLM({
        base_url: container.querySelector("#llm-base-url").value.trim(),
        model: container.querySelector("#llm-model").value.trim(),
        api_key: container.querySelector("#llm-api-key").value.trim(),
      });
      outEl.style.color = res.ok ? "var(--success)" : "var(--danger)";
      outEl.textContent = res.message;
    } catch (err) {
      outEl.style.color = "var(--danger)";
      outEl.textContent = err.message;
    }
  });

  container.querySelector("#pwd-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    try {
      await api.changePassword({
        old_password: fd.get("old_password"),
        new_password: fd.get("new_password"),
      });
      form.reset();
      showToast("密码修改成功", "success");
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  container.querySelector("#btn-export-backup")?.addEventListener("click", async () => {
    try {
      const res = await api.exportFullBackup();
      showToast(`已导出全量备份（${res.books} 本书 · ${res.vocab} 生词 · ${res.sentences} 例句）`, "success");
    } catch (err) {
      showToast(`导出失败：${err.message}`, "error");
    }
  });

  container.querySelector("#backup-json-input")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!confirm("导入备份将覆盖当前设备的离线书库与生词记录，确定继续吗？")) {
      e.target.value = "";
      return;
    }
    try {
      const text = await file.text();
      const res = await api.importFullBackup(text);
      showToast(`恢复成功：已导入 ${res.books} 本书、${res.vocab} 生词、${res.sentences} 例句`, "success");
      app.refreshDueBadge();
    } catch (err) {
      showToast(`恢复失败：${err.message}`, "error");
    } finally {
      e.target.value = "";
    }
  });

  container.querySelectorAll("[data-theme-pick]").forEach((btn) => {
    btn.addEventListener("click", () => {
      app.setTheme(btn.getAttribute("data-theme-pick"));
      const cur = document.body.getAttribute("data-theme") || "day";
      container.querySelectorAll("[data-theme-pick]").forEach((b) => {
        const active = b.getAttribute("data-theme-pick") === cur;
        b.classList.toggle("btn-primary", active);
        b.classList.toggle("btn-secondary", !active);
      });
      showToast("已切换主题", "info");
    });
  });

  // 本地离线词典状态与导入控制
  const dictTextEl = container.querySelector("#dict-status-text");
  async function refreshDictStatus() {
    try {
      const st = await api.getDictStatus();
      dictTextEl.textContent = `当前本地词库共 ${st.total_words.toLocaleString()} 个词条（含 ${st.exam_tagged_words.toLocaleString()} 个考纲标注词）。`;
    } catch {
      dictTextEl.textContent = "无法读取词典状态";
    }
  }
  refreshDictStatus();

  container.querySelector("#btn-download-ecdict")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = "同步下载导入中...";
    try {
      const res = await api.downloadEcdict();
      showToast(`已导入 ${res.imported.toLocaleString()} 个高频核心词条！`, "success");
      refreshDictStatus();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "一键同步 ECDICT 核心词库";
    }
  });

  container.querySelector("#dict-csv-input")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const fd = new FormData();
    fd.append("file", file, file.name);
    showToast("正在导入 CSV 词库，请稍候...", "info");
    try {
      const res = await api.uploadEcdictCsv(fd);
      showToast(`导入成功：共写入 ${res.imported.toLocaleString()} 词！`, "success");
      refreshDictStatus();
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  container.querySelector("#btn-settings-mobile-connect")?.addEventListener("click", () => {
    app.openMobileConnectModal();
  });
  container.querySelector("#btn-desktop-quit")?.addEventListener("click", () => {
    app.shutdownDesktopApp();
  });

  // 加载与绑定跨端同步（WebDAV + 同 Wi-Fi 局域网配对）
  api.getWebDavConfig().then((cfg) => {
    const uEl = container.querySelector("#webdav-url");
    const nEl = container.querySelector("#webdav-username");
    const pEl = container.querySelector("#webdav-remote-path");
    const mEl = container.querySelector("#webdav-pwd-mask");
    if (uEl) uEl.value = cfg.url || "";
    if (nEl) nEl.value = cfg.username || "";
    if (pEl) pEl.value = cfg.remote_path || "lingoshelf_sync_v1.json";
    if (mEl && cfg.has_password) mEl.textContent = `(已存 ${cfg.password_masked})`;
  }).catch(() => {});

  container.querySelector("#btn-webdav-jianguoyun")?.addEventListener("click", () => {
    const uEl = container.querySelector("#webdav-url");
    if (uEl) uEl.value = "https://dav.jianguoyun.com/dav/LingoShelf";
    showToast("已填入坚果云 WebDAV 地址，请填写账号与坚果云「应用密码」", "info");
  });

  container.querySelector("#webdav-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    try {
      const saved = await api.saveWebDavConfig({
        url: String(fd.get("url") || "").trim(),
        username: String(fd.get("username") || "").trim(),
        password: String(fd.get("password") || "").trim(),
        remote_path: String(fd.get("remote_path") || "lingoshelf_sync_v1.json").trim(),
      });
      const mEl = container.querySelector("#webdav-pwd-mask");
      if (mEl && saved.has_password) mEl.textContent = `(已存 ${saved.password_masked})`;
      const pwdInput = container.querySelector("#webdav-password");
      if (pwdInput) pwdInput.value = "";
      showToast("WebDAV 配置已加密保存", "success");
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  container.querySelector("#btn-run-webdav-sync")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    const statusEl = container.querySelector("#webdav-sync-status");
    btn.disabled = true;
    btn.textContent = "⏳ 同步合并中...";
    if (statusEl) statusEl.textContent = "正在连接 WebDAV 拉取并合并云端学习记录...";
    try {
      const res = await api.syncWebDav();
      const c = res.synced_counts || {};
      const msg = `✓ 同步成功！云端最新共 ${c.vocab || 0} 生词 · ${c.sentences || 0} 例句 · ${c.bookmarks || 0} 书签 · ${c.study_logs || 0} 天打卡`;
      if (statusEl) {
        statusEl.style.color = "var(--success)";
        statusEl.textContent = msg;
      }
      showToast("WebDAV 双向合并同步完成！", "success");
      app.refreshDueBadge();
    } catch (err) {
      if (statusEl) {
        statusEl.style.color = "var(--danger)";
        statusEl.textContent = `同步失败：${err.message}`;
      }
      showToast(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "☁️ 立即双向合并同步";
    }
  });

  container.querySelector("#btn-gen-lan-pair")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    const box = container.querySelector("#lan-pair-result");
    btn.disabled = true;
    try {
      const res = await api.createLanPairCode();
      if (box) {
        box.classList.remove("hidden");
        box.innerHTML = `
          <div style="font-size:12px;color:var(--text-muted);">电脑局域网地址：<code>${escapeHtml(res.lan_url)}</code></div>
          <div class="lan-pair-code">${escapeHtml(res.code)}</div>
          <div style="font-size:12px;color:var(--text-muted);">一次性有效 · ${Math.round((res.expires_in || 300) / 60)} 分钟内过期</div>
        `;
      }
      showToast(`已生成 6 位局域网配对码：${res.code}`, "success");
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      btn.disabled = false;
    }
  });

  container.querySelector("#lan-sync-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = container.querySelector("#btn-lan-sync-now");
    const statusEl = container.querySelector("#lan-sync-status");
    const lanUrl = container.querySelector("#lan-peer-url")?.value?.trim() || "";
    const code = container.querySelector("#lan-pair-code-input")?.value?.trim() || "";
    if (lanUrl) localStorage.setItem("lingoshelf_last_lan_url", lanUrl);
    btn.disabled = true;
    btn.textContent = "⏳ 正在与电脑合并...";
    try {
      const res = await api.syncWithLanPeer(lanUrl, code);
      const m = res.merged || {};
      const msg = `✓ 双向同步成功！本机合入生词 ${m.vocab_merged || 0}、例句 ${m.sentences_merged || 0}、进度 ${m.progress_merged || 0}、书签 ${m.bookmarks_merged || 0}`;
      if (statusEl) {
        statusEl.style.color = "var(--success)";
        statusEl.textContent = msg;
      }
      showToast("已与电脑完成局域网双向合并同步！", "success");
      app.refreshDueBadge();
    } catch (err) {
      if (statusEl) {
        statusEl.style.color = "var(--danger)";
        statusEl.textContent = `同步失败：${err.message}`;
      }
      showToast(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "⚡ 与电脑双向合并同步";
    }
  });

  // 加载累计已知词汇量
  api.getKnownWords().then((res) => {
    const el = container.querySelector("#known-words-stat");
    if (el) el.textContent = `累计已认识 ${res.count || 0} 词`;
  }).catch(() => {});

  // 专业术语库加载与管理
  const glossaryWrap = container.querySelector("#glossary-list-wrap");
  async function loadGlossaryList() {
    try {
      const res = await api.listGlossary();
      const items = res.items || [];
      if (items.length === 0) {
        glossaryWrap.innerHTML = `<div style="padding:10px 0;">暂无自定义专业术语，上方添加一条即可在翻译与查词中生效。</div>`;
        return;
      }
      glossaryWrap.innerHTML = `
        <div style="overflow-x:auto;">
          <table class="admin-table">
            <thead>
              <tr><th>术语</th><th>固定译法</th><th>学科</th><th>操作</th></tr>
            </thead>
            <tbody>
              ${items
                .map(
                  (g) => `
                <tr>
                  <td><strong>${escapeHtml(g.term)}</strong></td>
                  <td>${escapeHtml(g.translation)}</td>
                  <td><span class="badge">${escapeHtml(g.domain)}</span></td>
                  <td><button class="btn btn-sm btn-danger" data-del-glossary="${g.id}">删除</button></td>
                </tr>
              `
                )
                .join("")}
            </tbody>
          </table>
        </div>
      `;
      glossaryWrap.querySelectorAll("[data-del-glossary]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          try {
            await api.deleteGlossary(btn.getAttribute("data-del-glossary"));
            showToast("已删除术语", "success");
            loadGlossaryList();
          } catch (err) {
            showToast(err.message, "error");
          }
        });
      });
    } catch (err) {
      glossaryWrap.textContent = `加载术语库失败：${err.message}`;
    }
  }
  loadGlossaryList();

  container.querySelector("#glossary-add-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    try {
      await api.saveGlossary({
        term: String(fd.get("term") || "").trim(),
        translation: String(fd.get("translation") || "").trim(),
        domain: String(fd.get("domain") || "专业").trim(),
      });
      form.reset();
      showToast("专业术语已保存，查词与句译自动生效！", "success");
      loadGlossaryList();
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  if (!offline && user.role === "admin") {
    await loadAdminBooksTable(container.querySelector("#admin-books-wrap"), app);
  }
}

async function loadAdminBooksTable(wrapEl, app) {
  const categories = app.meta?.categories || [];
  try {
    const data = await api.listBooks({ scope: "all" });
    const items = data.items || [];
    if (items.length === 0) {
      wrapEl.innerHTML = `<p style="color:var(--text-muted);">暂无书籍。</p>`;
      return;
    }
    wrapEl.innerHTML = `
      <div style="overflow-x:auto;">
        <table class="admin-table">
          <thead>
            <tr>
              <th>书名</th>
              <th>格式</th>
              <th>分类</th>
              <th>可见性</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            ${items
              .map(
                (b) => `
              <tr>
                <td><strong>${escapeHtml(b.title)}</strong><br/><small style="color:var(--text-muted);">${escapeHtml(b.author)}</small></td>
                <td><span class="badge badge-format">${escapeHtml(b.format)}</span></td>
                <td>
                  <select class="select" style="height:30px;padding:0 6px;font-size:12.5px;" data-cat-book="${b.id}">
                    ${categories.map((c) => `<option value="${escapeHtml(c)}" ${c === b.category ? "selected" : ""}>${escapeHtml(c)}</option>`).join("")}
                  </select>
                </td>
                <td>
                  <select class="select" style="height:30px;padding:0 6px;font-size:12.5px;" data-vis-book="${b.id}">
                    <option value="public" ${b.visibility === "public" ? "selected" : ""}>公共书库</option>
                    <option value="private" ${b.visibility === "private" ? "selected" : ""}>私有</option>
                  </select>
                </td>
                <td>
                  <button class="btn btn-sm btn-danger" data-admin-del="${b.id}" data-title="${escapeHtml(b.title)}">删除</button>
                </td>
              </tr>
            `
              )
              .join("")}
          </tbody>
        </table>
      </div>
    `;

    wrapEl.querySelectorAll("[data-cat-book]").forEach((sel) => {
      sel.addEventListener("change", async () => {
        try {
          await api.updateBook(sel.getAttribute("data-cat-book"), { category: sel.value });
          showToast("分类已更新", "success");
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });

    wrapEl.querySelectorAll("[data-vis-book]").forEach((sel) => {
      sel.addEventListener("change", async () => {
        try {
          await api.updateBook(sel.getAttribute("data-vis-book"), { visibility: sel.value });
          showToast("可见范围已更新", "success");
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });

    wrapEl.querySelectorAll("[data-admin-del]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const title = btn.getAttribute("data-title");
        if (!confirm(`确定删除《${title}》吗？`)) return;
        try {
          await api.deleteBook(btn.getAttribute("data-admin-del"));
          showToast("书籍已删除", "success");
          loadAdminBooksTable(wrapEl, app);
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });
  } catch (err) {
    wrapEl.textContent = `加载失败：${err.message}`;
  }
}

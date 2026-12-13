/**
 * LingoShelf 前端主应用：全局状态、鉴权弹窗、主题管理与 Hash 路由调度。
 */

import { api, isOfflineMode, showToast } from "./api.js";
import { closeModal, escapeHtml, openModal } from "./utils.js";
import { renderLibraryView } from "./views/libraryView.js";
import { renderReaderView } from "./views/readerView.js";
import { renderReviewView } from "./views/reviewView.js";
import { renderSentencesView } from "./views/sentencesView.js";
import { renderSettingsView } from "./views/settingsView.js";
import { renderVocabView } from "./views/vocabView.js";

const app = {
  meta: null,
  user: null,
  targetLang: localStorage.getItem("lingoshelf_target_lang") || "zh-CN",
  cleanupFn: null,
  onTargetLangChange: null,

  setCleanup(fn) {
    this.cleanupFn = fn;
  },

  runCleanup() {
    if (typeof this.cleanupFn === "function") {
      try {
        this.cleanupFn();
      } catch {
        // 忽略清理异常
      }
      this.cleanupFn = null;
    }
    this.onTargetLangChange = null;
  },

  setTheme(theme) {
    const valid = ["day", "sepia", "night"].includes(theme) ? theme : "day";
    document.body.setAttribute("data-theme", valid);
    localStorage.setItem("lingoshelf_theme", valid);
  },

  setTargetLang(langCode, persist = true) {
    this.targetLang = langCode;
    localStorage.setItem("lingoshelf_target_lang", langCode);
    const sel = document.getElementById("global-lang-select");
    if (sel && sel.value !== langCode) sel.value = langCode;
    if (persist && this.user) {
      api.updatePreferences({ preferred_target_lang: langCode }).catch(() => {});
    }
    if (typeof this.onTargetLangChange === "function") {
      this.onTargetLangChange(langCode);
    }
  },

  async refreshDueBadge() {
    const badges = [
      document.getElementById("nav-due-badge"),
      document.getElementById("mobile-due-badge"),
    ].filter(Boolean);
    if (badges.length === 0) return;
    if (!this.user) {
      badges.forEach((b) => b.classList.add("hidden"));
      return;
    }
    try {
      const summary = await api.getReviewSummary();
      const due = summary.total_due || 0;
      const text = due > 99 ? "99+" : String(due);
      badges.forEach((b) => {
        b.textContent = text;
        b.classList.toggle("hidden", due <= 0);
      });
    } catch {
      badges.forEach((b) => b.classList.add("hidden"));
    }
  },

  renderUserArea() {
    const userArea = document.getElementById("user-area");
    if (!userArea) return;
    if (isOfflineMode()) {
      userArea.innerHTML = `<span class="badge badge-format">📱 离线独立版</span>`;
      return;
    }
    if (!this.user) {
      userArea.innerHTML = `
        <div style="display:flex;gap:6px;">
          <button class="btn btn-sm btn-secondary" id="nav-login-btn">登录</button>
          <button class="btn btn-sm btn-primary" id="nav-register-btn">注册</button>
        </div>
      `;
      userArea.querySelector("#nav-login-btn").addEventListener("click", () => this.openAuthModal("login"));
      userArea.querySelector("#nav-register-btn").addEventListener("click", () => this.openAuthModal("register"));
    } else {
      userArea.innerHTML = `
        <div style="display:flex;align-items:center;gap:8px;">
          <span class="badge ${this.user.role === "admin" ? "badge-format" : ""}">
            ${escapeHtml(this.user.username)}${this.user.role === "admin" ? " · 管理员" : ""}
          </span>
          <button class="btn btn-sm btn-ghost" id="nav-logout-btn">退出</button>
        </div>
      `;
      userArea.querySelector("#nav-logout-btn").addEventListener("click", async () => {
        await api.logout();
        this.user = null;
        this.renderUserArea();
        this.refreshDueBadge();
        showToast("已退出登录", "info");
        handleRoute();
      });
    }
  },

  openAuthModal(initialMode = "login") {
    let mode = initialMode;

    const renderForm = () => {
      const isLogin = mode === "login";
      openModal(
        isLogin ? "登录 LingoShelf" : "注册新账号",
        `
          <form id="auth-modal-form">
            <div class="form-group">
              <label>用户名（2~32 位，不含空格）</label>
              <input type="text" name="username" class="input" minlength="2" maxlength="32" required autofocus />
            </div>
            <div class="form-group">
              <label>密码（至少 6 位）</label>
              <input type="password" name="password" class="input" minlength="6" maxlength="128" required />
            </div>
            <div style="display:flex;align-items:center;justify-content:space-between;margin-top:16px;">
              <button type="button" class="btn btn-sm btn-ghost" id="auth-switch-btn">
                ${isLogin ? "没有账号？去注册" : "已有账号？去登录"}
              </button>
              <button type="submit" class="btn btn-primary">${isLogin ? "立即登录" : "创建账号"}</button>
            </div>
          </form>
        `,
        (bodyEl) => {
          bodyEl.querySelector("#auth-switch-btn").addEventListener("click", () => {
            mode = isLogin ? "register" : "login";
            renderForm();
          });

          bodyEl.querySelector("#auth-modal-form").addEventListener("submit", async (e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            const username = String(fd.get("username") || "").trim();
            const password = String(fd.get("password") || "");
            try {
              const res = isLogin ? await api.login(username, password) : await api.register(username, password);
              this.user = res.user;
              if (res.user.preferred_target_lang) {
                this.setTargetLang(res.user.preferred_target_lang, false);
              }
              closeModal();
              this.renderUserArea();
              this.refreshDueBadge();
              showToast(isLogin ? `欢迎回来，${res.user.username}！` : `注册成功，欢迎 ${res.user.username}！`, "success");
              handleRoute();
            } catch (err) {
              showToast(err.message, "error");
            }
          });
        }
      );
    };

    renderForm();
  },
};

async function handleRoute() {
  app.runCleanup();
  const mainEl = document.getElementById("app-main");
  const rawHash = window.location.hash || "#/";
  const [pathPart, queryPart] = rawHash.slice(1).split("?");
  const path = (pathPart || "/").trim().toLowerCase();
  const queryParams = new URLSearchParams(queryPart || "");

  // 更新顶栏与手机端底部 Tab 激活状态
  let activeNav = "library";
  if (path === "/vocab" || path.startsWith("/vocab/")) activeNav = "vocab";
  else if (path === "/sentences" || path.startsWith("/sentences/")) activeNav = "sentences";
  else if (path === "/review" || path.startsWith("/review/")) activeNav = "review";
  else if (path === "/settings" || path.startsWith("/settings/")) activeNav = "settings";

  document.querySelectorAll(".nav-link, .mobile-tab").forEach((a) => {
    const matched = a.getAttribute("data-nav") === activeNav;
    a.classList.toggle("active", matched);
    if (matched) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });

  // 阅读器页面自动隐藏手机底部 Tab 以获得更大阅读视野
  const mobileBar = document.getElementById("mobile-tabbar");
  if (mobileBar) {
    mobileBar.classList.toggle("hidden", path.startsWith("/read/"));
  }

  if (path.startsWith("/read/")) {
    const bookId = Number(path.replace("/read/", "").split("/")[0]);
    await renderReaderView(mainEl, app, bookId, queryParams);
  } else if (path === "/vocab") {
    await renderVocabView(mainEl, app);
  } else if (path === "/sentences") {
    await renderSentencesView(mainEl, app);
  } else if (path === "/review") {
    await renderReviewView(mainEl, app);
  } else if (path === "/settings") {
    await renderSettingsView(mainEl, app);
  } else {
    await renderLibraryView(mainEl, app);
  }
}

async function openMobileConnectModal() {
  openModal("📱 手机 / 平板扫码连接与安装 App", `<div class="empty-state">正在检测局域网连接地址...</div>`);
  try {
    const info = await api.getNetworkInfo();
    const qrSrc = `/api/system/lan-qr.svg?t=${Date.now()}`;
    openModal(
      "📱 手机 / 平板扫码连接与安装 App",
      `
        <div class="qr-connect-box">
          <div class="qr-frame">
            <img src="${qrSrc}" alt="局域网连接二维码" />
          </div>
          <div>
            <div style="font-size:13px;color:var(--text-muted);margin-bottom:4px;">请确保手机/平板与当前电脑连接在<strong>同一个家庭/个人 Wi-Fi</strong> 下，然后扫码或输入：</div>
            <div style="display:flex;align-items:center;justify-content:center;gap:8px;flex-wrap:wrap;">
              <code style="padding:5px 10px;border-radius:6px;background:var(--bg-subtle);font-size:14px;font-weight:700;">${escapeHtml(info.lan_url)}</code>
              <button type="button" class="btn btn-sm btn-secondary" id="btn-copy-lan-url">复制链接</button>
            </div>
          </div>
          <div style="text-align:left;width:100%;background:var(--bg-subtle);padding:12px 14px;border-radius:8px;font-size:12.5px;color:var(--text-secondary);line-height:1.65;">
            <strong>安装为全屏手机/平板 App（免费免上架）：</strong><br/>
            • <strong>iPhone / iPad</strong>：用 Safari 打开后点击底部「分享 ⬆️」→「添加到主屏幕」；<br/>
            • <strong>Android 手机/平板</strong>：用 Chrome / Edge 打开后点击菜单 →「安装应用 / 添加到桌面」；<br/>
            • <strong>安全提示</strong>：在咖啡厅、图书馆等公共 Wi-Fi 使用时，请勿分享局域网地址给陌生人，或退出后台进程。
          </div>
        </div>
      `,
      (bodyEl) => {
        bodyEl.querySelector("#btn-copy-lan-url")?.addEventListener("click", async () => {
          try {
            await navigator.clipboard.writeText(info.lan_url);
            showToast("已复制局域网连接地址", "success");
          } catch {
            showToast(info.lan_url, "info");
          }
        });
      }
    );
  } catch (err) {
    showToast(`获取网络信息失败：${err.message}`, "error");
  }
}

async function openConcordanceModal(word) {
  openModal(`🔍 全库语境例句：${word}`, `<div class="empty-state">正在跨全书架检索「${escapeHtml(word)}」出现的真实句子...</div>`);
  try {
    const res = await api.searchConcordance(word);
    const items = res.items || [];
    const safeRegex = new RegExp(`(${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[A-Za-z]*)`, "gi");
    openModal(
      `🔍 全库语境例句：${word}（命中 ${items.length} 条）`,
      items.length === 0
        ? `<div class="empty-state">当前书库中暂未找到包含「${escapeHtml(word)}」的其他例句。</div>`
        : `
          <div class="concordance-list">
            ${items
              .map((it) => {
                const highlighted = escapeHtml(it.sentence).replace(safeRegex, "<mark>$1</mark>");
                return `
                  <div class="concordance-item">
                    <div style="font-family:var(--font-serif);font-size:14.5px;line-height:1.6;">${highlighted}</div>
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                      <span style="font-size:12px;color:var(--text-muted);">《${escapeHtml(it.book_title)}》 · ${escapeHtml(it.chapter_title)}</span>
                      <button type="button" class="source-link" data-conc-jump="${it.book_id}" data-ch="${it.chapter_index}" data-sent="${it.sentence_index}">直达原文 →</button>
                    </div>
                  </div>
                `;
              })
              .join("")}
          </div>
        `,
      (bodyEl) => {
        bodyEl.querySelectorAll("[data-conc-jump]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const bid = btn.getAttribute("data-conc-jump");
            const ch = btn.getAttribute("data-ch");
            const sent = btn.getAttribute("data-sent");
            closeModal();
            window.location.hash = `#/read/${bid}?ch=${ch}&sent=${sent}`;
          });
        });
      }
    );
  } catch (err) {
    showToast(`检索失败：${err.message}`, "error");
  }
}

app.openMobileConnectModal = openMobileConnectModal;
app.openConcordanceModal = openConcordanceModal;
app.shutdownDesktopApp = async () => {
  if (!confirm("确定要彻底退出 LingoShelf 桌面后台服务吗？退出后下次双击桌面图标即可重新启动。")) return;
  try {
    await api.shutdownDesktop();
    showToast("后台服务已安全退出，可直接关闭本窗口", "success");
    setTimeout(() => {
      try { window.close(); } catch {}
    }, 600);
  } catch (err) {
    showToast(err.message, "error");
  }
};

async function bootstrap() {
  // 恢复主题
  app.setTheme(localStorage.getItem("lingoshelf_theme") || "day");

  // 注册 PWA Service Worker 并监听桌面/安卓一键安装事件（原生离线 App 跳过）
  if (!isOfflineMode() && "serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }
  if (isOfflineMode()) {
    document.getElementById("btn-mobile-connect")?.classList.add("hidden");
  }
  let deferredInstallPrompt = null;
  const installBtn = document.getElementById("btn-pwa-install");
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    installBtn?.classList.remove("hidden");
  });
  installBtn?.addEventListener("click", async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    installBtn.classList.add("hidden");
  });

  document.getElementById("btn-mobile-connect")?.addEventListener("click", openMobileConnectModal);

  // 模态框关闭绑定
  document.getElementById("modal-close-btn")?.addEventListener("click", closeModal);
  document.getElementById("modal-backdrop")?.addEventListener("click", (e) => {
    if (e.target.id === "modal-backdrop") closeModal();
  });

  try {
    const [meta, me] = await Promise.all([api.getMeta(), api.getMe()]);
    app.meta = meta;
    app.user = me.user;
    if (app.user?.preferred_target_lang) {
      app.targetLang = app.user.preferred_target_lang;
    }

    const langSelect = document.getElementById("global-lang-select");
    langSelect.innerHTML = (meta.languages || [])
      .map((l) => `<option value="${escapeHtml(l.code)}">译为：${escapeHtml(l.name)}</option>`)
      .join("");
    langSelect.value = app.targetLang;
    langSelect.addEventListener("change", (e) => {
      app.setTargetLang(e.target.value, true);
      showToast(`已切换目标翻译语言为 ${e.target.options[e.target.selectedIndex].text.replace("译为：", "")}`, "info");
    });

    app.renderUserArea();
    app.refreshDueBadge();
  } catch (err) {
    showToast(`初始化失败：${err.message}`, "error");
  }

  window.addEventListener("hashchange", handleRoute);
  await handleRoute();
}

bootstrap();

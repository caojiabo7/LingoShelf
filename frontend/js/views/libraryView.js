/**
 * 清爽学术门户书库主页：
 * - 顶部「继续阅读 + 今日待复习」快捷条
 * - 公共/私有书架切换、分类胶囊、格式与关键词筛选
 * - 支持「封面卡片视图 / 紧凑学术目录表（类 pastpaper.cn）」一键切换
 * - 拖拽上传电子书弹窗
 */

import { api, isOfflineMode, showToast } from "../api.js";
import { closeModal, escapeHtml, openModal, renderStudyStatsHtml } from "../utils.js";

export async function renderLibraryView(container, app) {
  const filterState = {
    scope: "all",
    category: "",
    format: "",
    q: "",
  };
  let viewMode = localStorage.getItem("lingoshelf_library_view") || "cards"; // 'cards' | 'table'
  let lastData = null;

  const categories = app.meta?.categories || ["经典文学", "科技与科学", "学术阅读", "外刊精选", "社科人文", "其他资料"];
  const difficulties = app.meta?.difficulties || ["入门", "进阶", "学术", "原著"];
  const languages = app.meta?.languages || [];

  const isLoggedIn = Boolean(app.user);
  const offline = isOfflineMode();

  container.innerHTML = `
    <div class="page-container">
      ${
        isLoggedIn
          ? ""
          : `
        <section class="portal-hero">
          <div>
            <h1>探索外文原版书库，边读边译，沉淀词汇与例句</h1>
            <p class="hero-desc">支持自由导入 EPUB / Markdown / TXT / PDF 或直接粘贴外刊文章；内置 3 万+ 离线高频词典 0ms 秒查与考纲标注，支持防剧透双语精读、逐句连读与 SM-2 闪卡巩固。</p>
          </div>
          <div class="hero-actions">
            <button class="btn btn-primary" id="btn-open-upload">+ 导入电子书 / 文章</button>
            <a href="#/review" class="btn btn-secondary">开始今日复习</a>
          </div>
        </section>
      `
      }

      <div id="resume-strip-wrap"></div>

      <section class="filter-panel" id="library-filter-panel">
        <div class="filter-top-bar">
          <div class="search-box library-search-main">
            <input type="search" id="filter-search" class="input library-search-input" placeholder="搜索书名、作者或简介..." />
            <button class="btn btn-secondary btn-sm" id="btn-search">搜索</button>
            <button type="button" class="btn btn-secondary btn-sm mobile-only-inline" id="btn-toggle-mobile-filters" aria-expanded="false">筛选 ▾</button>
          </div>
          <div class="library-top-actions">
            <select id="filter-format" class="select desktop-only" style="height:34px;">
              <option value="">全部格式</option>
              <option value="epub">EPUB</option>
              <option value="pdf">PDF</option>
              <option value="md">Markdown</option>
              <option value="txt">TXT</option>
            </select>
            <div class="view-toggle view-toggle-strong" id="library-view-toggle" title="切换书库展示模式">
              <button type="button" class="view-toggle-btn ${viewMode === "cards" ? "active" : ""}" data-view="cards">卡片</button>
              <button type="button" class="view-toggle-btn ${viewMode === "table" ? "active" : ""}" data-view="table">目录表</button>
            </div>
            ${isLoggedIn ? `<button class="btn btn-primary btn-sm" id="btn-open-upload">+ 导入</button>` : ""}
          </div>
        </div>
        <div class="filter-collapsible" id="library-filter-collapsible">
          <div class="filter-row">
            <div class="pill-group" id="scope-pills">
              <button class="pill active" data-scope="all">全部书库</button>
              ${offline ? "" : `<button class="pill" data-scope="public">公共书库 <span id="cnt-public"></span></button>`}
              <button class="pill" data-scope="private">我的书架 <span id="cnt-private"></span></button>
            </div>
            <select id="filter-format-mobile" class="select mobile-only-inline" style="height:32px;font-size:12.5px;">
              <option value="">全部格式</option>
              <option value="epub">EPUB</option>
              <option value="pdf">PDF</option>
              <option value="md">Markdown</option>
              <option value="txt">TXT</option>
            </select>
          </div>
          <div class="pill-group" id="category-pills">
            <button class="pill active" data-category="">全部分类</button>
            ${categories.map((c) => `<button class="pill" data-category="${escapeHtml(c)}">${escapeHtml(c)}</button>`).join("")}
          </div>
        </div>
      </section>

      <section id="books-grid-wrap">
        <div class="empty-state">正在加载书库...</div>
      </section>
    </div>
  `;

  async function renderResumeStrip(recentBook) {
    const wrap = container.querySelector("#resume-strip-wrap");
    if (!app.user) {
      wrap.innerHTML = "";
      return;
    }
    let dueCount = 0;
    let vocabTotal = 0;
    try {
      const summary = await api.getReviewSummary();
      dueCount = summary.total_due || 0;
      vocabTotal = summary.vocab_total || 0;
    } catch {
      // 忽略统计错误
    }

    if (!recentBook && dueCount === 0 && vocabTotal === 0) {
      wrap.innerHTML = "";
      return;
    }

    const recentHtml = recentBook
      ? `
        <span class="resume-label">继续阅读</span>
        <strong>《${escapeHtml(recentBook.title)}》</strong>
        <span style="font-size:13px;color:var(--text-muted);">
          上次读到第 ${(recentBook.progress?.chapter_index ?? 0) + 1} ${recentBook.format === "pdf" ? "页" : "章"}
        </span>
        <button class="btn btn-sm btn-primary" id="btn-quick-resume" data-bid="${recentBook.id}" data-ch="${recentBook.progress?.chapter_index ?? 0}">
          继续精读 →
        </button>
      `
      : `
        <span class="resume-label">学习进度</span>
        <span style="font-size:13.5px;">已积累 <strong>${vocabTotal}</strong> 个生词，打开任意书籍开始今日精读</span>
      `;

    wrap.innerHTML = `
      <div class="resume-strip">
        <div class="resume-strip-main">${recentHtml}</div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span style="font-size:13px;color:var(--text-secondary);">
            今日待复习：<strong style="color:${dueCount > 0 ? "var(--danger)" : "var(--success)"};">${dueCount}</strong> 张
          </span>
          ${
            dueCount > 0
              ? `<a href="#/review" class="btn btn-sm btn-secondary">去刷闪卡</a>`
              : ""
          }
          <button type="button" class="btn btn-sm btn-ghost" id="btn-open-study-stats">📊 学习统计</button>
        </div>
      </div>
    `;

    wrap.querySelector("#btn-quick-resume")?.addEventListener("click", (e) => {
      const bid = e.currentTarget.getAttribute("data-bid");
      const ch = e.currentTarget.getAttribute("data-ch");
      window.location.hash = `#/read/${bid}?ch=${ch}`;
    });
    wrap.querySelector("#btn-open-study-stats")?.addEventListener("click", async () => {
      openModal("📊 学习数据统计与打卡看板", `<div class="empty-state">正在统计学习数据...</div>`, async (bodyEl) => {
        try {
          const st = await api.getStudyStats();
          bodyEl.innerHTML = renderStudyStatsHtml(st);
        } catch (err) {
          bodyEl.innerHTML = `<div class="empty-state">加载统计失败：${escapeHtml(err.message)}</div>`;
        }
      });
    });
  }

  function renderBooksList(data) {
    const gridWrap = container.querySelector("#books-grid-wrap");
    if (!data.items || data.items.length === 0) {
      gridWrap.innerHTML = `
        <div class="empty-state">
          <p style="font-size:15px;margin:0 0 12px;">当前筛选条件下暂无电子书</p>
          <button class="btn btn-primary" id="empty-upload-btn">上传第一本电子书</button>
        </div>
      `;
      gridWrap.querySelector("#empty-upload-btn")?.addEventListener("click", openUploadModal);
      return;
    }

    if (viewMode === "table") {
      gridWrap.innerHTML = renderBooksTable(data.items, app.user);
    } else {
      gridWrap.innerHTML = `<div class="books-grid">${data.items.map((book) => renderBookCard(book, app.user)).join("")}</div>`;
    }

    gridWrap.querySelectorAll("[data-open-book]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const bid = btn.getAttribute("data-open-book");
        const ch = btn.getAttribute("data-chapter") || "0";
        window.location.hash = `#/read/${bid}?ch=${ch}`;
      });
    });

    gridWrap.querySelectorAll("[data-delete-book]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const bid = btn.getAttribute("data-delete-book");
        const title = btn.getAttribute("data-title");
        if (!confirm(`确定删除《${title}》吗？删除后无法恢复。`)) return;
        try {
          await api.deleteBook(bid);
          showToast("书籍已删除", "success");
          loadBooks();
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });
  }

  async function loadBooks() {
    const gridWrap = container.querySelector("#books-grid-wrap");
    try {
      const data = await api.listBooks(filterState);
      lastData = data;
      const cntPub = container.querySelector("#cnt-public");
      const cntPri = container.querySelector("#cnt-private");
      if (cntPub) cntPub.textContent = `(${data.counts?.public ?? 0})`;
      if (cntPri) cntPri.textContent = app.user ? `(${data.counts?.private ?? 0})` : "";

      renderResumeStrip(data.recent_book);
      renderBooksList(data);
    } catch (err) {
      gridWrap.innerHTML = `<div class="empty-state">加载失败：${escapeHtml(err.message)}</div>`;
    }
  }

  function openUploadModal() {
    if (!app.user) {
      showToast("请先登录账号再导入电子书", "info");
      app.openAuthModal("login");
      return;
    }

    const isAdmin = !offline && app.user.role === "admin";
    const metaFieldsHtml = `
      <div class="form-row">
        <div class="form-group">
          <label>书库分类</label>
          <select name="category" class="select">
            ${categories.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join("")}
          </select>
        </div>
        <div class="form-group">
          <label>难度等级</label>
          <select name="difficulty" class="select">
            ${difficulties.map((d) => `<option value="${escapeHtml(d)}" ${d === "进阶" ? "selected" : ""}>${escapeHtml(d)}</option>`).join("")}
          </select>
        </div>
      </div>
      <div class="form-row">
        <div class="form-group">
          <label>书籍原语言</label>
          <select name="source_lang" class="select">
            ${languages.map((l) => `<option value="${escapeHtml(l.code)}" ${l.code === "en" ? "selected" : ""}>${escapeHtml(l.name)}</option>`).join("")}
          </select>
        </div>
        ${
          offline
            ? `<input type="hidden" name="visibility" value="private" />`
            : `
          <div class="form-group">
            <label>可见范围</label>
            <select name="visibility" class="select" ${isAdmin ? "" : "disabled"}>
              <option value="private">个人书架（仅自己可见）</option>
              ${isAdmin ? '<option value="public">公共书库（所有读者可见）</option>' : ""}
            </select>
          </div>
        `
        }
      </div>
    `;

    const html = `
      <div class="modal-tabs" id="import-tabs">
        <button type="button" class="modal-tab-btn active" data-tab="file">📁 上传电子书文件</button>
        <button type="button" class="modal-tab-btn" data-tab="paste">📋 粘贴外刊 / 文章直读</button>
      </div>

      <form id="upload-book-form">
        <div class="form-group">
          <label>选择电子书文件（支持 EPUB / PDF / Markdown / TXT，最大 ${app.meta?.max_upload_size_mb || 50} MB）</label>
          <div class="dropzone" id="upload-dropzone">
            <p id="dropzone-label" style="margin:0;font-weight:600;">点击选择或将电子书拖拽到此处</p>
            <small style="color:var(--text-muted);">自动提取章节、封面与可点击分句结构</small>
            <input type="file" id="upload-file-input" name="file" accept=".epub,.pdf,.txt,.md,.markdown" class="hidden" required />
          </div>
        </div>
        <div class="form-row">
          <div class="form-group">
            <label>书名（留空自动识别）</label>
            <input type="text" name="title" class="input" placeholder="自动读取电子书标题" />
          </div>
          <div class="form-group">
            <label>作者（留空自动识别）</label>
            <input type="text" name="author" class="input" placeholder="未知作者" />
          </div>
        </div>
        ${metaFieldsHtml}
        <div class="form-group">
          <label>内容简介（可选）</label>
          <textarea name="description" class="textarea" placeholder="简单介绍这本书的题材或学习重点..."></textarea>
        </div>
        <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:8px;">
          <button type="button" class="btn btn-secondary" data-close-modal>取消</button>
          <button type="submit" class="btn btn-primary" id="btn-submit-upload">上传并解析</button>
        </div>
      </form>

      <form id="paste-book-form" class="hidden">
        <div class="form-row">
          <div class="form-group">
            <label>文章标题 *</label>
            <input type="text" name="title" class="input" required placeholder="例如：The Economist - AI Agents" />
          </div>
          <div class="form-group">
            <label>来源 / 作者</label>
            <input type="text" name="author" class="input" placeholder="如 Nature / 博客摘录" />
          </div>
        </div>
        <div class="form-group">
          <label>粘贴外文正文（支持用 ## 标题自动分章）*</label>
          <textarea name="content" class="textarea" style="min-height:170px;" required placeholder="直接粘贴外刊文章、学术论文摘要或英文段落，3 秒生成可点词、双语对照与听读的精读页面..."></textarea>
        </div>
        ${metaFieldsHtml}
        <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:8px;">
          <button type="button" class="btn btn-secondary" data-close-modal>取消</button>
          <button type="submit" class="btn btn-primary" id="btn-submit-paste">生成并开始精读</button>
        </div>
      </form>
    `;

    openModal("导入电子书 / 粘贴外刊文章", html, (bodyEl) => {
      const fileForm = bodyEl.querySelector("#upload-book-form");
      const pasteForm = bodyEl.querySelector("#paste-book-form");
      const dropzone = bodyEl.querySelector("#upload-dropzone");
      const fileInput = bodyEl.querySelector("#upload-file-input");
      const label = bodyEl.querySelector("#dropzone-label");
      let droppedFile = null;

      // 切换文件上传 / 粘贴直读标签
      bodyEl.querySelector("#import-tabs").addEventListener("click", (e) => {
        const tabBtn = e.target.closest("[data-tab]");
        if (!tabBtn) return;
        const tab = tabBtn.getAttribute("data-tab");
        bodyEl.querySelectorAll("#import-tabs .modal-tab-btn").forEach((b) => b.classList.toggle("active", b === tabBtn));
        fileForm.classList.toggle("hidden", tab !== "file");
        pasteForm.classList.toggle("hidden", tab !== "paste");
      });

      dropzone.addEventListener("click", () => fileInput.click());
      fileInput.addEventListener("change", () => {
        if (fileInput.files && fileInput.files[0]) {
          droppedFile = fileInput.files[0];
          label.textContent = `已选择：${droppedFile.name} (${(droppedFile.size / 1024).toFixed(1)} KB)`;
        }
      });

      dropzone.addEventListener("dragover", (e) => {
        e.preventDefault();
        dropzone.classList.add("dragover");
      });
      dropzone.addEventListener("dragleave", () => dropzone.classList.remove("dragover"));
      dropzone.addEventListener("drop", (e) => {
        e.preventDefault();
        dropzone.classList.remove("dragover");
        if (e.dataTransfer.files && e.dataTransfer.files[0]) {
          droppedFile = e.dataTransfer.files[0];
          label.textContent = `已选择：${droppedFile.name} (${(droppedFile.size / 1024).toFixed(1)} KB)`;
        }
      });

      bodyEl.querySelectorAll("[data-close-modal]").forEach((btn) => btn.addEventListener("click", closeModal));

      fileForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const fileToSend = droppedFile || (fileInput.files && fileInput.files[0]);
        if (!fileToSend) {
          showToast("请先选择一份电子书文件", "error");
          return;
        }
        const btn = bodyEl.querySelector("#btn-submit-upload");
        btn.disabled = true;
        btn.textContent = "解析入库中...";
        try {
          const fd = new FormData(fileForm);
          fd.set("file", fileToSend, fileToSend.name);
          if (!isAdmin) fd.set("visibility", "private");
          const res = await api.uploadBook(fd);
          closeModal();
          showToast(`《${res.book.title}》导入成功！`, "success");
          loadBooks();
        } catch (err) {
          showToast(err.message, "error");
        } finally {
          btn.disabled = false;
          btn.textContent = "上传并解析";
        }
      });

      pasteForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const btn = bodyEl.querySelector("#btn-submit-paste");
        const fd = new FormData(pasteForm);
        btn.disabled = true;
        btn.textContent = "正在生成...";
        try {
          const res = await api.createBookFromPaste({
            title: String(fd.get("title") || "").trim(),
            author: String(fd.get("author") || "").trim() || "网络摘录",
            content: String(fd.get("content") || ""),
            category: String(fd.get("category") || "外刊精选"),
            difficulty: String(fd.get("difficulty") || "进阶"),
            source_lang: String(fd.get("source_lang") || "en"),
            visibility: isAdmin ? String(fd.get("visibility") || "private") : "private",
          });
          closeModal();
          showToast(`《${res.book.title}》已生成，正在进入精读！`, "success");
          window.location.hash = `#/read/${res.book.id}?ch=0`;
        } catch (err) {
          showToast(err.message, "error");
        } finally {
          btn.disabled = false;
          btn.textContent = "生成并开始精读";
        }
      });
    });
  }

  // 事件绑定
  container.querySelector("#btn-open-upload")?.addEventListener("click", openUploadModal);

  const mobileFilterBtn = container.querySelector("#btn-toggle-mobile-filters");
  const filterCollapsible = container.querySelector("#library-filter-collapsible");
  mobileFilterBtn?.addEventListener("click", () => {
    const expanded = filterCollapsible.classList.toggle("is-open");
    mobileFilterBtn.setAttribute("aria-expanded", String(expanded));
    mobileFilterBtn.textContent = expanded ? "收起 ▴" : "筛选 ▾";
  });

  container.querySelector("#library-view-toggle").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-view]");
    if (!btn) return;
    viewMode = btn.getAttribute("data-view");
    localStorage.setItem("lingoshelf_library_view", viewMode);
    container.querySelectorAll("#library-view-toggle .view-toggle-btn").forEach((b) => {
      b.classList.toggle("active", b === btn);
    });
    if (lastData) renderBooksList(lastData);
  });

  container.querySelector("#scope-pills").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-scope]");
    if (!btn) return;
    const scope = btn.getAttribute("data-scope");
    if (scope === "private" && !app.user) {
      showToast("登录后可查看你的个人书架", "info");
      app.openAuthModal("login");
      return;
    }
    filterState.scope = scope;
    container.querySelectorAll("#scope-pills .pill").forEach((p) => p.classList.toggle("active", p === btn));
    loadBooks();
  });

  container.querySelector("#category-pills").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-category]");
    if (!btn) return;
    filterState.category = btn.getAttribute("data-category");
    container.querySelectorAll("#category-pills .pill").forEach((p) => p.classList.toggle("active", p === btn));
    loadBooks();
  });

  const formatDesktop = container.querySelector("#filter-format");
  const formatMobile = container.querySelector("#filter-format-mobile");
  const onFormatChange = (val) => {
    filterState.format = val;
    if (formatDesktop && formatDesktop.value !== val) formatDesktop.value = val;
    if (formatMobile && formatMobile.value !== val) formatMobile.value = val;
    loadBooks();
  };
  formatDesktop?.addEventListener("change", (e) => onFormatChange(e.target.value));
  formatMobile?.addEventListener("change", (e) => onFormatChange(e.target.value));

  const searchInput = container.querySelector("#filter-search");
  const triggerSearch = () => {
    filterState.q = searchInput.value.trim();
    loadBooks();
  };
  container.querySelector("#btn-search").addEventListener("click", triggerSearch);
  searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") triggerSearch();
  });

  await loadBooks();
}

function renderBookCard(book, user) {
  // 首页书库防误触：公共书与非本人书隐藏直接删除按钮（管理员可在「设置 -> 公共书库管理」维护公共书）
  const canDelete = Boolean(user && book.visibility !== "public" && (user.id === book.owner_id || isOfflineMode()));
  const unit = book.format === "pdf" ? "页" : "章";
  const resumeChapter = book.progress ? book.progress.chapter_index : 0;
  const readBtnLabel = book.progress ? `继续阅读 (第${resumeChapter + 1}${unit})` : "开始阅读";

  return `
    <article class="book-card">
      <div class="book-cover">
        ${
          book.cover_url
            ? `<img src="${escapeHtml(book.cover_url)}" alt="${escapeHtml(book.title)}" loading="lazy" />`
            : `<span>${escapeHtml(book.format.toUpperCase())}</span><span>${escapeHtml(book.title.slice(0, 28))}</span>`
        }
      </div>
      <div class="book-info">
        <div class="book-badges">
          <span class="badge badge-format">${escapeHtml(book.format)}</span>
          <span class="badge">${escapeHtml(book.category)}</span>
          <span class="badge">${escapeHtml(book.difficulty)}</span>
          <span class="badge ${book.visibility === "public" ? "badge-public" : "badge-private"}">
            ${book.visibility === "public" ? "公共" : "私有"}
          </span>
          ${
            canDelete
              ? `<button class="icon-btn book-del-subtle" data-delete-book="${book.id}" data-title="${escapeHtml(book.title)}" title="删除此私有书籍" aria-label="删除此私有书籍">🗑</button>`
              : ""
          }
        </div>
        <h3 class="book-title" title="${escapeHtml(book.title)}">${escapeHtml(book.title)}</h3>
        <div class="book-author">${escapeHtml(book.author)}</div>
        <p class="book-desc">${escapeHtml(book.description || "暂无简介")}</p>
        <div class="book-footer">
          <span class="book-stats">${book.total_chapters} ${unit} · ${book.word_count} 词</span>
          <div style="display:flex;gap:6px;">
            <button class="btn btn-sm btn-primary" data-open-book="${book.id}" data-chapter="${resumeChapter}">${readBtnLabel}</button>
          </div>
        </div>
      </div>
    </article>
  `;
}

function renderBooksTable(items, user) {
  return `
    <div class="books-table-wrap">
      <table class="books-table">
        <thead>
          <tr>
            <th>书名与简介</th>
            <th class="col-hide-mobile">作者</th>
            <th class="col-hide-mobile">分类 / 难度</th>
            <th>格式</th>
            <th class="col-hide-mobile">规模</th>
            <th style="text-align:right;">操作</th>
          </tr>
        </thead>
        <tbody>
          ${items
            .map((book) => {
              const canDelete = Boolean(user && book.visibility !== "public" && (user.id === book.owner_id || isOfflineMode()));
              const unit = book.format === "pdf" ? "页" : "章";
              const resumeChapter = book.progress ? book.progress.chapter_index : 0;
              return `
                <tr>
                  <td>
                    <div style="font-weight:700;">${escapeHtml(book.title)}</div>
                    <div class="books-table-desc">
                      ${escapeHtml(book.description || "—")}
                    </div>
                  </td>
                  <td class="col-hide-mobile" style="white-space:nowrap;color:var(--text-secondary);">${escapeHtml(book.author)}</td>
                  <td class="col-hide-mobile" style="white-space:nowrap;">
                    <span class="badge">${escapeHtml(book.category)}</span>
                    <span class="badge">${escapeHtml(book.difficulty)}</span>
                  </td>
                  <td>
                    <span class="badge badge-format">${escapeHtml(book.format)}</span>
                    <span class="badge ${book.visibility === "public" ? "badge-public" : "badge-private"}">
                      ${book.visibility === "public" ? "公共" : "私有"}
                    </span>
                  </td>
                  <td class="col-hide-mobile" style="white-space:nowrap;color:var(--text-muted);font-size:12.5px;">
                    ${book.total_chapters} ${unit} · ${book.word_count} 词
                  </td>
                  <td style="text-align:right;white-space:nowrap;">
                    ${
                      canDelete
                        ? `<button class="icon-btn book-del-subtle" data-delete-book="${book.id}" data-title="${escapeHtml(book.title)}" title="删除此私有书籍" aria-label="删除此私有书籍">🗑</button>`
                        : ""
                    }
                    <button class="btn btn-sm btn-primary" data-open-book="${book.id}" data-chapter="${resumeChapter}">
                      ${book.progress ? `续读(第${resumeChapter + 1}${unit})` : "阅读"}
                    </button>
                  </td>
                </tr>
              `;
            })
            .join("")}
        </tbody>
      </table>
    </div>
  `;
}

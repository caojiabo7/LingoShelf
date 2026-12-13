/**
 * 沉浸式双语阅读器视图（全量优化版）：
 * 1. 本地离线词典 0ms 秒查 + 考纲标签徽章 + 按需「✨ AI 语境深析」
 * 2. 跨书「生词重逢」提示卡片 + SM-2 掌握度分级高亮（new/learning/mastered）
 * 3. 正文纯净无常驻按钮，悬停句子浮现操作胶囊 + Alt+点击快速译句
 * 4. 双语对照「模糊防剧透模式（Blur to Reveal）」
 * 5. 底部悬浮「逐句连读播放条」（倍速、同步高亮与滚动跟随）
 * 6. 一键「预缓存本章译文」与移动端 Bottom Sheet 自适应
 */

import { api, showToast } from "../api.js";
import {
  closeModal,
  escapeHtml,
  formatDictMeaning,
  formatEngineLabel,
  getWordMasteryLevel,
  normalizeWord,
  openModal,
  renderInteractiveSentenceHtml,
  simpleLemma,
  speakText,
  splitTags,
} from "../utils.js";
import { renderPdfOriginalPage } from "./pdfReader.js";

export async function renderReaderView(container, app, bookId, queryParams) {
  const state = {
    book: null,
    chapters: [],
    chapterIndex: Math.max(0, Number(queryParams.get("ch") || 0)),
    jumpSentence: queryParams.has("sent") ? Number(queryParams.get("sent")) : null,
    initialScrollRatio: 0,
    scrollSaveTimer: null,
    currentChapter: null,
    bilingualMode: false,
    bilingualLayout: localStorage.getItem("lingoshelf_bilingual_layout") || "stack", // 'stack' 上下 | 'split' 左右分栏
    blurMode: localStorage.getItem("lingoshelf_blur_mode") !== "false",
    clickMode: localStorage.getItem("lingoshelf_click_mode") || "word", // 'word' 点词 | 'sentence' 点句
    pdfViewMode: "original",
    fontSize: Number(localStorage.getItem("lingoshelf_fontsize") || 18),
    savedWordLevels: new Map(), // word/lemma -> 'new' | 'learning' | 'mastered'
    paragraphTranslations: new Map(),
    inlineSentCache: new Map(), // sentIdx -> translation result
    openInlineSent: new Map(), // paraIdx -> sentIdx 当前原地展开的句子
    bookmarks: [],
    tocTab: "chapters", // 'chapters' | 'bookmarks'
    pdfCleanup: null,
    tts: {
      open: false,
      playing: false,
      rate: Number(localStorage.getItem("lingoshelf_tts_rate") || 1.0),
      sentences: [],
      index: 0,
      token: 0,
    },
  };

  container.innerHTML = `<div class="page-container"><div class="empty-state">正在加载电子书...</div></div>`;

  try {
    const [detail, vocabIdx, bmRes] = await Promise.all([
      api.getBook(bookId),
      api.getVocabIndex(),
      api.listBookmarks(bookId).catch(() => ({ items: [] })),
    ]);
    state.book = detail.book;
    state.chapters = detail.chapters || [];
    state.bookmarks = bmRes.items || [];
    if (
      detail.book.progress &&
      Number(detail.book.progress.chapter_index) === state.chapterIndex &&
      state.jumpSentence === null
    ) {
      state.initialScrollRatio = Number(detail.book.progress.scroll_ratio || 0);
    }
    const levelsObj = vocabIdx.levels || {};
    Object.entries(levelsObj).forEach(([k, v]) => state.savedWordLevels.set(k.toLowerCase(), v));
    if (state.savedWordLevels.size === 0) {
      (vocabIdx.words || []).forEach((w) => state.savedWordLevels.set(w.toLowerCase(), "new"));
      (vocabIdx.lemmas || []).forEach((w) => state.savedWordLevels.set(w.toLowerCase(), "new"));
    }
  } catch (err) {
    container.innerHTML = `<div class="page-container"><div class="empty-state">无法打开电子书：${escapeHtml(err.message)}<br/><br/><a href="#/" class="btn btn-primary">返回书库</a></div></div>`;
    return;
  }

  if (state.chapterIndex >= state.chapters.length) {
    state.chapterIndex = 0;
  }

  const isPdf = state.book.format === "pdf";

  container.innerHTML = `
    <div class="reader-shell">
      <div class="reader-toolbar">
        <div class="reader-toolbar-left">
          <a href="#/" class="btn btn-sm btn-ghost">← 书库</a>
          <button class="btn btn-sm btn-secondary" id="btn-toggle-toc">目录 (${state.chapters.length})</button>
          <span class="reader-book-title" title="${escapeHtml(state.book.title)}">${escapeHtml(state.book.title)}</span>
        </div>
        <div class="reader-toolbar-right">
          <div class="mode-segmented ${isPdf && state.pdfViewMode === "original" ? "hidden" : ""}" id="click-mode-toggle" title="切换点击正文的行为（右键点击任意句子也可随时翻译）">
            <button type="button" class="mode-seg-btn ${state.clickMode === "word" ? "active" : ""}" data-click-mode="word">点词</button>
            <button type="button" class="mode-seg-btn ${state.clickMode === "sentence" ? "active" : ""}" data-click-mode="sentence">点句</button>
          </div>
          ${isPdf ? `<button class="btn btn-sm btn-secondary" id="btn-toggle-pdf-mode">流式阅读</button>` : ""}
          <button class="btn btn-sm btn-secondary" id="btn-toggle-bilingual">双语对照</button>
          <button class="btn btn-sm btn-ghost" id="btn-toggle-tts" title="逐句语音连读">🎧 听读</button>

          <!-- 外观设置浮层（收拢字号与三套主题，减少顶栏视觉噪点） -->
          <div class="toolbar-popover-anchor">
            <button class="btn btn-sm btn-ghost" id="btn-appearance" title="调整字号与阅读主题">Aa</button>
            <div class="toolbar-dropdown hidden" id="appearance-dropdown">
              <div class="dropdown-row">
                <span>字号</span>
                <div style="display:flex;align-items:center;gap:6px;">
                  <button class="btn btn-sm btn-secondary" id="btn-font-dec">A-</button>
                  <span id="font-size-label" style="font-size:12px;min-width:34px;text-align:center;">${state.fontSize}px</span>
                  <button class="btn btn-sm btn-secondary" id="btn-font-inc">A+</button>
                </div>
              </div>
              <div class="dropdown-row">
                <span>双语排版</span>
                <div class="view-toggle" id="bilingual-layout-toggle">
                  <button type="button" class="view-toggle-btn ${state.bilingualLayout === "stack" ? "active" : ""}" data-bl="stack">上下</button>
                  <button type="button" class="view-toggle-btn ${state.bilingualLayout === "split" ? "active" : ""}" data-bl="split">左右分栏</button>
                </div>
              </div>
              <div class="dropdown-row">
                <span>主题</span>
                <div class="theme-dots">
                  <span class="theme-dot day" data-set-theme="day" title="日间白"></span>
                  <span class="theme-dot sepia" data-set-theme="sepia" title="护眼纸张"></span>
                  <span class="theme-dot night" data-set-theme="night" title="暗夜模式"></span>
                </div>
              </div>
            </div>
          </div>

          <!-- 二级更多功能菜单（难词预习 / 防剧透 / 预缓存 / 精读侧栏） -->
          <div class="toolbar-popover-anchor">
            <button class="btn btn-sm btn-secondary" id="btn-more-menu" title="更多精读工具">···</button>
            <div class="toolbar-dropdown hidden" id="more-dropdown">
              <button type="button" class="dropdown-menu-btn" id="btn-add-page-bookmark">
                <span>🔖 添加当前${isPdf ? "页" : "章"}书签</span>
              </button>
              <button type="button" class="dropdown-menu-btn" id="btn-vocab-preview">
                <span>🎯 本章考纲难词预习</span>
                <span class="badge">0ms</span>
              </button>
              <button type="button" class="dropdown-menu-btn" id="btn-toggle-blur">
                <span>🙈 双语防剧透模糊</span>
                <span id="blur-state-badge" class="badge">${state.blurMode ? "开" : "关"}</span>
              </button>
              ${
                app.user
                  ? `<button type="button" class="dropdown-menu-btn" id="btn-pretranslate"><span>⚡ 预缓存本章译文</span></button>`
                  : ""
              }
              ${
                isPdf && app.user
                  ? `<button type="button" class="dropdown-menu-btn" id="btn-reparse-pdf"><span>🔧 修复 OCR 断词并刷新正文</span></button>`
                  : ""
              }
              <button type="button" class="dropdown-menu-btn" id="btn-toggle-inspector">
                <span>📝 打开精读笔记侧栏</span>
              </button>
              <hr style="border:none;border-top:1px solid var(--border-color);margin:2px 0;" />
              <button type="button" class="dropdown-menu-btn" id="btn-export-ch-epub">
                <span>📥 导出本章双语 EPUB</span>
              </button>
              <button type="button" class="dropdown-menu-btn" id="btn-export-bi-epub">
                <span>📚 导出全书双语 EPUB</span>
              </button>
              <button type="button" class="dropdown-menu-btn" id="btn-export-bi-html">
                <span>📄 导出本章双语 HTML</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- 极细 2px 实时阅读滚动进度条 -->
      <div class="reader-progress-track"><div class="reader-progress-fill" id="reader-progress-fill"></div></div>

      <div class="reader-workspace">
        <div class="toc-backdrop hidden" id="toc-backdrop"></div>
        <aside class="reader-toc ${window.innerWidth <= 1080 ? "collapsed" : ""}" id="reader-toc">
          <div class="toc-header">
            <div class="toc-tabs" id="toc-tabs">
              <button type="button" class="toc-tab-btn active" data-toc-tab="chapters">目录</button>
              <button type="button" class="toc-tab-btn" data-toc-tab="bookmarks">🔖 书签 (<span id="bm-count">${state.bookmarks.length}</span>)</button>
            </div>
            <button type="button" class="icon-btn" id="btn-close-toc" aria-label="关闭目录">✕</button>
          </div>
          <div id="toc-list">
            ${state.chapters
              .map(
                (c) => `
              <button class="toc-item ${c.chapter_index === state.chapterIndex ? "active" : ""}" data-toc-idx="${c.chapter_index}">
                ${escapeHtml(c.title)}
              </button>
            `
              )
              .join("")}
          </div>
          <div id="bookmark-panel" class="hidden">
            <button type="button" class="btn btn-sm btn-primary" id="btn-bm-add-current" style="width:100%;margin-bottom:10px;">
              ＋ 收藏当前${isPdf ? "页" : "章"}为书签
            </button>
            <div id="bookmark-list"></div>
          </div>
        </aside>

        <section class="reader-content-wrap">
          <div id="reader-stage"></div>
          <div class="chapter-pager">
            <button class="btn btn-secondary" id="btn-prev-chap">← 上一${isPdf ? "页" : "章"}</button>
            <span id="pager-indicator" style="font-size:13px;color:var(--text-muted);"></span>
            <button class="btn btn-primary" id="btn-next-chap">下一${isPdf ? "页" : "章"} →</button>
          </div>
        </section>

        <aside class="reader-inspector collapsed" id="reader-inspector">
          <div class="inspector-header">
            <strong>句译与重点例句</strong>
            <button class="icon-btn" id="btn-close-inspector" aria-label="关闭">✕</button>
          </div>
          <div id="inspector-body">
            <p style="font-size:13.5px;color:var(--text-muted);">
              鼠标悬停任意句子点「译」、按住 <strong>Alt + 点击句子</strong>，或划选任意一段文字，即可在此查看地道译文、语法拆解并收藏到重点例句库。
            </p>
          </div>
        </aside>
      </div>
    </div>

    <div class="word-popover hidden" id="word-popover"></div>
    <button class="selection-fab hidden" id="selection-fab" type="button">翻译选中句子</button>

    <!-- 底部悬浮逐句连读播放条 -->
    <div class="tts-player-bar hidden" id="tts-player-bar">
      <button class="btn btn-sm btn-ghost" id="tts-prev" title="上一句">⏮</button>
      <button class="btn btn-sm btn-primary" id="tts-play-pause">▶ 播放</button>
      <button class="btn btn-sm btn-ghost" id="tts-next" title="下一句">⏭</button>
      <select id="tts-rate" class="select" style="height:28px;padding:0 6px;font-size:12px;">
        <option value="0.75" ${state.tts.rate === 0.75 ? "selected" : ""}>0.75x</option>
        <option value="1" ${state.tts.rate === 1 ? "selected" : ""}>1.0x</option>
        <option value="1.25" ${state.tts.rate === 1.25 ? "selected" : ""}>1.25x</option>
        <option value="1.5" ${state.tts.rate === 1.5 ? "selected" : ""}>1.5x</option>
      </select>
      <span class="tts-progress-text" id="tts-progress">0 / 0 句</span>
      <button class="icon-btn" id="tts-close" title="关闭播放条">✕</button>
    </div>
  `;

  const stageEl = container.querySelector("#reader-stage");
  const readerShellEl = container.querySelector(".reader-shell");
  const readerToolbarEl = container.querySelector(".reader-toolbar");
  const clickModeToggleEl = container.querySelector("#click-mode-toggle");
  const tocEl = container.querySelector("#reader-toc");
  const tocBackdropEl = container.querySelector("#toc-backdrop");
  const tocListEl = container.querySelector("#toc-list");
  const bookmarkPanelEl = container.querySelector("#bookmark-panel");
  const bookmarkListEl = container.querySelector("#bookmark-list");
  const bmCountEl = container.querySelector("#bm-count");
  const inspectorEl = container.querySelector("#reader-inspector");
  const inspectorBodyEl = container.querySelector("#inspector-body");
  const popoverEl = container.querySelector("#word-popover");
  const selectionFab = container.querySelector("#selection-fab");
  const bilingualBtn = container.querySelector("#btn-toggle-bilingual");
  const blurBtn = container.querySelector("#btn-toggle-blur");
  const blurBadge = container.querySelector("#blur-state-badge");
  const appearanceBtn = container.querySelector("#btn-appearance");
  const appearanceDrop = container.querySelector("#appearance-dropdown");
  const moreBtn = container.querySelector("#btn-more-menu");
  const moreDrop = container.querySelector("#more-dropdown");
  const progressFill = container.querySelector("#reader-progress-fill");
  const fontSizeLabel = container.querySelector("#font-size-label");
  const pdfModeBtn = container.querySelector("#btn-toggle-pdf-mode");
  const ttsBar = container.querySelector("#tts-player-bar");
  const ttsPlayBtn = container.querySelector("#tts-play-pause");
  const ttsProgressEl = container.querySelector("#tts-progress");

  function syncToolbarHeight() {
    if (!readerShellEl || !readerToolbarEl) return;
    const h = Math.ceil(readerToolbarEl.getBoundingClientRect().height || 52);
    readerShellEl.style.setProperty("--reader-toolbar-h", `${h}px`);
    const topNav = document.querySelector(".top-nav");
    if (topNav) {
      const navH = Math.ceil(topNav.getBoundingClientRect().height || 58);
      readerShellEl.style.setProperty("--nav-height", `${navH}px`);
    }
  }

  function syncPdfToolbarState() {
    const inPdfOriginal = isPdf && state.pdfViewMode === "original";
    clickModeToggleEl?.classList.toggle("hidden", inPdfOriginal);
    if (pdfModeBtn) {
      pdfModeBtn.textContent = inPdfOriginal ? "流式阅读" : "PDF 原版";
    }
    syncToolbarHeight();
  }

  function renderBookmarksList() {
    if (bmCountEl) bmCountEl.textContent = String(state.bookmarks.length);
    if (!bookmarkListEl) return;
    if (state.bookmarks.length === 0) {
      bookmarkListEl.innerHTML = `<div style="font-size:12.5px;color:var(--text-muted);padding:12px 6px;line-height:1.6;">暂无书签或批注。点击上方按钮收藏当前页，或在 PDF 框选 / 划句精读栏中点击「🖍 存为高亮批注」。</div>`;
      return;
    }
    bookmarkListEl.innerHTML = state.bookmarks
      .map((bm) => {
        const loc = isPdf ? `第 ${(bm.page_number || bm.chapter_index + 1)} 页` : `第 ${bm.chapter_index + 1} 章`;
        const isHl = bm.kind === "highlight";
        const colorCls = ["amber", "green", "blue"].includes(bm.color) ? bm.color : "amber";
        return `
          <div class="bm-item" data-bm-jump="${bm.chapter_index}">
            <div class="bm-item-head">
              <span class="bm-loc"><span class="bm-dot dot-${colorCls}"></span>${isHl ? "🖍 批注" : "🔖 书签"} · ${loc}</span>
              <button type="button" class="icon-btn bm-del-btn" data-bm-del="${bm.id}" title="删除">✕</button>
            </div>
            ${bm.quote ? `<div class="bm-quote">“${escapeHtml(bm.quote.slice(0, 90))}${bm.quote.length > 90 ? "…" : ""}”</div>` : ""}
            ${bm.note ? `<div class="bm-note">${escapeHtml(bm.note)}</div>` : ""}
          </div>
        `;
      })
      .join("");
  }

  async function refreshBookmarks() {
    if (!app.user) return;
    try {
      const res = await api.listBookmarks(state.book.id);
      state.bookmarks = res.items || [];
      renderBookmarksList();
    } catch {
      // 忽略
    }
  }

  async function addQuickPageBookmark() {
    if (!app.user) {
      showToast("请先登录账号后再保存书签", "info");
      app.openAuthModal("login");
      return;
    }
    const chapMeta = state.chapters[state.chapterIndex];
    const pageNum = (chapMeta && chapMeta.page_number) || state.chapterIndex + 1;
    const defaultLabel = chapMeta?.title || (isPdf ? `第 ${pageNum} 页` : `第 ${state.chapterIndex + 1} 章`);
    openModal(
      `添加${isPdf ? "页" : "章"}书签（${defaultLabel}）`,
      `
        <form id="add-bm-form">
          <div class="form-group">
            <label>书签备注（可选）</label>
            <input type="text" name="note" class="input" placeholder="例如：重要考点 / 明天从这里继续精读" autofocus />
          </div>
          <div class="form-group">
            <label>标记颜色</label>
            <div class="hl-color-picker">
              <label class="hl-color-opt"><input type="radio" name="color" value="amber" checked /><span class="bm-dot dot-amber"></span> 琥珀黄</label>
              <label class="hl-color-opt"><input type="radio" name="color" value="green" /><span class="bm-dot dot-green"></span> 荧光绿</label>
              <label class="hl-color-opt"><input type="radio" name="color" value="blue" /><span class="bm-dot dot-blue"></span> 天空蓝</label>
            </div>
          </div>
          <div style="display:flex;justify-content:flex-end;gap:8px;">
            <button type="button" class="btn btn-secondary" id="bm-cancel">取消</button>
            <button type="submit" class="btn btn-primary">保存书签</button>
          </div>
        </form>
      `,
      (bodyEl) => {
        bodyEl.querySelector("#bm-cancel").addEventListener("click", closeModal);
        bodyEl.querySelector("#add-bm-form").addEventListener("submit", async (e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          try {
            await api.createBookmark(state.book.id, {
              chapter_index: state.chapterIndex,
              page_number: isPdf ? pageNum : 0,
              kind: "bookmark",
              quote: defaultLabel,
              note: String(fd.get("note") || "").trim(),
              color: String(fd.get("color") || "amber"),
              rect_json: "",
            });
            closeModal();
            await refreshBookmarks();
            showToast("书签已保存", "success");
          } catch (err) {
            showToast(err.message, "error");
          }
        });
      }
    );
  }

  renderBookmarksList();

  function setTocOpen(open) {
    tocEl.classList.toggle("collapsed", !open);
    if (tocBackdropEl) {
      tocBackdropEl.classList.toggle("hidden", !open || window.innerWidth > 1080);
    }
  }

  function setTtsBarOpen(open) {
    state.tts.open = open;
    ttsBar.classList.toggle("hidden", !open);
    document.body.classList.toggle("has-tts-bar", open);
    if (!open) stopTts();
  }

  syncPdfToolbarState();
  let toolbarResizeObserver = null;
  if (typeof ResizeObserver !== "undefined" && readerToolbarEl) {
    toolbarResizeObserver = new ResizeObserver(syncToolbarHeight);
    toolbarResizeObserver.observe(readerToolbarEl);
  }
  const onWindowResize = () => {
    syncToolbarHeight();
    if (tocBackdropEl && window.innerWidth > 1080) {
      tocBackdropEl.classList.add("hidden");
    }
  };
  window.addEventListener("resize", onWindowResize);

  function syncThemeDots() {
    const cur = document.body.getAttribute("data-theme") || "day";
    container.querySelectorAll(".theme-dot").forEach((d) => {
      d.classList.toggle("active", d.getAttribute("data-set-theme") === cur);
    });
  }
  syncThemeDots();

  function closeWordPopover() {
    popoverEl.classList.add("hidden");
  }

  function hideSelectionFab() {
    selectionFab.classList.add("hidden");
  }

  // ============== 逐句连读播放控制器 ==============
  function stopTts() {
    state.tts.playing = false;
    state.tts.token += 1;
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    ttsPlayBtn.textContent = "▶ 播放";
    stageEl.querySelectorAll(".r-sentence.tts-speaking").forEach((el) => el.classList.remove("tts-speaking"));
  }

  function syncTtsSentencesFromChapter(chapter) {
    const list = [];
    (chapter?.paragraphs || []).forEach((p) => {
      (p.sentences || []).forEach((s) => list.push(s));
    });
    state.tts.sentences = list;
    state.tts.index = 0;
    ttsProgressEl.textContent = list.length > 0 ? `1 / ${list.length} 句` : "0 / 0 句";
  }

  function speakSentenceAt(idx) {
    const list = state.tts.sentences;
    if (!("speechSynthesis" in window)) {
      showToast("当前浏览器不支持语音合成朗读", "error");
      return;
    }
    if (!list.length) return;
    if (idx < 0) idx = 0;
    if (idx >= list.length) {
      stopTts();
      showToast("本章已连读完毕", "success");
      return;
    }

    state.tts.index = idx;
    state.tts.playing = true;
    const currentToken = ++state.tts.token;
    ttsPlayBtn.textContent = "⏸ 暂停";
    ttsProgressEl.textContent = `${idx + 1} / ${list.length} 句`;

    const sent = list[idx];
    stageEl.querySelectorAll(".r-sentence.tts-speaking").forEach((el) => el.classList.remove("tts-speaking"));
    const domSent = stageEl.querySelector(`.r-sentence[data-sent-idx="${sent.index}"]`);
    if (domSent) {
      domSent.classList.add("tts-speaking");
      domSent.scrollIntoView({ behavior: "smooth", block: "center" });
    }

    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(sent.text);
    utter.lang = state.book.source_lang === "en" ? "en-US" : state.book.source_lang || "en-US";
    utter.rate = state.tts.rate;
    utter.onend = () => {
      if (state.tts.playing && state.tts.token === currentToken) {
        speakSentenceAt(idx + 1);
      }
    };
    utter.onerror = () => {
      if (state.tts.token === currentToken) stopTts();
    };
    window.speechSynthesis.speak(utter);
  }

  function updateHighlightInDom(word, lemma, level = "new") {
    const targets = new Set([normalizeWord(word).toLowerCase(), (lemma || simpleLemma(word)).toLowerCase()]);
    container.querySelectorAll(".r-word, .pdf-word-hit").forEach((el) => {
      const w = normalizeWord(el.getAttribute("data-word") || "").toLowerCase();
      if (targets.has(w) || targets.has(simpleLemma(w))) {
        el.classList.remove("vocab-new", "vocab-learning", "vocab-mastered");
        el.classList.add("is-saved-vocab", `vocab-${level}`);
      }
    });
  }

  // ============== 点词浮窗（0ms 离线词典 + 考纲徽章 + 跨书生词重逢 + AI 深析） ==============
  async function handleWordClick({ word, contextSentence, sentenceIndex, anchorRect, forceAi = false }) {
    hideSelectionFab();
    const cleanWord = normalizeWord(word);
    if (!cleanWord) return;

    const targetLang = app.targetLang;
    const localLevel = getWordMasteryLevel(cleanWord, state.savedWordLevels);

    popoverEl.innerHTML = `
      <div class="word-popover-head">
        <span class="word-popover-title">${escapeHtml(cleanWord)}</span>
        <button class="icon-btn" id="pop-close">✕</button>
      </div>
      <div style="font-size:13px;color:var(--text-muted);">${forceAi ? "正在调用大模型结合原句深度解析..." : "正在查询释义..."}</div>
    `;
    positionPopover(popoverEl, anchorRect);
    popoverEl.classList.remove("hidden");
    popoverEl.querySelector("#pop-close")?.addEventListener("click", closeWordPopover);

    try {
      const res = await api.lookupWord({
        word: cleanWord,
        context_sentence: contextSentence || "",
        source_lang: state.book.source_lang || "en",
        target_lang: targetLang,
        force_ai: forceAi,
      });

      const savedRec = res.saved_record;
      const glossaryHit = res.glossary_match;
      const isKnown = Boolean(res.is_known);
      const isSaved = Boolean(savedRec) || Boolean(localLevel);
      const examTags = splitTags(res.exam_tags || []);
      const engineLabel = formatEngineLabel(res.engine, res.cached);
      const cleanMeaning = formatDictMeaning(res.context_meaning || res.translation, res.pos);
      const cleanBaseTrans = formatDictMeaning(res.translation, res.pos);

      const ocrFixHtml = res.ocr_corrected_from
        ? `<div class="ocr-fix-banner">🔍 已自动纠正扫描错字：<code>${escapeHtml(res.ocr_corrected_from)}</code> → <strong>${escapeHtml(res.word)}</strong></div>`
        : "";

      const glossaryHtml = glossaryHit
        ? `
          <div class="glossary-badge-box">
            <div class="glossary-badge-title">🔬 专业术语库（${escapeHtml(glossaryHit.domain || "通用")}）</div>
            <div><strong>${escapeHtml(glossaryHit.translation)}</strong>${glossaryHit.note ? ` · ${escapeHtml(glossaryHit.note)}` : ""}</div>
          </div>
        `
        : "";

      // 跨书生词重逢提示卡片
      let reunionHtml = "";
      if (savedRec) {
        const masteryText =
          savedRec.mastery_level === "mastered"
            ? "✓ 已掌握"
            : savedRec.mastery_level === "learning"
            ? "巩固中"
            : `已复习 ${savedRec.repetitions} 次`;
        const fromOtherBook = savedRec.book_title && savedRec.book_id !== state.book.id;
        reunionHtml = `
          <div class="reunion-card">
            <div class="reunion-head">
              <span>📖 ${fromOtherBook ? `跨书重逢：曾在《${escapeHtml(savedRec.book_title)}》收录` : "已在生词本中"}</span>
              <span>${masteryText}</span>
            </div>
            ${savedRec.source_sentence ? `<div class="reunion-quote">“${escapeHtml(savedRec.source_sentence.slice(0, 120))}”</div>` : ""}
            ${savedRec.note ? `<div style="color:var(--text-secondary);">笔记：${escapeHtml(savedRec.note)}</div>` : ""}
          </div>
        `;
      }

      popoverEl.innerHTML = `
        <div class="word-popover-head">
          <div style="display:flex;align-items:baseline;gap:6px;flex-wrap:wrap;min-width:0;">
            <span class="word-popover-title" id="pop-word-title" title="点击修改单词重查">${escapeHtml(res.word)}</span>
            <button class="icon-btn" id="pop-edit-word" title="扫描词有误？点击手改单词重新查询" style="font-size:12px;">✎</button>
            ${res.phonetic ? `<span class="vocab-phonetic">${escapeHtml(res.phonetic)}</span>` : ""}
            ${res.pos ? `<span class="badge">${escapeHtml(res.pos)}</span>` : ""}
          </div>
          <div style="display:flex;align-items:center;gap:4px;flex-shrink:0;">
            <button class="icon-btn" id="pop-speak" title="朗读发音">🔊</button>
            <button class="icon-btn" id="pop-close" title="关闭">✕</button>
          </div>
        </div>
        <form id="pop-edit-form" class="word-edit-form hidden">
          <input type="text" id="pop-edit-input" class="input" style="height:30px;font-size:13px;flex:1;" value="${escapeHtml(res.word)}" autocomplete="off" spellcheck="false" />
          <button type="submit" class="btn btn-sm btn-primary">重查</button>
        </form>
        ${ocrFixHtml}

        ${
          examTags.length > 0
            ? `<div class="exam-tags-row">${examTags.map((t) => `<span class="exam-tag">${escapeHtml(t)}</span>`).join("")}</div>`
            : ""
        }

        ${glossaryHtml}
        <div class="word-popover-meaning">${escapeHtml(cleanMeaning)}</div>
        ${
          cleanBaseTrans && cleanMeaning && cleanBaseTrans !== cleanMeaning
            ? `<div style="font-size:12.5px;color:var(--text-muted);">基本义：${escapeHtml(cleanBaseTrans)}</div>`
            : ""
        }
        ${res.tip ? `<div class="word-popover-tip">${escapeHtml(res.tip)}</div>` : ""}
        ${reunionHtml}
        ${res.warning ? `<div class="word-popover-warn">${escapeHtml(res.warning)}</div>` : ""}

        <div style="display:flex;align-items:center;justify-content:space-between;gap:5px;flex-wrap:wrap;padding-top:4px;">
          <span style="font-size:11px;color:var(--text-muted);">${escapeHtml(engineLabel)}</span>
          <div style="display:flex;gap:4px;flex-wrap:wrap;">
            <button class="btn btn-sm btn-ghost" id="pop-concordance" title="搜遍书架所有书里包含该词的真实句子">🔍 例句</button>
            ${
              contextSentence
                ? `<button class="btn btn-sm btn-ghost" id="pop-translate-sent" title="在原文正下方展开此单词所在整句的译文">译整句</button>`
                : ""
            }
            ${
              res.can_ai_deep_analyze && !forceAi
                ? `<button class="btn btn-sm btn-ghost" id="pop-ai-deep" title="调用已配置的大模型结合原句深度解析">✨ AI深析</button>`
                : ""
            }
            <button class="btn btn-sm ${isKnown ? "btn-secondary" : "btn-ghost"}" id="pop-toggle-known" title="标记为已认识词汇（自动隐藏高亮并计入词汇量）">
              ${isKnown ? "✓ 已认识" : "标已知"}
            </button>
            <button class="btn btn-sm ${isSaved ? "btn-secondary" : "btn-primary"}" id="pop-save-vocab">
              ${isSaved ? "✓ 更新生词" : "+ 生词本"}
            </button>
          </div>
        </div>
      `;
      positionPopover(popoverEl, anchorRect);

      popoverEl.querySelector("#pop-close")?.addEventListener("click", closeWordPopover);
      const toggleEditWord = () => {
        const ef = popoverEl.querySelector("#pop-edit-form");
        const ei = popoverEl.querySelector("#pop-edit-input");
        if (!ef || !ei) return;
        ef.classList.toggle("hidden");
        if (!ef.classList.contains("hidden")) {
          ei.focus();
          ei.select();
        }
      };
      popoverEl.querySelector("#pop-edit-word")?.addEventListener("click", toggleEditWord);
      popoverEl.querySelector("#pop-word-title")?.addEventListener("click", toggleEditWord);
      popoverEl.querySelector("#pop-edit-form")?.addEventListener("submit", (ev) => {
        ev.preventDefault();
        const manualWord = (popoverEl.querySelector("#pop-edit-input")?.value || "").trim();
        if (manualWord) {
          handleWordClick({ word: manualWord, contextSentence, sentenceIndex, anchorRect, forceAi: false });
        }
      });
      popoverEl.querySelector("#pop-speak")?.addEventListener("click", () => {
        speakText(res.word, state.book.source_lang || "en", res.audio_url || "");
      });
      popoverEl.querySelector("#pop-concordance")?.addEventListener("click", () => {
        closeWordPopover();
        app.openConcordanceModal(res.lemma || res.word);
      });
      popoverEl.querySelector("#pop-toggle-known")?.addEventListener("click", async (e) => {
        if (!app.user) {
          showToast("请先登录账号后再记录已知词汇量", "info");
          app.openAuthModal("login");
          return;
        }
        const btn = e.currentTarget;
        const nextKnown = btn.textContent.includes("标已知");
        try {
          const kRes = await api.toggleKnownWord({
            word: res.word,
            lemma: res.lemma || simpleLemma(res.word),
            known: nextKnown,
          });
          btn.textContent = kRes.known ? "✓ 已认识" : "标已知";
          if (kRes.known) {
            state.savedWordLevels.set(res.word.toLowerCase(), "mastered");
            state.savedWordLevels.set((res.lemma || simpleLemma(res.word)).toLowerCase(), "mastered");
            updateHighlightInDom(res.word, res.lemma, "mastered");
          }
          showToast(
            kRes.known ? `已标为已知词（累计已认识 ${kRes.known_count} 词）` : "已取消已知标记",
            "success"
          );
        } catch (err) {
          showToast(err.message, "error");
        }
      });
      popoverEl.querySelector("#pop-translate-sent")?.addEventListener("click", () => {
        closeWordPopover();
        const sentEl = stageEl.querySelector(`.r-sentence[data-sent-idx="${sentenceIndex}"]`);
        if (sentEl) {
          const paraEl = sentEl.closest(".reader-paragraph");
          if (paraEl) {
            toggleInlineSentenceCard({
              paraEl,
              sentSpan: sentEl,
              text: contextSentence,
              sentenceIndex,
              forceOpen: true,
            });
            return;
          }
        }
        handleSentenceTranslate({ text: contextSentence, sentenceIndex });
      });
      popoverEl.querySelector("#pop-ai-deep")?.addEventListener("click", () => {
        handleWordClick({ word: cleanWord, contextSentence, sentenceIndex, anchorRect, forceAi: true });
      });

      popoverEl.querySelector("#pop-save-vocab")?.addEventListener("click", async (e) => {
        if (!app.user) {
          showToast("请先登录账号后再加入生词本", "info");
          app.openAuthModal("login");
          return;
        }
        const btn = e.currentTarget;
        btn.disabled = true;
        try {
          const savedRes = await api.saveVocab({
            word: res.word,
            lemma: res.lemma || simpleLemma(res.word),
            phonetic: res.phonetic || "",
            audio_url: res.audio_url || "",
            pos: res.pos || "",
            translation: res.translation || "",
            context_meaning: res.context_meaning || res.translation || "",
            source_sentence: contextSentence || "",
            target_lang: targetLang,
            book_id: state.book.id,
            book_title: state.book.title,
            chapter_index: state.chapterIndex,
            sentence_index: sentenceIndex || 0,
            tags: examTags.slice(0, 2).join(","),
          });
          const reps = Number(savedRes.item?.repetitions || 0);
          const lvl = reps >= 3 ? "mastered" : reps === 2 ? "learning" : "new";
          state.savedWordLevels.set(res.word.toLowerCase(), lvl);
          state.savedWordLevels.set((res.lemma || simpleLemma(res.word)).toLowerCase(), lvl);
          updateHighlightInDom(res.word, res.lemma, lvl);
          btn.textContent = "✓ 已加入生词本";
          btn.classList.remove("btn-primary");
          btn.classList.add("btn-secondary");
          showToast(`已收录生词「${res.word}」`, "success");
          app.refreshDueBadge();
        } catch (err) {
          showToast(err.message, "error");
        } finally {
          btn.disabled = false;
        }
      });
    } catch (err) {
      popoverEl.innerHTML = `
        <div class="word-popover-head">
          <span class="word-popover-title">${escapeHtml(cleanWord)}</span>
          <button class="icon-btn" id="pop-close">✕</button>
        </div>
        <div class="word-popover-warn">查词失败：${escapeHtml(err.message)}</div>
      `;
      popoverEl.querySelector("#pop-close")?.addEventListener("click", closeWordPopover);
      const toggleEditWord = () => {
        const ef = popoverEl.querySelector("#pop-edit-form");
        const ei = popoverEl.querySelector("#pop-edit-input");
        if (!ef || !ei) return;
        ef.classList.toggle("hidden");
        if (!ef.classList.contains("hidden")) {
          ei.focus();
          ei.select();
        }
      };
      popoverEl.querySelector("#pop-edit-word")?.addEventListener("click", toggleEditWord);
      popoverEl.querySelector("#pop-word-title")?.addEventListener("click", toggleEditWord);
      popoverEl.querySelector("#pop-edit-form")?.addEventListener("submit", (ev) => {
        ev.preventDefault();
        const manualWord = (popoverEl.querySelector("#pop-edit-input")?.value || "").trim();
        if (manualWord) {
          handleWordClick({ word: manualWord, contextSentence, sentenceIndex, anchorRect, forceAi: false });
        }
      });
    }
  }

  // ============== 原地行内句译卡片（视线零跳跃，点一下展开，再点收起） ==============
  async function toggleInlineSentenceCard({ paraEl, sentSpan, text, sentenceIndex, forceOpen = false }) {
    const cleanText = String(text || "").trim();
    if (!cleanText || !paraEl) return;
    closeWordPopover();
    hideSelectionFab();

    const paraIdx = Number(paraEl.getAttribute("data-para-idx"));
    const existingCard = paraEl.querySelector(".inline-sent-card");
    const isSameOpen = state.openInlineSent.get(paraIdx) === sentenceIndex && existingCard;

    if (isSameOpen && !forceOpen) {
      existingCard.remove();
      state.openInlineSent.delete(paraIdx);
      sentSpan?.classList.remove("active-sentence");
      return;
    }

    // 高亮当前句
    stageEl.querySelectorAll(".r-sentence.active-sentence").forEach((s) => s.classList.remove("active-sentence"));
    sentSpan?.classList.add("active-sentence");
    state.openInlineSent.set(paraIdx, sentenceIndex);

    if (existingCard) existingCard.remove();

    const card = document.createElement("div");
    card.className = "inline-sent-card";
    card.innerHTML = `
      <div class="inline-sent-origin">${escapeHtml(cleanText)}</div>
      <div class="inline-sent-trans" style="color:var(--text-muted);font-size:13.5px;">正在翻译此句...</div>
    `;
    paraEl.appendChild(card);

    const cacheKey = `${app.targetLang}:${cleanText}`;
    let res = state.inlineSentCache.get(cacheKey);
    try {
      if (!res) {
        res = await api.translateSentence({
          text: cleanText,
          source_lang: state.book.source_lang || "en",
          target_lang: app.targetLang,
          detail: true,
        });
        state.inlineSentCache.set(cacheKey, res);
      }

      // 如果期间用户关掉了卡片或换了句，跳过渲染
      if (!card.isConnected) return;

      const hasGrammar = res.grammar_notes && !res.grammar_notes.startsWith("提示：");
      const gHits = res.glossary_hits || [];
      const gHitsHtml =
        gHits.length > 0
          ? `<div class="exam-tags-row">${gHits
              .map((g) => `<span class="exam-tag" style="background:rgba(124,58,237,0.12);color:#6d28d9;">🔬 ${escapeHtml(g.term)} → ${escapeHtml(g.translation)}</span>`)
              .join("")}</div>`
          : "";
      card.innerHTML = `
        <div class="inline-sent-origin">${escapeHtml(cleanText)}</div>
        <div class="inline-sent-trans">${escapeHtml(res.translation || "（暂无法获取译文）")}</div>
        ${gHitsHtml}
        ${hasGrammar ? `<div style="font-size:12.5px;color:var(--text-secondary);line-height:1.55;">💡 ${escapeHtml(res.grammar_notes)}</div>` : ""}
        <div class="inline-sent-actions">
          <span style="font-size:11px;color:var(--text-muted);">${escapeHtml(formatEngineLabel(res.engine, res.cached))}</span>
          <div class="inline-sent-btn-group">
            <button type="button" class="btn btn-sm btn-ghost" data-ic-speak>🔊 朗读</button>
            <button type="button" class="btn btn-sm btn-primary" data-ic-save>★ 收藏例句</button>
            <button type="button" class="btn btn-sm btn-secondary" data-ic-detail>📝 精读 / 笔记</button>
            <button type="button" class="btn btn-sm btn-ghost" data-ic-close>✕</button>
          </div>
        </div>
      `;

      card.querySelector("[data-ic-speak]").addEventListener("click", (e) => {
        e.stopPropagation();
        speakText(cleanText, state.book.source_lang || "en");
      });

      card.querySelector("[data-ic-save]").addEventListener("click", async (e) => {
        e.stopPropagation();
        if (!app.user) {
          showToast("请先登录账号后再收藏重点例句", "info");
          app.openAuthModal("login");
          return;
        }
        const btn = e.currentTarget;
        btn.disabled = true;
        try {
          await api.saveSentence({
            original_text: cleanText,
            translated_text: res.translation || "",
            target_lang: app.targetLang,
            grammar_notes: hasGrammar ? res.grammar_notes : "",
            tags: "",
            book_id: state.book.id,
            book_title: state.book.title,
            chapter_index: state.chapterIndex,
            sentence_index: sentenceIndex,
          });
          btn.textContent = "✓ 已收藏";
          btn.classList.remove("btn-primary");
          btn.classList.add("btn-secondary");
          showToast("已收藏到重点例句库", "success");
          app.refreshDueBadge();
        } catch (err) {
          showToast(err.message, "error");
        } finally {
          btn.disabled = false;
        }
      });

      card.querySelector("[data-ic-detail]").addEventListener("click", (e) => {
        e.stopPropagation();
        handleSentenceTranslate({ text: cleanText, sentenceIndex });
      });

      card.querySelector("[data-ic-close]").addEventListener("click", (e) => {
        e.stopPropagation();
        card.remove();
        state.openInlineSent.delete(paraIdx);
        sentSpan?.classList.remove("active-sentence");
      });
    } catch (err) {
      if (card.isConnected) {
        card.innerHTML = `<div class="word-popover-warn">翻译失败：${escapeHtml(err.message)}</div>`;
      }
    }
  }

  // ============== 右侧/底部句译解析栏 ==============
  async function handleSentenceTranslate({ text, sentenceIndex = 0, rect = null }) {
    const cleanText = String(text || "").trim();
    if (!cleanText) return;
    closeWordPopover();
    hideSelectionFab();

    inspectorEl.classList.remove("collapsed");
    inspectorBodyEl.innerHTML = `
      <div>
        <div class="inspector-section-label">原文</div>
        <blockquote class="quote-block">${escapeHtml(cleanText)}</blockquote>
      </div>
      <div style="font-size:13.5px;color:var(--text-muted);">正在生成译文与语法拆解...</div>
    `;

    try {
      const targetLang = app.targetLang;
      const res = await api.translateSentence({
        text: cleanText,
        source_lang: state.book.source_lang || "en",
        target_lang: targetLang,
        detail: true,
      });

      const keyPhrasesHtml =
        res.key_phrases && res.key_phrases.length > 0
          ? `
            <div>
              <div class="inspector-section-label">关键词组 / 亮点表达</div>
              <div class="phrase-chips">
                ${res.key_phrases.map((p) => `<div class="phrase-chip">${escapeHtml(p)}</div>`).join("")}
              </div>
            </div>
          `
          : "";

      inspectorBodyEl.innerHTML = `
        <div>
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
            <span class="inspector-section-label" style="margin:0;">原文</span>
            <button class="btn btn-sm btn-ghost" id="ins-speak-btn">🔊 朗读原句</button>
          </div>
          <blockquote class="quote-block">${escapeHtml(cleanText)}</blockquote>
        </div>

        <div>
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
            <span class="inspector-section-label" style="margin:0;">译文 (${escapeHtml(targetLang)})</span>
            <span style="font-size:11px;color:var(--text-muted);">${escapeHtml(formatEngineLabel(res.engine, res.cached))}</span>
          </div>
          <div class="inspector-translation">${escapeHtml(res.translation)}</div>
        </div>

        ${res.warning ? `<div class="word-popover-warn">${escapeHtml(res.warning)}</div>` : ""}
        ${keyPhrasesHtml}

        <div class="form-group" style="margin-bottom:6px;">
          <label>语法解析 / 我的笔记（可编辑后收藏）</label>
          <textarea id="ins-note-input" class="textarea">${escapeHtml(res.grammar_notes || "")}</textarea>
        </div>

        <div class="form-group" style="margin-bottom:10px;">
          <label>标签（逗号分隔，如 长难句, 学术写作）</label>
          <input type="text" id="ins-tags-input" class="input" placeholder="例如：好句, 语法重点" />
        </div>

        <div style="display:flex;flex-direction:column;gap:8px;">
          <button class="btn btn-primary" id="ins-save-sentence" style="width:100%;">★ 加入重点例句库</button>
          <div class="ins-highlight-row">
            <div class="hl-dots" id="ins-hl-colors" title="选择批注高亮颜色">
              <button type="button" class="hl-dot-btn dot-amber active" data-hl-color="amber" aria-label="黄色"></button>
              <button type="button" class="hl-dot-btn dot-green" data-hl-color="green" aria-label="绿色"></button>
              <button type="button" class="hl-dot-btn dot-blue" data-hl-color="blue" aria-label="蓝色"></button>
            </div>
            <button type="button" class="btn btn-sm btn-secondary" id="ins-save-highlight" style="flex:1;">🖍 存为高亮批注</button>
          </div>
        </div>
      `;

      let pickedHlColor = "amber";
      inspectorBodyEl.querySelector("#ins-hl-colors")?.addEventListener("click", (ev) => {
        const b = ev.target.closest("[data-hl-color]");
        if (!b) return;
        pickedHlColor = b.getAttribute("data-hl-color");
        inspectorBodyEl.querySelectorAll("#ins-hl-colors .hl-dot-btn").forEach((el) => {
          el.classList.toggle("active", el === b);
        });
      });

      inspectorBodyEl.querySelector("#ins-save-highlight")?.addEventListener("click", async (ev) => {
        if (!app.user) {
          showToast("请先登录账号后再保存高亮批注", "info");
          app.openAuthModal("login");
          return;
        }
        const btn = ev.currentTarget;
        btn.disabled = true;
        try {
          const chapMeta = state.chapters[state.chapterIndex];
          const pageNum = (chapMeta && chapMeta.page_number) || state.chapterIndex + 1;
          await api.createBookmark(state.book.id, {
            chapter_index: state.chapterIndex,
            page_number: isPdf ? pageNum : 0,
            kind: "highlight",
            quote: cleanText,
            note: inspectorBodyEl.querySelector("#ins-note-input")?.value?.trim() || res.translation || "",
            color: pickedHlColor,
            rect_json: rect ? JSON.stringify(rect) : "",
          });
          await refreshBookmarks();
          if (isPdf && state.pdfViewMode === "original" && rect) {
            // 立即在原版 PDF 页面上叠加新荧光高亮
            const overlay = stageEl.querySelector("#pdf-overlay-layer");
            if (overlay) {
              const div = document.createElement("div");
              div.className = `pdf-highlight-rect hl-${pickedHlColor}`;
              div.style.left = `${(rect.x0 * 100).toFixed(3)}%`;
              div.style.top = `${(rect.y0 * 100).toFixed(3)}%`;
              div.style.width = `${Math.max((rect.x1 - rect.x0) * 100, 1).toFixed(3)}%`;
              div.style.height = `${Math.max((rect.y1 - rect.y0) * 100, 1).toFixed(3)}%`;
              div.title = cleanText;
              overlay.prepend(div);
            }
          }
          btn.textContent = "✓ 已存为高亮批注";
          showToast("已保存为高亮批注（可在左侧「书签」栏随时回跳）", "success");
        } catch (err) {
          showToast(err.message, "error");
        } finally {
          btn.disabled = false;
        }
      });

      inspectorBodyEl.querySelector("#ins-speak-btn")?.addEventListener("click", () => {
        speakText(cleanText, state.book.source_lang || "en");
      });

      inspectorBodyEl.querySelector("#ins-save-sentence")?.addEventListener("click", async (e) => {
        if (!app.user) {
          showToast("请先登录账号后再收藏重点例句", "info");
          app.openAuthModal("login");
          return;
        }
        const btn = e.currentTarget;
        btn.disabled = true;
        try {
          await api.saveSentence({
            original_text: cleanText,
            translated_text: res.translation || "",
            target_lang: targetLang,
            grammar_notes: inspectorBodyEl.querySelector("#ins-note-input").value.trim(),
            tags: inspectorBodyEl.querySelector("#ins-tags-input").value.trim(),
            book_id: state.book.id,
            book_title: state.book.title,
            chapter_index: state.chapterIndex,
            sentence_index: sentenceIndex,
          });
          btn.textContent = "✓ 已加入重点例句库";
          showToast("已收藏到重点例句库", "success");
          app.refreshDueBadge();
        } catch (err) {
          showToast(err.message, "error");
        } finally {
          btn.disabled = false;
        }
      });
    } catch (err) {
      inspectorBodyEl.innerHTML = `<div class="word-popover-warn">翻译失败：${escapeHtml(err.message)}</div>`;
    }
  }

  // ============== 章节加载与流式排版 ==============
  async function loadChapter(chapterIdx) {
    stopTts();
    if (typeof state.pdfCleanup === "function") {
      state.pdfCleanup();
      state.pdfCleanup = null;
    }
    state.chapterIndex = chapterIdx;
    state.openInlineSent.clear();
    closeWordPopover();
    hideSelectionFab();
    if (progressFill) progressFill.style.width = "0%";

    container.querySelectorAll(".toc-item").forEach((item) => {
      item.classList.toggle("active", Number(item.getAttribute("data-toc-idx")) === chapterIdx);
    });
    const indicator = container.querySelector("#pager-indicator");
    indicator.textContent = `${chapterIdx + 1} / ${state.chapters.length}`;
    container.querySelector("#btn-prev-chap").disabled = chapterIdx <= 0;
    container.querySelector("#btn-next-chap").disabled = chapterIdx >= state.chapters.length - 1;

    if (app.user) {
      api.saveProgress(state.book.id, chapterIdx, 0).catch(() => {});
    }

    if (isPdf && state.pdfViewMode === "original" && state.jumpSentence === null) {
      syncPdfToolbarState();
      const chapMeta = state.chapters[chapterIdx];
      const pageNum = (chapMeta && chapMeta.page_number) || chapterIdx + 1;
      const pageHighlights = state.bookmarks.filter(
        (b) => b.kind === "highlight" && Number(b.chapter_index) === chapterIdx && b.rect_json
      );
      state.pdfCleanup = await renderPdfOriginalPage({
        container: stageEl,
        bookId: state.book.id,
        pageNumber: pageNum,
        totalPages: state.chapters.length,
        savedWordLevels: state.savedWordLevels,
        pageHighlights,
        onWordClick: (info) => handleWordClick(info),
        onBlockTranslate: handleSentenceTranslate,
        onPageChange: (targetIdx) => {
          if (targetIdx >= 0 && targetIdx < state.chapters.length && targetIdx !== state.chapterIndex) {
            loadChapter(targetIdx);
          }
        },
      });
      // 同时静默拉取章节句子用于听读播放条
      api.getChapter(state.book.id, chapterIdx).then((ch) => {
        state.currentChapter = ch;
        syncTtsSentencesFromChapter(ch);
      }).catch(() => {});
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }

    syncPdfToolbarState();

    stageEl.innerHTML = `<div class="reader-paper"><div class="empty-state">正在加载章节正文...</div></div>`;
    try {
      const chapter = await api.getChapter(state.book.id, chapterIdx);
      state.currentChapter = chapter;
      syncTtsSentencesFromChapter(chapter);
      renderFlowChapter(chapter);
      if (state.bilingualMode) {
        await fillBilingualTranslations(chapter);
      }

      if (state.jumpSentence !== null) {
        const targetEl = stageEl.querySelector(`[data-sent-idx="${state.jumpSentence}"]`);
        if (targetEl) {
          targetEl.scrollIntoView({ behavior: "smooth", block: "center" });
          targetEl.classList.add("jump-flash");
        }
        state.jumpSentence = null;
      } else if (state.initialScrollRatio > 0.02) {
        const ratio = Math.min(0.98, state.initialScrollRatio);
        state.initialScrollRatio = 0;
        setTimeout(() => {
          const docH = document.documentElement.scrollHeight - window.innerHeight;
          if (docH > 100) {
            window.scrollTo({ top: Math.round(docH * ratio), behavior: "smooth" });
          }
        }, 60);
      } else {
        window.scrollTo({ top: 0, behavior: "smooth" });
      }
    } catch (err) {
      stageEl.innerHTML = `<div class="reader-paper"><div class="empty-state">章节加载失败：${escapeHtml(err.message)}</div></div>`;
    }
  }

  function renderFlowChapter(chapter) {
    const blurCls = state.blurMode ? " is-blurred" : "";
    const normTitle = String(chapter.title || "").replace(/\s+/g, " ").trim().toLowerCase();
    const filteredParas = (chapter.paragraphs || []).filter((p, idx) => {
      // 消除第一章/各章首段 heading 与顶部大标题完全重复的问题
      if (idx === 0 && p.type === "heading") {
        const pNorm = String(p.text || "").replace(/\s+/g, " ").trim().toLowerCase();
        if (pNorm && pNorm === normTitle) return false;
      }
      return true;
    });
    const paragraphsHtml = filteredParas
      .map((p) => {
        const isHead = p.type === "heading";
        const sentsHtml = (p.sentences || [])
          .map((s) => {
            const wordsHtml = renderInteractiveSentenceHtml(s.text, state.savedWordLevels);
            return `<span class="r-sentence" data-sent-idx="${s.index}" data-sent-text="${escapeHtml(s.text)}">${wordsHtml}<span class="sentence-hover-actions"><button class="sentence-translate-trigger" type="button" data-translate-sent="${s.index}" title="精读翻译此句 (也可 Alt+点击句子)">译</button><button class="sentence-translate-trigger" type="button" data-speak-sent="${s.index}" title="从此句开始连读">读</button></span></span> `;
          })
          .join("");

        const cacheKey = `${chapter.chapter_index}:${app.targetLang}:${p.index}`;
        const cachedTrans = state.paragraphTranslations.get(cacheKey);
        const transBlock = state.bilingualMode
          ? `<div class="paragraph-translation${cachedTrans ? "" : " loading"}${blurCls}" data-para-trans="${p.index}" title="${state.blurMode ? "悬停或点击清晰查看译文" : ""}">
              <div class="blur-hint">🙈 防剧透已开启 · 悬停或点击查看译文</div>
              <div class="trans-text">${cachedTrans ? escapeHtml(cachedTrans) : "正在生成该段译文..."}</div>
            </div>`
          : "";

        return `
          <div class="reader-paragraph ${isHead ? "is-heading" : ""}" data-para-idx="${p.index}">
            <div class="paragraph-origin" style="font-size:${state.fontSize}px;">${sentsHtml}</div>
            ${transBlock}
          </div>
        `;
      })
      .join("");

    const splitCls = state.bilingualMode && state.bilingualLayout === "split" ? " bilingual-split" : "";
    const chStats = chapter.stats || {};
    const statsBadgeHtml = chStats.unique_words
      ? `<div class="chapter-vocab-stats">
          <span class="badge">本章 ${chStats.unique_words} 个不重复词</span>
          ${app.user ? `<span class="badge">已收生词 ${chStats.saved_count || 0}</span><span class="badge badge-public">已认识 ${chStats.known_count || 0}</span>` : ""}
        </div>`
      : "";

    stageEl.innerHTML = `
      <article class="reader-paper ${state.clickMode === "sentence" ? "sentence-click-mode" : ""}${splitCls}">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:20px;padding-bottom:12px;border-bottom:1px solid var(--border-color);">
          <div>
            <h2 class="chapter-heading" style="margin:0 0 6px;padding:0;border:none;">${escapeHtml(chapter.title)}</h2>
            ${statsBadgeHtml}
          </div>
          <span id="reader-mode-tip" style="font-size:12px;color:var(--text-muted);">
            ${
              state.clickMode === "sentence"
                ? "当前为「点句模式」：直接点击任意句子原地译文（再点收起）"
                : "当前为「点词模式」：点单词 0ms 查词 · 右键句子或切「点句」可原地译整句"
            }
          </span>
        </div>
        ${paragraphsHtml}
      </article>
    `;

    const paper = stageEl.querySelector(".reader-paper");

    // 右键点击任意句子：在任何模式下都可 1 键原地翻译整句
    paper.addEventListener("contextmenu", (e) => {
      const sentSpan = e.target.closest(".r-sentence");
      if (!sentSpan) return;
      e.preventDefault();
      e.stopPropagation();
      toggleInlineSentenceCard({
        paraEl: sentSpan.closest(".reader-paragraph"),
        sentSpan,
        text: sentSpan.getAttribute("data-sent-text"),
        sentenceIndex: Number(sentSpan.getAttribute("data-sent-idx")),
      });
    });

    paper.addEventListener("click", (e) => {
      // 点击行内句译卡片内部不冒泡到正文
      if (e.target.closest(".inline-sent-card")) return;

      // 点击模糊译文切换持久显影
      const transBox = e.target.closest(".paragraph-translation.is-blurred");
      if (transBox) {
        transBox.classList.toggle("revealed");
        return;
      }

      const sentBtn = e.target.closest("[data-translate-sent]");
      if (sentBtn) {
        e.stopPropagation();
        const sentSpan = sentBtn.closest(".r-sentence");
        toggleInlineSentenceCard({
          paraEl: sentSpan.closest(".reader-paragraph"),
          sentSpan,
          text: sentSpan.getAttribute("data-sent-text"),
          sentenceIndex: Number(sentSpan.getAttribute("data-sent-idx")),
        });
        return;
      }

      const speakBtn = e.target.closest("[data-speak-sent]");
      if (speakBtn) {
        e.stopPropagation();
        const sIdx = Number(speakBtn.getAttribute("data-speak-sent"));
        const pos = state.tts.sentences.findIndex((s) => s.index === sIdx);
        setTtsBarOpen(true);
        speakSentenceAt(pos >= 0 ? pos : 0);
        return;
      }

      // 「点句模式」或按住 Alt 点击任意句子：直接原地展开/收起整句译文
      if (state.clickMode === "sentence" || e.altKey) {
        const sel = window.getSelection();
        if (sel && sel.toString().trim().length > 2) return;
        const sentSpan = e.target.closest(".r-sentence");
        if (sentSpan) {
          e.preventDefault();
          e.stopPropagation();
          toggleInlineSentenceCard({
            paraEl: sentSpan.closest(".reader-paragraph"),
            sentSpan,
            text: sentSpan.getAttribute("data-sent-text"),
            sentenceIndex: Number(sentSpan.getAttribute("data-sent-idx")),
          });
          return;
        }
      }

      const wordEl = e.target.closest(".r-word");
      if (wordEl) {
        const sel = window.getSelection();
        if (sel && sel.toString().trim().includes(" ")) return;
        if (sel && !sel.isCollapsed) {
          try { sel.removeAllRanges(); } catch {}
        }

        e.stopPropagation();
        const sentSpan = wordEl.closest(".r-sentence");
        handleWordClick({
          word: wordEl.getAttribute("data-word"),
          contextSentence: sentSpan ? sentSpan.getAttribute("data-sent-text") : "",
          sentenceIndex: sentSpan ? Number(sentSpan.getAttribute("data-sent-idx")) : 0,
          anchorRect: wordEl.getBoundingClientRect(),
        });
      }
    });
  }

  async function fillBilingualTranslations(chapter) {
    const lang = app.targetLang;
    const paras = chapter.paragraphs || [];
    const pending = [];

    for (const p of paras) {
      const key = `${chapter.chapter_index}:${lang}:${p.index}`;
      if (!state.paragraphTranslations.has(key) && p.text.trim()) {
        pending.push(p);
      }
    }

    for (let i = 0; i < pending.length; i += 10) {
      const batch = pending.slice(i, i + 10);
      try {
        const res = await api.translateParagraphs({
          texts: batch.map((p) => p.text),
          source_lang: state.book.source_lang || "en",
          target_lang: lang,
        });
        (res.items || []).forEach((item, idx) => {
          const p = batch[idx];
          const key = `${chapter.chapter_index}:${lang}:${p.index}`;
          state.paragraphTranslations.set(key, item.translation || "");
          const el = stageEl.querySelector(`[data-para-trans="${p.index}"]`);
          if (el) {
            el.classList.remove("loading");
            const txtEl = el.querySelector(".trans-text");
            if (txtEl) txtEl.textContent = item.translation || "（译文为空）";
          }
        });
      } catch (err) {
        showToast(`双语翻译请求失败：${err.message}`, "error");
        break;
      }
    }
  }

  const onMouseUp = () => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) {
      hideSelectionFab();
      return;
    }
    let text = sel.toString().trim();
    if (!text || !stageEl.contains(sel.anchorNode)) {
      hideSelectionFab();
      return;
    }
    // 平板触屏整词吸附：若选区起止落在同一个 .r-word 单词节点内（比如误选到单个字母），自动补全为完整单词
    const anchorEl = sel.anchorNode?.nodeType === 3 ? sel.anchorNode.parentElement : sel.anchorNode;
    const focusEl = sel.focusNode?.nodeType === 3 ? sel.focusNode.parentElement : sel.focusNode;
    const anchorWord = anchorEl?.closest?.(".r-word");
    const focusWord = focusEl?.closest?.(".r-word");
    if (anchorWord && anchorWord === focusWord) {
      const fullWord = anchorWord.getAttribute("data-word");
      if (fullWord) text = fullWord;
    }
    if (text.length < 2) {
      hideSelectionFab();
      return;
    }
    const isSingleWord = !text.includes(" ") && (/^[A-Za-z\u00c0-\u024f'-]{2,24}$/.test(text) || /^[\u4e00-\u9fff]{1,6}$/.test(text));
    if (!isSingleWord && !text.includes(" ") && text.length < 4) {
      hideSelectionFab();
      return;
    }
    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) {
      hideSelectionFab();
      return;
    }
    selectionFab.textContent = isSingleWord ? `查词：${text}` : "翻译选中内容";
    selectionFab.style.left = `${Math.min(window.innerWidth - 140, Math.max(12, rect.left + rect.width / 2 - 58))}px`;
    selectionFab.style.top = `${Math.max(68, rect.top - 42)}px`;
    selectionFab.dataset.selectedText = text;
    selectionFab.classList.remove("hidden");
  };

  const onDocClick = (e) => {
    if (!popoverEl.contains(e.target) && !e.target.closest(".r-word") && !e.target.closest(".pdf-word-hit")) {
      closeWordPopover();
    }
    if (!e.target.closest(".toolbar-popover-anchor")) {
      appearanceDrop?.classList.add("hidden");
      moreDrop?.classList.add("hidden");
    }
  };

  const onScrollProgress = () => {
    const docH = document.documentElement.scrollHeight - window.innerHeight;
    const ratio = docH > 0 ? Math.min(1, Math.max(0, window.scrollY / docH)) : 0;
    if (progressFill) {
      progressFill.style.width = `${(ratio * 100).toFixed(1)}%`;
    }
    if (app.user) {
      clearTimeout(state.scrollSaveTimer);
      state.scrollSaveTimer = setTimeout(() => {
        api.saveProgress(state.book.id, state.chapterIndex, Number(ratio.toFixed(3))).catch(() => {});
      }, 800);
    }
  };

  let selChangeTimer = null;
  const onSelectionChange = () => {
    clearTimeout(selChangeTimer);
    selChangeTimer = setTimeout(() => onMouseUp(), 180);
  };

  const onKeyDown = (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const active = document.activeElement;
    const tag = active?.tagName || "";
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || active?.isContentEditable) {
      return;
    }
    if (e.key === "Escape") {
      closeWordPopover();
      appearanceDrop?.classList.add("hidden");
      moreDrop?.classList.add("hidden");
      if (window.innerWidth <= 1080) setTocOpen(false);
      return;
    }
    if (document.querySelector(".modal-backdrop:not(.hidden)")) return;
    if (e.key === "ArrowLeft" && state.chapterIndex > 0) {
      e.preventDefault();
      loadChapter(state.chapterIndex - 1);
    } else if (e.key === "ArrowRight" && state.chapterIndex < state.chapters.length - 1) {
      e.preventDefault();
      loadChapter(state.chapterIndex + 1);
    }
  };

  document.addEventListener("mouseup", onMouseUp);
  document.addEventListener("touchend", onSelectionChange, { passive: true });
  document.addEventListener("selectionchange", onSelectionChange);
  document.addEventListener("click", onDocClick);
  document.addEventListener("keydown", onKeyDown);
  window.addEventListener("scroll", onScrollProgress, { passive: true });

  // 阅读时长活跃心跳（每 30 秒静默上报一次，累计每日阅读时长与打卡）
  const readingPingTimer = app.user
    ? setInterval(() => {
        if (document.visibilityState === "visible") {
          api.pingReadingTime(30).catch(() => {});
        }
      }, 30000)
    : null;

  app.setCleanup(() => {
    stopTts();
    document.body.classList.remove("has-tts-bar");
    if (readingPingTimer) clearInterval(readingPingTimer);
    clearTimeout(state.scrollSaveTimer);
    clearTimeout(selChangeTimer);
    toolbarResizeObserver?.disconnect();
    if (typeof state.pdfCleanup === "function") {
      state.pdfCleanup();
      state.pdfCleanup = null;
    }
    document.removeEventListener("mouseup", onMouseUp);
    document.removeEventListener("touchend", onSelectionChange);
    document.removeEventListener("selectionchange", onSelectionChange);
    document.removeEventListener("click", onDocClick);
    document.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("scroll", onScrollProgress);
    window.removeEventListener("resize", onWindowResize);
  });

  // ============== 本章考纲难词预习抽屉 ==============
  async function openChapterVocabPreviewModal(level = "advanced") {
    moreDrop?.classList.add("hidden");
    openModal(
      `本章考纲难词预习（第 ${state.chapterIndex + 1} 节）`,
      `<div class="empty-state">正在基于本地 3 万+ ECDICT 词库离线扫描本章高阶词汇...</div>`,
      async (bodyEl) => {
        async function loadPreview(curLevel) {
          try {
            const res = await api.getChapterVocabPreview(state.book.id, state.chapterIndex, curLevel);
            const items = res.items || [];
            bodyEl.innerHTML = `
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
                <div class="pill-group" id="pv-level-pills">
                  <button type="button" class="pill ${curLevel === "advanced" ? "active" : ""}" data-lv="advanced">高阶 (六级/考研/雅思/GRE)</button>
                  <button type="button" class="pill ${curLevel === "cet4" ? "active" : ""}" data-lv="cet4">四级及以上</button>
                  <button type="button" class="pill ${curLevel === "all" ? "active" : ""}" data-lv="all">全部词典词</button>
                </div>
                <span style="font-size:12px;color:var(--text-muted);">共扫描 ${res.total_scanned} 词，精选 ${items.length} 个</span>
              </div>
              ${
                items.length === 0
                  ? `<div class="empty-state">当前筛选档位下本章暂无待预习词汇，可切换上方档位查看。</div>`
                  : `
                    <div class="preview-vocab-list">
                      ${items
                        .map(
                          (it, idx) => `
                        <label class="preview-vocab-row" style="cursor:pointer;">
                          <input type="checkbox" class="pv-check" data-idx="${idx}" ${it.is_saved ? "disabled" : "checked"} style="margin-top:4px;" />
                          <div style="flex:1;min-width:0;">
                            <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
                              <strong style="color:var(--primary);font-size:15px;">${escapeHtml(it.word)}</strong>
                              ${it.phonetic ? `<span class="vocab-phonetic">${escapeHtml(it.phonetic)}</span>` : ""}
                                ${splitTags(it.exam_tags).map((t) => `<span class="exam-tag">${escapeHtml(t)}</span>`).join("")}
                                <span style="font-size:11.5px;color:var(--text-muted);">出现 ${it.count} 次</span>
                                ${it.is_saved ? `<span class="badge badge-public">已在生词本</span>` : ""}
                              </div>
                              <div style="font-size:13px;margin-top:3px;">${escapeHtml(formatDictMeaning(it.translation, it.pos))}</div>
                          </div>
                        </label>
                      `
                        )
                        .join("")}
                    </div>
                    <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px;">
                      <button type="button" class="btn btn-secondary" id="pv-close">关闭</button>
                      <button type="button" class="btn btn-primary" id="pv-batch-add">一键收录所选难词</button>
                    </div>
                  `
              }
            `;

            bodyEl.querySelector("#pv-level-pills")?.addEventListener("click", (ev) => {
              const b = ev.target.closest("[data-lv]");
              if (b) loadPreview(b.getAttribute("data-lv"));
            });
            bodyEl.querySelector("#pv-close")?.addEventListener("click", closeModal);
            bodyEl.querySelector("#pv-batch-add")?.addEventListener("click", async (ev) => {
              if (!app.user) {
                showToast("请先登录账号后再批量收录生词", "info");
                closeModal();
                app.openAuthModal("login");
                return;
              }
              const checked = Array.from(bodyEl.querySelectorAll(".pv-check:checked")).map(
                (cb) => items[Number(cb.getAttribute("data-idx"))]
              );
              if (checked.length === 0) {
                showToast("请至少勾选一个未收录词汇", "info");
                return;
              }
              const btn = ev.currentTarget;
              btn.disabled = true;
              btn.textContent = "收录中...";
              try {
                for (const it of checked) {
                  await api.saveVocab({
                    word: it.word,
                    lemma: it.lemma,
                    phonetic: it.phonetic,
                    pos: it.pos,
                    translation: it.translation,
                    context_meaning: it.translation,
                    source_sentence: it.source_sentence,
                    target_lang: app.targetLang,
                    book_id: state.book.id,
                    book_title: state.book.title,
                    chapter_index: state.chapterIndex,
                    sentence_index: it.sentence_index,
                    tags: it.exam_tags.slice(0, 2).join(","),
                  });
                  state.savedWordLevels.set(it.word.toLowerCase(), "new");
                  state.savedWordLevels.set(it.lemma.toLowerCase(), "new");
                  updateHighlightInDom(it.word, it.lemma, "new");
                }
                closeModal();
                showToast(`已批量收录 ${checked.length} 个本章重点词汇并高亮标注！`, "success");
                app.refreshDueBadge();
              } catch (err) {
                showToast(err.message, "error");
              } finally {
                btn.disabled = false;
                btn.textContent = "一键收录所选难词";
              }
            });
          } catch (err) {
            bodyEl.innerHTML = `<div class="empty-state">加载失败：${escapeHtml(err.message)}</div>`;
          }
        }
        await loadPreview(level);
      }
    );
  }

  selectionFab.addEventListener("click", () => {
    const text = selectionFab.dataset.selectedText || "";
    if (!text) return;
    const isSingleWord = !text.includes(" ") && (/^[A-Za-z\u00c0-\u024f'-]{2,24}$/.test(text) || /^[\u4e00-\u9fff]{1,6}$/.test(text));
    if (isSingleWord) {
      const rect = selectionFab.getBoundingClientRect();
      hideSelectionFab();
      handleWordClick({ word: text, contextSentence: text, sentenceIndex: 0, anchorRect: rect });
    } else {
      handleSentenceTranslate({ text, sentenceIndex: 0 });
    }
  });

  // 工具栏与播放条交互
  container.querySelector("#click-mode-toggle").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-click-mode]");
    if (!btn) return;
    state.clickMode = btn.getAttribute("data-click-mode");
    localStorage.setItem("lingoshelf_click_mode", state.clickMode);
    container.querySelectorAll("#click-mode-toggle .mode-seg-btn").forEach((b) => {
      b.classList.toggle("active", b === btn);
    });
    const paper = stageEl.querySelector(".reader-paper");
    if (paper) {
      paper.classList.toggle("sentence-click-mode", state.clickMode === "sentence");
      const tip = paper.querySelector("#reader-mode-tip");
      if (tip) {
        tip.textContent =
          state.clickMode === "sentence"
            ? "当前为「点句模式」：直接点击任意句子原地译文（再点收起）"
            : "当前为「点词模式」：点单词 0ms 查词 · 右键句子或切「点句」可原地译整句";
      }
    }
    closeWordPopover();
    showToast(state.clickMode === "sentence" ? "已切换为「点句模式」：直接点击句子即可原地翻译" : "已切换为「点词模式」：点词查词，右键句子翻译", "info");
  });

  container.querySelector("#btn-toggle-toc").addEventListener("click", () => {
    setTocOpen(tocEl.classList.contains("collapsed"));
  });
  container.querySelector("#btn-close-toc")?.addEventListener("click", () => setTocOpen(false));
  tocBackdropEl?.addEventListener("click", () => setTocOpen(false));
  container.querySelector("#toc-tabs")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-toc-tab]");
    if (!btn) return;
    state.tocTab = btn.getAttribute("data-toc-tab");
    container.querySelectorAll("#toc-tabs .toc-tab-btn").forEach((b) => b.classList.toggle("active", b === btn));
    tocListEl?.classList.toggle("hidden", state.tocTab !== "chapters");
    bookmarkPanelEl?.classList.toggle("hidden", state.tocTab !== "bookmarks");
  });
  container.querySelector("#btn-bm-add-current")?.addEventListener("click", addQuickPageBookmark);
  container.querySelector("#btn-add-page-bookmark")?.addEventListener("click", () => {
    moreDrop?.classList.add("hidden");
    addQuickPageBookmark();
  });
  bookmarkListEl?.addEventListener("click", async (e) => {
    const delBtn = e.target.closest("[data-bm-del]");
    if (delBtn) {
      e.stopPropagation();
      const bmId = delBtn.getAttribute("data-bm-del");
      try {
        await api.deleteBookmark(state.book.id, bmId);
        await refreshBookmarks();
        if (isPdf && state.pdfViewMode === "original") {
          await loadChapter(state.chapterIndex);
        }
        showToast("已删除书签", "info");
      } catch (err) {
        showToast(err.message, "error");
      }
      return;
    }
    const item = e.target.closest("[data-bm-jump]");
    if (item) {
      const targetIdx = Number(item.getAttribute("data-bm-jump"));
      if (window.innerWidth <= 1080) setTocOpen(false);
      loadChapter(targetIdx);
    }
  });
  container.querySelector("#btn-toggle-inspector").addEventListener("click", () => {
    moreDrop?.classList.add("hidden");
    inspectorEl.classList.toggle("collapsed");
  });
  container.querySelector("#btn-close-inspector").addEventListener("click", () => inspectorEl.classList.add("collapsed"));

  appearanceBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    moreDrop?.classList.add("hidden");
    appearanceDrop?.classList.toggle("hidden");
  });

  moreBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    appearanceDrop?.classList.add("hidden");
    moreDrop?.classList.toggle("hidden");
  });

  container.querySelector("#btn-vocab-preview")?.addEventListener("click", () => openChapterVocabPreviewModal("advanced"));

  container.querySelector("#bilingual-layout-toggle")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-bl]");
    if (!btn) return;
    state.bilingualLayout = btn.getAttribute("data-bl");
    localStorage.setItem("lingoshelf_bilingual_layout", state.bilingualLayout);
    container.querySelectorAll("#bilingual-layout-toggle .view-toggle-btn").forEach((b) => {
      b.classList.toggle("active", b === btn);
    });
    const paper = stageEl.querySelector(".reader-paper");
    if (paper) {
      paper.classList.toggle("bilingual-split", state.bilingualMode && state.bilingualLayout === "split");
    }
    showToast(state.bilingualLayout === "split" ? "双语已切换为宽屏左右平行分栏" : "双语已切换为上下逐段对照", "info");
  });

  async function triggerBilingualExport(fmt, singleChapter = true) {
    moreDrop?.classList.add("hidden");
    showToast(
      singleChapter
        ? `正在生成当前章双语 ${fmt.toUpperCase()}，请稍候下载...`
        : `正在生成全书双语 ${fmt.toUpperCase()}（自动翻译前 80 段，更多段落建议先预缓存）...`,
      "info"
    );
    try {
      await api.exportBilingualBook(state.book.id, {
        fmt,
        target_lang: app.targetLang,
        chapter_index: singleChapter ? state.chapterIndex : null,
      });
    } catch (err) {
      showToast(`导出失败：${err.message}`, "error");
    }
  }
  container.querySelector("#btn-export-ch-epub")?.addEventListener("click", () => triggerBilingualExport("epub", true));
  container.querySelector("#btn-export-bi-epub")?.addEventListener("click", () => triggerBilingualExport("epub", false));
  container.querySelector("#btn-export-bi-html")?.addEventListener("click", () => triggerBilingualExport("html", true));

  container.querySelector("#toc-list").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-toc-idx]");
    if (btn) {
      if (window.innerWidth <= 1080) setTocOpen(false);
      loadChapter(Number(btn.getAttribute("data-toc-idx")));
    }
  });

  container.querySelector("#btn-prev-chap").addEventListener("click", () => {
    if (state.chapterIndex > 0) loadChapter(state.chapterIndex - 1);
  });
  container.querySelector("#btn-next-chap").addEventListener("click", () => {
    if (state.chapterIndex < state.chapters.length - 1) loadChapter(state.chapterIndex + 1);
  });

  bilingualBtn.addEventListener("click", async () => {
    state.bilingualMode = !state.bilingualMode;
    bilingualBtn.textContent = state.bilingualMode ? "关闭双语" : "双语对照";
    bilingualBtn.classList.toggle("btn-primary", state.bilingualMode);
    bilingualBtn.classList.toggle("btn-secondary", !state.bilingualMode);

    if (isPdf && state.bilingualMode && state.pdfViewMode === "original") {
      state.pdfViewMode = "reflow";
      syncPdfToolbarState();
      await loadChapter(state.chapterIndex);
      return;
    }

    if (state.currentChapter) {
      renderFlowChapter(state.currentChapter);
      if (state.bilingualMode) {
        await fillBilingualTranslations(state.currentChapter);
      }
    }
  });

  blurBtn.addEventListener("click", () => {
    state.blurMode = !state.blurMode;
    localStorage.setItem("lingoshelf_blur_mode", String(state.blurMode));
    if (blurBadge) blurBadge.textContent = state.blurMode ? "开" : "关";
    stageEl.querySelectorAll(".paragraph-translation").forEach((el) => {
      el.classList.toggle("is-blurred", state.blurMode);
      el.classList.remove("revealed");
    });
    showToast(state.blurMode ? "已开启双语防剧透模糊（悬停或点击显影）" : "已关闭双语防剧透模糊", "info");
  });

  // 逐句连读播放条绑定
  container.querySelector("#btn-toggle-tts").addEventListener("click", () => {
    setTtsBarOpen(!state.tts.open);
  });

  ttsPlayBtn.addEventListener("click", () => {
    if (state.tts.playing) {
      stopTts();
    } else {
      speakSentenceAt(state.tts.index);
    }
  });
  container.querySelector("#tts-prev").addEventListener("click", () => speakSentenceAt(state.tts.index - 1));
  container.querySelector("#tts-next").addEventListener("click", () => speakSentenceAt(state.tts.index + 1));
  container.querySelector("#tts-rate").addEventListener("change", (e) => {
    state.tts.rate = Number(e.target.value);
    localStorage.setItem("lingoshelf_tts_rate", String(state.tts.rate));
    if (state.tts.playing) speakSentenceAt(state.tts.index);
  });
  container.querySelector("#tts-close").addEventListener("click", () => {
    setTtsBarOpen(false);
  });

  // 单章预翻译缓存
  container.querySelector("#btn-pretranslate")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = "⏳ 缓存中...";
    try {
      const res = await api.pretranslateChapter(state.book.id, state.chapterIndex, app.targetLang);
      showToast(`本章预缓存完成：共 ${res.total} 段（新译 ${res.translated_now} 段，复用缓存 ${res.cached_before} 段）`, "success");
      if (state.bilingualMode && state.currentChapter) {
        await fillBilingualTranslations(state.currentChapter);
      }
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "⚡ 预缓存本章";
    }
  });

  // PDF 原地重新解析（一键修复老 PDF 的 OCR 断词，保留原有进度与生词）
  container.querySelector("#btn-reparse-pdf")?.addEventListener("click", async (e) => {
    moreDrop?.classList.add("hidden");
    const btn = e.currentTarget;
    btn.disabled = true;
    showToast("正在基于 31k 离线词典重新解析整本 PDF 并修复 OCR 断词，请稍候...", "info");
    try {
      const res = await api.reparseBook(state.book.id);
      showToast(`修复完成！已更新全书 ${res.total_chapters} 页流式正文（约 ${res.word_count} 词）`, "success");
      await loadChapter(state.chapterIndex);
    } catch (err) {
      showToast(`修复失败：${err.message}`, "error");
    } finally {
      btn.disabled = false;
    }
  });

  if (pdfModeBtn) {
    pdfModeBtn.addEventListener("click", async () => {
      state.pdfViewMode = state.pdfViewMode === "original" ? "reflow" : "original";
      syncPdfToolbarState();
      await loadChapter(state.chapterIndex);
    });
  }

  container.querySelector("#btn-font-dec").addEventListener("click", () => {
    state.fontSize = Math.max(14, state.fontSize - 2);
    localStorage.setItem("lingoshelf_fontsize", String(state.fontSize));
    if (fontSizeLabel) fontSizeLabel.textContent = `${state.fontSize}px`;
    stageEl.querySelectorAll(".paragraph-origin").forEach((el) => (el.style.fontSize = `${state.fontSize}px`));
  });

  container.querySelector("#btn-font-inc").addEventListener("click", () => {
    state.fontSize = Math.min(26, state.fontSize + 2);
    localStorage.setItem("lingoshelf_fontsize", String(state.fontSize));
    if (fontSizeLabel) fontSizeLabel.textContent = `${state.fontSize}px`;
    stageEl.querySelectorAll(".paragraph-origin").forEach((el) => (el.style.fontSize = `${state.fontSize}px`));
  });

  container.querySelectorAll("[data-set-theme]").forEach((dot) => {
    dot.addEventListener("click", () => {
      app.setTheme(dot.getAttribute("data-set-theme"));
      syncThemeDots();
    });
  });

  app.onTargetLangChange = async () => {
    if (state.bilingualMode && state.currentChapter) {
      renderFlowChapter(state.currentChapter);
      await fillBilingualTranslations(state.currentChapter);
    }
  };

  await loadChapter(state.chapterIndex);
}

function positionPopover(popoverEl, anchorRect) {
  if (window.innerWidth <= 768) return; // 移动端走 CSS Bottom Sheet
  const popW = Math.min(350, window.innerWidth - 24);
  const popH = Math.min(popoverEl.offsetHeight || 280, window.innerHeight - 84);
  let left = anchorRect.left + anchorRect.width / 2 - popW / 2;
  left = Math.max(12, Math.min(window.innerWidth - popW - 12, left));

  let top = anchorRect.bottom + 10;
  if (top + popH > window.innerHeight - 12) {
    top = anchorRect.top - popH - 10;
  }
  top = Math.max(66, Math.min(window.innerHeight - popH - 12, top));
  popoverEl.style.left = `${left}px`;
  popoverEl.style.top = `${top}px`;
}

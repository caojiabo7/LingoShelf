/**
 * 生词本管理视图（检索、标签筛选、发音、原书溯源回跳、笔记编辑、多格式导出）。
 */

import { api, isOfflineMode, showToast } from "../api.js";
import { closeModal, escapeHtml, formatDictMeaning, formatShortDate, openModal, speakText, splitTags } from "../utils.js";

export async function renderVocabView(container, app) {
  if (!app.user) {
    container.innerHTML = `
      <div class="page-container">
        <div class="empty-state">
          <h2 style="margin:0 0 8px;">登录以管理你的专属生词本</h2>
          <p style="margin:0 0 18px;">阅读时一键收录的生词会自动关联原书出处与原句，并同步到 SM-2 闪卡复习计划。</p>
          <button class="btn btn-primary" id="vocab-login-btn">立即登录 / 注册</button>
        </div>
      </div>
    `;
    container.querySelector("#vocab-login-btn").addEventListener("click", () => app.openAuthModal("login"));
    return;
  }

  const filter = { q: "", tag: "", book_id: "", due_only: false };

  container.innerHTML = `
    <div class="page-container">
      <div class="page-header">
        <div>
          <h1>生词本</h1>
          <span style="font-size:13px;color:var(--text-muted);">收录的词汇将在阅读器原文中按 SM-2 掌握度自动分级高亮</span>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn btn-sm btn-primary" id="btn-batch-import">+ 批量导入词表</button>
          <a id="exp-vocab-anki" href="/api/vocab/export?fmt=anki_csv" class="btn btn-sm btn-secondary">导出 Anki CSV</a>
          <a id="exp-vocab-md" href="/api/vocab/export?fmt=markdown" class="btn btn-sm btn-secondary">导出 Markdown</a>
          <a id="exp-vocab-json" href="/api/vocab/export?fmt=json" class="btn btn-sm btn-secondary">导出 JSON</a>
        </div>
      </div>

      <div class="filter-panel">
        <div class="filter-row">
          <div class="search-box">
            <input type="search" id="vocab-q" class="input" style="width:220px;height:36px;" placeholder="搜索单词、释义、原句或笔记..." />
            <select id="vocab-book-select" class="select" style="height:36px;max-width:210px;">
              <option value="">全部来源书籍</option>
            </select>
            <input type="text" id="vocab-tag" class="input" style="width:130px;height:36px;" placeholder="按标签筛选" />
            <label style="display:inline-flex;align-items:center;gap:6px;font-size:13px;cursor:pointer;">
              <input type="checkbox" id="vocab-due-only" /> 仅看今日待复习
            </label>
            <button class="btn btn-secondary" id="vocab-search-btn">筛选</button>
          </div>
          <span id="vocab-count" style="font-size:13px;color:var(--text-muted);"></span>
        </div>
      </div>

      <div id="vocab-list" class="study-list">
        <div class="empty-state">加载生词本中...</div>
      </div>
    </div>
  `;

  function updateExportLinks() {
    const buildUrl = (fmt) => {
      const qs = new URLSearchParams({ fmt });
      if (filter.q) qs.set("q", filter.q);
      if (filter.tag) qs.set("tag", filter.tag);
      if (filter.book_id) qs.set("book_id", filter.book_id);
      return `/api/vocab/export?${qs.toString()}`;
    };
    container.querySelector("#exp-vocab-anki").href = isOfflineMode() ? "#export-anki" : buildUrl("anki_csv");
    container.querySelector("#exp-vocab-md").href = isOfflineMode() ? "#export-md" : buildUrl("markdown");
    container.querySelector("#exp-vocab-json").href = isOfflineMode() ? "#export-json" : buildUrl("json");
  }

  if (isOfflineMode()) {
    const bindOfflineExp = (sel, fmt) => {
      container.querySelector(sel)?.addEventListener("click", async (e) => {
        e.preventDefault();
        await api.exportVocab({ ...filter, fmt });
        showToast("已导出到本地文件", "success");
      });
    };
    bindOfflineExp("#exp-vocab-anki", "anki_csv");
    bindOfflineExp("#exp-vocab-md", "markdown");
    bindOfflineExp("#exp-vocab-json", "json");
  }

  async function loadBookOptions() {
    try {
      const res = await api.listVocabBooks();
      const sel = container.querySelector("#vocab-book-select");
      const cur = sel.value;
      sel.innerHTML =
        `<option value="">全部来源书籍</option>` +
        (res.items || [])
          .map((b) => `<option value="${b.book_id}">《${escapeHtml(b.book_title)}》(${b.cnt})</option>`)
          .join("");
      sel.value = cur;
    } catch {
      // 忽略
    }
  }

  async function loadVocab() {
    updateExportLinks();
    const listEl = container.querySelector("#vocab-list");
    try {
      const data = await api.listVocab({
        q: filter.q,
        tag: filter.tag,
        book_id: filter.book_id,
        due_only: filter.due_only ? "true" : "",
      });
      const items = data.items || [];
      container.querySelector("#vocab-count").textContent = `共 ${items.length} 条记录`;

      if (items.length === 0) {
        listEl.innerHTML = `
          <div class="empty-state">
            暂无匹配的生词记录。去 <a href="#/" style="color:var(--primary);text-decoration:underline;">书库首页</a> 打开一本书，点击任意单词即可收录！
          </div>
        `;
        return;
      }

      listEl.innerHTML = items
        .map(
          (item) => `
          <article class="study-card" data-id="${item.id}">
            <div class="study-card-top">
              <div class="study-card-main">
                <div class="vocab-word-head">
                  <span class="vocab-word-title">${escapeHtml(item.word)}</span>
                  ${item.phonetic ? `<span class="vocab-phonetic">${escapeHtml(item.phonetic)}</span>` : ""}
                  ${item.pos ? `<span class="badge">${escapeHtml(item.pos)}</span>` : ""}
                  <button class="icon-btn" data-speak-id="${item.id}" title="发音">🔊</button>
                </div>
                <div class="vocab-meaning-text">
                  ${escapeHtml(formatDictMeaning(item.context_meaning || item.translation, item.pos) || "—")}
                </div>
              </div>
              <div class="study-card-actions">
                <button class="btn btn-sm btn-ghost" data-conc-word="${escapeHtml(item.lemma || item.word)}" title="查看该词在书架所有书里的真实原句">🔍 例句</button>
                <button class="btn btn-sm btn-secondary" data-edit-id="${item.id}">编辑</button>
                <button class="btn btn-sm btn-danger" data-del-id="${item.id}">删除</button>
              </div>
            </div>

            ${item.source_sentence ? `<blockquote class="quote-block">${escapeHtml(item.source_sentence)}</blockquote>` : ""}
            ${item.note ? `<div style="font-size:13px;color:var(--text-secondary);">笔记：${escapeHtml(item.note)}</div>` : ""}

            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;font-size:12px;color:var(--text-muted);">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                ${
                  item.book_id
                    ? `<button class="source-link" data-jump-book="${item.book_id}" data-jump-ch="${item.chapter_index}" data-jump-sent="${item.sentence_index}">
                        📖 回跳原文：《${escapeHtml(item.book_title || "原书")}》 第 ${item.chapter_index + 1} 节
                      </button>`
                    : ""
                }
                ${splitTags(item.tags).map((t) => `<span class="exam-tag">${escapeHtml(t)}</span>`).join("")}
              </div>
              <span>已复习 ${item.repetitions} 次 · 下次复习 ${formatShortDate(item.next_review_at)}</span>
            </div>
          </article>
        `
        )
        .join("");

      const itemMap = new Map(items.map((it) => [String(it.id), it]));

      listEl.querySelectorAll("[data-speak-id]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const it = itemMap.get(btn.getAttribute("data-speak-id"));
          if (it) speakText(it.word, "en", it.audio_url || "");
        });
      });

      listEl.querySelectorAll("[data-conc-word]").forEach((btn) => {
        btn.addEventListener("click", () => {
          app.openConcordanceModal(btn.getAttribute("data-conc-word"));
        });
      });

      listEl.querySelectorAll("[data-jump-book]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const bid = btn.getAttribute("data-jump-book");
          const ch = btn.getAttribute("data-jump-ch");
          const sent = btn.getAttribute("data-jump-sent");
          window.location.hash = `#/read/${bid}?ch=${ch}&sent=${sent}`;
        });
      });

      listEl.querySelectorAll("[data-edit-id]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const it = itemMap.get(btn.getAttribute("data-edit-id"));
          if (!it) return;
          openModal(
            `编辑生词：${it.word}`,
            `
              <form id="edit-vocab-form">
                <div class="form-group">
                  <label>语境释义</label>
                  <input type="text" name="context_meaning" class="input" value="${escapeHtml(it.context_meaning || it.translation)}" />
                </div>
                <div class="form-group">
                  <label>标签（逗号分隔）</label>
                  <input type="text" name="tags" class="input" value="${escapeHtml(it.tags)}" placeholder="如：核心词, 学术" />
                </div>
                <div class="form-group">
                  <label>个人笔记</label>
                  <textarea name="note" class="textarea">${escapeHtml(it.note)}</textarea>
                </div>
                <div style="display:flex;justify-content:flex-end;gap:8px;">
                  <button type="button" class="btn btn-secondary" id="ev-cancel">取消</button>
                  <button type="submit" class="btn btn-primary">保存修改</button>
                </div>
              </form>
            `,
            (bodyEl) => {
              bodyEl.querySelector("#ev-cancel").addEventListener("click", closeModal);
              bodyEl.querySelector("#edit-vocab-form").addEventListener("submit", async (e) => {
                e.preventDefault();
                const fd = new FormData(e.currentTarget);
                try {
                  await api.updateVocab(it.id, {
                    context_meaning: fd.get("context_meaning"),
                    tags: fd.get("tags"),
                    note: fd.get("note"),
                  });
                  closeModal();
                  showToast("生词已更新", "success");
                  loadVocab();
                } catch (err) {
                  showToast(err.message, "error");
                }
              });
            }
          );
        });
      });

      listEl.querySelectorAll("[data-del-id]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const id = btn.getAttribute("data-del-id");
          if (!confirm("确定移除该生词吗？")) return;
          try {
            await api.deleteVocab(id);
            showToast("已删除生词", "success");
            app.refreshDueBadge();
            loadVocab();
          } catch (err) {
            showToast(err.message, "error");
          }
        });
      });
    } catch (err) {
      listEl.innerHTML = `<div class="empty-state">加载失败：${escapeHtml(err.message)}</div>`;
    }
  }

  const runFilter = () => {
    filter.q = container.querySelector("#vocab-q").value.trim();
    filter.tag = container.querySelector("#vocab-tag").value.trim();
    filter.book_id = container.querySelector("#vocab-book-select").value;
    filter.due_only = container.querySelector("#vocab-due-only").checked;
    loadVocab();
  };

  container.querySelector("#btn-batch-import").addEventListener("click", () => {
    openModal(
      "批量导入生词表（0ms 自动补全音标与释义）",
      `
        <form id="batch-import-vocab-form">
          <div class="form-group">
            <label>粘贴英文单词（每行一个，或用逗号/空格分隔，单次最多 500 词）</label>
            <textarea name="words_text" class="textarea" style="min-height:150px;" required placeholder="例如：\nhypothesis\nempirical\nconsensus\nfalsifiability"></textarea>
          </div>
          <div class="form-group">
            <label>统一附加标签（可选，逗号分隔）</label>
            <input type="text" name="tags" class="input" placeholder="例如：雅思高频, 备考导入" />
          </div>
          <div style="display:flex;justify-content:flex-end;gap:8px;">
            <button type="button" class="btn btn-secondary" id="bi-cancel">取消</button>
            <button type="submit" class="btn btn-primary" id="bi-submit">自动匹配词典并导入</button>
          </div>
        </form>
      `,
      (bodyEl) => {
        bodyEl.querySelector("#bi-cancel").addEventListener("click", closeModal);
        bodyEl.querySelector("#batch-import-vocab-form").addEventListener("submit", async (e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          const rawText = String(fd.get("words_text") || "");
          const words = rawText
            .split(/[\r\n,;]+/)
            .map((s) => s.trim())
            .filter(Boolean);
          if (words.length === 0) {
            showToast("请至少输入一个英文单词", "error");
            return;
          }
          const btn = bodyEl.querySelector("#bi-submit");
          btn.disabled = true;
          btn.textContent = "导入中...";
          try {
            const res = await api.batchImportVocab({
              words,
              tags: String(fd.get("tags") || "").trim(),
              target_lang: app.targetLang,
            });
            closeModal();
            showToast(`已导入 ${res.imported} 词（本地词典自动补全 ${res.matched_dict} 词）！`, "success");
            app.refreshDueBadge();
            loadVocab();
          } catch (err) {
            showToast(err.message, "error");
          } finally {
            btn.disabled = false;
            btn.textContent = "自动匹配词典并导入";
          }
        });
      }
    );
  });

  container.querySelector("#vocab-search-btn").addEventListener("click", runFilter);
  container.querySelector("#vocab-book-select").addEventListener("change", runFilter);
  container.querySelector("#vocab-due-only").addEventListener("change", runFilter);
  container.querySelector("#vocab-q").addEventListener("keydown", (e) => {
    if (e.key === "Enter") runFilter();
  });

  await Promise.all([loadBookOptions(), loadVocab()]);
}

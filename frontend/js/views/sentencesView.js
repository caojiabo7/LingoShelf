/**
 * 重点例句库视图（检索、标签筛选、朗读、笔记编辑、原书溯源回跳、多格式导出）。
 */

import { api, isOfflineMode, showToast } from "../api.js";
import { closeModal, escapeHtml, formatShortDate, openModal, speakText, splitTags } from "../utils.js";

export async function renderSentencesView(container, app) {
  if (!app.user) {
    container.innerHTML = `
      <div class="page-container">
        <div class="empty-state">
          <h2 style="margin:0 0 8px;">登录以管理你的重点例句库</h2>
          <p style="margin:0 0 18px;">阅读中收藏的经典长难句、译文与语法拆解会永久保存，支持随时回跳原书与导出笔记。</p>
          <button class="btn btn-primary" id="sent-login-btn">立即登录 / 注册</button>
        </div>
      </div>
    `;
    container.querySelector("#sent-login-btn").addEventListener("click", () => app.openAuthModal("login"));
    return;
  }

  const filter = { q: "", tag: "", book_id: "" };

  container.innerHTML = `
    <div class="page-container">
      <div class="page-header">
        <div>
          <h1>重点例句库</h1>
          <span style="font-size:13px;color:var(--text-muted);">积累地道表达与长难句解析，随时回跳原文语境</span>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <a id="exp-sent-md" href="/api/sentences/export?fmt=markdown" class="btn btn-sm btn-secondary">导出 Markdown</a>
          <a id="exp-sent-anki" href="/api/sentences/export?fmt=anki_csv" class="btn btn-sm btn-secondary">导出 Anki CSV</a>
          <a id="exp-sent-json" href="/api/sentences/export?fmt=json" class="btn btn-sm btn-secondary">导出 JSON</a>
        </div>
      </div>

      <div class="filter-panel">
        <div class="filter-row">
          <div class="search-box">
            <input type="search" id="sent-q" class="input" style="width:230px;height:36px;" placeholder="搜索原句、译文或笔记..." />
            <select id="sent-book-select" class="select" style="height:36px;max-width:210px;">
              <option value="">全部来源书籍</option>
            </select>
            <input type="text" id="sent-tag" class="input" style="width:130px;height:36px;" placeholder="按标签筛选" />
            <button class="btn btn-secondary" id="sent-search-btn">筛选</button>
          </div>
          <span id="sent-count" style="font-size:13px;color:var(--text-muted);"></span>
        </div>
      </div>

      <div id="sentences-list" class="study-list">
        <div class="empty-state">加载重点例句中...</div>
      </div>
    </div>
  `;

  function updateExportLinks() {
    const buildUrl = (fmt) => {
      const qs = new URLSearchParams({ fmt });
      if (filter.q) qs.set("q", filter.q);
      if (filter.tag) qs.set("tag", filter.tag);
      if (filter.book_id) qs.set("book_id", filter.book_id);
      return `/api/sentences/export?${qs.toString()}`;
    };
    container.querySelector("#exp-sent-md").href = isOfflineMode() ? "#export-md" : buildUrl("markdown");
    container.querySelector("#exp-sent-anki").href = isOfflineMode() ? "#export-anki" : buildUrl("anki_csv");
    container.querySelector("#exp-sent-json").href = isOfflineMode() ? "#export-json" : buildUrl("json");
  }

  if (isOfflineMode()) {
    const bindOfflineExp = (sel, fmt) => {
      container.querySelector(sel)?.addEventListener("click", async (e) => {
        e.preventDefault();
        await api.exportSentences({ ...filter, fmt });
        showToast("已导出到本地文件", "success");
      });
    };
    bindOfflineExp("#exp-sent-md", "markdown");
    bindOfflineExp("#exp-sent-anki", "anki_csv");
    bindOfflineExp("#exp-sent-json", "json");
  }

  async function loadBookOptions() {
    try {
      const res = await api.listSentenceBooks();
      const sel = container.querySelector("#sent-book-select");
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

  async function loadSentences() {
    updateExportLinks();
    const listEl = container.querySelector("#sentences-list");
    try {
      const data = await api.listSentences(filter);
      const items = data.items || [];
      container.querySelector("#sent-count").textContent = `共 ${items.length} 条例句`;

      if (items.length === 0) {
        listEl.innerHTML = `
          <div class="empty-state">
            暂无重点例句。打开任意电子书，点击句子旁的「译」按钮或划选句子即可收藏！
          </div>
        `;
        return;
      }

      listEl.innerHTML = items
        .map(
          (item) => `
          <article class="study-card">
            <div class="study-card-top">
              <blockquote class="quote-block" style="flex:1;">${escapeHtml(item.original_text)}</blockquote>
              <div style="display:flex;gap:6px;flex-shrink:0;">
                <button class="icon-btn" data-speak-id="${item.id}" title="朗读原句">🔊</button>
                <button class="btn btn-sm btn-secondary" data-edit-id="${item.id}">编辑</button>
                <button class="btn btn-sm btn-danger" data-del-id="${item.id}">删除</button>
              </div>
            </div>

            <div style="font-size:14.5px;color:var(--text-primary);line-height:1.65;">
              <strong>译文：</strong>${escapeHtml(item.translated_text || "—")}
            </div>

            ${
              item.grammar_notes
                ? `<div style="font-size:13px;color:var(--text-secondary);background:var(--bg-subtle);padding:9px 12px;border-radius:6px;">
                    <strong>解析 / 笔记：</strong>${escapeHtml(item.grammar_notes)}
                  </div>`
                : ""
            }

            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;font-size:12px;color:var(--text-muted);">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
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
          if (it) speakText(it.original_text, "en");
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
            "编辑重点例句",
            `
              <form id="edit-sent-form">
                <div class="form-group">
                  <label>译文</label>
                  <textarea name="translated_text" class="textarea">${escapeHtml(it.translated_text)}</textarea>
                </div>
                <div class="form-group">
                  <label>语法解析 / 笔记</label>
                  <textarea name="grammar_notes" class="textarea">${escapeHtml(it.grammar_notes)}</textarea>
                </div>
                <div class="form-group">
                  <label>标签（逗号分隔）</label>
                  <input type="text" name="tags" class="input" value="${escapeHtml(it.tags)}" />
                </div>
                <div style="display:flex;justify-content:flex-end;gap:8px;">
                  <button type="button" class="btn btn-secondary" id="es-cancel">取消</button>
                  <button type="submit" class="btn btn-primary">保存</button>
                </div>
              </form>
            `,
            (bodyEl) => {
              bodyEl.querySelector("#es-cancel").addEventListener("click", closeModal);
              bodyEl.querySelector("#edit-sent-form").addEventListener("submit", async (e) => {
                e.preventDefault();
                const fd = new FormData(e.currentTarget);
                try {
                  await api.updateSentence(it.id, {
                    translated_text: fd.get("translated_text"),
                    grammar_notes: fd.get("grammar_notes"),
                    tags: fd.get("tags"),
                  });
                  closeModal();
                  showToast("例句已更新", "success");
                  loadSentences();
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
          if (!confirm("确定删除该重点例句吗？")) return;
          try {
            await api.deleteSentence(id);
            showToast("已删除例句", "success");
            app.refreshDueBadge();
            loadSentences();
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
    filter.q = container.querySelector("#sent-q").value.trim();
    filter.tag = container.querySelector("#sent-tag").value.trim();
    filter.book_id = container.querySelector("#sent-book-select").value;
    loadSentences();
  };

  container.querySelector("#sent-search-btn").addEventListener("click", runFilter);
  container.querySelector("#sent-book-select").addEventListener("change", runFilter);
  container.querySelector("#sent-q").addEventListener("keydown", (e) => {
    if (e.key === "Enter") runFilter();
  });

  await Promise.all([loadBookOptions(), loadSentences()]);
}

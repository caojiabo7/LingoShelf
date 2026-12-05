/**
 * SM-2 间隔重复闪卡复习工作台（支持生词/例句混合、翻卡与键盘快捷键 1-4 / Space）。
 */

import { api, showToast } from "../api.js";
import { escapeHtml, speakText } from "../utils.js";

export async function renderReviewView(container, app) {
  if (!app.user) {
    container.innerHTML = `
      <div class="page-container">
        <div class="empty-state">
          <h2 style="margin:0 0 8px;">登录开启 SM-2 间隔重复闪卡复习</h2>
          <p style="margin:0 0 18px;">基于科学遗忘曲线安排你收藏的生词与重点例句，巩固长时记忆。</p>
          <button class="btn btn-primary" id="rev-login-btn">立即登录 / 注册</button>
        </div>
      </div>
    `;
    container.querySelector("#rev-login-btn").addEventListener("click", () => app.openAuthModal("login"));
    return;
  }

  const state = {
    kind: "all",
    studyMode: "flashcard", // 'flashcard' 看词翻卡 | 'spelling' 听音拼写
    includeUpcoming: false,
    queue: [],
    currentIdx: 0,
    revealed: false,
    completedCount: 0,
  };

  container.innerHTML = `
    <div class="page-container">
      <div class="page-header">
        <div>
          <h1>SM-2 闪卡复习</h1>
          <span style="font-size:13px;color:var(--text-muted);">快捷键：翻卡模式按空格翻面，数字键 1 / 2 / 3 / 4 评分；听音拼写模式按回车校验</span>
        </div>
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <div class="view-toggle" id="rev-mode-toggle">
            <button type="button" class="view-toggle-btn active" data-smode="flashcard">🃏 看词翻卡</button>
            <button type="button" class="view-toggle-btn" data-smode="spelling">⌨️ 听音拼写</button>
          </div>
          <select id="rev-kind" class="select" style="height:34px;">
            <option value="all">全部卡片（生词 + 例句）</option>
            <option value="vocab">仅复习生词</option>
            <option value="sentence">仅复习重点例句</option>
          </select>
          <label style="display:inline-flex;align-items:center;gap:6px;font-size:13px;cursor:pointer;">
            <input type="checkbox" id="rev-upcoming" /> 包含未到期卡片（提前练）
          </label>
        </div>
      </div>

      <div class="stats-grid" id="rev-stats"></div>
      <div class="flashcard-stage" id="rev-stage"></div>
    </div>
  `;

  const statsEl = container.querySelector("#rev-stats");
  const stageEl = container.querySelector("#rev-stage");

  async function refreshAll() {
    try {
      const [summary, queueRes] = await Promise.all([
        api.getReviewSummary(),
        api.getReviewQueue({
          kind: state.kind,
          include_upcoming: state.includeUpcoming ? "true" : "",
          limit: 40,
        }),
      ]);

      statsEl.innerHTML = `
        <div class="stat-tile">
          <div class="stat-value">${summary.total_due}</div>
          <div class="stat-label">今日待复习</div>
        </div>
        <div class="stat-tile">
          <div class="stat-value">${summary.vocab_total}</div>
          <div class="stat-label">生词本总数 (已掌握 ${summary.vocab_mastered})</div>
        </div>
        <div class="stat-tile">
          <div class="stat-value">${summary.sentence_total}</div>
          <div class="stat-label">重点例句总数 (已掌握 ${summary.sentence_mastered})</div>
        </div>
        <div class="stat-tile">
          <div class="stat-value">${state.completedCount}</div>
          <div class="stat-label">本轮已完成</div>
        </div>
      `;

      state.queue = queueRes.items || [];
      state.currentIdx = 0;
      state.revealed = false;
      renderCard();
      app.refreshDueBadge();
    } catch (err) {
      stageEl.innerHTML = `<div class="empty-state">加载复习队列失败：${escapeHtml(err.message)}</div>`;
    }
  }

  function renderCard() {
    if (state.queue.length === 0 || state.currentIdx >= state.queue.length) {
      stageEl.innerHTML = `
        <div class="empty-state" style="padding:54px 24px;">
          <h2 style="margin:0 0 10px;color:var(--text-primary);">🎉 当前队列已全部复习完毕！</h2>
          <p style="margin:0 0 18px;">你可以勾选右上角「包含未到期卡片」提前练习，或回到书库继续精读积累新词句。</p>
          <div style="display:flex;justify-content:center;gap:10px;">
            <a href="#/" class="btn btn-primary">返回书库阅读</a>
            <button class="btn btn-secondary" id="rev-practice-all">提前练习全部卡片</button>
          </div>
        </div>
      `;
      stageEl.querySelector("#rev-practice-all")?.addEventListener("click", () => {
        state.includeUpcoming = true;
        container.querySelector("#rev-upcoming").checked = true;
        refreshAll();
      });
      return;
    }

    const card = state.queue[state.currentIdx];
    const isVocab = card.item_type === "vocab";
    const progressText = `第 ${state.currentIdx + 1} / ${state.queue.length} 张 · ${isVocab ? "生词卡" : "例句卡"}`;

    // 若为生词且有原句，构造挖空语境提示
    let clozeHint = "";
    if (isVocab && card.source_sentence) {
      const escapedWord = card.word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const masked = card.source_sentence.replace(new RegExp(escapedWord, "gi"), "______");
      clozeHint = `<blockquote class="quote-block" style="margin-top:12px;">${escapeHtml(masked)}</blockquote>`;
    }

    const isSpellingMode = state.studyMode === "spelling" && isVocab && !state.revealed;

    const frontHtml = isVocab
      ? isSpellingMode
        ? `
          <div style="text-align:center;margin:8px 0 6px;">
            <button class="btn btn-secondary" id="fc-speak" style="min-width:160px;">🔊 播放发音再听一遍</button>
          </div>
          <div style="text-align:center;font-size:16px;font-weight:600;color:var(--text-primary);margin-top:8px;">
            ${card.pos ? `<span class="badge" style="margin-right:6px;">${escapeHtml(card.pos)}</span>` : ""}
            ${escapeHtml(card.context_meaning || card.translation || "请根据发音拼写单词")}
          </div>
          ${clozeHint}
          <form class="spelling-box" id="spelling-form">
            <input type="text" id="spelling-input" class="input spelling-input" placeholder="输入英文单词后按回车..." autocomplete="off" spellcheck="false" autofocus />
            <div class="spelling-feedback" id="spelling-feedback"></div>
            <div style="display:flex;gap:8px;">
              <button type="submit" class="btn btn-primary">校验拼写 (Enter)</button>
              <button type="button" class="btn btn-ghost" id="fc-reveal">不会，看答案</button>
            </div>
          </form>
        `
        : `
          <div class="flashcard-front-word">${escapeHtml(card.word)}</div>
          <div style="text-align:center;color:var(--text-muted);font-size:14px;">
            ${card.phonetic ? `<span class="vocab-phonetic">${escapeHtml(card.phonetic)}</span>` : ""}
            ${card.pos ? `<span class="badge" style="margin-left:6px;">${escapeHtml(card.pos)}</span>` : ""}
            <button class="icon-btn" id="fc-speak" title="朗读发音">🔊</button>
          </div>
          ${clozeHint}
        `
      : `
        <div class="flashcard-front-sentence">${escapeHtml(card.original_text)}</div>
        <div style="text-align:center;">
          <button class="btn btn-sm btn-ghost" id="fc-speak">🔊 朗读原句</button>
        </div>
      `;

    const answerHtml = isVocab
      ? `
        <div style="font-size:18px;font-weight:700;color:var(--primary);">
          ${escapeHtml(card.context_meaning || card.translation || "—")}
        </div>
        ${card.source_sentence ? `<blockquote class="quote-block">${escapeHtml(card.source_sentence)}</blockquote>` : ""}
        ${card.note ? `<div style="font-size:13.5px;color:var(--text-secondary);">笔记：${escapeHtml(card.note)}</div>` : ""}
      `
      : `
        <div style="font-size:16px;font-weight:600;color:var(--primary);line-height:1.7;">
          ${escapeHtml(card.translated_text || "—")}
        </div>
        ${card.grammar_notes ? `<div style="font-size:13.5px;color:var(--text-secondary);background:var(--bg-subtle);padding:10px 12px;border-radius:6px;">${escapeHtml(card.grammar_notes)}</div>` : ""}
      `;

    stageEl.innerHTML = `
      <div class="flashcard">
        <div style="display:flex;justify-content:space-between;align-items:center;font-size:12.5px;color:var(--text-muted);">
          <span>${progressText}</span>
          <span>${card.book_title ? `出处：《${escapeHtml(card.book_title)}》` : ""}</span>
        </div>

        <div>${frontHtml}</div>

        ${
          state.revealed
            ? `
              <div class="flashcard-answer">
                ${answerHtml}
                <div class="rating-bar">
                  <button class="rating-btn r1" data-rate="1">1 · 忘记<small>10 分钟后重试</small></button>
                  <button class="rating-btn r2" data-rate="2">2 · 困难<small>缩短复习间隔</small></button>
                  <button class="rating-btn r3" data-rate="3">3 · 良好<small>按曲线推后</small></button>
                  <button class="rating-btn r4" data-rate="4">4 · 轻松<small>大幅延长间隔</small></button>
                </div>
              </div>
            `
            : isSpellingMode
            ? ""
            : `
              <div style="text-align:center;margin-top:24px;">
                <button class="btn btn-primary" id="fc-reveal" style="min-width:200px;height:42px;">显示答案 (空格键)</button>
              </div>
            `
        }
      </div>
    `;

    stageEl.querySelector("#fc-speak")?.addEventListener("click", () => {
      speakText(isVocab ? card.word : card.original_text, "en", isVocab ? card.audio_url || "" : "");
    });

    if (isSpellingMode) {
      // 听音拼写模式自动朗读一次并聚焦输入框
      speakText(card.word, "en", card.audio_url || "");
      const inputEl = stageEl.querySelector("#spelling-input");
      const fbEl = stageEl.querySelector("#spelling-feedback");
      setTimeout(() => inputEl?.focus(), 40);

      stageEl.querySelector("#spelling-form")?.addEventListener("submit", (e) => {
        e.preventDefault();
        const typed = (inputEl.value || "").trim().toLowerCase();
        const expected = (card.word || "").trim().toLowerCase();
        if (!typed) return;
        if (typed === expected) {
          fbEl.className = "spelling-feedback ok";
          fbEl.textContent = `✓ 拼写完全正确！${card.word}`;
          setTimeout(() => {
            state.revealed = true;
            renderCard();
          }, 420);
        } else {
          fbEl.className = "spelling-feedback err";
          fbEl.textContent = `拼写有误（长度 ${expected.length} 位，首字母 ${expected[0]}...），请重试或点击看答案`;
          inputEl.select();
        }
      });
    }

    stageEl.querySelector("#fc-reveal")?.addEventListener("click", () => {
      state.revealed = true;
      renderCard();
    });

    stageEl.querySelectorAll("[data-rate]").forEach((btn) => {
      btn.addEventListener("click", () => handleRate(Number(btn.getAttribute("data-rate"))));
    });
  }

  async function handleRate(rating) {
    const card = state.queue[state.currentIdx];
    if (!card) return;
    try {
      const res = await api.submitReview({
        item_type: card.item_type,
        item_id: card.id,
        rating,
      });
      state.completedCount += 1;
      state.currentIdx += 1;
      state.revealed = false;
      showToast(
        rating === 1 ? "已记为忘记，稍后再次巩固" : `已记录！下次复习间隔 ${res.interval_days} 天`,
        "success"
      );
      renderCard();
      app.refreshDueBadge();
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  const onKeyDown = (e) => {
    if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return;
    if (state.currentIdx >= state.queue.length) return;
    if (e.code === "Space" && !state.revealed) {
      e.preventDefault();
      state.revealed = true;
      renderCard();
    } else if (state.revealed && ["1", "2", "3", "4"].includes(e.key)) {
      e.preventDefault();
      handleRate(Number(e.key));
    }
  };
  document.addEventListener("keydown", onKeyDown);
  app.setCleanup(() => document.removeEventListener("keydown", onKeyDown));

  container.querySelector("#rev-mode-toggle").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-smode]");
    if (!btn) return;
    state.studyMode = btn.getAttribute("data-smode");
    container.querySelectorAll("#rev-mode-toggle .view-toggle-btn").forEach((b) => {
      b.classList.toggle("active", b === btn);
    });
    if (state.studyMode === "spelling" && state.kind === "all") {
      state.kind = "vocab";
      container.querySelector("#rev-kind").value = "vocab";
      refreshAll();
    } else {
      state.revealed = false;
      renderCard();
    }
  });

  container.querySelector("#rev-kind").addEventListener("change", (e) => {
    state.kind = e.target.value;
    refreshAll();
  });
  container.querySelector("#rev-upcoming").addEventListener("change", (e) => {
    state.includeUpcoming = e.target.checked;
    refreshAll();
  });

  await refreshAll();
}

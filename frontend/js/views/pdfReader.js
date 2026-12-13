/**
 * PDF 原版页面渲染 + 透明可点击词层 + 电脑鼠标/平板触屏精准框选翻译组件（零外网 CDN 依赖）。
 */

import { api } from "../api.js";
import { escapeHtml, getWordMasteryLevel } from "../utils.js";

export async function renderPdfOriginalPage({
  container,
  bookId,
  pageNumber,
  savedWordLevels,
  onWordClick,
  onBlockTranslate,
}) {
  container.innerHTML = `<div class="pdf-stage"><div class="empty-state">正在渲染第 ${pageNumber} 页高清原版 PDF...</div></div>`;

  const layout = await api.getPdfLayout(bookId, pageNumber);
  const imgUrl = layout.image_url || `/api/books/${bookId}/pdf/page/${pageNumber}/image`;
  const words = layout.words || [];
  let touchSelectMode = false; // 平板触屏框选开关：false=点词+顺滑滚动，true=手指直接拉框选词句

  const blocksHtml = (layout.blocks || [])
    .map((b) => {
      const left = (b.x0 * 100).toFixed(3);
      const top = (b.y0 * 100).toFixed(3);
      const width = Math.max((b.x1 - b.x0) * 100, 1).toFixed(3);
      const height = Math.max((b.y1 - b.y0) * 100, 1).toFixed(3);
      return `
        <div class="pdf-block-zone" style="left:${left}%;top:${top}%;width:${width}%;height:${height}%;" data-block-no="${b.block_no}">
          <button class="pdf-block-btn" type="button" data-pdf-block="${b.block_no}" title="翻译此段并收藏重点例句">译</button>
        </div>
      `;
    })
    .join("");

  const wordsHtml = words
    .map((w, idx) => {
      const left = (w.x0 * 100).toFixed(3);
      const top = (w.y0 * 100).toFixed(3);
      const width = Math.max((w.x1 - w.x0) * 100, 0.5).toFixed(3);
      const height = Math.max((w.y1 - w.y0) * 100, 0.75).toFixed(3);
      const level = getWordMasteryLevel(w.text, savedWordLevels);
      const savedCls = level ? ` is-saved-vocab vocab-${level}` : "";
      return `
        <span class="pdf-word-hit${savedCls}"
          style="left:${left}%;top:${top}%;width:${width}%;height:${height}%;"
          data-word-idx="${idx}"
          data-word="${escapeHtml(w.text)}"
          title="${escapeHtml(w.text)} · 点击查词 / 拖拽框选"></span>
      `;
    })
    .join("");

  const isScannedPage = words.length === 0;
  const scanWarnHtml = isScannedPage
    ? `<div class="word-popover-warn" style="margin-bottom:10px;">⚠️ 检测到当前 PDF 页面为<strong>纯扫描图片版（不含可选文字层）</strong>，暂无法点词或拉框翻译。建议先用免费 OCR 工具转为双层可检索 PDF 后重新导入。</div>`
    : "";

  container.innerHTML = `
    <div class="pdf-stage">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;font-size:12.5px;color:var(--text-muted);flex-wrap:wrap;gap:8px;">
        <span>
          PDF 原版 · 第 ${layout.page_number} / ${layout.total_pages} 页
          <span id="pdf-aim-preview" class="badge" style="margin-left:6px;display:none;"></span>
        </span>
        <div style="display:flex;align-items:center;gap:6px;">
          <div class="view-toggle" id="pdf-pointer-toggle" title="平板/触屏可切换「框选」直接在原版页面用手指拉框选词句">
            <button type="button" class="view-toggle-btn active" data-pdf-tool="tap">👆 点词</button>
            <button type="button" class="view-toggle-btn" data-pdf-tool="marquee">🔲 框选</button>
          </div>
        </div>
      </div>
      ${scanWarnHtml}
      <div class="pdf-page-box" id="pdf-page-box">
        <img class="pdf-page-img" src="${imgUrl}" alt="PDF 第 ${pageNumber} 页" draggable="false" />
        <div class="pdf-overlay-layer" id="pdf-overlay-layer">
          ${blocksHtml}
          ${wordsHtml}
          <div class="pdf-marquee-box hidden" id="pdf-marquee-box"></div>
        </div>
      </div>
    </div>
  `;

  const pageBox = container.querySelector("#pdf-page-box");
  const marqueeEl = container.querySelector("#pdf-marquee-box");
  const aimPreviewEl = container.querySelector("#pdf-aim-preview");
  const wordEls = Array.from(container.querySelectorAll(".pdf-word-hit"));
  const blockMap = new Map((layout.blocks || []).map((b) => [String(b.block_no), b.text]));

  container.querySelector("#pdf-pointer-toggle")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-pdf-tool]");
    if (!btn) return;
    touchSelectMode = btn.getAttribute("data-pdf-tool") === "marquee";
    container.querySelectorAll("#pdf-pointer-toggle .view-toggle-btn").forEach((b) => {
      b.classList.toggle("active", b === btn);
    });
    pageBox.classList.toggle("marquee-touch-mode", touchSelectMode);
  });

  // 统一 Pointer Events（电脑鼠标随时支持点词+拉框；平板触屏点「框选」后支持手指精准拉框）
  let dragging = false;
  let justDragged = false;
  let activePointerId = null;
  let startX = 0;
  let startY = 0;

  function getNormBox(curX, curY) {
    const rect = pageBox.getBoundingClientRect();
    const x0 = Math.max(0, Math.min(startX, curX) - rect.left) / rect.width;
    const x1 = Math.min(rect.width, Math.max(startX, curX) - rect.left) / rect.width;
    const y0 = Math.max(0, Math.min(startY, curY) - rect.top) / rect.height;
    const y1 = Math.min(rect.height, Math.max(startY, curY) - rect.top) / rect.height;
    return { x0, y0, x1, y1, rect };
  }

  // 升级为 30% 交集重叠判定（或中心点落框），大幅减少边缘漏选
  function hitsBox(w, box) {
    const cx = (w.x0 + w.x1) / 2;
    const cy = (w.y0 + w.y1) / 2;
    if (cx >= box.x0 && cx <= box.x1 && cy >= box.y0 && cy <= box.y1) return true;
    const ox = Math.min(w.x1, box.x1) - Math.max(w.x0, box.x0);
    const oy = Math.min(w.y1, box.y1) - Math.max(w.y0, box.y0);
    if (ox <= 0 || oy <= 0) return false;
    const ww = Math.max(w.x1 - w.x0, 1e-4);
    const wh = Math.max(w.y1 - w.y0, 1e-4);
    return ox / ww >= 0.3 && oy / wh >= 0.3;
  }

  pageBox.addEventListener("pointerdown", (e) => {
    if (e.target.closest("[data-pdf-block]")) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    // 触屏非框选模式下不拦截手指滑动翻页
    if (e.pointerType !== "mouse" && !touchSelectMode) return;
    dragging = true;
    justDragged = false;
    activePointerId = e.pointerId;
    startX = e.clientX;
    startY = e.clientY;
  });

  const onPointerMove = (e) => {
    if (!dragging || e.pointerId !== activePointerId) return;
    const dist = Math.hypot(e.clientX - startX, e.clientY - startY);
    if (dist < 8) return;
    justDragged = true;
    const box = getNormBox(e.clientX, e.clientY);
    marqueeEl.style.left = `${(box.x0 * 100).toFixed(2)}%`;
    marqueeEl.style.top = `${(box.y0 * 100).toFixed(2)}%`;
    marqueeEl.style.width = `${((box.x1 - box.x0) * 100).toFixed(2)}%`;
    marqueeEl.style.height = `${((box.y1 - box.y0) * 100).toFixed(2)}%`;
    marqueeEl.classList.remove("hidden");

    wordEls.forEach((el, i) => {
      el.classList.toggle("in-marquee", hitsBox(words[i], box));
    });
  };

  const onPointerUp = (e) => {
    if (!dragging || e.pointerId !== activePointerId) return;
    dragging = false;
    activePointerId = null;
    marqueeEl.classList.add("hidden");
    wordEls.forEach((el) => el.classList.remove("in-marquee"));

    if (!justDragged) return;
    const box = getNormBox(e.clientX, e.clientY);
    const picked = words.filter((w) => hitsBox(w, box));
    if (picked.length === 1 && onWordClick) {
      // 拉框只选中单个单词时，直接弹出 0ms 单词查词浮窗（带音标/考纲/收藏）
      const single = picked[0];
      const idx = words.indexOf(single);
      const anchorRect =
        (idx >= 0 && wordEls[idx]?.getBoundingClientRect()) ||
        new DOMRect(e.clientX, e.clientY, 10, 10);
      onWordClick({
        word: single.text,
        contextSentence: single.context || single.text,
        sentenceIndex: single.block_no || 0,
        anchorRect,
      });
    } else if (picked.length > 1 && onBlockTranslate) {
      picked.sort((a, b) => {
        if (Math.abs(a.y0 - b.y0) > 0.012) return a.y0 - b.y0;
        return a.x0 - b.x0;
      });
      const joined = picked
        .map((w) => w.text)
        .join(" ")
        .replace(/-\s+/g, "")
        .replace(/\s+/g, " ")
        .trim();
      if (joined) {
        onBlockTranslate({
          text: joined,
          sentenceIndex: picked[0].block_no || 0,
        });
      }
    }
    setTimeout(() => {
      justDragged = false;
    }, 30);
  };

  document.addEventListener("pointermove", onPointerMove);
  document.addEventListener("pointerup", onPointerUp);
  document.addEventListener("pointercancel", onPointerUp);

  wordEls.forEach((el) => {
    el.addEventListener("mouseenter", () => {
      if (aimPreviewEl) {
        aimPreviewEl.textContent = `瞄准：${el.getAttribute("data-word") || ""}`;
        aimPreviewEl.style.display = "inline-flex";
      }
    });
    el.addEventListener("mouseleave", () => {
      if (aimPreviewEl) aimPreviewEl.style.display = "none";
    });
    el.addEventListener("click", (e) => {
      if (justDragged) return;
      e.stopPropagation();
      const idx = Number(el.getAttribute("data-word-idx"));
      const item = words[idx];
      if (item && onWordClick) {
        onWordClick({
          word: item.text,
          contextSentence: item.context || item.text,
          sentenceIndex: item.block_no || 0,
          anchorRect: el.getBoundingClientRect(),
        });
      }
    });
  });

  container.querySelectorAll("[data-pdf-block]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const bno = btn.getAttribute("data-pdf-block");
      const text = blockMap.get(bno);
      if (text && onBlockTranslate) {
        onBlockTranslate({
          text,
          sentenceIndex: Number(bno) || 0,
        });
      }
    });
  });

  return () => {
    document.removeEventListener("pointermove", onPointerMove);
    document.removeEventListener("pointerup", onPointerUp);
    document.removeEventListener("pointercancel", onPointerUp);
  };
}

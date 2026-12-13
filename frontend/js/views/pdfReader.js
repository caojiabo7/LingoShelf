/**
 * PDF 原版页面渲染 + 透明可点击词层 + 页码直达/缩放 + 电脑鼠标/平板触屏精准框选翻译组件（零外网 CDN 依赖）。
 */

import { api } from "../api.js";
import { escapeHtml, getWordMasteryLevel } from "../utils.js";

const PDF_ZOOM_LEVELS = [60, 75, 90, 100, 115, 130, 150, 175, 200];
let rememberedTouchSelectMode = false;

function getSavedPdfZoom() {
  const raw = Number(localStorage.getItem("lingoshelf_pdf_zoom") || 100);
  if (!Number.isFinite(raw)) return 100;
  return Math.max(60, Math.min(200, Math.round(raw)));
}

export async function renderPdfOriginalPage({
  container,
  bookId,
  pageNumber,
  totalPages = 0,
  savedWordLevels,
  pageHighlights = [],
  onWordClick,
  onBlockTranslate,
  onPageChange,
}) {
  container.innerHTML = `<div class="pdf-stage"><div class="empty-state">正在渲染第 ${pageNumber} 页高清原版 PDF...</div></div>`;

  const layout = await api.getPdfLayout(bookId, pageNumber);
  const imgUrl = layout.image_url || `/api/books/${bookId}/pdf/page/${pageNumber}/image`;
  const words = layout.words || [];
  const curPage = Number(layout.page_number || pageNumber || 1);
  const maxPages = Number(layout.total_pages || totalPages || curPage);
  let touchSelectMode = rememberedTouchSelectMode;
  let zoomPct = getSavedPdfZoom();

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

  const highlightsHtml = (pageHighlights || [])
    .map((hl) => {
      try {
        const r = typeof hl.rect_json === "string" ? JSON.parse(hl.rect_json || "null") : hl.rect_json;
        if (!r || typeof r.x0 !== "number") return "";
        const left = (r.x0 * 100).toFixed(3);
        const top = (r.y0 * 100).toFixed(3);
        const width = Math.max((r.x1 - r.x0) * 100, 1).toFixed(3);
        const height = Math.max((r.y1 - r.y0) * 100, 1).toFixed(3);
        const colorCls = ["amber", "green", "blue"].includes(hl.color) ? hl.color : "amber";
        const tip = [hl.quote, hl.note ? `批注：${hl.note}` : ""].filter(Boolean).join(" · ");
        return `<div class="pdf-highlight-rect hl-${colorCls}" style="left:${left}%;top:${top}%;width:${width}%;height:${height}%;" title="${escapeHtml(tip)}"></div>`;
      } catch {
        return "";
      }
    })
    .join("");

  const isScannedPage = words.length === 0;
  const scanWarnHtml = isScannedPage
    ? `<div class="word-popover-warn" style="margin-bottom:10px;">⚠️ 检测到当前 PDF 页面为<strong>纯扫描图片版（不含可选文字层）</strong>，暂无法点词或拉框翻译。建议先用免费 OCR 工具转为双层可检索 PDF 后重新导入。</div>`
    : "";

  container.innerHTML = `
    <div class="pdf-stage">
      <div class="pdf-stage-bar">
        <div class="pdf-stage-bar-left">
          <div class="pdf-pager-mini" title="支持输入页码回车直达，或使用键盘 ← / → 翻页">
            <button type="button" class="btn btn-sm btn-ghost pdf-mini-btn" id="pdf-prev-page" ${curPage <= 1 ? "disabled" : ""} aria-label="上一页">‹</button>
            <input type="number" class="input pdf-page-input" id="pdf-page-jump-input" min="1" max="${maxPages}" value="${curPage}" aria-label="页码跳转" />
            <span class="pdf-page-total">/ ${maxPages} 页</span>
            <button type="button" class="btn btn-sm btn-ghost pdf-mini-btn" id="pdf-next-page" ${curPage >= maxPages ? "disabled" : ""} aria-label="下一页">›</button>
          </div>
          <span id="pdf-aim-preview" class="badge" style="display:none;"></span>
        </div>
        <div class="pdf-stage-bar-right">
          <div class="pdf-zoom-group" title="缩放页面大小（点击中间比例可恢复适应宽度）">
            <button type="button" class="btn btn-sm btn-ghost pdf-mini-btn" id="pdf-zoom-out" aria-label="缩小">−</button>
            <button type="button" class="btn btn-sm btn-ghost pdf-zoom-reset" id="pdf-zoom-reset" title="点击恢复 100% 适应宽度">${zoomPct}%</button>
            <button type="button" class="btn btn-sm btn-ghost pdf-mini-btn" id="pdf-zoom-in" aria-label="放大">+</button>
          </div>
          <div class="view-toggle" id="pdf-pointer-toggle" title="点词模式：轻点查词（电脑鼠标随时可拖框）；框选模式：触屏/鼠标直接拉框译多词">
            <button type="button" class="view-toggle-btn ${!touchSelectMode ? "active" : ""}" data-pdf-tool="tap">👆 点词</button>
            <button type="button" class="view-toggle-btn ${touchSelectMode ? "active" : ""}" data-pdf-tool="marquee">🔲 框选</button>
          </div>
        </div>
      </div>
      ${scanWarnHtml}
      <div class="pdf-page-scroll" id="pdf-page-scroll">
        <div class="pdf-page-box ${touchSelectMode ? "marquee-touch-mode" : ""}" id="pdf-page-box">
          <img class="pdf-page-img" src="${imgUrl}" alt="PDF 第 ${curPage} 页" draggable="false" />
          <div class="pdf-overlay-layer" id="pdf-overlay-layer">
            ${highlightsHtml}
            ${blocksHtml}
            ${wordsHtml}
            <div class="pdf-marquee-box hidden" id="pdf-marquee-box"></div>
          </div>
        </div>
      </div>
    </div>
  `;

  const pageBox = container.querySelector("#pdf-page-box");
  const marqueeEl = container.querySelector("#pdf-marquee-box");
  const aimPreviewEl = container.querySelector("#pdf-aim-preview");
  const zoomResetBtn = container.querySelector("#pdf-zoom-reset");
  const zoomOutBtn = container.querySelector("#pdf-zoom-out");
  const zoomInBtn = container.querySelector("#pdf-zoom-in");
  const pageInput = container.querySelector("#pdf-page-jump-input");
  const wordEls = Array.from(container.querySelectorAll(".pdf-word-hit"));
  const blockMap = new Map((layout.blocks || []).map((b) => [String(b.block_no), b.text]));

  // ============== 顶部页码直达与快捷翻页 ==============
  function jumpToPage(targetPage) {
    if (!onPageChange) return;
    const clamped = Math.max(1, Math.min(maxPages, Math.round(Number(targetPage) || curPage)));
    if (pageInput) pageInput.value = String(clamped);
    if (clamped !== curPage) {
      onPageChange(clamped - 1);
    }
  }

  container.querySelector("#pdf-prev-page")?.addEventListener("click", () => {
    if (curPage > 1) jumpToPage(curPage - 1);
  });
  container.querySelector("#pdf-next-page")?.addEventListener("click", () => {
    if (curPage < maxPages) jumpToPage(curPage + 1);
  });
  pageInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      jumpToPage(pageInput.value);
      pageInput.blur();
    }
  });
  pageInput?.addEventListener("change", () => {
    jumpToPage(pageInput.value);
  });

  // ============== 缩放控制（百分比词层同步精准对齐） ==============
  function applyZoom(nextPct) {
    zoomPct = Math.max(PDF_ZOOM_LEVELS[0], Math.min(PDF_ZOOM_LEVELS[PDF_ZOOM_LEVELS.length - 1], Math.round(nextPct)));
    localStorage.setItem("lingoshelf_pdf_zoom", String(zoomPct));
    pageBox.style.width = `${zoomPct}%`;
    if (zoomResetBtn) zoomResetBtn.textContent = `${zoomPct}%`;
    if (zoomOutBtn) zoomOutBtn.disabled = zoomPct <= PDF_ZOOM_LEVELS[0];
    if (zoomInBtn) zoomInBtn.disabled = zoomPct >= PDF_ZOOM_LEVELS[PDF_ZOOM_LEVELS.length - 1];
  }
  applyZoom(zoomPct);

  zoomOutBtn?.addEventListener("click", () => {
    const prev = [...PDF_ZOOM_LEVELS].reverse().find((z) => z < zoomPct);
    applyZoom(prev ?? PDF_ZOOM_LEVELS[0]);
  });
  zoomInBtn?.addEventListener("click", () => {
    const next = PDF_ZOOM_LEVELS.find((z) => z > zoomPct);
    applyZoom(next ?? PDF_ZOOM_LEVELS[PDF_ZOOM_LEVELS.length - 1]);
  });
  zoomResetBtn?.addEventListener("click", () => applyZoom(100));

  // ============== 点词 / 框选模式切换 ==============
  container.querySelector("#pdf-pointer-toggle")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-pdf-tool]");
    if (!btn) return;
    touchSelectMode = btn.getAttribute("data-pdf-tool") === "marquee";
    rememberedTouchSelectMode = touchSelectMode;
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
  let lastX = 0;
  let lastY = 0;

  function getNormBox(curX, curY) {
    const rect = pageBox.getBoundingClientRect();
    const w = Math.max(rect.width, 1);
    const h = Math.max(rect.height, 1);
    const x0 = Math.max(0, Math.min(startX, curX) - rect.left) / w;
    const x1 = Math.min(w, Math.max(startX, curX) - rect.left) / w;
    const y0 = Math.max(0, Math.min(startY, curY) - rect.top) / h;
    const y1 = Math.min(h, Math.max(startY, curY) - rect.top) / h;
    return { x0, y0, x1, y1, rect };
  }

  // 30% 交集重叠判定（同时兼容用户水平直线横划选一行词组与对角矩形框选多行）
  function hitsBox(w, box) {
    const cx = (w.x0 + w.x1) / 2;
    const cy = (w.y0 + w.y1) / 2;
    if (cx >= box.x0 && cx <= box.x1 && cy >= box.y0 && cy <= box.y1) return true;
    const ox = Math.min(w.x1, box.x1) - Math.max(w.x0, box.x0);
    if (ox <= 0) return false;
    const ww = Math.max(w.x1 - w.x0, 1e-4);
    const wh = Math.max(w.y1 - w.y0, 1e-4);
    // 水平横划（选框高度极窄）时，只要横划中线穿过单词垂直范围且水平重叠 >= 30% 即命中
    if (box.y1 - box.y0 < wh * 0.45) {
      const midY = (box.y0 + box.y1) / 2;
      if (midY >= w.y0 && midY <= w.y1 && ox / ww >= 0.3) return true;
    }
    const oy = Math.min(w.y1, box.y1) - Math.max(w.y0, box.y0);
    if (oy <= 0) return false;
    return ox / ww >= 0.3 && oy / wh >= 0.3;
  }

  function resetMarqueeVisual() {
    dragging = false;
    activePointerId = null;
    marqueeEl.classList.add("hidden");
    wordEls.forEach((el) => el.classList.remove("in-marquee"));
  }

  // 禁止浏览器原生图片拖拽抢占鼠标事件
  pageBox.addEventListener("dragstart", (e) => e.preventDefault());

  pageBox.addEventListener("pointerdown", (e) => {
    if (e.target.closest("[data-pdf-block]")) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    // 触屏非框选模式下不拦截手指滑动翻页
    if (e.pointerType !== "mouse" && !touchSelectMode) return;
    e.preventDefault();
    dragging = true;
    justDragged = false;
    activePointerId = e.pointerId;
    startX = e.clientX;
    startY = e.clientY;
    lastX = e.clientX;
    lastY = e.clientY;
    try {
      pageBox.setPointerCapture(e.pointerId);
    } catch {}
  });

  const onPointerMove = (e) => {
    if (!dragging || e.pointerId !== activePointerId) return;
    lastX = e.clientX;
    lastY = e.clientY;
    const dist = Math.hypot(e.clientX - startX, e.clientY - startY);
    if (dist < 6) return;
    e.preventDefault();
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
    const endX = Number.isFinite(e.clientX) ? e.clientX : lastX;
    const endY = Number.isFinite(e.clientY) ? e.clientY : lastY;
    try {
      if (pageBox.hasPointerCapture && pageBox.hasPointerCapture(e.pointerId)) {
        pageBox.releasePointerCapture(e.pointerId);
      }
    } catch {}
    const wasDragged = justDragged || Math.hypot(endX - startX, endY - startY) >= 6;
    resetMarqueeVisual();

    if (!wasDragged) {
      // 轻点动作：在 setPointerCapture 后原元素的 click 可能重定向到 pageBox，手动命中下方单词确保点词 100% 灵敏
      const hitEl = document.elementFromPoint(endX, endY)?.closest?.(".pdf-word-hit");
      if (hitEl && pageBox.contains(hitEl) && onWordClick) {
        justDragged = true; // 防止紧随其后的原生 click 重复触发
        const idx = Number(hitEl.getAttribute("data-word-idx"));
        const item = words[idx];
        if (item) {
          onWordClick({
            word: item.text,
            contextSentence: item.context || item.text,
            sentenceIndex: item.block_no || 0,
            anchorRect: hitEl.getBoundingClientRect(),
          });
        }
        setTimeout(() => {
          justDragged = false;
        }, 60);
      }
      return;
    }

    justDragged = true;
    const box = getNormBox(endX, endY);
    const picked = words.filter((w) => hitsBox(w, box));
    if (picked.length === 1 && onWordClick) {
      // 拉框只选中单个单词时，直接弹出 0ms 单词查词浮窗（带音标/考纲/收藏）
      const single = picked[0];
      const idx = words.indexOf(single);
      const anchorRect =
        (idx >= 0 && wordEls[idx]?.getBoundingClientRect()) ||
        new DOMRect(endX, endY, 10, 10);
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
        const rx0 = Math.min(...picked.map((w) => w.x0));
        const ry0 = Math.min(...picked.map((w) => w.y0));
        const rx1 = Math.max(...picked.map((w) => w.x1));
        const ry1 = Math.max(...picked.map((w) => w.y1));
        onBlockTranslate({
          text: joined,
          sentenceIndex: picked[0].block_no || 0,
          rect: { x0: rx0, y0: ry0, x1: rx1, y1: ry1 },
        });
      }
    }
    setTimeout(() => {
      justDragged = false;
    }, 60);
  };

  const onPointerCancel = (e) => {
    if (!dragging || e.pointerId !== activePointerId) return;
    resetMarqueeVisual();
  };

  document.addEventListener("pointermove", onPointerMove);
  document.addEventListener("pointerup", onPointerUp);
  document.addEventListener("pointercancel", onPointerCancel);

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

  const blockObjMap = new Map((layout.blocks || []).map((b) => [String(b.block_no), b]));
  container.querySelectorAll("[data-pdf-block]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const bno = btn.getAttribute("data-pdf-block");
      const text = blockMap.get(bno);
      const bObj = blockObjMap.get(bno);
      if (text && onBlockTranslate) {
        onBlockTranslate({
          text,
          sentenceIndex: Number(bno) || 0,
          rect: bObj ? { x0: bObj.x0, y0: bObj.y0, x1: bObj.x1, y1: bObj.y1 } : null,
        });
      }
    });
  });

  return () => {
    document.removeEventListener("pointermove", onPointerMove);
    document.removeEventListener("pointerup", onPointerUp);
    document.removeEventListener("pointercancel", onPointerCancel);
  };
}

/**
 * PDF 原版页面渲染 + 透明可点击词层 + 鼠标拖拽框选翻译组件（零外网 CDN 依赖）。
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
      const height = Math.max((w.y1 - w.y0) * 100, 0.8).toFixed(3);
      const level = getWordMasteryLevel(w.text, savedWordLevels);
      const savedCls = level ? ` is-saved-vocab vocab-${level}` : "";
      return `
        <span class="pdf-word-hit${savedCls}"
          style="left:${left}%;top:${top}%;width:${width}%;height:${height}%;"
          data-word-idx="${idx}"
          data-word="${escapeHtml(w.text)}"
          title="点击查词 · 按住拖拽可框选多行翻译"></span>
      `;
    })
    .join("");

  const isScannedPage = words.length === 0;
  const scanWarnHtml = isScannedPage
    ? `<div class="word-popover-warn" style="margin-bottom:10px;">⚠️ 检测到当前 PDF 页面为<strong>纯扫描图片版（不含可选文字层）</strong>，暂无法点词或拉框翻译。建议先用免费 OCR 工具转为双层可检索 PDF 后重新导入。</div>`
    : "";

  container.innerHTML = `
    <div class="pdf-stage">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;font-size:12.5px;color:var(--text-muted);flex-wrap:wrap;gap:6px;">
        <span>PDF 原版视图 · 第 ${layout.page_number} / ${layout.total_pages} 页（点词 0ms 查词 · <strong>按住鼠标拖拽拉框</strong>可精准框选任意连续几行翻译 · 顶部可切流式双语）</span>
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
  const wordEls = Array.from(container.querySelectorAll(".pdf-word-hit"));
  const blockMap = new Map((layout.blocks || []).map((b) => [String(b.block_no), b.text]));

  // 鼠标拖拽拉框选词翻译（双栏论文 / 真题 PDF 神器）
  let dragging = false;
  let justDragged = false;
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

  function hitsBox(w, box) {
    const cx = (w.x0 + w.x1) / 2;
    const cy = (w.y0 + w.y1) / 2;
    return cx >= box.x0 && cx <= box.x1 && cy >= box.y0 && cy <= box.y1;
  }

  pageBox.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || e.target.closest("[data-pdf-block]")) return;
    dragging = true;
    justDragged = false;
    startX = e.clientX;
    startY = e.clientY;
  });

  const onMouseMove = (e) => {
    if (!dragging) return;
    const dist = Math.hypot(e.clientX - startX, e.clientY - startY);
    if (dist < 10) return;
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

  const onMouseUp = (e) => {
    if (!dragging) return;
    dragging = false;
    marqueeEl.classList.add("hidden");
    wordEls.forEach((el) => el.classList.remove("in-marquee"));

    if (!justDragged) return;
    const box = getNormBox(e.clientX, e.clientY);
    const picked = words.filter((w) => hitsBox(w, box));
    if (picked.length > 0 && onBlockTranslate) {
      // 按行从上到下、行内从左到右拼接为自然句子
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

  document.addEventListener("mousemove", onMouseMove);
  document.addEventListener("mouseup", onMouseUp);

  wordEls.forEach((el) => {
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
    document.removeEventListener("mousemove", onMouseMove);
    document.removeEventListener("mouseup", onMouseUp);
  };
}

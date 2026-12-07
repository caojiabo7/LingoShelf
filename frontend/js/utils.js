/**
 * 通用工具：HTML 转义、分词与生词高亮、语音朗读、模态框控制。
 */

export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function normalizeWord(raw) {
  return String(raw || "").replace(/^[^A-Za-z0-9\u00c0-\u024f\u4e00-\u9fff]+|[^A-Za-z0-9\u00c0-\u024f\u4e00-\u9fff]+$/g, "");
}

export function simpleLemma(word) {
  const w = normalizeWord(word).toLowerCase();
  if (w.length <= 3) return w;
  if (w.endsWith("ies") && w.length > 4) return w.slice(0, -3) + "y";
  if (/(shes|ches|xes|zes|sses)$/.test(w)) return w.slice(0, -2);
  if (w.endsWith("s") && !/(ss|us|is)$/.test(w)) return w.slice(0, -1);
  return w;
}

export function getCandidateLemmas(rawWord) {
  const w = normalizeWord(rawWord).toLowerCase();
  if (!w) return [];
  const list = [w, simpleLemma(w)];
  if (w.length > 4) {
    if (w.endsWith("ied")) list.push(w.slice(0, -3) + "y");
    if (w.endsWith("ed")) {
      list.push(w.slice(0, -2), w.slice(0, -1));
      if (w.length > 5 && w[w.length - 3] === w[w.length - 4]) {
        list.push(w.slice(0, -3));
      }
    }
    if (w.endsWith("ing") && w.length > 5) {
      list.push(w.slice(0, -3), w.slice(0, -3) + "e");
      if (w.length > 6 && w[w.length - 4] === w[w.length - 5]) {
        list.push(w.slice(0, -4));
      }
    }
  }
  return Array.from(new Set(list));
}

export function getWordMasteryLevel(rawWord, savedLevels) {
  if (!savedLevels) return null;
  const candidates = getCandidateLemmas(rawWord);
  if (candidates.length === 0) return null;
  for (const c of candidates) {
    if (savedLevels instanceof Map && savedLevels.has(c)) return savedLevels.get(c);
    if (savedLevels instanceof Set && savedLevels.has(c)) return "new";
    if (!(savedLevels instanceof Map) && !(savedLevels instanceof Set) && savedLevels[c]) return savedLevels[c];
  }
  return null;
}

export function isSavedWord(rawWord, savedLevels) {
  return Boolean(getWordMasteryLevel(rawWord, savedLevels));
}

/**
 * 将句子切分为可点击单词 HTML，并按 SM-2 掌握度分级应用高亮样式：
 * - new (repetitions <= 1): 琥珀色淡底强提醒
 * - learning (repetitions == 2): 极淡蓝色细下划线
 * - mastered (repetitions >= 3): 隐去视觉高亮，仅保留数据标记
 */
const zhSegmenter =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter("zh-CN", { granularity: "word" })
    : null;

function wrapWordSpan(word, savedLevels) {
  const level = getWordMasteryLevel(word, savedLevels);
  const levelCls = level ? ` is-saved-vocab vocab-${level}` : "";
  const titleAttr = level === "mastered" ? ' title="✓ 已掌握词汇"' : "";
  return `<span class="r-word${levelCls}" data-word="${escapeHtml(word)}"${titleAttr}>${escapeHtml(word)}</span>`;
}

function renderNonLatinSegment(segment, savedLevels) {
  if (!segment || !zhSegmenter || !/[\u4e00-\u9fff]/.test(segment)) {
    return escapeHtml(segment);
  }
  let out = "";
  for (const part of zhSegmenter.segment(segment)) {
    if (part.isWordLike && /[\u4e00-\u9fff]/.test(part.segment)) {
      out += wrapWordSpan(part.segment, savedLevels);
    } else {
      out += escapeHtml(part.segment);
    }
  }
  return out;
}

export function renderInteractiveSentenceHtml(sentenceText, savedLevels) {
  const tokenRegex = /([A-Za-z\u00c0-\u024f]+(?:['’-][A-Za-z\u00c0-\u024f]+)*)/g;
  let lastIndex = 0;
  let html = "";
  let match;

  while ((match = tokenRegex.exec(sentenceText)) !== null) {
    if (match.index > lastIndex) {
      html += renderNonLatinSegment(sentenceText.slice(lastIndex, match.index), savedLevels);
    }
    const word = match[0];
    html += wrapWordSpan(word, savedLevels);
    lastIndex = match.index + word.length;
  }

  if (lastIndex < sentenceText.length) {
    html += renderNonLatinSegment(sentenceText.slice(lastIndex), savedLevels);
  }
  return html;
}

/**
 * 朗读单词或句子：优先真人音频 URL，自动降级至浏览器 Web Speech API。
 */
export function speakText(text, lang = "en-US", audioUrl = "") {
  if (audioUrl) {
    try {
      const audio = new Audio(audioUrl);
      audio.play().catch(() => _speakByTts(text, lang));
      return;
    } catch {
      // 降级到 TTS
    }
  }
  _speakByTts(text, lang);
}

function _speakByTts(text, lang) {
  if (!("speechSynthesis" in window)) return;
  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(text);
  const langMap = {
    en: "en-US",
    "zh-CN": "zh-CN",
    "zh-TW": "zh-TW",
    ja: "ja-JP",
    ko: "ko-KR",
    fr: "fr-FR",
    de: "de-DE",
    es: "es-ES",
    ru: "ru-RU",
  };
  utter.lang = langMap[lang] || lang || "en-US";
  utter.rate = 0.96;
  window.speechSynthesis.speak(utter);
}

export function formatShortDate(isoStr) {
  if (!isoStr) return "";
  return String(isoStr).slice(0, 10);
}

/**
 * 通用模态框开关工具。
 */
export function openModal(title, bodyHtml, onMount) {
  const backdrop = document.getElementById("modal-backdrop");
  const titleEl = document.getElementById("modal-title");
  const bodyEl = document.getElementById("modal-body");
  titleEl.textContent = title;
  bodyEl.innerHTML = bodyHtml;
  backdrop.classList.remove("hidden");
  if (typeof onMount === "function") {
    onMount(bodyEl);
  }
}

export function closeModal() {
  const backdrop = document.getElementById("modal-backdrop");
  if (backdrop) backdrop.classList.add("hidden");
}

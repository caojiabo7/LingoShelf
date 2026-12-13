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
 * 将底层翻译引擎代号映射为面向读者的友好中文名称。
 */
export function formatEngineLabel(engine, cached = false) {
  const raw = String(engine || "").trim().toLowerCase();
  const map = {
    local_dict: "本地离线词典 · 0ms",
    youdao_dict: "有道词典 · 简体",
    free_cn: "在线简体翻译",
    free: "在线翻译",
    mymemory: "在线翻译",
    google: "在线翻译",
    openai: "AI 语境精译",
    llm: "AI 语境精译",
    glossary: "专业术语库",
    offline_fallback: "离线基础释义",
  };
  let label = map[raw] || (raw.startsWith("openai") || raw.startsWith("llm") ? "AI 语境精译" : "在线翻译");
  if (cached && raw !== "local_dict") {
    label += " · 缓存";
  }
  return label;
}

/**
 * 清洗词典原始释义中的噪点（如孤立 s.、过密领域方括号、与独立词性徽章重复的前缀）。
 */
export function formatDictMeaning(rawText, pos = "") {
  let s = String(rawText || "").replace(/\r?\n+/g, "；").trim();
  if (!s) return "";
  // 清理孤立的原始词典缩写 s. / pl. 残片
  s = s.replace(/(^|[；;]\s*)s\.\s+/gi, "$1");
  // 将常见简写词性标准化（例如 a. -> adj.）
  s = s.replace(/(^|[；;]\s*)a\.\s+/g, "$1adj. ");
  // 将生硬的方括号学科标记如 [化]、[医]、[计] 转为更温和的中文括号，且若开头仅剩噪点则清理
  s = s.replace(/\[([^\]]{1,4})\]\s*/g, "（$1）");
  // 若界面已独立展示词性徽章（如 n. / v.），去除释义开头完全重复的词性前缀
  const cleanPos = String(pos || "").trim().replace(/\.$/, "");
  if (cleanPos) {
    const posRe = new RegExp(`^${cleanPos.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.?\\s+`, "i");
    s = s.replace(posRe, "");
  }
  s = s.replace(/\s{2,}/g, " ").replace(/；{2,}/g, "；").replace(/^[；;，,\s]+/, "").trim();
  return s || String(rawText || "").trim();
}

/**
 * 将逗号/分号拼接的标签字符串或数组拆分为去重后的独立标签列表。
 */
export function splitTags(tags) {
  const arr = Array.isArray(tags) ? tags : [tags];
  const out = [];
  const seen = new Set();
  for (const item of arr) {
    String(item || "")
      .split(/[,，;；]+/)
      .map((t) => t.trim())
      .filter(Boolean)
      .forEach((t) => {
        if (!seen.has(t)) {
          seen.add(t);
          out.push(t);
        }
      });
  }
  return out;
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

/**
 * 渲染学习数据统计与近 30 天打卡热力图（供闪卡页底部看板与首页统计弹窗复用）。
 */
export function renderStudyStatsHtml(stats) {
  if (!stats) return `<div class="empty-state">暂无学习统计数据</div>`;
  const dist = stats.vocab_distribution || { new: 0, learning: 0, mastered: 0, known: 0 };
  const totalVocab = Math.max(1, dist.new + dist.learning + dist.mastered + dist.known);
  const pct = (n) => ((n / totalVocab) * 100).toFixed(1);
  const heatmap = stats.heatmap || [];

  return `
    <div class="study-dashboard">
      <div class="dash-kpi-grid">
        <div class="dash-kpi">
          <div class="dash-kpi-val">🔥 ${stats.streak_days || 0} 天</div>
          <div class="dash-kpi-sub">连续打卡（累计 ${stats.total_active_days || 0} 天）</div>
        </div>
        <div class="dash-kpi">
          <div class="dash-kpi-val">⏱ ${stats.total_reading_minutes || 0} 分钟</div>
          <div class="dash-kpi-sub">累计阅读（今日 ${stats.today_reading_minutes || 0} 分钟）</div>
        </div>
        <div class="dash-kpi">
          <div class="dash-kpi-val">🧠 ${stats.total_reviews || 0} 次</div>
          <div class="dash-kpi-sub">累计复习（今日 ${stats.today_reviews || 0} 次）</div>
        </div>
        <div class="dash-kpi">
          <div class="dash-kpi-val">🔖 ${stats.bookmark_total || 0} 条</div>
          <div class="dash-kpi-sub">书签与批注（例句 ${stats.sentence_total || 0} 条）</div>
        </div>
      </div>

      <div class="dash-section">
        <div class="dash-section-head">
          <strong>词汇量掌握分布</strong>
          <span style="font-size:12px;color:var(--text-muted);">
            新词 ${dist.new} · 巩固中 ${dist.learning} · 已掌握 ${dist.mastered} · 标已知 ${dist.known}
          </span>
        </div>
        <div class="vocab-dist-bar">
          <span class="vd-seg vd-new" style="width:${pct(dist.new)}%;" title="新词：${dist.new}"></span>
          <span class="vd-seg vd-learning" style="width:${pct(dist.learning)}%;" title="巩固中：${dist.learning}"></span>
          <span class="vd-seg vd-mastered" style="width:${pct(dist.mastered)}%;" title="已掌握：${dist.mastered}"></span>
          <span class="vd-seg vd-known" style="width:${pct(dist.known)}%;" title="已知词：${dist.known}"></span>
        </div>
      </div>

      <div class="dash-section">
        <div class="dash-section-head">
          <strong>近 30 天学习打卡热力图</strong>
          <span style="font-size:11.5px;color:var(--text-muted);">浅 → 深表示当日活跃度</span>
        </div>
        <div class="heatmap-grid">
          ${heatmap
            .map(
              (cell) =>
                `<span class="hm-cell hm-l${cell.level || 0}" title="${escapeHtml(cell.date)} · 阅读 ${cell.reading_minutes} 分钟 · 复习 ${cell.reviews} 次 · 新收 ${cell.vocab_added} 词"></span>`
            )
            .join("")}
        </div>
      </div>
    </div>
  `;
}

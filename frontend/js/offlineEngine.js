/**
 * LingoShelf 纯前端独立离线引擎（用于 Android / iOS Capacitor 原生 App 及 ?offline=1 独立模式）。
 *
 * 能力覆盖：
 * - IndexedDB 本地持久化（电子书、章节、PDF原文件、生词本、重点例句、术语库、已知词、阅读进度、译文缓存、用户配置）
 * - 自动解压加载内置 31,313 词 ECDICT 离线英汉词典（frontend/assets/ecdict_core.json.gz），0ms 查词与章节考纲难词预习
 * - 离线解析 TXT / Markdown / 粘贴文章 / EPUB（内置 JSZip）/ PDF（内置 PDF.js + 原版高清页渲染与归一化词层）
 * - 完整 SM-2 间隔重复算法、跨书语境索引 Concordance、Anki CSV / Markdown / JSON / 双语 HTML / 双语 EPUB 导出
 * - 原生 CapacitorHttp（无 CORS 限制）直连 DeepSeek / OpenAI / Gemini 或免费翻译接口
 * - 全量 JSON 数据导出备份与一键恢复，便于手机与电脑跨端迁移
 */

import { cleanTranslationText } from "./zhSimplify.js";

const DB_NAME = "lingoshelf_offline_v1";
const DB_VERSION = 2;

const LANGUAGES = [
  { code: "zh-CN", name: "简体中文" },
  { code: "zh-TW", name: "繁体中文" },
  { code: "en", name: "English" },
  { code: "ja", name: "日本語" },
  { code: "ko", name: "한국어" },
  { code: "fr", name: "Français" },
  { code: "de", name: "Deutsch" },
  { code: "es", name: "Español" },
];

const CATEGORIES = ["经典文学", "科技与科学", "学术阅读", "外刊精选", "社科人文", "其他资料"];
const DIFFICULTIES = ["入门", "进阶", "学术", "原著"];

const EXAM_TAG_LABELS = {
  zk: "中考",
  gk: "高考",
  cet4: "CET-4",
  cet6: "CET-6",
  ky: "考研",
  toefl: "TOEFL",
  ielts: "IELTS",
  gre: "GRE",
};

const LEVEL_TAGS = {
  cet4: new Set(["cet4", "cet6", "ky", "toefl", "ielts", "gre"]),
  cet6: new Set(["cet6", "ky", "toefl", "ielts", "gre"]),
  advanced: new Set(["cet6", "ky", "toefl", "ielts", "gre"]),
  gre: new Set(["toefl", "ielts", "gre"]),
  all: new Set(["zk", "gk", "cet4", "cet6", "ky", "toefl", "ielts", "gre"]),
};

const ABBREVIATIONS = new Set([
  "mr.", "mrs.", "ms.", "dr.", "prof.", "sr.", "jr.", "st.",
  "vs.", "etc.", "e.g.", "i.e.", "fig.", "no.", "vol.", "ch.",
  "jan.", "feb.", "mar.", "apr.", "jun.", "jul.", "aug.", "sep.", "oct.", "nov.", "dec.",
  "a.m.", "p.m.", "ph.d.", "b.c.", "a.d.", "u.s.", "u.k.",
]);

const SEED_BOOKS = [
  {
    title: "A Scandal in Bohemia (Excerpt)",
    author: "Arthur Conan Doyle",
    category: "经典文学",
    difficulty: "进阶",
    source_lang: "en",
    format: "md",
    visibility: "public",
    description: "福尔摩斯探案经典开篇精选，适合练习文学长难句与人物刻画词汇。",
    raw_text: `# Chapter I. The Observation

To Sherlock Holmes she is always the woman. I have seldom heard him mention her under any other name. In his eyes she eclipses and predominates the whole of her sex. It was not that he felt any emotion akin to love for Irene Adler. All emotions, and that one particularly, were abhorrent to his cold, precise but admirably balanced mind.

He was, I take it, the most perfect reasoning and observing machine that the world has seen, but as a lover he would have placed himself in a false position. He never spoke of the softer passions, save with a gibe and a sneer.

# Chapter II. Deduction at Baker Street

"You see, but you do not observe," Holmes remarked with a quiet smile. "The distinction is clear. For example, you have frequently seen the steps which lead up from the hall to this room."

"Frequently," I answered. "How often? Well, some hundreds of times."

"Then how many are there?" he asked. "How many? I do not know."

"Quite so! You have not observed. And yet you have seen. That is just my point. Now, I know that there are seventeen steps, because I have both seen and observed."`,
  },
  {
    title: "Scientific Thinking & Empirical Inquiry",
    author: "LingoShelf Academic Press",
    category: "学术阅读",
    difficulty: "学术",
    source_lang: "en",
    format: "md",
    visibility: "public",
    description: "聚焦科学方法、假说检验、相关性与可证伪性的高密度学术阅读短篇，富含雅思/托福/GRE 高频词。",
    raw_text: `# 1. Hypothesis and Falsifiability

Modern scientific inquiry relies heavily on the distinction between an untested hypothesis and an empirical consensus. A rigorous theory must possess falsifiability: researchers should be able to design an experiment whose outcome could potentially refute the claim.

When observations contradict an established model, scientists do not dismiss the anomaly lightly. Instead, they inspect the methodology, verify whether the correlation reflects genuine causation, and refine the underlying algorithm or framework.

# 2. Clarity Over Opaque Jargon

Academic writing sometimes suffers from opaque phrasing that obscures straightforward ideas. Fluency in scholarly English does not mean piling up extraordinary adjectives; rather, it requires precise terminology and transparent deduction.

Curiosity drives every lasting discovery. Whether analyzing information entropy in computer science or subtle shifts in historical documents, disciplined observation turns dubious assumptions into verifiable knowledge.`,
  },
];

// ================= IndexedDB 基础层 =================

let dbPromise = null;
let initPromise = null;
let dictPromise = null;
let dictMap = null; // word -> [phonetic, pos, tip, translation, exam_tags, collins]
let dictStats = { total_words: 0, exam_tagged_words: 0, ready: false };

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      const stores = [
        ["kv", { keyPath: "key" }],
        ["books", { keyPath: "id", autoIncrement: true }],
        ["chapters", { keyPath: "id", autoIncrement: true }],
        ["book_files", { keyPath: "book_id" }],
        ["vocab", { keyPath: "id", autoIncrement: true }],
        ["sentences", { keyPath: "id", autoIncrement: true }],
        ["glossary", { keyPath: "id", autoIncrement: true }],
        ["known_words", { keyPath: "lemma" }],
        ["progress", { keyPath: "book_id" }],
        ["trans_cache", { keyPath: "key" }],
        ["bookmarks", { keyPath: "id", autoIncrement: true }],
        ["study_logs", { keyPath: "study_date" }],
      ];
      for (const [name, opts] of stores) {
        if (!db.objectStoreNames.contains(name)) {
          const st = db.createObjectStore(name, opts);
          if (name === "chapters" || name === "bookmarks") st.createIndex("by_book", "book_id", { unique: false });
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("IndexedDB 打开失败"));
  });
  return dbPromise;
}

function txReq(storeName, mode, fn) {
  return openDB().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        let req;
        try {
          req = fn(store);
        } catch (err) {
          reject(err);
          return;
        }
        if (req && typeof req === "object" && "onsuccess" in req) {
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        } else {
          tx.oncomplete = () => resolve(req);
          tx.onerror = () => reject(tx.error);
        }
      })
  );
}

const idbGet = (s, k) => txReq(s, "readonly", (st) => st.get(k));
const idbGetAll = (s) => txReq(s, "readonly", (st) => st.getAll());
const idbPut = (s, v) => txReq(s, "readwrite", (st) => st.put(v));
const idbAdd = (s, v) => txReq(s, "readwrite", (st) => st.add(v));
const idbDelete = (s, k) => txReq(s, "readwrite", (st) => st.delete(k));
const idbClear = (s) => txReq(s, "readwrite", (st) => st.clear());

async function kvGet(key, fallback = null) {
  const row = await idbGet("kv", key);
  return row ? row.value : fallback;
}
async function kvSet(key, value) {
  await idbPut("kv", { key, value });
}

function nowIso() {
  return new Date().toISOString();
}

// ================= 离线 31k 词典加载与查询 =================

async function ensureDictLoaded() {
  if (dictMap) return dictMap;
  if (dictPromise) return dictPromise;

  dictPromise = (async () => {
    try {
      const dictUrl = new URL("../assets/ecdict_core.json.gz", import.meta.url).href;
      const resp = await fetch(dictUrl);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      let jsonText = "";
      const contentEncoding = (resp.headers.get("content-encoding") || "").toLowerCase();
      if (contentEncoding.includes("gzip")) {
        jsonText = await resp.text();
      } else if (typeof DecompressionStream !== "undefined") {
        const ds = new DecompressionStream("gzip");
        const decompressed = resp.body.pipeThrough(ds);
        jsonText = await new Response(decompressed).text();
      } else {
        // 极老 WebView 降级：尝试直接读取（若服务器自动解压）或使用内置核心词
        jsonText = await resp.text();
      }
      const parsed = JSON.parse(jsonText);
      dictMap = parsed;
      let tagged = 0;
      const keys = Object.keys(parsed);
      for (let i = 0; i < keys.length; i++) {
        if (parsed[keys[i]][4]) tagged += 1;
      }
      dictStats = { total_words: keys.length, exam_tagged_words: tagged, ready: keys.length >= 1000 };
    } catch {
      // 降级内置核心词保障不崩溃
      dictMap = {
        emotion: ["i'məuʃən", "n.", "a strong feeling such as love, fear or anger", "n. 情感，情绪，激动", "gk cet4 ky toefl ielts", 4],
        deduction: ["di'dʌkʃən", "n.", "the process of using information to reach a conclusion", "n. 推论，演绎；扣除", "cet6 ky toefl ielts gre", 2],
        observe: ["əb'zə:v", "v.", "to see or notice somebody or something carefully", "vt. 观察，注意到；遵守", "gk cet4 ky toefl ielts", 4],
        hypothesis: ["hai'pɔθisis", "n.", "an idea or explanation not yet proved", "n. 假设，假说", "cet6 ky toefl ielts gre", 2],
        falsifiability: ["ˌfɔːlsɪfaɪəˈbɪləti", "n.", "capacity to be proven wrong", "n. 可证伪性", "gre", 0],
      };
      dictStats = { total_words: Object.keys(dictMap).length, exam_tagged_words: Object.keys(dictMap).length, ready: false };
    }
    return dictMap;
  })();

  return dictPromise;
}

function formatExamTags(raw) {
  if (!raw) return [];
  const out = [];
  for (const tk of String(raw).toLowerCase().split(/\s+/)) {
    const label = EXAM_TAG_LABELS[tk];
    if (label && !out.includes(label)) out.push(label);
  }
  return out;
}

function extractPrimaryPos(posRaw, trans) {
  if (posRaw) {
    const m = String(posRaw).trim().match(/^([a-zA-Z]+)/);
    if (m) return `${m[1]}.`;
  }
  if (trans) {
    const m = String(trans).match(/^\s*([a-zA-Z]{1,4}\.)/);
    if (m) return m[1];
  }
  return "";
}

function candidateForms(word) {
  const w = String(word || "").trim();
  const lower = w.toLowerCase();
  const list = [w, lower];
  if (lower.length > 3) {
    if (lower.endsWith("ies") && lower.length > 4) list.push(lower.slice(0, -3) + "y");
    if (lower.endsWith("es")) list.push(lower.slice(0, -2));
    if (lower.endsWith("s") && !/(ss|us|is)$/.test(lower)) list.push(lower.slice(0, -1));
    if (lower.endsWith("ied") && lower.length > 4) list.push(lower.slice(0, -3) + "y");
    if (lower.endsWith("ed") && lower.length > 4) {
      list.push(lower.slice(0, -2), lower.slice(0, -1));
      if (lower.length > 5 && lower[lower.length - 3] === lower[lower.length - 4]) {
        list.push(lower.slice(0, -3));
      }
    }
    if (lower.endsWith("ing") && lower.length > 5) {
      list.push(lower.slice(0, -3), lower.slice(0, -3) + "e");
      if (lower.length > 6 && lower[lower.length - 4] === lower[lower.length - 5]) {
        list.push(lower.slice(0, -4));
      }
    }
  }
  return Array.from(new Set(list.filter(Boolean)));
}

const OCR_CONFUSION_MAP = {
  c: ["e", "o"],
  e: ["c", "o"],
  r: ["t", "n"],
  t: ["r", "l", "f"],
  l: ["i", "t", "1"],
  i: ["l", "j", "t"],
  n: ["m", "r", "h"],
  m: ["n"],
  o: ["c", "e", "a"],
  a: ["o", "e"],
  u: ["n", "v"],
  v: ["u", "y"],
  h: ["b", "n"],
  b: ["h", "d"],
  d: ["b", "a"],
  f: ["t", "l"],
  s: ["a", "e"],
};

const PROTECTED_SPLIT_ANCHORS = new Set([
  "a", "an", "the", "in", "on", "at", "to", "of", "for", "by", "as", "is",
  "it", "its", "be", "or", "and", "but", "not", "from", "with", "that",
  "this", "was", "were", "are", "has", "had", "can", "may", "will", "about",
  "into", "over", "under", "first", "second", "third", "only", "also",
]);

function suggestOcrSpellingFixJs(rawWord) {
  if (!dictMap) return null;
  const [, core] = stripEdgePunct(String(rawWord || "").trim());
  if (core.length < 4 || !/^[A-Za-z]+$/.test(core)) return null;
  const lower = core.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(dictMap, lower) || EXTRA_KNOWN_WORDS.has(lower)) return null;

  const restoreCase = (cand) => {
    if (core === core.toUpperCase()) return cand.toUpperCase();
    if (/^[A-Z]/.test(core)) return cand[0].toUpperCase() + cand.slice(1);
    return cand;
  };
  const hasWord = (w) => Object.prototype.hasOwnProperty.call(dictMap, w) || EXTRA_KNOWN_WORDS.has(w);

  for (let i = 0; i < lower.length; i++) {
    const reps = OCR_CONFUSION_MAP[lower[i]] || [];
    for (const r of reps) {
      const cand = lower.slice(0, i) + r + lower.slice(i + 1);
      if (hasWord(cand)) return restoreCase(cand);
    }
  }
  for (const [src, dst] of [["rn", "m"], ["vv", "w"], ["cl", "d"], ["ii", "u"]]) {
    if (lower.includes(src)) {
      const cand = lower.replace(src, dst);
      if (hasWord(cand)) return restoreCase(cand);
    }
  }
  const insChars = "iletaornshucd";
  for (let ci = 0; ci < insChars.length; ci++) {
    const ins = insChars[ci];
    for (let i = 1; i <= lower.length; i++) {
      const cand = lower.slice(0, i) + ins + lower.slice(i);
      if (hasWord(cand)) return restoreCase(cand);
    }
  }
  return null;
}

function lookupDictSync(rawWord, allowFuzzy = false) {
  if (!dictMap) return null;
  let queryWord = String(rawWord || "").trim();
  let cands = candidateForms(queryWord);
  let matchedWord = null;
  let rec = null;
  let ocrCorrectedFrom = "";

  for (const c of cands) {
    if (Object.prototype.hasOwnProperty.call(dictMap, c)) {
      matchedWord = c;
      rec = dictMap[c];
      break;
    }
  }
  if (!rec && allowFuzzy) {
    const fixed = suggestOcrSpellingFixJs(queryWord);
    if (fixed && fixed.toLowerCase() !== queryWord.toLowerCase()) {
      const fixedCands = candidateForms(fixed);
      for (const c of fixedCands) {
        if (Object.prototype.hasOwnProperty.call(dictMap, c)) {
          ocrCorrectedFrom = queryWord;
          queryWord = fixed;
          matchedWord = c;
          rec = dictMap[c];
          break;
        }
      }
    }
  }
  if (!rec) return null;
  let phonetic = (rec[0] || "").trim();
  if (phonetic && !phonetic.startsWith("/")) phonetic = `/${phonetic}/`;
  const transClean = String(rec[3] || "").trim();
  const lines = transClean.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const firstLine = lines.slice(0, 2).join("；") || transClean;

  const out = {
    word: queryWord,
    lemma: matchedWord.toLowerCase(),
    phonetic,
    audio_url: "",
    pos: extractPrimaryPos(rec[1], transClean),
    translation: firstLine,
    context_meaning: firstLine,
    full_translation: transClean,
    tip: rec[2] || "",
    exam_tags: formatExamTags(rec[4]),
    raw_tags: rec[4] || "",
    collins: Number(rec[5] || 0),
    engine: "local_dict",
    cached: true,
  };
  if (ocrCorrectedFrom) out.ocr_corrected_from = ocrCorrectedFrom;
  return out;
}

// ================= 文本解析与分句 =================

function splitSentences(text) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const parts = [];
  let buf = "";
  const tokens = clean.split(/(\s+)/);
  for (let i = 0; i < tokens.length; i++) {
    const tk = tokens[i];
    buf += tk;
    const trimmed = tk.trim();
    if (!trimmed) continue;
    const last = trimmed[trimmed.length - 1];
    if (/[.!?。！？]/.test(last) || /[.!?]["'”’)\]]$/.test(trimmed)) {
      const lowerClean = trimmed.replace(/^["'“(]+|["'”’)\]]+$/g, "").toLowerCase();
      if (ABBREVIATIONS.has(lowerClean) || /^\d+\.$/.test(lowerClean)) continue;
      if (buf.trim()) {
        parts.push(buf.trim());
        buf = "";
      }
    }
  }
  if (buf.trim()) parts.push(buf.trim());
  return parts;
}

function buildChapterStructured(chapterIndex, title, rawParagraphs) {
  let sentCounter = 0;
  let wordCount = 0;
  const paragraphs = [];
  for (let pIdx = 0; pIdx < rawParagraphs.length; pIdx++) {
    const raw = String(rawParagraphs[pIdx] || "").replace(/\s+/g, " ").trim();
    if (!raw) continue;
    const sents = splitSentences(raw);
    const sentObjs = sents.map((s) => {
      const words = s.match(/[A-Za-z][A-Za-z'-]*/g);
      wordCount += words ? words.length : Math.ceil(s.length / 2);
      return { index: sentCounter++, text: s };
    });
    paragraphs.push({ index: paragraphs.length, text: raw, sentences: sentObjs });
  }
  return { chapter_index: chapterIndex, title: title || `第 ${chapterIndex + 1} 节`, paragraphs, word_count: wordCount };
}

function parsePlainOrMarkdown(rawText, fallbackTitle = "未命名文档") {
  const normalized = String(rawText || "").replace(/\r\n?/g, "\n").trim();
  const lines = normalized.split("\n");
  const sections = [];
  let curTitle = "";
  let curLines = [];

  for (const line of lines) {
    const hMatch = line.match(/^#{1,3}\s+(.+)$/) || line.match(/^(Chapter\s+[IVX\d]+.*|第[一二三四五六七八九十百\d]+[章节回].*)$/i);
    if (hMatch) {
      if (curLines.join("").trim()) {
        sections.push({ title: curTitle || fallbackTitle, text: curLines.join("\n") });
      }
      curTitle = hMatch[1].replace(/^#+\s*/, "").trim();
      curLines = [];
    } else {
      curLines.push(line);
    }
  }
  if (curLines.join("").trim() || sections.length === 0) {
    sections.push({ title: curTitle || fallbackTitle, text: curLines.join("\n") });
  }

  const chapters = [];
  let totalWords = 0;
  sections.forEach((sec, idx) => {
    const paras = sec.text
      .split(/\n{2,}/)
      .map((p) => p.replace(/^[-*>\s]+/gm, (m) => (m.includes("\n") ? m : "")).trim())
      .filter(Boolean);
    const ch = buildChapterStructured(idx, sec.title, paras.length ? paras : [sec.text.trim()].filter(Boolean));
    if (ch.paragraphs.length > 0) {
      totalWords += ch.word_count;
      chapters.push(ch);
    }
  });
  return { chapters, word_count: totalWords };
}

// 动态加载打包在 www/vendor/ 下的 JSZip 与 PDF.js
async function loadJSZip() {
  if (window.JSZip) return window.JSZip;
  await new Promise((resolve, reject) => {
    const sc = document.createElement("script");
    sc.src = new URL("../vendor/jszip.min.js", import.meta.url).href;
    sc.onload = resolve;
    sc.onerror = () => reject(new Error("当前预览模式未内置 JSZip，请在原生 App 中使用 EPUB 导入"));
    document.head.appendChild(sc);
  });
  return window.JSZip;
}

let pdfjsLibCache = null;
async function loadPdfJs() {
  if (pdfjsLibCache) return pdfjsLibCache;
  try {
    const mod = await import("../vendor/pdf.min.mjs");
    mod.GlobalWorkerOptions.workerSrc = new URL("../vendor/pdf.worker.min.mjs", import.meta.url).href;
    pdfjsLibCache = mod;
    return mod;
  } catch {
    throw new Error("当前预览模式未内置 PDF.js，请在原生 App 中打开 PDF 电子书");
  }
}

async function parseEpubFile(file) {
  const JSZip = await loadJSZip();
  const zip = await JSZip.loadAsync(await file.arrayBuffer());

  const containerXml = await zip.file("META-INF/container.xml")?.async("string");
  if (!containerXml) throw new Error("无效的 EPUB 文件：缺少 container.xml");
  const parser = new DOMParser();
  const containerDoc = parser.parseFromString(containerXml, "application/xml");
  const rootfile = containerDoc.querySelector("rootfile")?.getAttribute("full-path");
  if (!rootfile) throw new Error("无效的 EPUB 文件：未找到 OPF 路径");

  const opfDir = rootfile.includes("/") ? rootfile.slice(0, rootfile.lastIndexOf("/") + 1) : "";
  const opfXml = await zip.file(rootfile)?.async("string");
  if (!opfXml) throw new Error("无法读取 EPUB OPF 元数据");
  const opfDoc = parser.parseFromString(opfXml, "application/xml");

  const title = opfDoc.querySelector("title, dc\\:title")?.textContent?.trim() || file.name.replace(/\.epub$/i, "");
  const author = opfDoc.querySelector("creator, dc\\:creator")?.textContent?.trim() || "未知作者";
  const description = opfDoc.querySelector("description, dc\\:description")?.textContent?.trim() || "";

  const manifest = new Map();
  opfDoc.querySelectorAll("manifest > item").forEach((it) => {
    manifest.set(it.getAttribute("id"), {
      href: decodeURIComponent(it.getAttribute("href") || ""),
      mediaType: it.getAttribute("media-type") || "",
    });
  });

  const spineIds = Array.from(opfDoc.querySelectorAll("spine > itemref"))
    .map((el) => el.getAttribute("idref"))
    .filter(Boolean);

  const chapters = [];
  let totalWords = 0;
  for (const idref of spineIds) {
    const item = manifest.get(idref);
    if (!item || !item.href) continue;
    const fullPath = (opfDir + item.href).replace(/^\//, "");
    const htmlStr = await zip.file(fullPath)?.async("string");
    if (!htmlStr) continue;
    const doc = parser.parseFromString(htmlStr, "text/html");
    doc.querySelectorAll("script, style, nav").forEach((el) => el.remove());
    const heading = doc.querySelector("h1, h2, h3, title")?.textContent?.trim() || `Chapter ${chapters.length + 1}`;
    const pNodes = Array.from(doc.querySelectorAll("p, blockquote, li"));
    let paras = pNodes.map((n) => (n.textContent || "").replace(/\s+/g, " ").trim()).filter((t) => t.length >= 2);
    if (paras.length === 0) {
      const bodyText = (doc.body?.textContent || "").trim();
      paras = bodyText.split(/\n{2,}/).map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
    }
    if (paras.length === 0) continue;
    const ch = buildChapterStructured(chapters.length, heading.slice(0, 80), paras);
    totalWords += ch.word_count;
    chapters.push(ch);
  }
  if (chapters.length === 0) throw new Error("未能从该 EPUB 中提取有效正文段落");
  return { title, author, description, chapters, word_count: totalWords };
}

const VALID_2_LETTER_WORDS = new Set([
  "in", "is", "it", "if", "of", "on", "to", "at", "by", "as", "an", "or",
  "be", "we", "he", "me", "my", "no", "so", "up", "us", "do", "go", "am",
  "pm", "ok", "oh", "hi", "ad", "id", "uk", "un", "tv", "pc", "ai", "vs",
]);

const EXTRA_KNOWN_WORDS = new Set([
  "a", "i", "the", "and", "for", "are", "but", "not", "you", "all", "can",
  "her", "was", "were", "went", "using", "one", "our", "out", "its", "has", "had", "did", "his",
  "china", "chinese", "beijing", "beiping", "shanghai", "taiwan", "asia",
  "asian", "pacific", "russia", "canada", "india", "japan", "korea", "ming",
  "qing", "han", "tang", "song", "yuan", "zhou", "shang", "xia", "prc", "cpc",
  "cppcc", "bohai", "diaoyu", "nansha", "pamir", "heilongjiang", "wusulijiang",
  "badaling", "mohe", "zengmu", "confucianism", "taoism", "daoism", "buddhism",
  "tibet", "tibetan", "qinghai", "tiananmen", "tianmen", "yangtze", "loess",
  "yunnan", "guizhou", "sichuan", "tarim", "junggar", "qomolangma", "everest",
  "kyrgyzstan", "tajikistan", "kazakhstan", "afghanistan", "pakistan", "nepal",
  "bhutan", "myanmar", "laos", "vietnam", "brunei", "malaysia", "indonesia",
  "philippines", "mongolia", "dongsha", "xisha", "zhongsha", "zedong",
  "kilometres", "kilometre", "centres", "centre", "honour", "colour", "colours",
  "symbolises", "symbolise", "neighbouring", "neighbours", "neighbour",
  "southernmost", "northernmost", "easternmost", "westernmost", "midpoint",
  "cogwheel", "promulgation", "promulgating",
]);

const PROTECTED_STANDALONE_WORDS = new Set([
  "a", "the", "an", "in", "on", "at", "to", "of", "for", "by", "as", "is",
  "it", "its", "be", "or", "and", "but", "not", "from", "with", "that",
  "this", "his", "her", "our", "all", "one", "two", "has", "had", "was",
  "were", "are", "can", "may", "will", "into", "over", "under", "about",
]);

function stripEdgePunct(token) {
  const m = String(token || "").match(/^([\"'“(（\[]*)(.*?)([.,;:!?\"'”’）)\]]*)$/);
  return m ? [m[1], m[2], m[3]] : ["", String(token || ""), ""];
}

function isValidEnglishWordOcr(rawToken) {
  const [, core] = stripEdgePunct(String(rawToken || "").trim());
  if (!core) return false;
  if (core.length === 1) return core === "a" || core === "A" || core === "I";

  if (core.includes("-")) {
    const parts = core.split("-").filter(Boolean);
    if (parts.length >= 2 && parts.every((p) => isValidEnglishWordOcr(p))) return true;
  }

  let norm = core.replace(/’/g, "'");
  if (norm.toLowerCase().endsWith("'s") && norm.length > 2) norm = norm.slice(0, -2);
  else if (norm.endsWith("'") && norm.length > 2) norm = norm.slice(0, -1);

  const lower = norm.toLowerCase();
  if (lower.length === 2) return VALID_2_LETTER_WORDS.has(lower);
  if (EXTRA_KNOWN_WORDS.has(lower)) return true;
  if (dictMap && Object.prototype.hasOwnProperty.call(dictMap, lower)) return true;

  const cands = [];
  if (lower.length > 3) {
    if (lower.endsWith("ies") && lower.length > 4) cands.push(lower.slice(0, -3) + "y");
    if (lower.endsWith("ves") && lower.length > 4) cands.push(lower.slice(0, -3) + "f", lower.slice(0, -3) + "fe");
    if (lower.endsWith("es")) cands.push(lower.slice(0, -2));
    if (lower.endsWith("s") && !/(ss|us|is)$/.test(lower)) cands.push(lower.slice(0, -1));
    if (lower.endsWith("ied") && lower.length > 4) cands.push(lower.slice(0, -3) + "y");
    if (lower.endsWith("ed") && lower.length > 4) {
      cands.push(lower.slice(0, -2), lower.slice(0, -1));
      if (lower.length > 5 && lower[lower.length - 3] === lower[lower.length - 4]) cands.push(lower.slice(0, -3));
    }
    if (lower.endsWith("ing") && lower.length > 5) {
      cands.push(lower.slice(0, -3), lower.slice(0, -3) + "e");
      if (lower.length > 6 && lower[lower.length - 4] === lower[lower.length - 5]) cands.push(lower.slice(0, -4));
    }
    if (lower.endsWith("ly") && lower.length > 4) {
      cands.push(lower.slice(0, -2));
      if (lower.endsWith("ily")) cands.push(lower.slice(0, -3) + "y");
    }
    if (lower.endsWith("er") && lower.length > 4) {
      cands.push(lower.slice(0, -2), lower.slice(0, -1));
      if (lower.length > 5 && lower[lower.length - 3] === lower[lower.length - 4]) cands.push(lower.slice(0, -3));
    }
    if (lower.endsWith("est") && lower.length > 5) {
      cands.push(lower.slice(0, -3), lower.slice(0, -2));
      if (lower.length > 6 && lower[lower.length - 4] === lower[lower.length - 5]) cands.push(lower.slice(0, -4));
    }
  }

  const ukVariants = [];
  for (const base of [lower, ...cands]) {
    if (base.endsWith("ise")) ukVariants.push(base.slice(0, -3) + "ize");
    else if (base.endsWith("our") && base.length > 4) ukVariants.push(base.slice(0, -3) + "or");
    else if (base.endsWith("re") && base.length > 4) ukVariants.push(base.slice(0, -2) + "er");
  }

  for (const c of [...cands, ...ukVariants]) {
    if (c.length >= 3 && (EXTRA_KNOWN_WORDS.has(c) || (dictMap && Object.prototype.hasOwnProperty.call(dictMap, c)))) {
      return true;
    }
  }
  return false;
}

function canJoinOcrSeq(segTexts, nextAfterFirstValid, ruleMode = "dict") {
  if (segTexts.length < 2) return false;
  for (let i = 0; i < segTexts.length - 1; i++) {
    if (/[.,;:!?)\]）”。！？；：]$/.test(segTexts[i])) return false;
  }
  for (let i = 1; i < segTexts.length; i++) {
    if (/^["'(（\[]/.test(segTexts[i])) return false;
  }
  if (segTexts.length === 2 && segTexts[0].endsWith("-") && /^[A-Za-z][A-Za-z-]*-$/.test(segTexts[0])) {
    const [, c1] = stripEdgePunct(segTexts[1]);
    if (c1 && /^[A-Za-z]+$/.test(c1)) return true;
  }
  const lastSeg = segTexts[segTexts.length - 1];
  const pIdx = lastSeg.indexOf("(");
  const lastCheck = pIdx > 0 ? lastSeg.slice(0, pIdx) : lastSeg;
  const checkSegs = [...segTexts.slice(0, -1), lastCheck];

  if (checkSegs[0].includes("-") && !checkSegs[0].endsWith("-")) {
    const dashIdx = checkSegs[0].lastIndexOf("-");
    const tail = checkSegs[0].slice(dashIdx + 1);
    if (tail && dashIdx > 0) {
      const joinedTail = [tail, ...checkSegs.slice(1)].join("");
      const [, tailCore] = stripEdgePunct(joinedTail);
      if (tailCore && /^[A-Za-z]+$/.test(tailCore) && isValidEnglishWordOcr(tailCore)) return true;
    }
  }

  const [, core0] = stripEdgePunct(checkSegs[0]);
  const [, joinedCore] = stripEdgePunct(checkSegs.join(""));
  if (!joinedCore || !/^[A-Za-z][A-Za-z'’-]*$/.test(joinedCore)) return false;

  for (let i = 1; i < checkSegs.length; i++) {
    if (checkSegs[i] && /^[A-Z]/.test(checkSegs[i])) return false;
  }

  const eachValid = checkSegs.map((t) => isValidEnglishWordOcr(t));
  if (eachValid.every(Boolean)) return false;
  if (PROTECTED_STANDALONE_WORDS.has(core0.toLowerCase()) && nextAfterFirstValid) return false;

  if (ruleMode === "dict") return isValidEnglishWordOcr(joinedCore);

  if (eachValid[eachValid.length - 1]) return false;
  const allPrevEndIL = checkSegs
    .slice(0, -1)
    .every((t, idx) => /[il]$/.test(t) && !eachValid[idx]);
  if (allPrevEndIL && joinedCore.length >= 4 && checkSegs.some((t) => stripEdgePunct(t)[1].length >= 2)) {
    return true;
  }
  return false;
}

function splitTokenByPartsJs(token, parts) {
  if (parts.length <= 1) return [token];
  const weights = parts.map((p) => visualWeight(p));
  const totalW = Math.max(0.5, weights.reduce((a, b) => a + b, 0));
  const span = Math.max(token.x1 - token.x0, 1e-5);
  let cur = token.x0;
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    const pw = span * (weights[i] / totalW);
    if (parts[i]) {
      out.push({ text: parts[i], x0: cur, y0: token.y0, x1: cur + pw, y1: token.y1 });
    }
    cur += pw;
  }
  return out;
}

function splitGluedOcrTokensJs(tokens) {
  const out = [];
  for (const tk of tokens) {
    const txt = tk.text;
    const mParen = txt.match(/^([A-Za-z0-9'’-]+)(\(.*?)$/);
    if (mParen) {
      const sub = splitTokenByPartsJs(tk, [mParen[1], mParen[2]]);
      out.push(...splitGluedOcrTokensJs([sub[0]]), sub[1]);
      continue;
    }
    if (
      /\d/.test(txt) &&
      /[A-Za-z]/.test(txt) &&
      !/^\d{2,4}s[.,;:!?]?$/.test(txt) &&
      !/^\d+(?:st|nd|rd|th)[.,;:!?]?$/i.test(txt) &&
      /^[A-Za-z0-9.,;:!?'-]+$/.test(txt)
    ) {
      const segs = txt.match(/\d+(?:\.\d+)?|[A-Za-z'-]+|[.,;:!?]+/g) || [];
      if (segs.length >= 2) {
        if (/^[.,;:!?]+$/.test(segs[segs.length - 1])) {
          segs[segs.length - 2] += segs.pop();
        }
        if (segs.length >= 2) {
          out.push(...splitGluedOcrTokensJs(splitTokenByPartsJs(tk, segs)));
          continue;
        }
      }
    }
    const [lead, core, trail] = stripEdgePunct(txt);
    if (core.length >= 5 && /^[A-Za-z]+$/.test(core) && !isValidEnglishWordOcr(core)) {
      let splitPair = null;
      for (let pos = 2; pos < core.length - 1; pos++) {
        const left = core.slice(0, pos);
        const right = core.slice(pos);
        if (isValidEnglishWordOcr(left) && isValidEnglishWordOcr(right)) {
          if (PROTECTED_SPLIT_ANCHORS.has(left.toLowerCase()) || PROTECTED_SPLIT_ANCHORS.has(right.toLowerCase())) {
            splitPair = [lead + left, right + trail];
            break;
          }
        }
      }
      if (splitPair) {
        out.push(...splitTokenByPartsJs(tk, splitPair));
        continue;
      }
    }
    out.push(tk);
  }
  return out;
}

function repairOcrWordTokens(rawTokens) {
  let tokens = splitGluedOcrTokensJs(rawTokens);
  // 处理像 `arevol` + `utionary` -> `a` + `revolutionary` 的前置单字母粘连跨块断词
  const expanded = [];
  for (let i = 0; i < tokens.length; i++) {
    const cur = tokens[i];
    if (
      i + 1 < tokens.length &&
      /^[aA][a-z]{3,}$/.test(cur.text) &&
      !isValidEnglishWordOcr(cur.text) &&
      /^[a-z]+[.,;:!?]?$/.test(tokens[i + 1].text) &&
      isValidEnglishWordOcr(cur.text.slice(1) + tokens[i + 1].text)
    ) {
      expanded.push(...splitTokenByPartsJs(cur, [cur.text[0], cur.text.slice(1)]));
      continue;
    }
    expanded.push(cur);
  }
  tokens = expanded;

  const n = tokens.length;
  if (n <= 1) return tokens;
  const out = [];
  let i = 0;
  while (i < n) {
    let matchedK = 1;
    const maxK = Math.min(6, n - i);

    let nextCanMerge = false;
    if (i + 2 <= n) {
      for (let nk = Math.min(5, n - (i + 1)); nk >= 2; nk--) {
        const subTexts = tokens.slice(i + 1, i + 1 + nk).map((t) => t.text);
        if (canJoinOcrSeq(subTexts, false, "dict")) {
          nextCanMerge = true;
          break;
        }
      }
    }

    for (const mode of ["dict", "il_fallback"]) {
      for (let k = maxK; k >= 2; k--) {
        const win = tokens.slice(i, i + k);
        let geoOk = true;
        for (let j = 0; j < k - 1; j++) {
          const a = win[j];
          const b = win[j + 1];
          const lineH = Math.max(a.y1 - a.y0, b.y1 - b.y0, 0.008);
          const avgCw = Math.max(
            (a.x1 - a.x0) / Math.max(1, a.text.length),
            (b.x1 - b.x0) / Math.max(1, b.text.length),
            lineH * 0.3
          );
          const gap = b.x0 - a.x1;
          if (gap > Math.max(avgCw * 1.8, lineH * 0.65) || gap < -avgCw * 1.5) {
            geoOk = false;
            break;
          }
        }
        if (!geoOk) continue;
        if (canJoinOcrSeq(win.map((w) => w.text), nextCanMerge, mode)) {
          matchedK = k;
          break;
        }
      }
      if (matchedK > 1) break;
    }

    if (matchedK > 1) {
      const win = tokens.slice(i, i + matchedK);
      out.push({
        text: win.map((w) => w.text).join(""),
        x0: Math.min(...win.map((w) => w.x0)),
        y0: Math.min(...win.map((w) => w.y0)),
        x1: Math.max(...win.map((w) => w.x1)),
        y1: Math.max(...win.map((w) => w.y1)),
      });
      i += matchedK;
    } else {
      out.push(tokens[i]);
      i += 1;
    }
  }
  return out;
}

function visualWeight(str) {
  let sum = 0;
  for (const ch of str) {
    if (/[iltfjI1.,;:'"|!()[\]]/.test(ch)) sum += 0.55;
    else if (/\s/.test(ch)) sum += 0.5;
    else if (/[mwMW@]/.test(ch)) sum += 1.45;
    else if (/[\u4e00-\u9fff\u3000-\u30ff]/.test(ch)) sum += 1.8;
    else sum += 1.0;
  }
  return Math.max(sum, 0.5);
}

/**
 * 将 PDF.js 返回的碎片化 textContent.items 按行排序并根据真实字距精确合并为完整单词与自然行。
 * 严格遵循 PDF.js 的 item.width 真实宽度（绝不强行撑大导致整行漂移与断词），
 * 并在单字符/OCR 碎片切分时自动合并如 "Geogr"+"aphy" -> "Geography"、"sout"+"h," -> "south,"。
 */
function reconstructPdfLinesAndWords(tcItems, viewport, pdfjs) {
  const rawRuns = [];
  const vpW = viewport ? viewport.width : 1;
  const vpH = viewport ? viewport.height : 1;

  for (const item of tcItems || []) {
    const rawStr = String(item.str || "");
    if (!rawStr || !item.transform) continue;

    let x0, y0, x1, y1, fontH;
    if (viewport && pdfjs) {
      const tx = pdfjs.Util.transform(viewport.transform, item.transform);
      const x = tx[4];
      const y = tx[5];
      fontH = Math.max(Math.hypot(tx[2], tx[3]), 6);
      const scale = viewport.scale || 1;
      // 优先严格使用 PDF.js 给出的真实 item.width * scale，仅在缺失/为 0 时回退估算，绝不用 Math.max 强行撑宽
      const hasRealWidth = typeof item.width === "number" && item.width > 0.01;
      const w = hasRealWidth ? item.width * scale : visualWeight(rawStr) * fontH * 0.48;
      x0 = Math.max(0, x / vpW);
      y0 = Math.max(0, (y - fontH * 0.92) / vpH);
      x1 = Math.min(1, (x + w) / vpW);
      y1 = Math.min(1, (y + fontH * 0.14) / vpH);
    } else {
      // 仅提取流式正文时使用 PDF 原生坐标系（y 向上，取反以便从上到下排序）
      const x = item.transform[4] || 0;
      const y = -(item.transform[5] || 0);
      fontH = Math.max(Math.hypot(item.transform[2] || 0, item.transform[3] || 0), 6);
      const hasRealWidth = typeof item.width === "number" && item.width > 0.01;
      const w = hasRealWidth ? item.width : visualWeight(rawStr) * fontH * 0.48;
      x0 = x;
      y0 = y - fontH;
      x1 = x + w;
      y1 = y;
    }

    rawRuns.push({
      str: rawStr,
      x0,
      y0,
      x1,
      y1,
      yc: (y0 + y1) / 2,
      h: Math.max(y1 - y0, 1e-4),
      hasEOL: Boolean(item.hasEOL),
    });
  }

  if (rawRuns.length === 0) return { lines: [], words: [], blocks: [] };

  // 按中心 Y 分行（容差 0.55 倍行高）
  rawRuns.sort((a, b) => a.yc - b.yc || a.x0 - b.x0);
  const lineClusters = [];
  for (const run of rawRuns) {
    let target = null;
    for (let i = lineClusters.length - 1; i >= Math.max(0, lineClusters.length - 4); i--) {
      const cl = lineClusters[i];
      if (Math.abs(run.yc - cl.yc) <= Math.max(cl.h, run.h) * 0.55) {
        target = cl;
        break;
      }
    }
    if (!target) {
      target = { yc: run.yc, h: run.h, runs: [] };
      lineClusters.push(target);
    }
    target.runs.push(run);
  }

  const lines = [];
  const words = [];
  const blocks = [];

  lineClusters.forEach((cl, lineIdx) => {
    cl.runs.sort((a, b) => a.x0 - b.x0);

    // 先把同一行内相邻字距极小的字符/OCR碎片（如 "Geogr"+"aphy", "sout"+"h,"）合并成完整单词
    const mergedTokens = [];
    for (const run of cl.runs) {
      const raw = run.str;
      if (!raw.trim()) {
        if (mergedTokens.length > 0) mergedTokens[mergedTokens.length - 1].forceBreakAfter = true;
        continue;
      }
      // 使用视觉字符权重按比例拆分含空格的 run，避免窄字母偏移
      const pieces = raw.split(/(\s+)/);
      const weights = pieces.map((p) => (p ? visualWeight(p) : 0));
      const totalW = Math.max(0.5, weights.reduce((a, b) => a + b, 0));
      let cursor = run.x0;
      const runWidth = Math.max(run.x1 - run.x0, 1e-5);

      for (let pi = 0; pi < pieces.length; pi++) {
        const piece = pieces[pi];
        if (!piece) continue;
        const pw = runWidth * (weights[pi] / totalW);
        const px0 = cursor;
        const px1 = cursor + pw;
        cursor = px1;

        if (/^\s+$/.test(piece)) {
          if (mergedTokens.length > 0) mergedTokens[mergedTokens.length - 1].forceBreakAfter = true;
          continue;
        }

        const prev = mergedTokens[mergedTokens.length - 1];
        const prevCharW = prev ? (prev.x1 - prev.x0) / Math.max(1, prev.text.length) : 0;
        const curCharW = pw / Math.max(1, piece.length);
        const avgCharW = Math.max(prevCharW, curCharW, run.h * 0.3);
        const gap = prev ? px0 - prev.x1 : Infinity;

        // 判定相邻碎片是否属于同一个词：
        // - 既支持字母与字母相邻（"Geogr" + "aphy"），也支持字母与紧跟标点（"sout" + "h,"）
        // - 允许 OCR 微小重叠（下限放宽至 -1.5 倍字符宽）与微小字距（上限 0.42 倍字符宽）
        const endsWordChar = prev && /[A-Za-z0-9\u00c0-\u024f'-]$/.test(prev.text);
        const startsWordOrPunct = /^[A-Za-z0-9\u00c0-\u024f',.;:!?)-]/.test(piece);
        const maxGap = endsWordChar && startsWordOrPunct ? avgCharW * 0.42 : avgCharW * 0.25;
        const shouldJoin =
          prev &&
          !prev.forceBreakAfter &&
          gap <= maxGap &&
          gap >= -avgCharW * 1.5;

        if (shouldJoin) {
          prev.text += piece;
          prev.x0 = Math.min(prev.x0, px0);
          prev.y0 = Math.min(prev.y0, run.y0);
          prev.x1 = Math.max(prev.x1, px1);
          prev.y1 = Math.max(prev.y1, run.y1);
        } else {
          mergedTokens.push({
            text: piece,
            x0: px0,
            y0: run.y0,
            x1: px1,
            y1: run.y1,
            forceBreakAfter: false,
          });
        }
      }
    }

    if (mergedTokens.length === 0) return;

    // 关键：调用 31k 离线词典驱动的 OCR 多段断词合并引擎（解决 Chi+nese / Pol+i+ti+cal / terri+tory / Bei+j+i+ng）
    const repairedTokens = repairOcrWordTokens(mergedTokens);

    const lineText = repairedTokens
      .map((t) => t.text)
      .join(" ")
      .replace(/(\d)\.\s+(\d)/g, "$1.$2")
      .replace(/\s+([,.;:!?])/g, "$1")
      .replace(/\s+/g, " ")
      .trim();
    const lx0 = Math.min(...repairedTokens.map((t) => t.x0));
    const ly0 = Math.min(...repairedTokens.map((t) => t.y0));
    const lx1 = Math.max(...repairedTokens.map((t) => t.x1));
    const ly1 = Math.max(...repairedTokens.map((t) => t.y1));

    lines.push({ text: lineText, x0: lx0, y0: ly0, x1: lx1, y1: ly1, h: ly1 - ly0 });
    for (const tk of repairedTokens) {
      if (tk.text === "(" || tk.text === ")" || tk.text === "[" || tk.text === "]") continue;
      // 温和收紧 OCR 隐藏字体过高的上沿空白，让热区框紧贴印刷字母
      const rh = Math.max(tk.y1 - tk.y0, 0.006);
      const tightY0 = tk.y0 + rh * 0.14;
      const tightY1 = tk.y1 - rh * 0.04;
      words.push({
        text: tk.text,
        x0: tk.x0,
        y0: tightY1 > tightY0 ? tightY0 : tk.y0,
        x1: tk.x1,
        y1: tightY1 > tightY0 ? tightY1 : tk.y1,
        block_no: lineIdx,
        context: lineText,
      });
    }
  });

  // 智能合并邻近行为连贯自然段（修复硬换行碎段，同时识别列表与首行缩进分段）
  const listStartRe = /^(?:[①②③④⑤⑥⑦⑧⑨⑩•●▪■◆◇]|(?:\(?\d{1,2}[.)、]\s+)|(?:Chapter|Unit|Section|Part|Lesson)\b)/i;
  const sentEndRe = /(?:[.!?:;。！？：；]["'”’)\]]*)$/;
  let curBlock = null;
  for (const ln of lines) {
    if (!curBlock) {
      curBlock = { block_no: blocks.length, x0: ln.x0, y0: ln.y0, x1: ln.x1, y1: ln.y1, h: ln.h, text: ln.text, baseX0: ln.x0 };
      blocks.push(curBlock);
      continue;
    }
    const lineH = Math.max(curBlock.h || 0, ln.h || 0, 0.014);
    const gapY = ln.y0 - curBlock.y1;
    const sameColumn = gapY >= -lineH * 0.8 && gapY <= lineH * 2.0;
    const startsList = listStartRe.test(ln.text);
    const startsLower = /^[a-z,;)\]]/.test(ln.text);
    const prevEndsHyphen = curBlock.text.endsWith("-");
    const prevSentDone = sentEndRe.test(curBlock.text.trim());
    const indentedNewPara = ln.x0 - curBlock.baseX0 > lineH * 1.15;
    const tightGap = gapY <= lineH * 0.78;

    const shouldMerge =
      sameColumn &&
      !startsList &&
      (prevEndsHyphen ||
        startsLower ||
        (!prevSentDone && curBlock.text.length >= 24) ||
        (tightGap && !indentedNewPara && curBlock.text.length >= 44));

    if (!shouldMerge) {
      curBlock = { block_no: blocks.length, x0: ln.x0, y0: ln.y0, x1: ln.x1, y1: ln.y1, h: ln.h, text: ln.text, baseX0: ln.x0 };
      blocks.push(curBlock);
    } else {
      curBlock.x0 = Math.min(curBlock.x0, ln.x0);
      curBlock.y0 = Math.min(curBlock.y0, ln.y0);
      curBlock.x1 = Math.max(curBlock.x1, ln.x1);
      curBlock.y1 = Math.max(curBlock.y1, ln.y1);
      curBlock.h = (lineH + ln.h) / 2;
      curBlock.text = (prevEndsHyphen && /^[A-Za-z]/.test(ln.text)
        ? curBlock.text.slice(0, -1) + ln.text
        : curBlock.text + " " + ln.text
      ).replace(/\s+/g, " ");
    }
  }

  return { lines, words, blocks };
}

async function parsePdfFile(file) {
  await ensureDictLoaded();
  const pdfjs = await loadPdfJs();
  const buf = await file.arrayBuffer();
  const copyForStore = buf.slice(0);
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;
  const meta = await pdf.getMetadata().catch(() => ({}));
  const rawTitle = meta?.info?.Title && meta.info.Title !== "(unspecified)" ? meta.info.Title : "";
  const title = rawTitle || file.name.replace(/\.pdf$/i, "");
  const author = meta?.info?.Author && meta.info.Author !== "(unspecified)" ? meta.info.Author : "未知作者";
  const chapters = [];
  let totalWords = 0;

  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const tc = await page.getTextContent();
    const { blocks, lines } = reconstructPdfLinesAndWords(tc.items, null, null);
    const paras =
      blocks.length > 0
        ? blocks.map((b) => b.text).filter(Boolean)
        : lines.length > 0
        ? [lines.map((l) => l.text).join(" ")]
        : ["（本页为扫描图片页，请使用上方「PDF 原版视图」浏览）"];
    const ch = buildChapterStructured(p - 1, `第 ${p} 页`, paras);
    totalWords += ch.word_count;
    chapters.push(ch);
  }
  return { title, author, description: `PDF 电子书（共 ${pdf.numPages} 页）`, chapters, word_count: totalWords, pdfBuffer: copyForStore };
}

// ================= SM-2 间隔重复算法 =================

function sm2Next(card, rating) {
  let ease = Number(card.ease_factor || 2.5);
  let reps = Number(card.repetitions || 0);
  let interval = Number(card.interval_days || 0);

  if (rating === 1) {
    reps = 0;
    interval = 0;
    ease = Math.max(1.3, ease - 0.2);
  } else {
    const qMap = { 2: 3, 3: 4, 4: 5 };
    const q = qMap[rating] || 4;
    if (reps === 0) interval = 1;
    else if (reps === 1) interval = rating === 4 ? 4 : 3;
    else interval = Math.max(1, Math.round(interval * ease * (rating === 2 ? 0.8 : rating === 4 ? 1.25 : 1)));
    reps += 1;
    ease = Math.max(1.3, +(ease + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02))).toFixed(2));
  }

  const nextDate = new Date();
  if (interval === 0) nextDate.setMinutes(nextDate.getMinutes() + 10);
  else nextDate.setDate(nextDate.getDate() + interval);

  return {
    ease_factor: ease,
    repetitions: reps,
    interval_days: interval,
    next_review_at: nextDate.toISOString(),
  };
}

// ================= 跨平台网络请求（CapacitorHttp 免 CORS） =================

async function nativeHttpRequest(url, { method = "GET", headers = {}, body = null } = {}) {
  const capHttp = window.Capacitor?.Plugins?.CapacitorHttp;
  if (capHttp && typeof capHttp.request === "function") {
    const res = await capHttp.request({
      url,
      method,
      headers,
      data: body ?? undefined,
      connectTimeout: 20000,
      readTimeout: 30000,
    });
    return { status: res.status, data: res.data };
  }
  const opts = { method, headers: { ...headers } };
  if (body !== null && body !== undefined) {
    opts.body = typeof body === "string" ? body : JSON.stringify(body);
  }
  const resp = await fetch(url, opts);
  const text = await resp.text().catch(() => "");
  return { status: resp.status, data: text };
}

async function nativeHttpJson(url, { method = "GET", headers = {}, body = null } = {}) {
  const capHttp = window.Capacitor?.Plugins?.CapacitorHttp;
  if (capHttp && typeof capHttp.request === "function") {
    const res = await capHttp.request({
      url,
      method,
      headers,
      data: body ?? undefined,
      connectTimeout: 20000,
      readTimeout: 30000,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`远端接口返回 HTTP ${res.status}`);
    }
    return typeof res.data === "string" ? JSON.parse(res.data) : res.data;
  }

  const opts = { method, headers: { ...headers } };
  if (body !== null) {
    opts.body = typeof body === "string" ? body : JSON.stringify(body);
  }
  const resp = await fetch(url, opts);
  if (!resp.ok) throw new Error(`远端接口返回 HTTP ${resp.status}`);
  return resp.json();
}

function maskKey(k) {
  if (!k) return "";
  if (k.length <= 8) return "****";
  return `${k.slice(0, 4)}****${k.slice(-4)}`;
}

// ================= 本地用户与初始化 =================

async function getProfile() {
  let profile = await kvGet("user_profile", null);
  if (!profile) {
    profile = {
      id: 1,
      username: "本地离线读者",
      role: "admin",
      preferred_target_lang: localStorage.getItem("lingoshelf_target_lang") || "zh-CN",
      llm_base_url: "",
      llm_model: "",
      llm_api_key: "",
    };
    await kvSet("user_profile", profile);
  }
  return profile;
}

function formatUserResponse(p) {
  return {
    id: p.id,
    username: p.username,
    role: p.role,
    preferred_target_lang: p.preferred_target_lang || "zh-CN",
    llm_config: {
      base_url: p.llm_base_url || "",
      model: p.llm_model || "",
      has_api_key: Boolean(p.llm_api_key),
      api_key_masked: maskKey(p.llm_api_key || ""),
    },
  };
}

async function ensureInitialized() {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    await openDB();
    await getProfile();
    // 后台并发启动 31k 离线词典解压
    ensureDictLoaded();

    const seeded = await kvGet("seed_books_v1", false);
    const existingBooks = await idbGetAll("books");
    if (!seeded && existingBooks.length === 0) {
      for (const sb of SEED_BOOKS) {
        const parsed = parsePlainOrMarkdown(sb.raw_text, sb.title);
        const bookId = await idbAdd("books", {
          title: sb.title,
          author: sb.author,
          category: sb.category,
          difficulty: sb.difficulty,
          source_lang: sb.source_lang,
          format: sb.format,
          visibility: sb.visibility,
          description: sb.description,
          cover_url: "",
          owner_id: 1,
          total_chapters: parsed.chapters.length,
          word_count: parsed.word_count,
          created_at: nowIso(),
        });
        for (const ch of parsed.chapters) {
          await idbAdd("chapters", { book_id: bookId, ...ch });
        }
      }
      await kvSet("seed_books_v1", true);
    }
  })();
  return initPromise;
}

// ================= 翻译引擎（缓存 + 本地词典 + 术语 + LLM / 免费降级） =================

async function getGlossaryHits(text) {
  const list = await idbGetAll("glossary");
  const lower = String(text || "").toLowerCase();
  return list.filter((g) => g.term && lower.includes(g.term.toLowerCase()));
}

async function callLLMChat(profile, systemPrompt, userPrompt) {
  const base = String(profile.llm_base_url || "").replace(/\/+$/, "");
  if (!base || !profile.llm_model) return null;
  const headers = { "Content-Type": "application/json" };
  if (profile.llm_api_key) headers.Authorization = `Bearer ${profile.llm_api_key}`;
  const data = await nativeHttpJson(`${base}/chat/completions`, {
    method: "POST",
    headers,
    body: {
      model: profile.llm_model,
      temperature: 0.2,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    },
  });
  return data?.choices?.[0]?.message?.content?.trim() || "";
}

async function callYoudaoSuggest(word) {
  const q = String(word || "").trim();
  if (!q || q.length > 60) return null;
  try {
    const url = `https://dict.youdao.com/suggest?q=${encodeURIComponent(q)}&num=3&doctype=json`;
    const data = await nativeHttpJson(url);
    const entries = data?.data?.entries || [];
    if (!entries.length) return null;
    const ql = q.toLowerCase();
    let chosen = entries.find((e) => String(e.entry || "").trim().toLowerCase() === ql);
    if (!chosen) {
      const firstEntry = String(entries[0].entry || "").trim().toLowerCase();
      if (firstEntry.replaceAll("-", " ") === ql.replaceAll("-", " ")) chosen = entries[0];
    }
    if (!chosen || !chosen.explain) return null;
    const explain = cleanTranslationText(chosen.explain, "zh-CN", true);
    const m = explain.match(/^\s*([a-zA-Z]{1,4}\.)\s*/);
    return { explain, pos: m ? m[1] : "" };
  } catch {
    return null;
  }
}

async function callGoogleClients5Translate(text, sourceLang, targetLang) {
  const src = sourceLang && sourceLang.startsWith("en") ? "en" : (sourceLang || "auto");
  const tgt = targetLang || "zh-CN";
  const url = `https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=${encodeURIComponent(src)}&tl=${encodeURIComponent(tgt)}&q=${encodeURIComponent(text.slice(0, 600))}`;
  const data = await nativeHttpJson(url, {
    headers: { "User-Agent": "Mozilla/5.0 Chrome/126.0.0.0 Safari/537.36" },
  });
  let seg = "";
  if (Array.isArray(data) && data.length > 0) {
    if (typeof data[0] === "string") seg = data.filter((x) => typeof x === "string").join("");
    else if (Array.isArray(data[0])) seg = data.map((x) => (Array.isArray(x) ? String(x[0] || "") : "")).join("");
  }
  if (!seg) throw new Error("Google clients5 返回为空");
  return seg.trim();
}

async function callFreeSentenceTranslate(text, sourceLang, targetLang, isWord = false) {
  // 1. 优先走 Google clients5 简体通道（纯净简体、不吐繁体）
  try {
    const tr = await callGoogleClients5Translate(text, sourceLang, targetLang);
    if (tr) return { text: cleanTranslationText(tr, targetLang, isWord), engine: "free_cn" };
  } catch {
    // 降级到 MyMemory
  }
  const pair = `${sourceLang === "en" ? "en" : sourceLang}|${targetLang}`;
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text.slice(0, 480))}&langpair=${encodeURIComponent(pair)}`;
  const data = await nativeHttpJson(url);
  const translated = data?.responseData?.translatedText || "";
  if (!translated || translated.includes("MYMEMORY WARNING")) {
    throw new Error("免费翻译额度暂忙，请在「设置」配置 DeepSeek / OpenAI 等大模型获得更优译文");
  }
  return { text: cleanTranslationText(translated, targetLang, isWord), engine: "free" };
}

// ================= 下载触发辅助 =================

function triggerBlobDownload(filename, content, mimeType = "text/plain;charset=utf-8") {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 1000);
}

function sanitizeCsvCell(val) {
  let s = String(val ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

// ================= 对外统一离线 API 对象 =================

export const offlineApi = {
  async getMeta() {
    await ensureInitialized();
    const isNative = Boolean(window.Capacitor?.isNativePlatform?.());
    return {
      app_name: "LingoShelf",
      version: "1.1.4",
      offline_mode: true,
      is_native_app: isNative,
      can_shutdown: false,
      languages: LANGUAGES,
      categories: CATEGORIES,
      difficulties: DIFFICULTIES,
    };
  },

  async getMe() {
    await ensureInitialized();
    const p = await getProfile();
    return { user: formatUserResponse(p) };
  },

  async login() {
    return this.getMe();
  },
  async register() {
    return this.getMe();
  },
  async logout() {
    return { ok: true };
  },

  async updatePreferences(payload = {}) {
    await ensureInitialized();
    const p = await getProfile();
    if (payload.preferred_target_lang) p.preferred_target_lang = payload.preferred_target_lang;
    if (payload.llm_base_url !== undefined) p.llm_base_url = String(payload.llm_base_url || "").trim();
    if (payload.llm_model !== undefined) p.llm_model = String(payload.llm_model || "").trim();
    if (payload.clear_api_key) p.llm_api_key = "";
    else if (payload.llm_api_key && String(payload.llm_api_key).trim()) {
      p.llm_api_key = String(payload.llm_api_key).trim();
    }
    await kvSet("user_profile", p);
    return { user: formatUserResponse(p) };
  },

  async changePassword() {
    throw new Error("手机/离线独立模式数据仅保存在本机，无需账号密码");
  },

  async listBooks(params = {}) {
    await ensureInitialized();
    const books = await idbGetAll("books");
    const progresses = await idbGetAll("progress");
    const progMap = new Map(progresses.map((p) => [p.book_id, p]));

    let pubCnt = 0;
    let priCnt = 0;
    const enriched = books.map((b) => {
      if (b.visibility === "public") pubCnt += 1;
      else priCnt += 1;
      return { ...b, progress: progMap.get(b.id) || null };
    });

    const filtered = enriched
      .filter((b) => {
        if (params.scope === "public" && b.visibility !== "public") return false;
        if (params.scope === "private" && b.visibility !== "private") return false;
        if (params.category && b.category !== params.category) return false;
        if (params.format && b.format !== params.format) return false;
        if (params.q) {
          const q = String(params.q).toLowerCase();
          const hay = `${b.title} ${b.author} ${b.description || ""}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""));

    const recentBook = enriched
      .filter((b) => b.progress?.updated_at)
      .sort((a, b) => b.progress.updated_at.localeCompare(a.progress.updated_at))[0] || null;

    return {
      items: filtered,
      counts: { all: enriched.length, public: pubCnt, private: priCnt },
      recent_book: recentBook,
    };
  },

  async uploadBook(formData) {
    await ensureInitialized();
    const file = formData.get("file");
    if (!file) throw new Error("请选择要导入的电子书文件");
    const ext = (file.name.split(".").pop() || "").toLowerCase();
    const category = String(formData.get("category") || "其他资料");
    const difficulty = String(formData.get("difficulty") || "进阶");
    const sourceLang = String(formData.get("source_lang") || "en");
    const visibility = String(formData.get("visibility") || "private");
    const customTitle = String(formData.get("title") || "").trim();
    const customAuthor = String(formData.get("author") || "").trim();

    let parsed;
    let fmt = ext;
    if (ext === "txt" || ext === "md" || ext === "markdown") {
      fmt = ext === "markdown" ? "md" : ext;
      const text = await file.text();
      const base = parsePlainOrMarkdown(text, file.name.replace(/\.[^.]+$/, ""));
      parsed = {
        title: customTitle || file.name.replace(/\.[^.]+$/, ""),
        author: customAuthor || "本地导入",
        description: `从本地文件 ${file.name} 导入`,
        chapters: base.chapters,
        word_count: base.word_count,
      };
    } else if (ext === "epub") {
      parsed = await parseEpubFile(file);
      if (customTitle) parsed.title = customTitle;
      if (customAuthor) parsed.author = customAuthor;
    } else if (ext === "pdf") {
      parsed = await parsePdfFile(file);
      if (customTitle) parsed.title = customTitle;
      if (customAuthor) parsed.author = customAuthor;
    } else {
      throw new Error(`暂不支持 .${ext} 格式，请上传 EPUB / PDF / Markdown / TXT 文件`);
    }

    const bookId = await idbAdd("books", {
      title: parsed.title,
      author: parsed.author,
      category,
      difficulty,
      source_lang: sourceLang,
      format: fmt,
      visibility,
      description: parsed.description || "",
      cover_url: "",
      owner_id: 1,
      total_chapters: parsed.chapters.length,
      word_count: parsed.word_count,
      created_at: nowIso(),
    });
    for (const ch of parsed.chapters) {
      await idbAdd("chapters", { book_id: bookId, ...ch });
    }
    if (parsed.pdfBuffer) {
      await idbPut("book_files", { book_id: bookId, buffer: parsed.pdfBuffer });
    }
    const book = await idbGet("books", bookId);
    return { book };
  },

  async createBookFromPaste(payload) {
    await ensureInitialized();
    const title = String(payload.title || "粘贴精读文章").trim();
    const content = String(payload.content || "").trim();
    if (!content) throw new Error("请粘贴外文正文内容");
    const parsed = parsePlainOrMarkdown(content, title);
    const bookId = await idbAdd("books", {
      title,
      author: String(payload.author || "粘贴文章").trim(),
      category: payload.category || "外刊精选",
      difficulty: payload.difficulty || "进阶",
      source_lang: payload.source_lang || "en",
      format: "md",
      visibility: payload.visibility || "private",
      description: content.slice(0, 120),
      cover_url: "",
      owner_id: 1,
      total_chapters: parsed.chapters.length,
      word_count: parsed.word_count,
      created_at: nowIso(),
    });
    for (const ch of parsed.chapters) {
      await idbAdd("chapters", { book_id: bookId, ...ch });
    }
    const book = await idbGet("books", bookId);
    return { book };
  },

  async getBook(bookId) {
    await ensureInitialized();
    const bid = Number(bookId);
    const book = await idbGet("books", bid);
    if (!book) throw new Error("未找到该电子书");
    const allChapters = await idbGetAll("chapters");
    const chapters = allChapters
      .filter((c) => c.book_id === bid)
      .sort((a, b) => a.chapter_index - b.chapter_index)
      .map((c) => ({ chapter_index: c.chapter_index, title: c.title, word_count: c.word_count || 0 }));
    const progress = await idbGet("progress", bid);
    return { book: { ...book, progress: progress || null }, chapters };
  },

  async getChapter(bookId, chapterIndex) {
    await ensureInitialized();
    const bid = Number(bookId);
    const idx = Number(chapterIndex);
    const allChapters = await idbGetAll("chapters");
    const ch = allChapters.find((c) => c.book_id === bid && c.chapter_index === idx);
    if (!ch) throw new Error("未找到该章节");
    return {
      chapter_index: ch.chapter_index,
      title: ch.title,
      paragraphs: ch.paragraphs || [],
      word_count: ch.word_count || 0,
    };
  },

  async getChapterVocabPreview(bookId, chapterIndex, level = "advanced") {
    await ensureInitialized();
    await ensureDictLoaded();
    const ch = await this.getChapter(bookId, chapterIndex);
    const knownRows = await idbGetAll("known_words");
    const knownSet = new Set(knownRows.map((r) => r.lemma));
    const vocabRows = await idbGetAll("vocab");
    const savedSet = new Set(vocabRows.flatMap((v) => [(v.word || "").toLowerCase(), (v.lemma || "").toLowerCase()]));

    const allowed = LEVEL_TAGS[level] || LEVEL_TAGS.advanced;
    const seen = new Map();
    const scannedWords = new Set();

    for (const p of ch.paragraphs || []) {
      for (const s of p.sentences || []) {
        const matches = s.text.match(/[A-Za-z][A-Za-z'-]{2,}/g) || [];
        for (const raw of matches) {
          scannedWords.add(raw.toLowerCase());
          const hit = lookupDictSync(raw);
          if (!hit) continue;
          const lemma = hit.lemma;
          if (knownSet.has(lemma)) continue;
          const rawTokens = String(hit.raw_tags || "").toLowerCase().split(/\s+/).filter(Boolean);
          const matchedTag = rawTokens.some((t) => allowed.has(t));
          if (!matchedTag) continue;
          if (!seen.has(lemma)) {
            seen.set(lemma, {
              word: raw,
              lemma,
              phonetic: hit.phonetic,
              pos: hit.pos,
              translation: hit.translation,
              exam_tags: hit.exam_tags,
              collins: hit.collins,
              count: 1,
              source_sentence: s.text,
              sentence_index: s.index,
              is_saved: savedSet.has(lemma) || savedSet.has(raw.toLowerCase()),
            });
          } else {
            seen.get(lemma).count += 1;
          }
        }
      }
    }

    const items = Array.from(seen.values())
      .sort((a, b) => (a.is_saved - b.is_saved) || (a.collins - b.collins) || (b.count - a.count))
      .slice(0, 60);

    return { items, total: items.length, total_scanned: scannedWords.size, level };
  },

  async getPdfLayout(bookId, pageNumber) {
    await ensureInitialized();
    await ensureDictLoaded();
    const bid = Number(bookId);
    const fileRow = await idbGet("book_files", bid);
    if (!fileRow?.buffer) throw new Error("未找到本地 PDF 原始文件");
    const pdfjs = await loadPdfJs();
    const pdf = await pdfjs.getDocument({ data: new Uint8Array(fileRow.buffer.slice(0)) }).promise;
    const pageNo = Math.max(1, Math.min(pdf.numPages, Number(pageNumber) || 1));
    const page = await pdf.getPage(pageNo);

    const scale = 1.8;
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext("2d");
    await page.render({ canvasContext: ctx, viewport }).promise;
    const imageUrl = canvas.toDataURL("image/png");

    const tc = await page.getTextContent();
    const { words, blocks } = reconstructPdfLinesAndWords(tc.items, viewport, pdfjs);

    return {
      page_number: pageNo,
      total_pages: pdf.numPages,
      width: canvas.width,
      height: canvas.height,
      image_url: imageUrl,
      words,
      blocks,
    };
  },

  async saveProgress(bookId, chapterIndex, scrollRatio = 0) {
    await ensureInitialized();
    const rec = {
      book_id: Number(bookId),
      chapter_index: Number(chapterIndex) || 0,
      scroll_ratio: Number(scrollRatio) || 0,
      updated_at: nowIso(),
    };
    await idbPut("progress", rec);
    return { ok: true, progress: rec };
  },

  async pretranslateChapter(bookId, chapterIndex, targetLang) {
    await ensureInitialized();
    const ch = await this.getChapter(bookId, chapterIndex);
    const book = await idbGet("books", Number(bookId));
    const total = ch.paragraphs.length;
    let cachedBefore = 0;
    let translatedNow = 0;

    for (const p of ch.paragraphs) {
      const cacheKey = `sent:${targetLang}:${p.text}`;
      const hit = await idbGet("trans_cache", cacheKey);
      if (hit) {
        cachedBefore += 1;
        continue;
      }
      try {
        await this.translateSentence({
          text: p.text,
          source_lang: book?.source_lang || "en",
          target_lang: targetLang,
          detail: false,
        });
        translatedNow += 1;
      } catch {
        // 单段失败不中断整章预缓存
      }
    }
    return { total, cached_before: cachedBefore, translated_now: translatedNow };
  },

  async updateBook(bookId, payload = {}) {
    await ensureInitialized();
    const bid = Number(bookId);
    const book = await idbGet("books", bid);
    if (!book) throw new Error("未找到该电子书");
    Object.assign(book, payload);
    await idbPut("books", book);
    return { book };
  },

  async deleteBook(bookId) {
    await ensureInitialized();
    const bid = Number(bookId);
    await idbDelete("books", bid);
    await idbDelete("progress", bid);
    await idbDelete("book_files", bid);
    const allChapters = await idbGetAll("chapters");
    for (const ch of allChapters) {
      if (ch.book_id === bid) await idbDelete("chapters", ch.id);
    }
    return { ok: true };
  },

  async reparseBook(bookId) {
    await ensureInitialized();
    await ensureDictLoaded();
    const bid = Number(bookId);
    const book = await idbGet("books", bid);
    if (!book) throw new Error("未找到该电子书");
    if (book.format !== "pdf") {
      return { ok: true, book_id: bid, total_chapters: book.total_chapters, word_count: book.word_count };
    }
    const fileRow = await idbGet("book_files", bid);
    if (!fileRow?.buffer) throw new Error("未找到该 PDF 原始文件，请重新导入");
    const fakeFile = {
      name: `${book.title}.pdf`,
      arrayBuffer: async () => fileRow.buffer.slice(0),
    };
    const parsed = await parsePdfFile(fakeFile);
    const allChapters = await idbGetAll("chapters");
    for (const ch of allChapters) {
      if (ch.book_id === bid) await idbDelete("chapters", ch.id);
    }
    for (const ch of parsed.chapters) {
      await idbAdd("chapters", { book_id: bid, ...ch });
    }
    book.total_chapters = parsed.chapters.length;
    book.word_count = parsed.word_count;
    await idbPut("books", book);
    return { ok: true, book_id: bid, total_chapters: parsed.chapters.length, word_count: parsed.word_count };
  },

  async lookupWord(payload) {
    await ensureInitialized();
    await ensureDictLoaded();
    const word = String(payload.word || "").trim();
    const targetLang = payload.target_lang || "zh-CN";
    const context = String(payload.context_sentence || "");
    const forceAi = Boolean(payload.force_ai);
    const profile = await getProfile();
    const hasLlm = Boolean(profile.llm_base_url && profile.llm_model);

    const glossaryList = await idbGetAll("glossary");
    const glossaryMatch = glossaryList.find((g) => g.term.toLowerCase() === word.toLowerCase()) || null;

    const vocabList = await idbGetAll("vocab");
    const cands = new Set(candidateForms(word).map((c) => c.toLowerCase()));
    const saved = vocabList.find((v) => cands.has((v.word || "").toLowerCase()) || cands.has((v.lemma || "").toLowerCase())) || null;
    const savedRecord = saved
      ? {
          ...saved,
          mastery_level: saved.repetitions >= 3 ? "mastered" : saved.repetitions === 2 ? "learning" : "new",
        }
      : null;

    const knownRows = await idbGetAll("known_words");
    const isKnown = knownRows.some((k) => cands.has(k.lemma));

    const dictHit = lookupDictSync(word, true);

    if (forceAi && hasLlm) {
      try {
        const reply = await callLLMChat(
          profile,
          "你是精准的英语词汇学习助手。请用简明 JSON 返回：{\"context_meaning\":\"结合原句的精准中文释义\",\"tip\":\"搭配/词源/辨析简评\"}，只输出 JSON。",
          `单词：${word}\n原句：${context}\n目标语言：${targetLang}`
        );
        const m = reply.match(/\{[\s\S]*\}/);
        const parsed = m ? JSON.parse(m[0]) : { context_meaning: reply, tip: "" };
        return {
          ...(dictHit || { word, lemma: word.toLowerCase(), phonetic: "", audio_url: "", pos: "", translation: cleanTranslationText(parsed.context_meaning, targetLang, true), exam_tags: [] }),
          context_meaning: cleanTranslationText(parsed.context_meaning || dictHit?.translation || "", targetLang, true),
          tip: cleanTranslationText(parsed.tip || dictHit?.tip || "", targetLang, false),
          engine: `LLM (${profile.llm_model})`,
          cached: false,
          can_ai_deep_analyze: hasLlm,
          glossary_match: glossaryMatch,
          saved_record: savedRecord,
          is_known: isKnown,
        };
      } catch (err) {
        return {
          ...(dictHit || { word, lemma: word.toLowerCase(), phonetic: "", audio_url: "", pos: "", translation: "AI 解析失败", context_meaning: "", exam_tags: [] }),
          warning: `AI 深析失败：${err.message}`,
          can_ai_deep_analyze: hasLlm,
          glossary_match: glossaryMatch,
          saved_record: savedRecord,
          is_known: isKnown,
        };
      }
    }

    if (dictHit) {
      return {
        ...dictHit,
        context_meaning: glossaryMatch ? glossaryMatch.translation : dictHit.context_meaning,
        can_ai_deep_analyze: hasLlm,
        glossary_match: glossaryMatch,
        saved_record: savedRecord,
        is_known: isKnown,
      };
    }

    // 离线词典未命中：尝试术语库或在线免费翻译
    if (glossaryMatch) {
      return {
        word,
        lemma: word.toLowerCase(),
        phonetic: "",
        audio_url: "",
        pos: "term",
        translation: glossaryMatch.translation,
        context_meaning: glossaryMatch.translation,
        tip: glossaryMatch.note || "",
        exam_tags: [],
        engine: "glossary",
        cached: true,
        can_ai_deep_analyze: hasLlm,
        glossary_match: glossaryMatch,
        saved_record: savedRecord,
        is_known: isKnown,
      };
    }

    // 1. 英译简中优先查有道词典免鉴权接口（国内直连，对 opening-up 等复合词返回标准简体中文）
    const srcLang = payload.source_lang || "en";
    if (srcLang.startsWith("en") && targetLang === "zh-CN") {
      const yd = await callYoudaoSuggest(word);
      if (yd && yd.explain) {
        return {
          word,
          lemma: word.toLowerCase(),
          phonetic: "",
          audio_url: "",
          pos: yd.pos || "",
          translation: yd.explain,
          context_meaning: yd.explain,
          tip: "",
          exam_tags: [],
          engine: "youdao_dict",
          cached: false,
          can_ai_deep_analyze: hasLlm,
          glossary_match: null,
          saved_record: savedRecord,
          is_known: isKnown,
        };
      }
    }

    try {
      const trRes = await callFreeSentenceTranslate(word, srcLang, targetLang, true);
      return {
        word,
        lemma: word.toLowerCase(),
        phonetic: "",
        audio_url: "",
        pos: "",
        translation: trRes.text,
        context_meaning: trRes.text,
        tip: "",
        exam_tags: [],
        engine: trRes.engine,
        cached: false,
        can_ai_deep_analyze: hasLlm,
        glossary_match: null,
        saved_record: savedRecord,
        is_known: isKnown,
      };
    } catch {
      // 完全断网时对连字符复合词拆分子词查本地 31k 词典兜底
      if (word.includes("-") && srcLang.startsWith("en") && targetLang === "zh-CN") {
        const subHits = word
          .split("-")
          .filter(Boolean)
          .map((sp) => {
            const h = lookupDictSync(sp, true);
            return h ? `${sp}: ${h.translation.split("\n")[0]}` : null;
          })
          .filter(Boolean);
        if (subHits.length > 0) {
          const joinedSub = subHits.join(" + ");
          return {
            word,
            lemma: word.toLowerCase(),
            phonetic: "",
            audio_url: "",
            pos: "",
            translation: joinedSub,
            context_meaning: joinedSub,
            tip: "离线连字符复合词拆解参考",
            exam_tags: [],
            engine: "local_dict",
            cached: true,
            can_ai_deep_analyze: hasLlm,
            glossary_match: null,
            saved_record: savedRecord,
            is_known: isKnown,
          };
        }
      }
      return {
        word,
        lemma: word.toLowerCase(),
        phonetic: "",
        audio_url: "",
        pos: "",
        translation: "（本地 31k 词库未收录该生僻词，联网后可自动查询）",
        context_meaning: "（离线未收录）",
        tip: "",
        exam_tags: [],
        warning: "当前离线或网络不可用，未能在线查词。",
        engine: "offline_miss",
        cached: false,
        can_ai_deep_analyze: hasLlm,
        glossary_match: null,
        saved_record: savedRecord,
        is_known: isKnown,
      };
    }
  },

  async translateSentence(payload) {
    await ensureInitialized();
    const text = String(payload.text || "").trim();
    const sourceLang = payload.source_lang || "en";
    const targetLang = payload.target_lang || "zh-CN";
    const cacheKey = `sent:${targetLang}:${text}`;
    const glossaryHits = await getGlossaryHits(text);

    const cached = await idbGet("trans_cache", cacheKey);
    if (cached && (!payload.detail || cached.value?.grammar_notes)) {
      const val = { ...cached.value };
      val.translation = cleanTranslationText(val.translation || "", targetLang, false);
      if (val.grammar_notes) val.grammar_notes = cleanTranslationText(val.grammar_notes, targetLang, false);
      return { ...val, cached: true, glossary_hits: glossaryHits };
    }

    const profile = await getProfile();
    const hasLlm = Boolean(profile.llm_base_url && profile.llm_model);

    let result;
    if (hasLlm) {
      const glossaryHint = glossaryHits.length
        ? `\n必须遵循以下专业术语译法：${glossaryHits.map((g) => `${g.term}→${g.translation}`).join("；")}`
        : "";
      const sys = payload.detail
        ? `你是资深外刊精读翻译专家。将原文译为自然地道的 ${targetLang}，并用 JSON 返回：{"translation":"译文","grammar_notes":"1-2句关键语法或长难句拆解"}。只输出 JSON。${glossaryHint}`
        : `将原文准确自然地翻译为 ${targetLang}，仅返回译文正文。${glossaryHint}`;
      const reply = await callLLMChat(profile, sys, text);
      let translation = reply;
      let grammarNotes = "";
      if (payload.detail) {
        const m = reply.match(/\{[\s\S]*\}/);
        if (m) {
          try {
            const j = JSON.parse(m[0]);
            translation = j.translation || reply;
            grammarNotes = j.grammar_notes || "";
          } catch {}
        }
      }
      result = {
        translation: cleanTranslationText(translation, targetLang, false),
        grammar_notes: cleanTranslationText(grammarNotes, targetLang, false),
        engine: `LLM (${profile.llm_model})`,
        cached: false,
        glossary_hits: glossaryHits,
      };
    } else {
      try {
        const trRes = await callFreeSentenceTranslate(text, sourceLang, targetLang, false);
        result = {
          translation: trRes.text,
          grammar_notes: "提示：在「设置」中配置 DeepSeek / OpenAI 等大模型后，可自动生成长难句语法拆解。",
          engine: trRes.engine,
          cached: false,
          glossary_hits: glossaryHits,
        };
      } catch (err) {
        result = {
          translation: `（离线模式下无法联网翻译整句：${err.message}；点单词可继续 0ms 离线查 31k 词库）`,
          grammar_notes: "",
          engine: "offline",
          cached: false,
          glossary_hits: glossaryHits,
        };
      }
    }

    if (result.engine !== "offline") {
      await idbPut("trans_cache", { key: cacheKey, value: result });
    }
    return result;
  },

  async translateParagraphs(payload) {
    await ensureInitialized();
    const paragraphs = payload.texts || payload.paragraphs || [];
    const results = [];
    for (const p of paragraphs) {
      const res = await this.translateSentence({
        text: p,
        source_lang: payload.source_lang || "en",
        target_lang: payload.target_lang || "zh-CN",
        detail: false,
      });
      results.push({ original: p, translation: res.translation, engine: res.engine, cached: res.cached });
    }
    return { items: results };
  },

  async testLLM(payload) {
    await ensureInitialized();
    const profile = await getProfile();
    const testProfile = {
      llm_base_url: payload.base_url || profile.llm_base_url,
      llm_model: payload.model || profile.llm_model,
      llm_api_key: payload.api_key || profile.llm_api_key,
    };
    if (!testProfile.llm_base_url || !testProfile.llm_model) {
      return { ok: false, message: "请先填写 API Base URL 与模型名称" };
    }
    try {
      const reply = await callLLMChat(testProfile, "简短回复OK即可。", "Translate 'Hello world' into Chinese.");
      return { ok: true, message: `连接成功！模型返回：${reply.slice(0, 80)}` };
    } catch (err) {
      return { ok: false, message: `连接失败：${err.message}` };
    }
  },

  async getDictStatus() {
    await ensureInitialized();
    await ensureDictLoaded();
    return dictStats;
  },

  async downloadEcdict() {
    await ensureDictLoaded();
    return { imported: dictStats.total_words, scanned: dictStats.total_words };
  },

  async uploadEcdictCsv() {
    throw new Error("手机离线 App 已内置 31,313 词完整核心词库，开箱即用无需手动导入 CSV");
  },

  // ================= 生词本 =================

  async listVocab(params = {}) {
    await ensureInitialized();
    let items = await idbGetAll("vocab");
    const now = nowIso();
    if (params.book_id) items = items.filter((v) => String(v.book_id) === String(params.book_id));
    if (params.tag) {
      const t = String(params.tag).toLowerCase();
      items = items.filter((v) => String(v.tags || "").toLowerCase().includes(t));
    }
    if (params.q) {
      const q = String(params.q).toLowerCase();
      items = items.filter((v) =>
        `${v.word} ${v.translation} ${v.context_meaning} ${v.source_sentence} ${v.note}`.toLowerCase().includes(q)
      );
    }
    if (params.due_only === "true" || params.due_only === true) {
      items = items.filter((v) => (v.next_review_at || "") <= now);
    }
    items.sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""));
    return { items };
  },

  async getVocabIndex() {
    await ensureInitialized();
    const items = await idbGetAll("vocab");
    const known = await idbGetAll("known_words");
    const words = [];
    const lemmas = [];
    const levels = {};
    for (const v of items) {
      const lvl = v.repetitions >= 3 ? "mastered" : v.repetitions === 2 ? "learning" : "new";
      if (v.word) {
        words.push(v.word.toLowerCase());
        levels[v.word.toLowerCase()] = lvl;
      }
      if (v.lemma) {
        lemmas.push(v.lemma.toLowerCase());
        levels[v.lemma.toLowerCase()] = lvl;
      }
    }
    for (const k of known) {
      levels[k.lemma.toLowerCase()] = "mastered";
    }
    return { words, lemmas, levels };
  },

  async listVocabBooks() {
    await ensureInitialized();
    const items = await idbGetAll("vocab");
    const map = new Map();
    for (const v of items) {
      if (!v.book_id) continue;
      const cur = map.get(v.book_id) || { book_id: v.book_id, book_title: v.book_title || "未知书籍", cnt: 0 };
      cur.cnt += 1;
      map.set(v.book_id, cur);
    }
    return { items: Array.from(map.values()) };
  },

  async saveVocab(payload) {
    await ensureInitialized();
    const all = await idbGetAll("vocab");
    const wLower = String(payload.word || "").trim().toLowerCase();
    const existing = all.find((v) => (v.word || "").toLowerCase() === wLower);
    if (existing) {
      Object.assign(existing, {
        phonetic: payload.phonetic || existing.phonetic,
        pos: payload.pos || existing.pos,
        translation: payload.translation || existing.translation,
        context_meaning: payload.context_meaning || existing.context_meaning,
        source_sentence: payload.source_sentence || existing.source_sentence,
        tags: payload.tags || existing.tags,
        updated_at: nowIso(),
      });
      await idbPut("vocab", existing);
      return { item: existing };
    }
    const rec = {
      word: String(payload.word || "").trim(),
      lemma: String(payload.lemma || payload.word || "").trim().toLowerCase(),
      phonetic: payload.phonetic || "",
      audio_url: payload.audio_url || "",
      pos: payload.pos || "",
      translation: payload.translation || "",
      context_meaning: payload.context_meaning || payload.translation || "",
      source_sentence: payload.source_sentence || "",
      target_lang: payload.target_lang || "zh-CN",
      book_id: payload.book_id ? Number(payload.book_id) : null,
      book_title: payload.book_title || "",
      chapter_index: Number(payload.chapter_index || 0),
      sentence_index: Number(payload.sentence_index || 0),
      tags: payload.tags || "",
      note: payload.note || "",
      ease_factor: 2.5,
      repetitions: 0,
      interval_days: 0,
      next_review_at: nowIso(),
      created_at: nowIso(),
    };
    rec.id = await idbAdd("vocab", rec);
    await this._recordStudyActivity({ vocab_added: 1 });
    return { item: rec };
  },

  async batchImportVocab(payload) {
    await ensureInitialized();
    await ensureDictLoaded();
    const words = (payload.words || []).slice(0, 500);
    let imported = 0;
    for (const w of words) {
      const clean = String(w || "").trim();
      if (!clean) continue;
      const hit = lookupDictSync(clean);
      await this.saveVocab({
        word: clean,
        lemma: hit?.lemma || clean.toLowerCase(),
        phonetic: hit?.phonetic || "",
        pos: hit?.pos || "",
        translation: hit?.translation || "",
        context_meaning: hit?.translation || "",
        tags: payload.tags || hit?.exam_tags?.slice(0, 2).join(",") || "",
        target_lang: payload.target_lang || "zh-CN",
      });
      imported += 1;
    }
    return { imported, total: words.length };
  },

  async updateVocab(id, payload) {
    await ensureInitialized();
    const rec = await idbGet("vocab", Number(id));
    if (!rec) throw new Error("未找到该生词");
    Object.assign(rec, payload, { updated_at: nowIso() });
    await idbPut("vocab", rec);
    return { item: rec };
  },

  async deleteVocab(id) {
    await ensureInitialized();
    await idbDelete("vocab", Number(id));
    return { ok: true };
  },

  // ================= 重点例句 =================

  async listSentences(params = {}) {
    await ensureInitialized();
    let items = await idbGetAll("sentences");
    if (params.book_id) items = items.filter((s) => String(s.book_id) === String(params.book_id));
    if (params.tag) {
      const t = String(params.tag).toLowerCase();
      items = items.filter((s) => String(s.tags || "").toLowerCase().includes(t));
    }
    if (params.q) {
      const q = String(params.q).toLowerCase();
      items = items.filter((s) =>
        `${s.original_text} ${s.translated_text} ${s.grammar_notes}`.toLowerCase().includes(q)
      );
    }
    items.sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""));
    return { items };
  },

  async listSentenceBooks() {
    await ensureInitialized();
    const items = await idbGetAll("sentences");
    const map = new Map();
    for (const s of items) {
      if (!s.book_id) continue;
      const cur = map.get(s.book_id) || { book_id: s.book_id, book_title: s.book_title || "未知书籍", cnt: 0 };
      cur.cnt += 1;
      map.set(s.book_id, cur);
    }
    return { items: Array.from(map.values()) };
  },

  async saveSentence(payload) {
    await ensureInitialized();
    const rec = {
      original_text: String(payload.original_text || "").trim(),
      translated_text: String(payload.translated_text || "").trim(),
      grammar_notes: String(payload.grammar_notes || "").trim(),
      target_lang: payload.target_lang || "zh-CN",
      book_id: payload.book_id ? Number(payload.book_id) : null,
      book_title: payload.book_title || "",
      chapter_index: Number(payload.chapter_index || 0),
      sentence_index: Number(payload.sentence_index || 0),
      tags: payload.tags || "",
      ease_factor: 2.5,
      repetitions: 0,
      interval_days: 0,
      next_review_at: nowIso(),
      created_at: nowIso(),
    };
    rec.id = await idbAdd("sentences", rec);
    return { item: rec };
  },

  async updateSentence(id, payload) {
    await ensureInitialized();
    const rec = await idbGet("sentences", Number(id));
    if (!rec) throw new Error("未找到该例句");
    Object.assign(rec, payload, { updated_at: nowIso() });
    await idbPut("sentences", rec);
    return { item: rec };
  },

  async deleteSentence(id) {
    await ensureInitialized();
    await idbDelete("sentences", Number(id));
    return { ok: true };
  },

  // ================= SM-2 闪卡复习 =================

  async getReviewSummary() {
    await ensureInitialized();
    const vocab = await idbGetAll("vocab");
    const sents = await idbGetAll("sentences");
    const now = nowIso();
    const vocabDue = vocab.filter((v) => (v.next_review_at || "") <= now).length;
    const sentDue = sents.filter((s) => (s.next_review_at || "") <= now).length;
    return {
      total_due: vocabDue + sentDue,
      vocab_due: vocabDue,
      sentence_due: sentDue,
      vocab_total: vocab.length,
      vocab_mastered: vocab.filter((v) => (v.repetitions || 0) >= 3).length,
      sentence_total: sents.length,
      sentence_mastered: sents.filter((s) => (s.repetitions || 0) >= 3).length,
    };
  },

  async getReviewQueue(params = {}) {
    await ensureInitialized();
    const kind = params.kind || "all";
    const includeUpcoming = params.include_upcoming === "true" || params.include_upcoming === true;
    const limit = Number(params.limit || 40);
    const now = nowIso();

    const items = [];
    if (kind === "all" || kind === "vocab") {
      const vocab = await idbGetAll("vocab");
      vocab
        .filter((v) => includeUpcoming || (v.next_review_at || "") <= now)
        .forEach((v) => items.push({ ...v, item_type: "vocab" }));
    }
    if (kind === "all" || kind === "sentence") {
      const sents = await idbGetAll("sentences");
      sents
        .filter((s) => includeUpcoming || (s.next_review_at || "") <= now)
        .forEach((s) => items.push({ ...s, item_type: "sentence" }));
    }
    items.sort((a, b) => (a.next_review_at || "").localeCompare(b.next_review_at || ""));
    return { items: items.slice(0, limit) };
  },

  async submitReview(payload) {
    await ensureInitialized();
    const storeName = payload.item_type === "sentence" ? "sentences" : "vocab";
    const rec = await idbGet(storeName, Number(payload.item_id));
    if (!rec) throw new Error("未找到复习卡片");
    const updated = sm2Next(rec, Number(payload.rating));
    Object.assign(rec, updated);
    await idbPut(storeName, rec);
    await this._recordStudyActivity({ review_count: 1 });
    return { ok: true, ...updated };
  },

  async _recordStudyActivity({ reading_seconds = 0, review_count = 0, vocab_added = 0 } = {}) {
    const today = new Date().toISOString().slice(0, 10);
    const cur = (await idbGet("study_logs", today)) || {
      study_date: today,
      reading_seconds: 0,
      review_count: 0,
      vocab_added: 0,
      updated_at: nowIso(),
    };
    cur.reading_seconds = (cur.reading_seconds || 0) + Math.max(0, Number(reading_seconds) || 0);
    cur.review_count = (cur.review_count || 0) + Math.max(0, Number(review_count) || 0);
    cur.vocab_added = (cur.vocab_added || 0) + Math.max(0, Number(vocab_added) || 0);
    cur.updated_at = nowIso();
    await idbPut("study_logs", cur);
  },

  async pingReadingTime(seconds = 30) {
    await ensureInitialized();
    const safeSec = Math.max(5, Math.min(120, Math.round(Number(seconds) || 30)));
    await this._recordStudyActivity({ reading_seconds: safeSec });
    return { ok: true };
  },

  async getStudyStats() {
    await ensureInitialized();
    const [vocab, sents, known, bms, logs] = await Promise.all([
      idbGetAll("vocab"),
      idbGetAll("sentences"),
      idbGetAll("known_words"),
      idbGetAll("bookmarks"),
      idbGetAll("study_logs"),
    ]);
    const today = new Date();
    const fmtDate = (d) => d.toISOString().slice(0, 10);
    const todayStr = fmtDate(today);
    const logMap = new Map(logs.map((r) => [r.study_date, r]));
    const activeDates = new Set(
      logs
        .filter((r) => (r.reading_seconds || 0) > 0 || (r.review_count || 0) > 0 || (r.vocab_added || 0) > 0)
        .map((r) => r.study_date)
    );
    let streak = 0;
    const cursor = new Date(today);
    if (!activeDates.has(todayStr)) cursor.setDate(cursor.getDate() - 1);
    while (activeDates.has(fmtDate(cursor))) {
      streak += 1;
      cursor.setDate(cursor.getDate() - 1);
    }
    const heatmap = [];
    for (let offset = 29; offset >= 0; offset--) {
      const d = new Date(today);
      d.setDate(today.getDate() - offset);
      const dStr = fmtDate(d);
      const row = logMap.get(dStr);
      const rMin = row ? Math.round(((row.reading_seconds || 0) / 60) * 10) / 10 : 0;
      const rev = row ? row.review_count || 0 : 0;
      const vAdd = row ? row.vocab_added || 0 : 0;
      const score = Math.floor(rMin) + rev * 2 + vAdd * 2;
      const level = score === 0 ? 0 : score < 6 ? 1 : score < 16 ? 2 : score < 30 ? 3 : 4;
      heatmap.push({ date: dStr, reading_minutes: rMin, reviews: rev, vocab_added: vAdd, level });
    }
    const totalReadSec = logs.reduce((acc, r) => acc + (r.reading_seconds || 0), 0);
    const totalReviews = logs.reduce((acc, r) => acc + (r.review_count || 0), 0);
    const todayRow = logMap.get(todayStr) || { reading_seconds: 0, review_count: 0, vocab_added: 0 };
    return {
      streak_days: streak,
      total_active_days: activeDates.size,
      total_reading_minutes: Math.round((totalReadSec / 60) * 10) / 10,
      today_reading_minutes: Math.round(((todayRow.reading_seconds || 0) / 60) * 10) / 10,
      today_reviews: todayRow.review_count || 0,
      today_vocab_added: todayRow.vocab_added || 0,
      total_reviews: totalReviews,
      vocab_distribution: {
        new: vocab.filter((v) => (v.repetitions || 0) <= 1).length,
        learning: vocab.filter((v) => (v.repetitions || 0) === 2).length,
        mastered: vocab.filter((v) => (v.repetitions || 0) >= 3).length,
        known: known.length,
      },
      sentence_total: sents.length,
      bookmark_total: bms.length,
      heatmap,
    };
  },

  // ================= 书签与页边高亮批注 =================

  async listBookmarks(bookId) {
    await ensureInitialized();
    const all = await idbGetAll("bookmarks");
    const items = all
      .filter((b) => Number(b.book_id) === Number(bookId))
      .sort((a, b) => a.chapter_index - b.chapter_index || (b.id || 0) - (a.id || 0));
    return { items };
  },

  async createBookmark(bookId, payload) {
    await ensureInitialized();
    const rec = {
      book_id: Number(bookId),
      chapter_index: Number(payload.chapter_index || 0),
      page_number: Number(payload.page_number || 0),
      kind: payload.kind === "highlight" ? "highlight" : "bookmark",
      quote: String(payload.quote || "").trim(),
      note: String(payload.note || "").trim(),
      color: ["amber", "green", "blue"].includes(payload.color) ? payload.color : "amber",
      rect_json: String(payload.rect_json || ""),
      created_at: nowIso(),
    };
    rec.id = await idbAdd("bookmarks", rec);
    return { item: rec };
  },

  async deleteBookmark(bookId, bookmarkId) {
    await ensureInitialized();
    await idbDelete("bookmarks", Number(bookmarkId));
    return { ok: true };
  },

  // ================= 跨端同步（标准 WebDAV + 同 Wi-Fi 局域网配对） =================

  async _exportSyncSnapshot() {
    await ensureInitialized();
    const [books, vocab, sentences, progress, bookmarks, knownWords, glossary, studyLogs] = await Promise.all([
      idbGetAll("books"),
      idbGetAll("vocab"),
      idbGetAll("sentences"),
      idbGetAll("progress"),
      idbGetAll("bookmarks"),
      idbGetAll("known_words"),
      idbGetAll("glossary"),
      idbGetAll("study_logs"),
    ]);
    const titleById = new Map(books.map((b) => [Number(b.id), b.title]));
    return {
      schema: "lingoshelf_sync_v1",
      exported_at: nowIso(),
      vocab: vocab.map((v) => ({ ...v, book_title: v.book_title || titleById.get(Number(v.book_id)) || "" })),
      sentences: sentences.map((s) => ({ ...s, book_title: s.book_title || titleById.get(Number(s.book_id)) || "" })),
      progress: progress
        .map((p) => ({
          book_title: titleById.get(Number(p.book_id)) || "",
          chapter_index: Number(p.chapter_index || 0),
          scroll_ratio: Number(p.scroll_ratio || 0),
          updated_at: p.updated_at || nowIso(),
        }))
        .filter((p) => p.book_title),
      bookmarks: bookmarks
        .map((b) => ({
          book_title: titleById.get(Number(b.book_id)) || "",
          chapter_index: Number(b.chapter_index || 0),
          page_number: Number(b.page_number || 0),
          kind: b.kind || "bookmark",
          quote: b.quote || "",
          note: b.note || "",
          color: b.color || "amber",
          rect_json: b.rect_json || "",
          created_at: b.created_at || nowIso(),
        }))
        .filter((b) => b.book_title),
      known_words: knownWords.map((k) => ({ lemma: k.lemma, word: k.word || k.lemma })),
      glossary: glossary.map((g) => ({ term: g.term, term_lower: g.term.toLowerCase(), translation: g.translation, domain: g.domain || "专业", note: g.note || "" })),
      study_logs: studyLogs,
    };
  },

  async _mergeSyncSnapshot(incoming) {
    await ensureInitialized();
    const normTitle = (s) => String(s || "").trim().toLowerCase().replace(/\s+/g, " ");
    const [books, curVocab, curSents, curProg, curBms, curKnown, curGloss, curLogs] = await Promise.all([
      idbGetAll("books"),
      idbGetAll("vocab"),
      idbGetAll("sentences"),
      idbGetAll("progress"),
      idbGetAll("bookmarks"),
      idbGetAll("known_words"),
      idbGetAll("glossary"),
      idbGetAll("study_logs"),
    ]);
    const idByTitle = new Map(books.map((b) => [normTitle(b.title), Number(b.id)]));
    const stats = { vocab_merged: 0, sentences_merged: 0, progress_merged: 0, bookmarks_merged: 0, logs_merged: 0 };

    const vocabMap = new Map(curVocab.map((v) => [`${(v.lemma || v.word || "").toLowerCase()}|${v.target_lang || "zh-CN"}`, v]));
    for (const v of incoming?.vocab || []) {
      const lemma = String(v.lemma || v.word || "").trim().toLowerCase();
      const tlang = v.target_lang || "zh-CN";
      if (!lemma) continue;
      const key = `${lemma}|${tlang}`;
      const ex = vocabMap.get(key);
      const mappedBid = idByTitle.get(normTitle(v.book_title)) || null;
      if (!ex) {
        const rec = { ...v, lemma, target_lang: tlang, book_id: mappedBid };
        delete rec.id;
        rec.id = await idbAdd("vocab", rec);
        vocabMap.set(key, rec);
        stats.vocab_merged += 1;
      } else if ((v.repetitions || 0) > (ex.repetitions || 0)) {
        Object.assign(ex, {
          repetitions: v.repetitions,
          interval_days: v.interval_days || ex.interval_days,
          ease_factor: v.ease_factor || ex.ease_factor,
          next_review_at: v.next_review_at || ex.next_review_at,
          note: ex.note || v.note || "",
          tags: ex.tags || v.tags || "",
        });
        await idbPut("vocab", ex);
        stats.vocab_merged += 1;
      }
    }

    const sentSet = new Set(curSents.map((s) => `${(s.original_text || "").trim()}|${s.target_lang || "zh-CN"}`));
    for (const s of incoming?.sentences || []) {
      const orig = String(s.original_text || "").trim();
      const tlang = s.target_lang || "zh-CN";
      const key = `${orig}|${tlang}`;
      if (!orig || sentSet.has(key)) continue;
      const rec = { ...s, original_text: orig, target_lang: tlang, book_id: idByTitle.get(normTitle(s.book_title)) || null };
      delete rec.id;
      await idbAdd("sentences", rec);
      sentSet.add(key);
      stats.sentences_merged += 1;
    }

    const progMap = new Map(curProg.map((p) => [Number(p.book_id), p]));
    for (const p of incoming?.progress || []) {
      const bid = idByTitle.get(normTitle(p.book_title));
      if (!bid) continue;
      const ex = progMap.get(bid);
      if (!ex || (p.updated_at || "") > (ex.updated_at || "") || (p.chapter_index || 0) > (ex.chapter_index || 0)) {
        await idbPut("progress", {
          book_id: bid,
          chapter_index: Number(p.chapter_index || 0),
          scroll_ratio: Number(p.scroll_ratio || 0),
          updated_at: p.updated_at || nowIso(),
        });
        stats.progress_merged += 1;
      }
    }

    const bmSet = new Set(curBms.map((b) => `${b.book_id}|${b.chapter_index}|${b.kind}|${b.quote}|${b.note}`));
    for (const b of incoming?.bookmarks || []) {
      const bid = idByTitle.get(normTitle(b.book_title));
      if (!bid) continue;
      const key = `${bid}|${b.chapter_index || 0}|${b.kind || "bookmark"}|${b.quote || ""}|${b.note || ""}`;
      if (bmSet.has(key)) continue;
      await idbAdd("bookmarks", {
        book_id: bid,
        chapter_index: Number(b.chapter_index || 0),
        page_number: Number(b.page_number || 0),
        kind: b.kind || "bookmark",
        quote: b.quote || "",
        note: b.note || "",
        color: b.color || "amber",
        rect_json: b.rect_json || "",
        created_at: b.created_at || nowIso(),
      });
      bmSet.add(key);
      stats.bookmarks_merged += 1;
    }

    const knownSet = new Set(curKnown.map((k) => k.lemma));
    for (const k of incoming?.known_words || []) {
      const lemma = String(k.lemma || "").trim().toLowerCase();
      if (lemma && !knownSet.has(lemma)) {
        await idbPut("known_words", { lemma, word: k.word || lemma, updated_at: nowIso() });
        knownSet.add(lemma);
      }
    }

    const glossSet = new Set(curGloss.map((g) => (g.term || "").toLowerCase()));
    for (const g of incoming?.glossary || []) {
      const tl = String(g.term || "").trim().toLowerCase();
      if (tl && !glossSet.has(tl)) {
        await idbAdd("glossary", { term: g.term, translation: g.translation || "", domain: g.domain || "专业", note: g.note || "" });
        glossSet.add(tl);
      }
    }

    const logMap = new Map(curLogs.map((l) => [l.study_date, l]));
    for (const l of incoming?.study_logs || []) {
      if (!l.study_date) continue;
      const ex = logMap.get(l.study_date);
      await idbPut("study_logs", {
        study_date: l.study_date,
        reading_seconds: Math.max(ex?.reading_seconds || 0, Number(l.reading_seconds || 0)),
        review_count: Math.max(ex?.review_count || 0, Number(l.review_count || 0)),
        vocab_added: Math.max(ex?.vocab_added || 0, Number(l.vocab_added || 0)),
        updated_at: nowIso(),
      });
      stats.logs_merged += 1;
    }
    return stats;
  },

  async getWebDavConfig() {
    await ensureInitialized();
    const cfg = (await kvGet("webdav_config", {})) || {};
    const pwd = cfg.password || "";
    return {
      url: cfg.url || "",
      username: cfg.username || "",
      remote_path: cfg.remote_path || "lingoshelf_sync_v1.json",
      has_password: Boolean(pwd),
      password_masked: pwd ? (pwd.length > 6 ? `${pwd.slice(0, 2)}****${pwd.slice(-2)}` : "****") : "",
    };
  },

  async saveWebDavConfig(payload) {
    await ensureInitialized();
    const old = (await kvGet("webdav_config", {})) || {};
    const next = {
      url: String(payload.url || "").trim(),
      username: String(payload.username || "").trim(),
      password: payload.clear_password ? "" : String(payload.password || "").trim() || old.password || "",
      remote_path: String(payload.remote_path || "lingoshelf_sync_v1.json").trim() || "lingoshelf_sync_v1.json",
    };
    await kvSet("webdav_config", next);
    return this.getWebDavConfig();
  },

  async syncWebDav() {
    await ensureInitialized();
    const cfg = (await kvGet("webdav_config", {})) || {};
    if (!cfg.url || !cfg.username || !cfg.password) {
      throw new Error("请先填写并保存 WebDAV 地址、账号与应用密码");
    }
    const base = cfg.url.replace(/\/+$/, "");
    const targetUrl = base.toLowerCase().endsWith(".json") ? base : `${base}/${(cfg.remote_path || "lingoshelf_sync_v1.json").replace(/^\/+/, "")}`;
    const authHeader = "Basic " + btoa(unescape(encodeURIComponent(`${cfg.username}:${cfg.password}`)));

    const getRes = await nativeHttpRequest(targetUrl, { method: "GET", headers: { Authorization: authHeader } });
    let merged = { vocab_merged: 0, sentences_merged: 0, progress_merged: 0, bookmarks_merged: 0, logs_merged: 0 };
    if (getRes.status === 401 || getRes.status === 403) throw new Error("WebDAV 认证失败，请检查账号或应用专用密码");
    if (getRes.status === 200 && getRes.data) {
      const parsed = typeof getRes.data === "string" ? JSON.parse(getRes.data) : getRes.data;
      merged = await this._mergeSyncSnapshot(parsed);
    } else if (getRes.status !== 404 && getRes.status !== 204) {
      throw new Error(`读取 WebDAV 失败 (HTTP ${getRes.status})`);
    }

    const latest = await this._exportSyncSnapshot();
    const putRes = await nativeHttpRequest(targetUrl, {
      method: "PUT",
      headers: { Authorization: authHeader, "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify(latest, null, 2),
    });
    if (putRes.status < 200 || putRes.status >= 300) {
      throw new Error(`上传至 WebDAV 失败 (HTTP ${putRes.status})`);
    }
    return {
      ok: true,
      merged,
      synced_counts: {
        vocab: latest.vocab.length,
        sentences: latest.sentences.length,
        progress: latest.progress.length,
        bookmarks: latest.bookmarks.length,
        study_logs: latest.study_logs.length,
      },
    };
  },

  async createLanPairCode() {
    throw new Error("手机离线模式请在电脑端生成 6 位配对码后，在下方输入电脑地址与配对码完成同步");
  },

  async syncWithLanPeer(lanUrl, code) {
    await ensureInitialized();
    const base = String(lanUrl || "").trim().replace(/\/+$/, "");
    if (!base) throw new Error("请填写电脑局域网地址，例如 http://192.168.1.8:8000");
    const snap = await this._exportSyncSnapshot();
    const res = await nativeHttpRequest(`${base}/api/sync/lan/exchange`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: String(code || "").trim(), snapshot: snap }),
    });
    const data = typeof res.data === "string" ? JSON.parse(res.data || "{}") : res.data || {};
    if (res.status < 200 || res.status >= 300) {
      throw new Error(data.detail || `局域网同步失败 (HTTP ${res.status})`);
    }
    const merged = await this._mergeSyncSnapshot(data.snapshot || {});
    return { ok: true, merged, server_merged: data.merged || {} };
  },

  // ================= 专业术语 / 已知词 / 跨书语境 =================

  async listGlossary() {
    await ensureInitialized();
    const items = await idbGetAll("glossary");
    return { items: items.sort((a, b) => (b.id || 0) - (a.id || 0)) };
  },

  async saveGlossary(payload) {
    await ensureInitialized();
    const term = String(payload.term || "").trim();
    const translation = String(payload.translation || "").trim();
    if (!term || !translation) throw new Error("请输入术语和对应译法");
    const all = await idbGetAll("glossary");
    const existing = all.find((g) => g.term.toLowerCase() === term.toLowerCase());
    if (existing) {
      existing.translation = translation;
      existing.domain = payload.domain || existing.domain || "专业";
      await idbPut("glossary", existing);
      return { item: existing };
    }
    const rec = { term, translation, domain: payload.domain || "专业", note: payload.note || "" };
    rec.id = await idbAdd("glossary", rec);
    return { item: rec };
  },

  async deleteGlossary(id) {
    await ensureInitialized();
    await idbDelete("glossary", Number(id));
    return { ok: true };
  },

  async getKnownWords() {
    await ensureInitialized();
    const rows = await idbGetAll("known_words");
    return { count: rows.length, words: rows.map((r) => r.lemma) };
  },

  async toggleKnownWord(payload) {
    await ensureInitialized();
    const lemma = String(payload.lemma || payload.word || "").trim().toLowerCase();
    if (!lemma) throw new Error("单词不能为空");
    if (payload.known) {
      await idbPut("known_words", { lemma, updated_at: nowIso() });
    } else {
      await idbDelete("known_words", lemma);
    }
    const all = await idbGetAll("known_words");
    return { known: Boolean(payload.known), known_count: all.length };
  },

  async searchConcordance(word) {
    await ensureInitialized();
    const q = String(word || "").trim().toLowerCase();
    if (!q) return { items: [] };
    const books = await idbGetAll("books");
    const bookMap = new Map(books.map((b) => [b.id, b]));
    const chapters = await idbGetAll("chapters");
    const regex = new RegExp(`\\b${q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[a-z]*`, "i");
    const hits = [];

    for (const ch of chapters) {
      const book = bookMap.get(ch.book_id);
      if (!book) continue;
      for (const p of ch.paragraphs || []) {
        for (const s of p.sentences || []) {
          if (regex.test(s.text)) {
            hits.push({
              book_id: book.id,
              book_title: book.title,
              chapter_index: ch.chapter_index,
              chapter_title: ch.title,
              sentence_index: s.index,
              sentence: s.text,
            });
            if (hits.length >= 40) return { items: hits };
          }
        }
      }
    }
    return { items: hits };
  },

  async getNetworkInfo() {
    return {
      lan_url: "当前为手机/平板独立离线模式（无需连接电脑即可独立运行）",
      offline_mode: true,
    };
  },

  async shutdownDesktop() {
    return { ok: true };
  },

  // ================= 客户端本地文件导出 & 全量 JSON 备份 =================

  async exportVocab(params = {}) {
    const fmt = params.fmt || "anki_csv";
    const { items } = await this.listVocab(params);
    if (fmt === "json") {
      triggerBlobDownload("lingoshelf-vocab.json", JSON.stringify(items, null, 2), "application/json;charset=utf-8");
      return;
    }
    if (fmt === "markdown") {
      const md = [
        "# LingoShelf 生词本导出",
        "",
        ...items.map(
          (v) =>
            `- **${v.word}** ${v.phonetic || ""} \`${v.pos || ""}\` — ${v.context_meaning || v.translation}\n  ${
              v.source_sentence ? `> ${v.source_sentence}` : ""
            }`
        ),
      ].join("\n");
      triggerBlobDownload("lingoshelf-vocab.md", md, "text/markdown;charset=utf-8");
      return;
    }
    const header = "Word,Phonetic,POS,Meaning,Sentence,Source,Tags";
    const rows = items.map((v) =>
      [v.word, v.phonetic, v.pos, v.context_meaning || v.translation, v.source_sentence, v.book_title, v.tags]
        .map(sanitizeCsvCell)
        .join(",")
    );
    triggerBlobDownload("lingoshelf-vocab-anki.csv", "\uFEFF" + [header, ...rows].join("\r\n"), "text/csv;charset=utf-8");
  },

  async exportSentences(params = {}) {
    const fmt = params.fmt || "markdown";
    const { items } = await this.listSentences(params);
    if (fmt === "json") {
      triggerBlobDownload("lingoshelf-sentences.json", JSON.stringify(items, null, 2), "application/json;charset=utf-8");
      return;
    }
    if (fmt === "anki_csv") {
      const header = "Original,Translation,Notes,Source,Tags";
      const rows = items.map((s) =>
        [s.original_text, s.translated_text, s.grammar_notes, s.book_title, s.tags].map(sanitizeCsvCell).join(",")
      );
      triggerBlobDownload("lingoshelf-sentences-anki.csv", "\uFEFF" + [header, ...rows].join("\r\n"), "text/csv;charset=utf-8");
      return;
    }
    const md = [
      "# LingoShelf 重点例句导出",
      "",
      ...items.map(
        (s) =>
          `> ${s.original_text}\n\n**译文**：${s.translated_text}\n${s.grammar_notes ? `\n**解析**：${s.grammar_notes}\n` : ""}\n---\n`
      ),
    ].join("\n");
    triggerBlobDownload("lingoshelf-sentences.md", md, "text/markdown;charset=utf-8");
  },

  async exportBilingualBook(bookId, { fmt = "html", target_lang = "zh-CN", chapter_index = null } = {}) {
    await ensureInitialized();
    const { book, chapters } = await this.getBook(bookId);
    const targetChs =
      chapter_index !== null && chapter_index !== undefined
        ? [await this.getChapter(bookId, Number(chapter_index))]
        : await Promise.all(chapters.map((c) => this.getChapter(bookId, c.chapter_index)));

    const sectionsHtml = [];
    for (const ch of targetChs) {
      const parasHtml = [];
      for (const p of ch.paragraphs || []) {
        const hit = await idbGet("trans_cache", `sent:${target_lang}:${p.text}`);
        const trans = hit?.value?.translation || "";
        parasHtml.push(
          `<p class="orig">${p.text.replace(/</g, "&lt;")}</p>${
            trans ? `<p class="trans">${trans.replace(/</g, "&lt;")}</p>` : ""
          }`
        );
      }
      sectionsHtml.push(`<h2>${ch.title.replace(/</g, "&lt;")}</h2>\n${parasHtml.join("\n")}`);
    }

    const fullHtml = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"/><title>${book.title} - 双语导出</title><style>body{font-family:Georgia,serif;max-width:760px;margin:32px auto;padding:0 18px;line-height:1.75;color:#1f2937}h1,h2{font-family:system-ui,sans-serif}.orig{margin:16px 0 4px;font-size:17px}.trans{margin:0 0 18px;color:#4b5563;font-size:15px;border-left:3px solid #2563eb;padding-left:10px}</style></head><body><h1>${book.title.replace(/</g, "&lt;")}</h1>${sectionsHtml.join("\n")}</body></html>`;
    const safeName = book.title.replace(/[\\/:*?"<>|]+/g, "_").slice(0, 40);
    if (fmt === "epub") {
      try {
        const JSZip = await loadJSZip();
        const zip = new JSZip();
        zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
        zip.file(
          "META-INF/container.xml",
          `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`
        );
        zip.file("OEBPS/chapter.xhtml", fullHtml.replace("<!DOCTYPE html>", '<?xml version="1.0" encoding="utf-8"?>'));
        zip.file(
          "OEBPS/content.opf",
          `<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="uid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${book.title.replace(/</g, "&lt;")} (双语)</dc:title><dc:language>zh-CN</dc:language><dc:identifier id="uid">lingoshelf-${book.id}</dc:identifier></metadata><manifest><item id="ch1" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="ch1"/></spine></package>`
        );
        const blob = await zip.generateAsync({ type: "blob", mimeType: "application/epub+zip" });
        triggerBlobDownload(`${safeName}-bilingual.epub`, blob, "application/epub+zip");
        return;
      } catch {
        // 未加载 JSZip 时自动降级导出双语 HTML
      }
    }
    triggerBlobDownload(`${safeName}-bilingual.html`, fullHtml, "text/html;charset=utf-8");
  },

  async exportFullBackup() {
    await ensureInitialized();
    const payload = {
      schema: "lingoshelf_backup_v1",
      exported_at: nowIso(),
      books: await idbGetAll("books"),
      chapters: await idbGetAll("chapters"),
      vocab: await idbGetAll("vocab"),
      sentences: await idbGetAll("sentences"),
      glossary: await idbGetAll("glossary"),
      known_words: await idbGetAll("known_words"),
      progress: await idbGetAll("progress"),
    };
    const dateTag = new Date().toISOString().slice(0, 10);
    triggerBlobDownload(`LingoShelf-Backup-${dateTag}.json`, JSON.stringify(payload, null, 2), "application/json;charset=utf-8");
    return {
      books: payload.books.length,
      vocab: payload.vocab.length,
      sentences: payload.sentences.length,
    };
  },

  async importFullBackup(jsonText) {
    await ensureInitialized();
    const data = JSON.parse(jsonText);
    if (data?.schema !== "lingoshelf_backup_v1") {
      throw new Error("无效的 LingoShelf 备份文件格式");
    }
    const stores = ["books", "chapters", "vocab", "sentences", "glossary", "known_words", "progress"];
    for (const s of stores) {
      if (Array.isArray(data[s])) {
        await idbClear(s);
        for (const row of data[s]) {
          await idbPut(s, row);
        }
      }
    }
    await kvSet("seed_books_v1", true);
    return {
      books: (data.books || []).length,
      vocab: (data.vocab || []).length,
      sentences: (data.sentences || []).length,
    };
  },
};

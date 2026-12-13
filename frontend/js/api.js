/**
 * 统一后端 REST API 请求封装与全局 Toast 通知。
 * 当运行在 Capacitor 手机/平板原生 App 或 ?offline=1 独立模式时，
 * 自动无缝路由至 frontend/js/offlineEngine.js，实现 100% 离线运行。
 */

import { offlineApi } from "./offlineEngine.js";

export function isOfflineMode() {
  if (typeof window === "undefined") return false;
  if (window.Capacitor?.isNativePlatform?.()) return true;
  if (window.location.protocol === "capacitor:" || window.location.protocol === "file:") return true;
  const qs = new URLSearchParams(window.location.search || "");
  return qs.get("offline") === "1";
}

export function showToast(message, type = "info") {
  const container = document.getElementById("toast-container");
  if (!container) return;
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = "0";
    el.style.transition = "opacity 0.2s";
    setTimeout(() => el.remove(), 220);
  }, 3000);
}

export async function apiRequest(url, options = {}) {
  const opts = {
    credentials: "same-origin",
    ...options,
  };
  if (opts.body && !(opts.body instanceof FormData) && typeof opts.body === "object") {
    opts.headers = {
      "Content-Type": "application/json",
      ...(opts.headers || {}),
    };
    opts.body = JSON.stringify(opts.body);
  }

  let resp;
  try {
    resp = await fetch(url, opts);
  } catch {
    throw new Error("无法连接到 LingoShelf 本地服务，请重新双击桌面 LingoShelf 图标启动软件");
  }
  const contentType = resp.headers.get("content-type") || "";
  let data = null;
  if (contentType.includes("application/json")) {
    data = await resp.json();
  } else {
    data = await resp.text();
  }

  if (!resp.ok) {
    const detail = (data && typeof data === "object" && data.detail) ? data.detail : `请求失败 (${resp.status})`;
    const err = new Error(detail);
    err.status = resp.status;
    throw err;
  }
  return data;
}

const serverApi = {
  getMeta: () => apiRequest("/api/meta"),
  getMe: () => apiRequest("/api/auth/me"),
  login: (username, password) => apiRequest("/api/auth/login", { method: "POST", body: { username, password } }),
  register: (username, password) => apiRequest("/api/auth/register", { method: "POST", body: { username, password } }),
  logout: () => apiRequest("/api/auth/logout", { method: "POST" }),
  updatePreferences: (payload) => apiRequest("/api/auth/preferences", { method: "PUT", body: payload }),
  changePassword: (payload) => apiRequest("/api/auth/password", { method: "PUT", body: payload }),

  listBooks: (params = {}) => {
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
    });
    return apiRequest(`/api/books?${qs.toString()}`);
  },
  uploadBook: (formData) => apiRequest("/api/books/upload", { method: "POST", body: formData }),
  createBookFromPaste: (payload) => apiRequest("/api/books/paste", { method: "POST", body: payload }),
  getBook: (bookId) => apiRequest(`/api/books/${bookId}`),
  getChapter: (bookId, chapterIndex) => apiRequest(`/api/books/${bookId}/chapters/${chapterIndex}`),
  getChapterVocabPreview: (bookId, chapterIndex, level = "advanced") =>
    apiRequest(`/api/books/${bookId}/chapters/${chapterIndex}/vocab-preview?level=${encodeURIComponent(level)}`),
  getPdfLayout: (bookId, pageNumber) => apiRequest(`/api/books/${bookId}/pdf/page/${pageNumber}/layout`),
  saveProgress: (bookId, chapterIndex, scrollRatio = 0) =>
    apiRequest(`/api/books/${bookId}/progress`, {
      method: "PUT",
      body: { chapter_index: chapterIndex, scroll_ratio: scrollRatio },
    }),
  pretranslateChapter: (bookId, chapterIndex, targetLang) =>
    apiRequest(`/api/books/${bookId}/chapters/${chapterIndex}/pretranslate`, {
      method: "POST",
      body: { target_lang: targetLang },
    }),
  updateBook: (bookId, payload) => apiRequest(`/api/books/${bookId}`, { method: "PUT", body: payload }),
  deleteBook: (bookId) => apiRequest(`/api/books/${bookId}`, { method: "DELETE" }),
  reparseBook: (bookId) => apiRequest(`/api/books/${bookId}/reparse`, { method: "POST" }),
  listBookmarks: (bookId) => apiRequest(`/api/books/${bookId}/bookmarks`),
  createBookmark: (bookId, payload) => apiRequest(`/api/books/${bookId}/bookmarks`, { method: "POST", body: payload }),
  deleteBookmark: (bookId, bookmarkId) => apiRequest(`/api/books/${bookId}/bookmarks/${bookmarkId}`, { method: "DELETE" }),

  lookupWord: (payload) => apiRequest("/api/translate/word", { method: "POST", body: payload }),
  translateSentence: (payload) => apiRequest("/api/translate/sentence", { method: "POST", body: payload }),
  translateParagraphs: (payload) => apiRequest("/api/translate/paragraphs", { method: "POST", body: payload }),
  testLLM: (payload) => apiRequest("/api/translate/test-llm", { method: "POST", body: payload }),
  getDictStatus: () => apiRequest("/api/translate/dict/status"),
  downloadEcdict: () => apiRequest("/api/translate/dict/download-ecdict", { method: "POST" }),
  uploadEcdictCsv: (formData) => apiRequest("/api/translate/dict/upload-csv", { method: "POST", body: formData }),

  listVocab: (params = {}) => {
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
    });
    return apiRequest(`/api/vocab?${qs.toString()}`);
  },
  getVocabIndex: () => apiRequest("/api/vocab/words-index"),
  listVocabBooks: () => apiRequest("/api/vocab/books-filter"),
  batchImportVocab: (payload) => apiRequest("/api/vocab/batch-import", { method: "POST", body: payload }),
  saveVocab: (payload) => apiRequest("/api/vocab", { method: "POST", body: payload }),
  updateVocab: (id, payload) => apiRequest(`/api/vocab/${id}`, { method: "PUT", body: payload }),
  deleteVocab: (id) => apiRequest(`/api/vocab/${id}`, { method: "DELETE" }),

  listSentences: (params = {}) => {
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
    });
    return apiRequest(`/api/sentences?${qs.toString()}`);
  },
  listSentenceBooks: () => apiRequest("/api/sentences/books-filter"),
  saveSentence: (payload) => apiRequest("/api/sentences", { method: "POST", body: payload }),
  updateSentence: (id, payload) => apiRequest(`/api/sentences/${id}`, { method: "PUT", body: payload }),
  deleteSentence: (id) => apiRequest(`/api/sentences/${id}`, { method: "DELETE" }),

  getReviewSummary: () => apiRequest("/api/review/summary"),
  getReviewQueue: (params = {}) => {
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
    });
    return apiRequest(`/api/review/queue?${qs.toString()}`);
  },
  submitReview: (payload) => apiRequest("/api/review/submit", { method: "POST", body: payload }),
  pingReadingTime: (seconds = 30) => apiRequest("/api/review/ping", { method: "POST", body: { seconds } }),
  getStudyStats: () => apiRequest("/api/review/stats"),

  getWebDavConfig: () => apiRequest("/api/sync/webdav/config"),
  saveWebDavConfig: (payload) => apiRequest("/api/sync/webdav/config", { method: "PUT", body: payload }),
  syncWebDav: () => apiRequest("/api/sync/webdav/sync", { method: "POST" }),
  createLanPairCode: () => apiRequest("/api/sync/lan/pair", { method: "POST" }),
  syncWithLanPeer: async (lanUrl, code) => {
    const base = String(lanUrl || "").trim().replace(/\/+$/, "");
    if (!base) throw new Error("请填写电脑局域网地址");
    const snap = await apiRequest("/api/sync/snapshot/export");
    const resp = await fetch(`${base}/api/sync/lan/exchange`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: String(code || "").trim(), snapshot: snap }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.detail || `同步失败 (${resp.status})`);
    return apiRequest("/api/sync/snapshot/merge", { method: "POST", body: data.snapshot || {} });
  },

  listGlossary: (params = {}) => {
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
    });
    return apiRequest(`/api/glossary?${qs.toString()}`);
  },
  saveGlossary: (payload) => apiRequest("/api/glossary", { method: "POST", body: payload }),
  deleteGlossary: (id) => apiRequest(`/api/glossary/${id}`, { method: "DELETE" }),

  getKnownWords: () => apiRequest("/api/known-words"),
  toggleKnownWord: (payload) => apiRequest("/api/known-words/toggle", { method: "POST", body: payload }),

  searchConcordance: (word) => apiRequest(`/api/concordance?word=${encodeURIComponent(word)}`),
  getNetworkInfo: () => apiRequest("/api/system/network-info"),
  shutdownDesktop: () => apiRequest("/api/system/shutdown", { method: "POST" }),

  exportVocab: (params = {}) => {
    const qs = new URLSearchParams(params);
    window.location.href = `/api/vocab/export?${qs.toString()}`;
  },
  exportSentences: (params = {}) => {
    const qs = new URLSearchParams(params);
    window.location.href = `/api/sentences/export?${qs.toString()}`;
  },
  exportBilingualBook: (bookId, { fmt = "html", target_lang = "zh-CN", chapter_index = null } = {}) => {
    const chQuery = chapter_index !== null && chapter_index !== undefined ? `&chapter_index=${chapter_index}` : "";
    window.location.href = `/api/books/${bookId}/export-bilingual?fmt=${fmt}&target_lang=${encodeURIComponent(target_lang)}${chQuery}`;
  },
  exportFullBackup: () => offlineApi.exportFullBackup(),
  importFullBackup: (jsonText) => offlineApi.importFullBackup(jsonText),
};

export const api = new Proxy(serverApi, {
  get(target, prop) {
    if (isOfflineMode() && prop in offlineApi) {
      return offlineApi[prop].bind(offlineApi);
    }
    return target[prop];
  },
});

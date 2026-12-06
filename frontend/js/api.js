/**
 * 统一后端 REST API 请求封装与全局 Toast 通知。
 */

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

export const api = {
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

  // 专业术语库 / 已知词 / 跨书语境索引 / 局域网连接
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
};

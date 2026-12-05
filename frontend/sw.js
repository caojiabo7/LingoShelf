/**
 * LingoShelf PWA Service Worker：缓存核心静态外壳，支持手机/平板安装为全屏独立 App。
 */

const CACHE_NAME = "lingoshelf-shell-v4";
const SHELL_ASSETS = [
  "/",
  "/manifest.webmanifest",
  "/static/css/tokens.css",
  "/static/css/main.css",
  "/static/css/reader.css",
  "/static/icons/icon-192.png",
  "/static/icons/icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  // API 请求始终优先走网络，确保学习数据与翻译实时准确
  if (url.pathname.startsWith("/api/")) {
    return;
  }

  // 静态资源与首页采用 Network-First，断网时回退缓存
  event.respondWith(
    fetch(req)
      .then((resp) => {
        if (resp && resp.status === 200 && url.origin === self.location.origin) {
          const clone = resp.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone));
        }
        return resp;
      })
      .catch(() => caches.match(req).then((cached) => cached || caches.match("/")))
  );
});

const CACHE = "denta-pwa-v10";

const FILES = [
  "./",
  "./index.html",
  "./home.html",
  "./style.css",
  "./manifest.webmanifest",
  "/file_0000000054008207a7910f46138db9a2.png?v=1"
];

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => cache.addAll(FILES))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys =>
        Promise.all(
          keys
            .filter(key => key.startsWith("denta-pwa-") && key !== CACHE)
            .map(key => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // صفحات HTML همیشه مستقیم از سرور دریافت شوند؛
  // پاسخ صفحات ناوبری در Cache Storage ذخیره نشود تا حلقه هدایت ایجاد نشود.
  if (request.mode === "navigate" || url.pathname === "/index.html") {
    event.respondWith(fetch(request, { cache: "no-store" }));
    return;
  }

  // فایل اصلی برنامه همیشه نسخه تازه را از سرور دریافت کند.
  if (url.pathname.endsWith("/app.js")) {
    event.respondWith(
      fetch(request, { cache: "no-store" })
        .then(response => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE).then(cache => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => caches.match(request))
    );
    return;
  }

  event.respondWith(
    caches.match(request).then(cached => cached || fetch(request))
  );
});

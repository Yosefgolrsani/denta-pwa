const CACHE = "denta-pwa-v11";

const FILES = [
  "./",
  "./index.html",
  "./home.html",
  "./style.css",
  "./manifest.webmanifest",
  "/file_0000000054008207a7910f46138db9a2.png?v=1",
  "./khalija-customer.html",
  "./khalija-manager-login.html",
  "./khalija-business-register.html",
  "./khalija-business-panel.html",
  "./khalija-manifest.webmanifest",
  "./khalija-icon.svg"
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
    event.respondWith(fetch(request, { cache: "no-store" }).catch(() => caches.match(request).then(cached => cached || new Response("برای استفاده از این صفحه دوباره به اینترنت وصل شو.", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } }))));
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

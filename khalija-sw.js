const CACHE_NAME = "khalija-shell-v1";
const SHELL_FILES = [
  "/khalija-customer.html",
  "/khalija-preview.html",
  "/khalija-maintenance.html",
  "/khalija-manager-login.html",
  "/khalija-business-register.html",
  "/khalija-business-panel.html",
  "/khalija-admin.html",
  "/khalija-sms-test.html",
  "/khalija-manifest.webmanifest",
  "/khalija-icon.svg",
  "/khalija-mascot.svg"
];

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await Promise.all(SHELL_FILES.map(async path => {
      try {
        const response = await fetch(path, { cache: "no-store" });
        if (response.ok) await cache.put(path, response);
      } catch (_) {
        // Keep installation available even if an optional page is temporarily unreachable.
      }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter(key => key.startsWith("khalija-shell-") && key !== CACHE_NAME)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith((async () => {
      try {
        const response = await fetch(request, { cache: "no-store" });
        if (response.ok) {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(request, response.clone());
        }
        return response;
      } catch (_) {
        const cached = await caches.match(request);
        if (cached) return cached;
        return new Response(
          "<!doctype html><html lang=\"fa\" dir=\"rtl\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>خالی‌جا</title><body style=\"font-family:Tahoma,sans-serif;padding:24px;line-height:2\"><h2>خالی‌جا</h2><p>برای دریافت اطلاعات و ظرفیت‌های تازه، اتصال اینترنت لازم است. لطفاً پس از اتصال دوباره تلاش کن.</p></body></html>",
          { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } }
        );
      }
    })());
    return;
  }

  event.respondWith((async () => {
    const cached = await caches.match(request);
    if (cached) return cached;
    const response = await fetch(request);
    if (response.ok && url.pathname.startsWith("/khalija-")) {
      const cache = await caches.open(CACHE_NAME);
      cache.put(request, response.clone());
    }
    return response;
  })());
});

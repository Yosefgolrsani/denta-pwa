const CACHE_NAME = "khalija-public-static-v2";
const PUBLIC_STATIC_FILES = [
  "/khalija-manifest.webmanifest",
  "/khalija-icon.svg",
  "/khalija-mascot.svg"
];
const PUBLIC_STATIC_SET = new Set(PUBLIC_STATIC_FILES);

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await Promise.all(PUBLIC_STATIC_FILES.map(async path => {
      try {
        const response = await fetch(path, { cache: "no-store" });
        if (response.ok && response.type === "basic") {
          await cache.put(path, response);
        }
      } catch (_) {
        // Optional public assets must not prevent installation.
      }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter(key => key.startsWith("khalija-") && key !== CACHE_NAME)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Never cache HTML/navigation: login, customer, manager and admin pages
  // may expose account-specific information and must always be network-only.
  if (request.mode === "navigate") {
    event.respondWith((async () => {
      try {
        return await fetch(request, { cache: "no-store" });
      } catch (_) {
        return new Response(
          "<!doctype html><html lang=\"fa\" dir=\"rtl\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>خالی‌جا</title><body style=\"font-family:Tahoma,sans-serif;padding:24px;line-height:2\"><h2>خالی‌جا</h2><p>برای مشاهده اطلاعات حساب، رزروها و ظرفیت‌های تازه اتصال اینترنت لازم است. لطفاً پس از اتصال دوباره تلاش کن.</p></body></html>",
          { status: 503, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } }
        );
      }
    })());
    return;
  }

  // Cache only the three explicitly approved, public static brand/app files.
  // All other resources (including API responses and user data) stay network-only.
  if (!PUBLIC_STATIC_SET.has(url.pathname)) return;
  event.respondWith((async () => {
    const cached = await caches.match(url.pathname);
    if (cached) return cached;
    const response = await fetch(request, { cache: "no-store" });
    if (response.ok && response.type === "basic") {
      const cache = await caches.open(CACHE_NAME);
      await cache.put(url.pathname, response.clone());
    }
    return response;
  })());
});

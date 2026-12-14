const CACHE = "khalija-shell-v1";
const SHELL = ["/khalija/","/khalija/manifest.webmanifest","/assets/khalija-app-icon-192.png","/assets/khalija-app-icon-512.png","/assets/khalija-app-icon.svg"];
self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith("khalija-") && key !== CACHE).map(key => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  const inKhalijaApp = url.pathname.startsWith("/khalija/") || url.pathname.startsWith("/assets/khalija-app-icon");
  if (!inKhalijaApp) return;
  if (request.mode === "navigate") {
    event.respondWith(fetch(request).then(response => {
      if (response.ok) caches.open(CACHE).then(cache => cache.put("/khalija/", response.clone()));
      return response;
    }).catch(() => caches.match("/khalija/")));
    return;
  }
  event.respondWith(caches.match(request).then(cached => cached || fetch(request)));
});

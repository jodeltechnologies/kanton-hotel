// Cache only the public offline notice. Hotel data, authentication and
// payment actions always use the network and are never stored by this worker.
const CACHE = "kanton-offline-v1";
const OFFLINE = "/pwa/offline.html";
self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) =>
    cache.add(new Request(OFFLINE, { cache: "reload", credentials: "omit" }))
  ).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) =>
    Promise.all(keys.filter((key) => key.startsWith("kanton-offline-") && key !== CACHE)
      .map((key) => caches.delete(key)))
  ).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET" || request.mode !== "navigate" ||
      new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(fetch(request).catch(async () => {
    const fallback = await caches.match(OFFLINE, { cacheName: CACHE });
    return fallback || new Response("Kanton Hotel needs an internet connection. Please reconnect and reload.", {
      status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" }
    });
  }));
});

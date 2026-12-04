// Service worker do site. Faz duas coisas:
//
// 1. Isolamento de origem: acrescenta os cabeçalhos COOP/COEP que o GitHub
//    Pages não deixa configurar. Com eles o navegador libera o
//    SharedArrayBuffer, e o Stockfish multithread pode rodar.
// 2. Cache dos motores: o .wasm (até 95 MB) é baixado uma vez e fica guardado.

const ENGINE_CACHE = "engines-v1";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

function isolate(response) {
  if (response.status === 0) return response;
  const headers = new Headers(response.headers);
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  headers.set("Cross-Origin-Embedder-Policy", "require-corp");
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  if (request.cache === "only-if-cached" && request.mode !== "same-origin") return;
  const url = new URL(request.url);
  // Outras origens (a API do Chess.com) seguem direto: são CORS e passam no COEP.
  if (url.origin !== self.location.origin) return;

  if (url.pathname.includes("/engine/")) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(ENGINE_CACHE);
        const hit = await cache.match(request, { ignoreSearch: true });
        if (hit) return isolate(hit);
        const response = await fetch(request);
        if (response.ok) event.waitUntil(cache.put(request, response.clone()));
        return isolate(response);
      })(),
    );
    return;
  }

  event.respondWith(fetch(request).then(isolate));
});

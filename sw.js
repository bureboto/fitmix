// Service worker de FitMix: notificaciones push y la app disponible sin internet.
// La app (HTML, scripts, imágenes, fuentes) se guarda al visitarla. Con internet siempre se pide la versión
// nueva primero (así las actualizaciones llegan de inmediato); sin internet se usa la guardada.
// Las mezclas descargadas NO pasan por aquí: la app las guarda aparte, dentro de su propio almacenamiento.
const SHELL = "fitmix-shell-v1";
const PRECACHE = ["/", "/ib.js", "/ib-worklet.js", "/manifest.webmanifest", "/icon-192.png",
  "/assets/logo.svg", "/assets/login-motion.svg", "/assets/cover-default.jpg"];
// Hojas de estilo de las fuentes (deben coincidir con las de index.html); sus archivos se guardan también.
const FONT_CSS = ["https://fonts.googleapis.com/css2?family=Inter:ital,wght@0,400;0,500;0,600;0,700;0,800;1,400&family=Gochi+Hand&display=swap", "https://fonts.googleapis.com/css2?family=Material+Symbols+Rounded:opsz,wght,FILL,GRAD@24,400,0..1,0"];
async function cacheFonts(c) {
  for (const u of FONT_CSS) {
    try {
      const r = await fetch(u); if (!r.ok) continue;
      await c.put(u, r.clone());
      const css = await r.text();
      for (const m of css.matchAll(/url\((https:[^)]+)\)/g)) {
        try { const f = await fetch(m[1]); if (f.ok) await c.put(m[1], f); } catch (e) {}
      }
    } catch (e) {}
  }
}
self.addEventListener("install", (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(SHELL).then(async (c) => { await c.addAll(PRECACHE).catch(() => {}); await cacheFonts(c); }));
});
self.addEventListener("activate", (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== SHELL) await caches.delete(k);
  await self.clients.claim();
})()));
const FONT_HOSTS = ["fonts.googleapis.com", "fonts.gstatic.com"];
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const u = new URL(req.url);
  if (FONT_HOSTS.includes(u.hostname)) {           // fuentes: guardadas una vez y listas
    e.respondWith(caches.open(SHELL).then(async (c) => {
      const hit = await c.match(req); if (hit) return hit;
      const r = await fetch(req); if (r.ok || r.type === "opaque") c.put(req, r.clone()); return r;
    }));
    return;
  }
  if (u.origin !== self.location.origin || u.pathname.startsWith("/api/") || u.pathname.startsWith("/admin")) return;
  e.respondWith((async () => {
    const c = await caches.open(SHELL);
    try {
      const r = await fetch(req);
      if (r.ok) c.put(req.mode === "navigate" ? "/" : req, r.clone());
      return r;
    } catch (err) {
      const hit = await c.match(req.mode === "navigate" ? "/" : req, { ignoreSearch: true });
      if (hit) return hit;
      throw err;
    }
  })());
});
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data && e.data.text() }; }
  e.waitUntil(self.clients.matchAll({ type: "window" }).then((ws) => ws.forEach((w) => w.postMessage({ type: "push" }))));
  e.waitUntil(self.registration.showNotification(d.title || "FitMix", {
    body: d.body || "", icon: "/icon-192.png", badge: "/icon-192.png", data: { url: d.url || "/" },
  }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || "/", self.location.origin).href;
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((ws) => {
    const w = ws.find((c) => c.url.startsWith(self.location.origin));
    return w ? w.focus() : self.clients.openWindow(url);
  }));
});

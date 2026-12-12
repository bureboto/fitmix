// Notificaciones push (versión de prueba, sin base de datos).
// Las suscripciones se guardan en el bucket de R2 bajo _push/<hash>.json.
//   GET  /api/push                       → { publicKey }
//   POST /api/push  (x-fitmix-code)      → guarda la suscripción del teléfono
//   GET  /api/push?send=1&key=ADMIN&title=..&body=..&url=..&track=..  → la guarda y la envía a todos (silent=1: sólo la guarda)
//   GET  /api/push?notis=1 (x-fitmix-code) → últimas 30 notificaciones enviadas
// Variables: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, PUSH_ADMIN_KEY, más las de R2 y FITMIX_CODE.
import { AwsClient } from "aws4fetch";
import webpush from "web-push";
import { createHash } from "node:crypto";

const env = process.env;
const r2 = () => new AwsClient({ accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY, service: "s3", region: "auto" });
const base = () => `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${env.R2_BUCKET || "fitmix-audio"}`;
const objUrl = (k) => base() + "/" + k.split("/").map(encodeURIComponent).join("/");

async function listSubs(c) {
  const r = await c.fetch(base() + "?list-type=2&prefix=_push/");
  const xml = await r.text();
  if (!r.ok) throw new Error("listar: " + r.status + " " + xml.slice(0, 200));
  return [...xml.matchAll(/<Key>([^<]+)<\/Key>/g)].map((m) => m[1]);
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) return res.status(500).json({ error: "Faltan llaves VAPID en Vercel" });
  const c = r2();

  if (req.method === "POST") {
    if ((req.headers["x-fitmix-code"] || "").trim() !== (env.FITMIX_CODE || "").trim()) return res.status(401).json({ error: "Código incorrecto" });
    const sub = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
    if (!sub || !sub.endpoint || !/^https:\/\//.test(sub.endpoint)) return res.status(400).json({ error: "Suscripción inválida" });
    const id = createHash("sha256").update(sub.endpoint).digest("hex").slice(0, 24);
    const r = await c.fetch(objUrl(`_push/${id}.json`), { method: "PUT", body: JSON.stringify({ ...sub, ua: req.headers["user-agent"] || "", at: new Date().toISOString() }), headers: { "content-type": "application/json" } });
    if (!r.ok) { const t = await r.text(); console.error("push: no se pudo guardar", r.status, t.slice(0, 300)); return res.status(502).json({ error: "No se pudo guardar la suscripción (" + r.status + ")" }); }
    console.log("push: suscripción guardada", id);
    return res.json({ ok: true });
  }

  const q = req.query || {};
  if (q.notis) {
    if ((req.headers["x-fitmix-code"] || "").trim() !== (env.FITMIX_CODE || "").trim()) return res.status(401).json({ error: "Código incorrecto" });
    const r = await c.fetch(base() + "?list-type=2&max-keys=30&prefix=_notis/");
    const xml = await r.text();
    if (!r.ok) return res.status(502).json({ error: "No se pudieron leer las notificaciones (" + r.status + ")" });
    const keys = [...xml.matchAll(/<Key>([^<]+)<\/Key>/g)].map((m) => m[1]);
    const notis = (await Promise.all(keys.map(async (k) => { try { return await (await c.fetch(objUrl(k))).json(); } catch { return null; } }))).filter(Boolean);
    return res.json({ notis });
  }
  if (!q.send) return res.json({ publicKey: env.VAPID_PUBLIC_KEY });
  if (!env.PUSH_ADMIN_KEY || q.key !== env.PUSH_ADMIN_KEY) return res.status(401).json({ error: "No autorizado" });

  webpush.setVapidDetails("https://fitmix-five.vercel.app", env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY);
  const now = Date.now();
  const noti = { id: String(now), title: q.title || "FitMix", body: q.body || "", url: q.url || "/", track: q.track || "", at: new Date(now).toISOString() };
  // Se guarda para que aparezca en la pantalla de Notificaciones. La clave invertida ordena de la más nueva a la más vieja.
  const inv = String(9999999999999 - now).padStart(13, "0");
  const saved = await c.fetch(objUrl(`_notis/${inv}.json`), { method: "PUT", body: JSON.stringify(noti), headers: { "content-type": "application/json" } });
  if (!saved.ok) console.error("push: no se pudo guardar la notificación", saved.status);
  if (q.silent) return res.json({ saved: saved.ok, sent: 0 });
  const payload = JSON.stringify(noti);
  const keys = await listSubs(c);
  const out = { total: keys.length, sent: 0, removed: 0, failed: [] };
  for (const k of keys) {
    const sub = await (await c.fetch(objUrl(k))).json();
    try { await webpush.sendNotification(sub, payload, { TTL: 86400, urgency: "high" }); out.sent++; }
    catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) { await c.fetch(objUrl(k), { method: "DELETE" }); out.removed++; }
      else out.failed.push({ status: e.statusCode, body: String(e.body || e.message).slice(0, 200), ua: (sub.ua || "").slice(0, 80) });
    }
  }
  console.log("push: envío", JSON.stringify(out));
  return res.json(out);
}

// Notificaciones push.
//   GET  /api/push                              → { publicKey }
//   GET  /api/push?notis=1   (sesión o código)  → historial para la pantalla de Notificaciones
//   POST /api/push           (sesión o código)  → guarda la suscripción del teléfono
//   GET  /api/push?send=1&key=PUSH_ADMIN_KEY... → envío manual (respaldo; lo normal es desde el admin)
import { authUser, bearer, readBody } from "../lib/auth.js";
import { saveSub, listNotis, sendAll } from "../lib/push.js";

const env = process.env;
async function who(req) {
  const code = (req.headers["x-fitmix-code"] || "").trim();
  if (code) return code === (env.FITMIX_CODE || "").trim() ? { uid: "" } : null;
  const a = await authUser(bearer(req));
  return a.error ? null : { uid: a.user.id };
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) return res.status(500).json({ error: "Faltan llaves VAPID en Vercel" });
  const q = req.query || {};
  try {
    if (req.method === "POST") {
      const w = await who(req);
      if (!w) return res.status(401).json({ error: "Inicia sesión de nuevo" });
      await saveSub(readBody(req), { uid: w.uid, ua: String(req.headers["user-agent"] || "").slice(0, 200) });
      return res.json({ ok: true });
    }
    if (q.notis) {
      if (!(await who(req))) return res.status(401).json({ error: "Inicia sesión de nuevo" });
      return res.json({ notis: await listNotis() });
    }
    if (q.send) {
      if (!env.PUSH_ADMIN_KEY || q.key !== env.PUSH_ADMIN_KEY) return res.status(401).json({ error: "No autorizado" });
      const out = await sendAll({ title: q.title, body: q.body, url: q.url, track: q.track }, { silent: !!q.silent });
      return res.json(out);
    }
    return res.json({ publicKey: env.VAPID_PUBLIC_KEY });
  } catch (e) {
    console.error("push:", e.message);
    return res.status(502).json({ error: e.message });
  }
}

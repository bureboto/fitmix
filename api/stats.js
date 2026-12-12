// Registro de reproducción desde la app (se envía con sendBeacon, así que el token viene en el cuerpo).
// POST { token, key, secs, play } → suma al archivo del mes del usuario: _data/stats/AAAA-MM/<uid>.json
// Como cada cuenta sólo está activa en un dispositivo, no hay escrituras simultáneas al mismo archivo.
import { authUser, readBody } from "../lib/auth.js";
import { getJSON, putJSON } from "../lib/r2.js";

export const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Mexico_City", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "Usa POST" });
  const b = readBody(req);
  const a = await authUser(b.token);
  if (a.error) return res.status(a.status).json({ error: a.error, code: a.code });
  const key = String(b.key || "").slice(0, 400);
  const secs = Math.max(0, Math.min(3600, Math.round(+b.secs || 0)));
  const play = b.play ? 1 : 0;
  if (!key || (!secs && !play)) return res.json({ ok: true });
  try {
    const d = today(), month = d.slice(0, 7), day = d.slice(8);
    const k = `_data/stats/${month}/${a.user.id}.json`;
    const s = (await getJSON(k)) || { uid: a.user.id, month, days: {}, tracks: {} };
    const dd = (s.days[day] ||= { plays: 0, secs: 0 });
    dd.plays += play; dd.secs += secs;
    const t = (s.tracks[key] ||= { plays: 0, secs: 0 });
    t.plays += play; t.secs += secs; t.last = new Date().toISOString();
    s.last = t.last;
    await putJSON(k, s);
    return res.json({ ok: true });
  } catch (e) {
    console.error("stats:", e.message);
    return res.status(500).json({ error: e.message });
  }
}

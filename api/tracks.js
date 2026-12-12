// Lista las mezclas del bucket y devuelve links firmados temporales (con portada si existe en portadas/).
// Requiere la sesión del usuario (Authorization: Bearer <token>). El código compartido FITMIX_CODE
// sigue funcionando como respaldo mientras todos actualizan la app.
import { list, presign, missingEnv } from "../lib/r2.js";
import { authUser, bearer } from "../lib/auth.js";
import { parseKey, isMix, baseName, IMAGE } from "../lib/mixes.js";

const LINK_HOURS = 3;

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const miss = missingEnv();
  if (miss.length) return res.status(500).json({ error: "Faltan variables en Vercel: " + miss.join(", ") });

  const code = (req.headers["x-fitmix-code"] || "").trim();
  if (code) {
    if (!process.env.FITMIX_CODE || code !== process.env.FITMIX_CODE.trim()) return res.status(401).json({ error: "Código incorrecto", code: "login" });
  } else {
    const a = await authUser(bearer(req));
    if (a.error) return res.status(a.status).json({ error: a.error, code: a.code });
  }

  try {
    const all = await list("");
    const covers = {};
    for (const o of all) if (o.key.startsWith("portadas/") && IMAGE.test(o.key)) covers[baseName(o.key)] = o.key;
    const mixes = all.filter((o) => isMix(o.key)).sort((a, b) => (b.date > a.date ? 1 : -1));
    const tracks = await Promise.all(mixes.map(async (o) => {
      const c = covers[baseName(o.key)];
      return {
        key: o.key, ...parseKey(o.key), size: o.size, date: o.date,
        url: await presign(o.key, { secs: LINK_HOURS * 3600 }),
        cover: c ? await presign(c, { secs: LINK_HOURS * 3600 }) : "",
      };
    }));
    console.log(`tracks: ok, ${tracks.length} mezcla(s)`);
    return res.json({ tracks, expiresInHours: LINK_HOURS });
  } catch (e) {
    console.error("tracks:", e.message);
    return res.status(502).json({ error: "No se pudo leer el bucket: " + e.message });
  }
}

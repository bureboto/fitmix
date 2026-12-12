// Lista las mezclas del bucket de R2 y devuelve links firmados temporales.
// Variables de entorno (Vercel → Settings → Environment Variables):
//   R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET, FITMIX_CODE
import { AwsClient } from "aws4fetch";

const AUDIO = /\.(mp3|m4a|aac|wav|ogg)$/i;
const LINK_HOURS = 6;

const decode = (s) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

// "mezclas/salsa/CREO EN MI - 136 - 140 BPM.mp3" → { genre: "salsa", title: "CREO EN MI", bpmMin: 136, bpmMax: 140 }
export function parseKey(key) {
  const parts = key.split("/");
  const file = parts.pop();
  const genre = parts.length ? parts[parts.length - 1] : "Mezclas";
  const name = file.replace(AUDIO, "").trim();
  const m = name.match(/^(.*?)\s*-\s*(\d{2,3})(?:\s*-\s*(\d{2,3}))?\s*BPM$/i);
  if (!m) return { genre, title: name, bpmMin: null, bpmMax: null };
  const a = +m[2], b = m[3] ? +m[3] : a;
  return { genre, title: m[1].trim() || name, bpmMin: Math.min(a, b), bpmMax: Math.max(a, b) };
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET = "fitmix-audio", FITMIX_CODE } = process.env;
  if (!R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !FITMIX_CODE) {
    return res.status(500).json({ error: "Faltan variables de entorno en Vercel" });
  }
  if ((req.headers["x-fitmix-code"] || "") !== FITMIX_CODE) {
    return res.status(401).json({ error: "Código incorrecto" });
  }

  const r2 = new AwsClient({ accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY, service: "s3", region: "auto" });
  const base = `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${R2_BUCKET}`;

  try {
    const objects = [];
    let token = "";
    do {
      const q = new URLSearchParams({ "list-type": "2", "max-keys": "1000" });
      if (token) q.set("continuation-token", token);
      const r = await r2.fetch(`${base}?${q}`);
      if (!r.ok) throw new Error(`R2 respondió ${r.status}`);
      const xml = await r.text();
      for (const c of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
        const key = decode((c[1].match(/<Key>([\s\S]*?)<\/Key>/) || [])[1] || "");
        const size = +((c[1].match(/<Size>(\d+)<\/Size>/) || [])[1] || 0);
        const date = (c[1].match(/<LastModified>([^<]+)<\/LastModified>/) || [])[1] || "";
        if (AUDIO.test(key)) objects.push({ key, size, date });
      }
      token = /<IsTruncated>true<\/IsTruncated>/.test(xml)
        ? decode((xml.match(/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/) || [])[1] || "")
        : "";
    } while (token);

    const tracks = await Promise.all(
      objects.map(async (o) => {
        const path = o.key.split("/").map(encodeURIComponent).join("/");
        const signed = await r2.sign(new Request(`${base}/${path}?X-Amz-Expires=${LINK_HOURS * 3600}`), { aws: { signQuery: true } });
        return { ...o, ...parseKey(o.key), url: signed.url };
      })
    );
    tracks.sort((a, b) => (b.date || "").localeCompare(a.date || ""));
    return res.status(200).json({ tracks, expiresInHours: LINK_HOURS });
  } catch (e) {
    return res.status(502).json({ error: "No se pudo leer el bucket", detail: String(e.message || e) });
  }
}

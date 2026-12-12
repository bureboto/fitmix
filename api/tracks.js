// Lista las mezclas del bucket de R2 y devuelve links firmados temporales.
// Variables de entorno (Vercel → Settings → Environment Variables):
//   R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET, FITMIX_CODE
import { AwsClient } from "aws4fetch";

const AUDIO = /\.(mp3|m4a|aac|wav|ogg)$/i;
const LINK_HOURS = 6;

const decode = (s) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

// Formato de nombre: "GÉNERO - TÍTULO - 128-136 - FORMATO.mp3" (el formato es opcional).
// También acepta el formato anterior "TÍTULO - 136 - 140 BPM.mp3", tomando el género de la carpeta.
const NEW = /^(.+?)\s+-\s+(.+?)\s+-\s+(\d{2,3})(?:\s*-\s*(\d{2,3}))?(?:\s*BPM)?(?:\s+-\s+(.+))?$/i;
const OLD = /^(.*?)\s*-\s*(\d{2,3})(?:\s*-\s*(\d{2,3}))?\s*BPM$/i;
const bpms = (a, b) => { a = +a; b = b ? +b : a; return { bpmMin: Math.min(a, b), bpmMax: Math.max(a, b) }; };

export function parseKey(key) {
  const parts = key.split("/");
  const file = parts.pop();
  const folder = parts.length ? parts[parts.length - 1] : "Mezclas";
  const name = file.replace(AUDIO, "").trim();
  const ext = (file.match(AUDIO) || [, ""])[1].toLowerCase();
  let m = name.match(NEW);
  if (m && !/^\d+$/.test(m[2].trim())) {
    return { genre: m[1].trim(), title: m[2].trim(), ...bpms(m[3], m[4]), formato: (m[5] || "").trim(), ext };
  }
  m = name.match(OLD);
  if (m) return { genre: folder, title: m[1].trim() || name, ...bpms(m[2], m[3]), formato: "", ext };
  return { genre: folder, title: name, bpmMin: null, bpmMax: null, formato: "", ext };
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET = "fitmix-audio", FITMIX_CODE } = process.env;
  if (!R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !FITMIX_CODE) {
    const missing = ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "FITMIX_CODE"].filter((k) => !process.env[k]);
    console.error("tracks: faltan variables:", missing.join(", "));
    return res.status(500).json({ error: "Faltan variables en Vercel: " + missing.join(", ") });
  }
  const sent = String(req.headers["x-fitmix-code"] || "").trim();
  if (sent !== FITMIX_CODE.trim()) {
    console.log(`tracks: código incorrecto (enviado ${sent.length} caracteres, esperado ${FITMIX_CODE.trim().length})`);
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
      if (!r.ok) {
        const body = await r.text().catch(() => "");
        const code = (body.match(/<Code>([^<]+)<\/Code>/) || [])[1] || "";
        throw new Error(`R2 respondió ${r.status}${code ? " (" + code + ")" : ""}`);
      }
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
    console.log(`tracks: ok, ${tracks.length} mezcla(s)`);
    return res.status(200).json({ tracks, expiresInHours: LINK_HOURS });
  } catch (e) {
    console.error("tracks: error leyendo R2:", String(e.message || e));
    return res.status(502).json({ error: "No se pudo leer el bucket: " + String(e.message || e) });
  }
}

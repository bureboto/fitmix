// Nombres de archivo de las mezclas: "GÉNERO - TÍTULO - 128-136 - FORMATO.mp3" (formato opcional).
export const AUDIO = /\.(mp3|m4a|aac|wav|ogg)$/i;
export const IMAGE = /\.(jpe?g|png|webp)$/i;

const NEW = /^(.+?)\s+-\s+(.+?)\s+-\s+(\d{2,3})(?:\s*-\s*(\d{2,3}))?(?:\s*BPM)?(?:\s+-\s+(.+))?$/i;
const OLD = /^(.*?)\s*-\s*(\d{2,3})(?:\s*-\s*(\d{2,3}))?\s*BPM$/i;
const bpms = (a, b) => { a = +a; b = b ? +b : a; return { bpmMin: Math.min(a, b), bpmMax: Math.max(a, b) }; };

export const baseName = (key) => key.split("/").pop().replace(/\.[^.]+$/, "");
export const isMix = (key) => AUDIO.test(key) && !key.startsWith("_");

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

const clean = (s) => String(s || "").replace(/[\/\\:*?"<>|#%]+/g, " ").replace(/\s+-\s+/g, " – ").replace(/\s+/g, " ").trim();
export function buildKey({ genre, title, bpmMin, bpmMax, formato, ext }) {
  const g = clean(genre).toUpperCase(), t = clean(title);
  const a = Math.round(+bpmMin), b = Math.round(+bpmMax || +bpmMin);
  if (!g || !t || !(a >= 40 && a <= 250) || !(b >= 40 && b <= 250)) throw new Error("Faltan datos: género, título y BPM (40–250)");
  const e = String(ext || "mp3").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!AUDIO.test("." + e)) throw new Error("Formato de audio no permitido (mp3, m4a, aac, wav, ogg)");
  const f = clean(formato).toUpperCase();
  return `mezclas/${g}/${g} - ${t} - ${Math.min(a, b)}-${Math.max(a, b)}${f ? " - " + f : ""}.${e}`;
}
export const coverKeyFor = (mixKey, ext = "jpg") => `portadas/${baseName(mixKey)}.${String(ext).toLowerCase().replace(/[^a-z]/g, "") || "jpg"}`;

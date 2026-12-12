// Acceso al bucket R2 (API compatible con S3). Datos de la app bajo _data/ y _push/, _notis/.
import { AwsClient } from "aws4fetch";

const env = process.env;
let client;
export const bucket = () => env.R2_BUCKET || "fitmix-audio";
export const r2 = () => client || (client = new AwsClient({ accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY, service: "s3", region: "auto" }));
export const base = () => `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${bucket()}`;
const enc = (k) => k.split("/").map(encodeURIComponent).join("/");
export const objUrl = (k) => base() + "/" + enc(k);
export const missingEnv = () => ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"].filter((k) => !env[k]);

const decode = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

export async function list(prefix = "", max) {
  const out = [];
  let token = "";
  do {
    const u = new URL(base());
    u.searchParams.set("list-type", "2");
    if (prefix) u.searchParams.set("prefix", prefix);
    if (max) u.searchParams.set("max-keys", String(max));
    if (token) u.searchParams.set("continuation-token", token);
    const r = await r2().fetch(u.toString());
    const xml = await r.text();
    if (!r.ok) throw new Error("R2 " + r.status + " " + ((xml.match(/<Code>([^<]+)/) || [])[1] || ""));
    for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
      const b = m[1];
      out.push({
        key: decode((b.match(/<Key>([^<]*)<\/Key>/) || [])[1] || ""),
        size: +((b.match(/<Size>(\d+)<\/Size>/) || [])[1] || 0),
        date: (b.match(/<LastModified>([^<]+)<\/LastModified>/) || [])[1] || "",
      });
    }
    token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? decode((xml.match(/<NextContinuationToken>([^<]+)/) || [])[1] || "") : "";
    if (max && out.length >= max) break;
  } while (token);
  return out;
}

export async function getJSON(k) {
  const r = await r2().fetch(objUrl(k));
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`R2 GET ${k}: ${r.status}`);
  return r.json();
}
export async function putJSON(k, v) {
  const r = await r2().fetch(objUrl(k), { method: "PUT", body: JSON.stringify(v), headers: { "content-type": "application/json" } });
  if (!r.ok) throw new Error(`R2 PUT ${k}: ${r.status}`);
}
export async function del(k) {
  const r = await r2().fetch(objUrl(k), { method: "DELETE" });
  if (!r.ok && r.status !== 404) throw new Error(`R2 DELETE ${k}: ${r.status}`);
}
export async function copy(from, to) {
  const r = await r2().fetch(objUrl(to), { method: "PUT", headers: { "x-amz-copy-source": "/" + bucket() + "/" + enc(from) } });
  if (!r.ok) throw new Error(`R2 COPY ${from}: ${r.status}`);
}
export async function presign(k, { method = "GET", secs = 3 * 3600 } = {}) {
  const u = new URL(objUrl(k));
  u.searchParams.set("X-Amz-Expires", String(secs));
  const s = await r2().sign(new Request(u.toString(), { method }), { aws: { signQuery: true } });
  return s.url;
}

// Todos los JSON bajo un prefijo, en paralelo (en tandas para no saturar).
export async function getAll(prefix) {
  const keys = (await list(prefix)).map((o) => o.key).filter((k) => k.endsWith(".json"));
  const out = [];
  for (let i = 0; i < keys.length; i += 25) {
    const part = await Promise.all(keys.slice(i, i + 25).map((k) => getJSON(k).catch(() => null)));
    out.push(...part.filter(Boolean));
  }
  return out;
}

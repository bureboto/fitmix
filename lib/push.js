// Envío de notificaciones push y su historial (_notis/), suscripciones en _push/<hash>.json
import webpush from "web-push";
import { createHash } from "node:crypto";
import { list, getJSON, putJSON, del } from "./r2.js";
import { getUser, blockReason } from "./auth.js";

const env = process.env;
export const subKey = (endpoint) => `_push/${createHash("sha256").update(endpoint).digest("hex").slice(0, 24)}.json`;

export async function saveSub(sub, extra) {
  if (!sub || !sub.endpoint || !/^https:\/\//.test(sub.endpoint)) throw new Error("Suscripción inválida");
  await putJSON(subKey(sub.endpoint), { ...sub, ...extra, at: new Date().toISOString() });
}

export async function listNotis(max = 30) {
  const keys = (await list("_notis/", max)).map((o) => o.key);
  return (await Promise.all(keys.map((k) => getJSON(k).catch(() => null)))).filter(Boolean);
}
export const notiKey = (id) => `_notis/${String(9999999999999 - Number(id)).padStart(13, "0")}.json`;
export const deleteNoti = (id) => del(notiKey(id));

// Guarda la notificación en el historial y la manda a cada teléfono con cuenta activa.
export async function sendAll({ title, body = "", url = "/", track = "" }, { silent = false } = {}) {
  const now = Date.now();
  const noti = { id: String(now), title: title || "FitMix", body, url, track, at: new Date(now).toISOString() };
  await putJSON(notiKey(now), noti);
  const out = { noti, total: 0, sent: 0, removed: 0, skipped: 0, failed: [] };
  if (silent) return out;
  webpush.setVapidDetails("https://fitmix-five.vercel.app", env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY);
  const payload = JSON.stringify(noti);
  const keys = (await list("_push/")).map((o) => o.key);
  out.total = keys.length;
  const users = {};
  for (const k of keys) {
    const sub = await getJSON(k).catch(() => null);
    if (!sub) continue;
    if (sub.uid) {
      if (!(sub.uid in users)) users[sub.uid] = await getUser(sub.uid).catch(() => null);
      if (blockReason(users[sub.uid])) { out.skipped++; continue; }
    }
    try { await webpush.sendNotification(sub, payload, { TTL: 86400, urgency: "high" }); out.sent++; }
    catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) { await del(k); out.removed++; }
      else out.failed.push({ status: e.statusCode, body: String(e.body || e.message).slice(0, 200) });
    }
  }
  console.log("push: envío", JSON.stringify({ ...out, noti: undefined }));
  return out;
}

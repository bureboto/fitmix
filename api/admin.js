// Panel de administración. POST { action, ... } con Authorization: Bearer <token de admin>.
// Iniciar sesión: { action: "login", password } contra la variable ADMIN_PASSWORD de Vercel.
import { timingSafeEqual, createHash } from "node:crypto";
import { list, getJSON, getAll, del, copy, presign, missingEnv } from "../lib/r2.js";
import { sign, isAdmin, bearer, readBody, userId, getUser, saveUser, hashPass, genPass, userKey } from "../lib/auth.js";
import { parseKey, buildKey, isMix, baseName, coverKeyFor, IMAGE } from "../lib/mixes.js";
import { sendAll, listNotis, deleteNoti } from "../lib/push.js";

const env = process.env;
const sameSecret = (a, b) => {
  const x = createHash("sha256").update(String(a)).digest(), y = createHash("sha256").update(String(b)).digest();
  return timingSafeEqual(x, y);
};
const mexToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Mexico_City", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

const adminUser = (u) => ({
  id: u.id, name: u.name, email: u.email, status: u.status, expires: u.expires || "", mustChange: !!u.mustChange,
  createdAt: u.createdAt, lastLogin: u.lastLogin || "", device: u.device ? { ua: u.device.ua, at: u.device.at } : null,
  deviceChanges: u.deviceChanges || 0, note: u.note || "",
});

async function allMixes() {
  const all = await list("");
  const covers = {};
  for (const o of all) if (o.key.startsWith("portadas/") && IMAGE.test(o.key)) covers[baseName(o.key)] = o.key;
  let bytes = 0;
  for (const o of all) bytes += o.size;
  const mixes = all.filter((o) => isMix(o.key)).sort((a, b) => (b.date > a.date ? 1 : -1))
    .map((o) => ({ key: o.key, ...parseKey(o.key), size: o.size, date: o.date, coverKey: covers[baseName(o.key)] || "" }));
  return { mixes, bytes };
}

const A = {
  async summary() {
    const [users, { mixes, bytes }, subs, notis] = await Promise.all([getAll("_data/users/"), allMixes(), list("_push/"), listNotis(5)]);
    const month = mexToday().slice(0, 7);
    const stats = await getAll(`_data/stats/${month}/`);
    let plays = 0, secs = 0;
    for (const s of stats) for (const d of Object.values(s.days || {})) { plays += d.plays; secs += d.secs; }
    return {
      users: { total: users.length, active: users.filter((u) => u.status === "active").length, suspended: users.filter((u) => u.status !== "active").length, pendingPassword: users.filter((u) => u.mustChange).length },
      mixes: mixes.length, bytes, subscriptions: subs.length, month, plays, hours: Math.round(secs / 360) / 10,
      lastNotis: notis,
    };
  },

  async "users.list"() {
    const users = await getAll("_data/users/");
    return { users: users.map(adminUser).sort((a, b) => (b.createdAt > a.createdAt ? 1 : -1)) };
  },
  async "users.create"(b) {
    const email = String(b.email || "").trim().toLowerCase();
    const name = String(b.name || "").trim();
    // Se puede entrar con correo o con un nombre de usuario simple (sin @).
    if (email.includes("@") ? !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) : !/^[a-z0-9._-]{3,40}$/.test(email)) throw new Error("Escribe un correo válido o un usuario de 3 a 40 letras/números, sin espacios");
    if (!name) throw new Error("Falta el nombre");
    const id = userId(email);
    if (await getUser(id)) throw new Error("Ya existe un usuario con ese correo o usuario");
    const custom = String(b.password || "").trim();
    if (custom && custom.length < 4) throw new Error("La contraseña debe tener al menos 4 caracteres");
    const password = custom || genPass();
    const u = { id, name, email, pass: hashPass(password), status: "active", expires: b.expires || "", mustChange: !custom, createdAt: new Date().toISOString(), device: null, note: String(b.note || "") };
    await saveUser(u);
    return { user: adminUser(u), password };
  },
  async "users.update"(b) {
    const u = await getUser(b.id);
    if (!u) throw new Error("No existe ese usuario");
    if (b.name !== undefined) u.name = String(b.name).trim() || u.name;
    if (b.status !== undefined) u.status = b.status === "active" ? "active" : "suspended";
    if (b.expires !== undefined) u.expires = b.expires || "";
    if (b.note !== undefined) u.note = String(b.note);
    await saveUser(u);
    return { user: adminUser(u) };
  },
  async "users.resetPassword"(b) {
    const u = await getUser(b.id);
    if (!u) throw new Error("No existe ese usuario");
    const password = genPass();
    u.pass = hashPass(password); u.mustChange = true; u.device = null;
    await saveUser(u);
    return { user: adminUser(u), password };
  },
  async "users.releaseDevice"(b) {
    const u = await getUser(b.id);
    if (!u) throw new Error("No existe ese usuario");
    u.device = null;
    await saveUser(u);
    return { user: adminUser(u) };
  },
  async "users.delete"(b) {
    await del(userKey(b.id));
    return { ok: true };
  },

  async "mixes.list"() {
    const { mixes, bytes } = await allMixes();
    for (const m of mixes) {
      m.url = await presign(m.key, { secs: 3600 });
      m.cover = m.coverKey ? await presign(m.coverKey, { secs: 3600 }) : "";
    }
    return { mixes, bytes };
  },
  // Link firmado para subir el audio directo al bucket desde el navegador.
  async "mixes.uploadUrl"(b) {
    const key = buildKey(b);
    return { key, url: await presign(key, { method: "PUT", secs: 3600 }) };
  },
  async "mixes.coverUrl"(b) {
    if (!isMix(b.key)) throw new Error("Mezcla inválida");
    const ext = String(b.ext || "jpg").toLowerCase();
    if (!IMAGE.test("." + ext)) throw new Error("La portada debe ser jpg, png o webp");
    const old = (await list("portadas/" + baseName(b.key) + ".")).map((o) => o.key);
    for (const k of old) await del(k);
    const key = coverKeyFor(b.key, ext);
    return { key, url: await presign(key, { method: "PUT", secs: 3600 }) };
  },
  async "mixes.update"(b) {
    if (!isMix(b.key)) throw new Error("Mezcla inválida");
    const cur = parseKey(b.key);
    const key = buildKey({ ...cur, ...b.data, ext: cur.ext });
    if (key !== b.key) {
      await copy(b.key, key);
      await del(b.key);
      const covers = (await list("portadas/" + baseName(b.key) + ".")).map((o) => o.key);
      for (const c of covers) { const nk = coverKeyFor(key, c.split(".").pop()); await copy(c, nk); await del(c); }
    }
    return { key };
  },
  async "mixes.delete"(b) {
    if (!isMix(b.key)) throw new Error("Mezcla inválida");
    await del(b.key);
    for (const o of await list("portadas/" + baseName(b.key) + ".")) await del(o.key);
    return { ok: true };
  },

  async "notis.list"() { return { notis: await listNotis(50) }; },
  async "notis.send"(b) {
    if (!String(b.title || "").trim()) throw new Error("Falta el título");
    return sendAll({ title: String(b.title).trim(), body: String(b.body || "").trim(), track: String(b.track || ""), url: "/" });
  },
  async "notis.delete"(b) { await deleteNoti(b.id); return { ok: true }; },

  async stats(b) {
    const month = /^\d{4}-\d{2}$/.test(b.month || "") ? b.month : mexToday().slice(0, 7);
    const [files, users, months] = await Promise.all([
      getAll(`_data/stats/${month}/`), getAll("_data/users/"),
      list("_data/stats/").then((l) => [...new Set(l.map((o) => o.key.split("/")[2]))].sort().reverse()),
    ]);
    const names = Object.fromEntries(users.map((u) => [u.id, { name: u.name, email: u.email }]));
    const days = {}, tracks = {}, per = [];
    let plays = 0, secs = 0;
    for (const s of files) {
      let up = 0, us = 0;
      for (const [d, v] of Object.entries(s.days || {})) { (days[d] ||= { plays: 0, secs: 0 }); days[d].plays += v.plays; days[d].secs += v.secs; up += v.plays; us += v.secs; }
      for (const [k, v] of Object.entries(s.tracks || {})) { (tracks[k] ||= { plays: 0, secs: 0, listeners: 0 }); tracks[k].plays += v.plays; tracks[k].secs += v.secs; tracks[k].listeners++; }
      plays += up; secs += us;
      per.push({ id: s.uid, ...(names[s.uid] || { name: "(usuario borrado)", email: "" }), plays: up, secs: us, last: s.last || "" });
    }
    return {
      month, months: months.includes(month) ? months : [month, ...months], plays, secs, listeners: files.length,
      days: Object.entries(days).sort().map(([d, v]) => ({ day: d, ...v })),
      tracks: Object.entries(tracks).map(([k, v]) => ({ key: k, ...parseKey(k), ...v })).sort((a, b) => b.secs - a.secs),
      users: per.sort((a, b) => b.secs - a.secs),
    };
  },
};

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "Usa POST" });
  const b = readBody(req);
  try {
    if (b.action === "login") {
      if (!env.ADMIN_PASSWORD) return res.status(500).json({ error: "Falta la variable ADMIN_PASSWORD en Vercel" });
      if (!env.AUTH_SECRET) return res.status(500).json({ error: "Falta la variable AUTH_SECRET en Vercel" });
      if (!sameSecret(String(b.password || "").trim(), env.ADMIN_PASSWORD.trim())) {
        console.warn("admin: contraseña incorrecta");
        return res.status(401).json({ error: "Contraseña incorrecta" });
      }
      return res.json({ token: sign({ role: "admin", exp: Date.now() + 12 * 3600e3 }) });
    }
    if (!isAdmin(req)) return res.status(401).json({ error: "Tu sesión de admin venció. Entra de nuevo.", code: "login" });
    const miss = missingEnv();
    if (miss.length) return res.status(500).json({ error: "Faltan variables en Vercel: " + miss.join(", ") });
    const fn = A[b.action];
    if (!fn) return res.status(400).json({ error: "Acción desconocida" });
    return res.json(await fn(b));
  } catch (e) {
    console.error("admin:", b.action, e.message);
    return res.status(400).json({ error: e.message });
  }
}

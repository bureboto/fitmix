// Usuarios, contraseñas y tokens firmados. Los usuarios viven en R2: _data/users/<id>.json
import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { getJSON, putJSON } from "./r2.js";

const SECRET = () => process.env.AUTH_SECRET || "";
const b64u = (b) => Buffer.from(b).toString("base64url");

export const userId = (email) => createHash("sha256").update(String(email).trim().toLowerCase()).digest("hex").slice(0, 16);
export const userKey = (id) => `_data/users/${id}.json`;
export const getUser = (id) => getJSON(userKey(id));
export const saveUser = (u) => putJSON(userKey(u.id), u);

export function hashPass(p) {
  const salt = randomBytes(16);
  return salt.toString("hex") + ":" + scryptSync(String(p), salt, 32).toString("hex");
}
export function checkPass(p, stored) {
  if (!stored) return false;
  const [salt, hash] = stored.split(":");
  const a = scryptSync(String(p), Buffer.from(salt, "hex"), 32);
  const b = Buffer.from(hash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}
// Contraseña legible, sin caracteres que se confunden (0/O, 1/l).
export function genPass() {
  const A = "abcdefghjkmnpqrstuvwxyz23456789";
  const r = randomBytes(10);
  let s = "";
  for (let i = 0; i < 10; i++) s += A[r[i] % A.length];
  return s.slice(0, 5) + "-" + s.slice(5);
}

export function sign(payload) {
  if (!SECRET()) throw new Error("Falta AUTH_SECRET en Vercel");
  const body = b64u(JSON.stringify(payload));
  return body + "." + createHmac("sha256", SECRET()).update(body).digest("base64url");
}
export function verify(token) {
  if (!token || !SECRET()) return null;
  const [body, sig] = String(token).split(".");
  if (!body || !sig) return null;
  const want = createHmac("sha256", SECRET()).update(body).digest("base64url");
  if (want.length !== sig.length || !timingSafeEqual(Buffer.from(want), Buffer.from(sig))) return null;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString());
    if (p.exp && Date.now() > p.exp) return null;
    return p;
  } catch { return null; }
}

export const bearer = (req) => (req.headers.authorization || "").replace(/^Bearer\s+/i, "").trim();

// Motivo por el que un usuario no puede escuchar, o null si todo bien.
export function blockReason(u, dev) {
  if (!u) return { code: "no_user", error: "Tu cuenta ya no existe." };
  if (u.status !== "active") return { code: "suspended", error: "Tu cuenta está suspendida. Contacta a FitMix." };
  if (u.expires && Date.now() > new Date(u.expires + "T23:59:59").getTime()) return { code: "expired", error: "Tu membresía venció. Contacta a FitMix para renovarla." };
  if (dev !== undefined && (!u.device || u.device.id !== dev)) return { code: "device", error: "Tu cuenta se abrió en otro dispositivo. Solo puede estar activa en uno a la vez." };
  return null;
}

// Valida el token de la app y regresa { user } o { status, code, error }.
export async function authUser(token) {
  const p = verify(token);
  if (!p || p.role !== "user") return { status: 401, code: "login", error: "Inicia sesión de nuevo." };
  const u = await getUser(p.uid);
  const b = blockReason(u, p.dev);
  if (b) return { status: 403, ...b };
  return { user: u, dev: p.dev };
}

export const isAdmin = (req) => {
  const p = verify(bearer(req));
  return !!(p && p.role === "admin");
};

export const publicUser = (u) => ({
  id: u.id, name: u.name, email: u.email, status: u.status, expires: u.expires || "", mustChange: !!u.mustChange,
  avatar: u.avatar || "",
});

export const readBody = (req) => {
  const b = req.body;
  if (!b) return {};
  if (typeof b === "string") { try { return JSON.parse(b); } catch { return {}; } }
  if (Buffer.isBuffer(b)) { try { return JSON.parse(b.toString()); } catch { return {}; } }
  return b;
};

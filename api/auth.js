// Sesión de la app. POST { action: "login" | "me" | "password" | "profile" | "logout", ... }
// Una cuenta sólo puede estar activa en un dispositivo: al iniciar sesión en otro, el anterior queda fuera.
import { userId, getUser, saveUser, checkPass, hashPass, sign, authUser, bearer, blockReason, publicUser, readBody } from "../lib/auth.js";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "Usa POST" });
  const b = readBody(req);
  try {
    if (b.action === "login") {
      const email = String(b.email || "").trim().toLowerCase();
      const u = email && await getUser(userId(email));
      if (!u || !checkPass(b.password || "", u.pass)) return res.status(401).json({ error: "Correo o contraseña incorrectos" });
      const block = blockReason(u);
      if (block) return res.status(403).json(block);
      const dev = String(b.device || "").slice(0, 64);
      if (!dev) return res.status(400).json({ error: "Falta el identificador del dispositivo" });
      if (u.device && u.device.id !== dev) u.deviceChanges = (u.deviceChanges || 0) + 1;
      u.device = { id: dev, ua: String(req.headers["user-agent"] || "").slice(0, 200), at: new Date().toISOString() };
      u.lastLogin = u.device.at;
      await saveUser(u);
      console.log("auth: login", u.id);
      return res.json({ token: sign({ role: "user", uid: u.id, dev, iat: Date.now() }), user: publicUser(u) });
    }

    const a = await authUser(bearer(req) || b.token);
    if (a.error) return res.status(a.status).json({ error: a.error, code: a.code });
    const u = a.user;

    if (b.action === "me") return res.json({ user: publicUser(u) });

    if (b.action === "password") {
      if (!checkPass(b.current || "", u.pass)) return res.status(400).json({ error: "La contraseña actual no es correcta" });
      if (String(b.next || "").length < 6) return res.status(400).json({ error: "La nueva contraseña debe tener al menos 6 caracteres" });
      u.pass = hashPass(b.next); u.mustChange = false;
      await saveUser(u);
      return res.json({ user: publicUser(u) });
    }

    if (b.action === "profile") {
      // El correo no se puede cambiar desde la app; sí el nombre y la foto.
      if (b.name !== undefined) {
        const n = String(b.name || "").trim().slice(0, 60);
        if (!n) return res.status(400).json({ error: "El nombre no puede ir vacío" });
        u.name = n;
      }
      if (b.avatar !== undefined) {
        const v = String(b.avatar || "");
        if (v && !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(v)) return res.status(400).json({ error: "Imagen no válida" });
        if (v.length > 120000) return res.status(400).json({ error: "La imagen es muy pesada" });
        u.avatar = v;
      }
      await saveUser(u);
      return res.json({ user: publicUser(u) });
    }

    if (b.action === "logout") {
      if (u.device && u.device.id === a.dev) { u.device = null; await saveUser(u); }
      return res.json({ ok: true });
    }
    return res.status(400).json({ error: "Acción desconocida" });
  } catch (e) {
    console.error("auth:", e.message);
    return res.status(500).json({ error: "Error del servidor: " + e.message });
  }
}

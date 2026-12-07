/* KoboDesk core. Uses only WebCrypto and fetch. The Netlify entry files call configure() (see platform.mjs). */
export const DAY = 864e5;
export const PLANS = { weekly: { kobo: 35000, days: 7 }, monthly: { kobo: 150000, days: 30 } };

/* ---------- platform wiring ---------- */
let ENV = null, STORAGE = null, PUSH = null;
export function configure({ env, storage, push } = {}) {
  if (env) ENV = env;
  if (storage) STORAGE = storage;
  if (push !== undefined) PUSH = push;
}
export const env = (k) => {
  const v = ENV && ENV[k] != null ? ENV[k] : typeof process !== "undefined" && process.env ? process.env[k] : "";
  return typeof v === "string" ? v : "";
};
export const storageInfo = () => (STORAGE ? { name: STORAGE.name, persistent: STORAGE.persistent !== false } : null);

export class HttpError extends Error { constructor(s, m) { super(m); this.s = s; } }

/* ---------- storage: every adapter implements get/set/del/keys over (namespace, key) -> string ---------- */
const NO_DB = "The database is not available right now. Please try again in a moment.";
const need = () => { if (!STORAGE) throw new HttpError(503, NO_DB); return STORAGE; };
export const store = (ns) => ({
  async get(k, o = {}) {
    const v = await need().get(ns, String(k));
    if (v == null) return null;
    if (o.type !== "json") return v;
    try { return JSON.parse(v); } catch { return null; }
  },
  async setJSON(k, v) { await need().set(ns, String(k), JSON.stringify(v)); },
  async set(k, v) { await need().set(ns, String(k), String(v)); },
  // Atomic create-if-missing. Returns true if this call created the record, false if it already existed.
  async setIfNew(k, v) {
    const st = need(), key = String(k), val = JSON.stringify(v);
    if (st.setIfNew) return !!(await st.setIfNew(ns, key, val));
    if ((await st.get(ns, key)) != null) return false;
    await st.set(ns, key, val); return true;
  },
  async delete(k) { await need().del(ns, String(k)); },
  async list() { return { blobs: (await need().keys(ns)).map((key) => ({ key })) }; },
});
export const memoryStorage = () => {
  const m = new Map(), g = (ns) => m.get(ns) || m.set(ns, new Map()).get(ns);
  return { name: "memory", persistent: false, get: async (ns, k) => g(ns).get(k) ?? null, set: async (ns, k, v) => { g(ns).set(k, v); }, setIfNew: async (ns, k, v) => { if (g(ns).has(k)) return false; g(ns).set(k, v); return true; }, del: async (ns, k) => { g(ns).delete(k); }, keys: async (ns) => [...g(ns).keys()] };
};

/* ---------- crypto (WebCrypto only: Node 20+, Workers, Deno, Bun) ---------- */
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
export const randHex = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
export const randBytes = (n) => crypto.getRandomValues(new Uint8Array(n));
export const randInt = (min, max) => min + (crypto.getRandomValues(new Uint32Array(1))[0] % (max - min));
export const uuid = () => crypto.randomUUID();
export const safeEq = (a, b) => { a = String(a); b = String(b); let d = a.length ^ b.length; for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0); return d === 0; };
const hmacKey = (key, hash = "SHA-256") => crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash }, false, ["sign", "verify"]);
export const hmacHex = async (hash, key, data) => hex(await crypto.subtle.sign("HMAC", await hmacKey(key, hash), enc.encode(data)));
export const sha256 = async (s) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));

// The signing secret comes from JWT_SECRET, or is generated once and kept in the database so nothing needs configuring.
let SECRET = "";
export async function secret() {
  if (SECRET) return SECRET;
  let s = env("JWT_SECRET");
  if (!s) { const sys = store("sys"); s = await sys.get("jwt"); if (!s) { s = randHex(32); await sys.set("jwt", s); } }
  return (SECRET = s);
}
export async function signJwt(payload, ttlSec) {
  const now = Math.floor(Date.now() / 1000), h = b64u(enc.encode('{"alg":"HS256","typ":"JWT"}')), p = b64u(enc.encode(JSON.stringify({ ...payload, iat: now, exp: now + ttlSec })));
  return `${h}.${p}.${b64u(await crypto.subtle.sign("HMAC", await hmacKey(await secret()), enc.encode(h + "." + p)))}`;
}
export async function verifyJwt(t) {
  const [h, p, s] = String(t || "").split(".");
  if (!h || !p || !s) throw new Error("bad token");
  if (!(await crypto.subtle.verify("HMAC", await hmacKey(await secret()), unb64u(s), enc.encode(h + "." + p)))) throw new Error("bad signature");
  const pl = JSON.parse(new TextDecoder().decode(unb64u(p)));
  if (!pl.exp || pl.exp < Date.now() / 1000) throw new Error("expired");
  return pl;
}
// Passwords: PBKDF2-SHA256 (100k iterations is the Workers maximum). Old bcrypt hashes still verify and are upgraded at next login.
const ITER = 100000;
const pbkdf2 = async (pw, salt, iter) => crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: iter }, await crypto.subtle.importKey("raw", enc.encode(pw), "PBKDF2", false, ["deriveBits"]), 256);
export async function hashPw(pw) { const salt = randBytes(16); return `pbkdf2$${ITER}$${b64u(salt)}$${b64u(await pbkdf2(String(pw), salt, ITER))}`; }
export async function checkPw(pw, hash) {
  hash = String(hash || "");
  if (hash.startsWith("pbkdf2$")) { const [, it, s, h] = hash.split("$"); return safeEq(b64u(await pbkdf2(String(pw), unb64u(s), +it)), h); }
  if (/^\$2[aby]\$/.test(hash)) { try { return !!(await (await import("bcryptjs")).default.compare(String(pw), hash)); } catch { return false; } }
  return false;
}
export const needsRehash = (hash) => !String(hash || "").startsWith("pbkdf2$");

export const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
export const body = async (req) => {
  const t = await req.text();
  if (!t) return {};
  try { return JSON.parse(t); } catch { throw new HttpError(400, "Invalid JSON body"); }
};
export const str = (v, n) => String(v ?? "").trim().slice(0, n);
export const num = (v, min, max) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new HttpError(400, "Invalid number");
  return Math.round(n * 100) / 100;
};
export const phoneOf = (v, optional = false) => {
  let p = String(v || "").replace(/\D/g, "");
  if (!p && optional) return "";
  if (p.startsWith("0")) p = "234" + p.slice(1);
  if (!/^234[789]\d{9}$/.test(p)) throw new HttpError(400, "Enter a valid Nigerian phone number");
  return p;
};
export const normPhone = (p) => {
  let d = String(p || "").replace(/\D/g, "");
  if (d.startsWith("234") && d.length === 13) d = "0" + d.slice(3);
  return d;
};
export const wat = (t = Date.now()) => new Date(t + 36e5).toISOString().slice(0, 10);
export const activeUntil = (o) => Math.max(o.trialEnds || 0, o.paidUntil || 0);
export const addDays = (u, n) => { u.paidUntil = Math.max(Date.now(), u.paidUntil || 0, u.trialEnds || 0) + n * DAY; };
export const ipOf = (req) => (req.headers.get("x-nf-client-connection-ip") || req.headers.get("x-forwarded-for") || "x").split(",")[0].trim();

export const uk = (u) => u.key || u.phone;
export const pub = (u, owner = u) => ({
  key: uk(u), phone: u.phone || "", name: u.name || "", position: u.position || "", shop: owner.shop,
  address: owner.address || "", shopPhone: owner.shopPhone || owner.phone || "",
  role: u.role === "staff" ? "staff" : "owner",
  trialEnds: owner.trialEnds, paidUntil: owner.paidUntil || 0, active: activeUntil(owner) > Date.now(),
  refCode: u.role === "staff" ? "" : owner.refCode || "", remind: !!owner.remind,
});

export async function authed(req) {
  const t = (req.headers.get("authorization") || "").replace(/^Bearer /, "");
  let u = null;
  try {
    const { sub } = await verifyJwt(t);
    if (!String(sub).startsWith("staff:")) u = await store("users").get(sub, { type: "json" });
  } catch {}
  if (!u) throw new HttpError(401, "Please log in again");
  const owner = u.role === "staff" ? await store("users").get(u.owner, { type: "json" }) : u;
  if (!owner) throw new HttpError(401, "Please log in again");
  if (u.suspended || owner.suspended) throw new HttpError(403, "Account suspended. Please contact support.");
  return { u, owner, shop: owner.phone, isOwner: u.role !== "staff" };
}

export async function track(kind, who = "", extra = {}, opts = {}) {
  try {
    const { evt = true, n = 1 } = opts, s = store("stats"), k = "d:" + wat(), d = (await s.get(k, { type: "json" })) || {};
    d[kind] = (d[kind] || 0) + n;
    if (extra.kobo) d.kobo = (d.kobo || 0) + extra.kobo;
    await s.setJSON(k, d);
    if (evt) await store("events").setJSON(String(Date.now()).padStart(13, "0") + "-" + uuid().slice(0, 5), { at: Date.now(), kind, who, ...extra });
  } catch (e) { console.error("track failed", e); }
}
export async function markActive(shop) {
  try {
    const s = store("act"), k = "a:" + wat(), a = (await s.get(k, { type: "json" })) || [];
    if (!a.includes(shop)) { a.push(shop); await s.setJSON(k, a.slice(-5000)); }
  } catch {}
}
export async function rateLimit(key, max, ms) {
  const s = store("rl"), k = key.replace(/[^\w:.-]/g, "_").slice(0, 120), now = Date.now();
  const r = (await s.get(k, { type: "json" })) || { n: 0, exp: now + ms };
  if (r.exp < now) { r.n = 0; r.exp = now + ms; }
  if (++r.n > max) throw new HttpError(429, "Too many attempts. Please wait a while and try again.");
  await s.setJSON(k, r);
}

export async function sendSms(to, text) {
  const r = await fetch("https://api.ng.termii.com/api/sms/send", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ to, from: env("TERMII_SENDER_ID") || "KoboDesk", sms: text, type: "plain", channel: env("TERMII_CHANNEL") || "dnd", api_key: env("TERMII_API_KEY") }),
  });
  if (!r.ok) throw new HttpError(502, "Could not send SMS right now. Please try again.");
}
export async function sendWhatsApp(to, shop) {
  const tok = env("WHATSAPP_TOKEN"), id = env("WHATSAPP_PHONE_ID");
  if (!tok || !id) throw new HttpError(503, "WhatsApp reminders are not set up yet.");
  const r = await fetch(`https://graph.facebook.com/v20.0/${id}/messages`, {
    method: "POST", headers: { authorization: "Bearer " + tok, "content-type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", to, type: "template", template: { name: env("WHATSAPP_TEMPLATE") || "daily_close_reminder", language: { code: env("WHATSAPP_LANG") || "en" }, components: [{ type: "body", parameters: [{ type: "text", text: shop }] }] } }),
  });
  if (!r.ok) { const d = await r.json().catch(() => ({})); throw new HttpError(502, (d.error && d.error.message) || "WhatsApp send failed"); }
      }
  

// ---- Web Push (needs VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY, and the optional "web-push" package on Node/Netlify)
export const pushReady = () => !!(PUSH && env("VAPID_PUBLIC_KEY") && env("VAPID_PRIVATE_KEY"));
export async function sendPush(ownerPhone, payload) {
  if (!pushReady()) return false;
  PUSH.setVapidDetails(env("VAPID_SUBJECT") || "mailto:support@kobodesk.ng", env("VAPID_PUBLIC_KEY"), env("VAPID_PRIVATE_KEY"));
  const ps = store("push"), subs = (await ps.get(ownerPhone, { type: "json" })) || [];
  if (!subs.length) return false;
  const keep = []; let ok = false;
  for (const s of subs) {
    try { await PUSH.sendNotification(s, JSON.stringify(payload), { TTL: 6 * 3600 }); keep.push(s); ok = true; }
    catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) continue; // subscription expired
      keep.push(s); console.error("push failed", e.statusCode || e.message);
    }
  }
  if (keep.length !== subs.length) await ps.setJSON(ownerPhone, keep);
  return ok;
}

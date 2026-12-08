/* KoboDesk backend: one self-contained Netlify Function (routes under /api/*).
   Sections: core helpers > back office (admin) > shop features + Paystack > reminders > router > Netlify wiring. */

/* ============ core ============ */
/* KoboDesk core. Uses only WebCrypto and fetch. The Netlify entry files call configure() (see platform.mjs). */
const DAY = 864e5;
const PLANS = { weekly: { kobo: 35000, days: 7 }, monthly: { kobo: 150000, days: 30 } };

/* ---------- platform wiring ---------- */
let ENV = null, STORAGE = null, PUSH = null;
function configure({ env, storage, push } = {}) {
  if (env) ENV = env;
  if (storage) STORAGE = storage;
  if (push !== undefined) PUSH = push;
}
const env = (k) => {
  const v = ENV && ENV[k] != null ? ENV[k] : typeof process !== "undefined" && process.env ? process.env[k] : "";
  return typeof v === "string" ? v : "";
};
const storageInfo = () => (STORAGE ? { name: STORAGE.name, persistent: STORAGE.persistent !== false } : null);

class HttpError extends Error { constructor(s, m) { super(m); this.s = s; } }

/* ---------- storage: every adapter implements get/set/del/keys over (namespace, key) -> string ---------- */
const NO_DB = "The database is not available right now. Please try again in a moment.";
const need = () => { if (!STORAGE) throw new HttpError(503, NO_DB); return STORAGE; };
const store = (ns) => ({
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
const memoryStorage = () => {
  const m = new Map(), g = (ns) => m.get(ns) || m.set(ns, new Map()).get(ns);
  return { name: "memory", persistent: false, get: async (ns, k) => g(ns).get(k) ?? null, set: async (ns, k, v) => { g(ns).set(k, v); }, setIfNew: async (ns, k, v) => { if (g(ns).has(k)) return false; g(ns).set(k, v); return true; }, del: async (ns, k) => { g(ns).delete(k); }, keys: async (ns) => [...g(ns).keys()] };
};

/* ---------- crypto (WebCrypto only: Node 20+, Workers, Deno, Bun) ---------- */
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const randHex = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
const randBytes = (n) => crypto.getRandomValues(new Uint8Array(n));
const randInt = (min, max) => min + (crypto.getRandomValues(new Uint32Array(1))[0] % (max - min));
const uuid = () => crypto.randomUUID();
const safeEq = (a, b) => { a = String(a); b = String(b); let d = a.length ^ b.length; for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0); return d === 0; };
const hmacKey = (key, hash = "SHA-256") => crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash }, false, ["sign", "verify"]);
const hmacHex = async (hash, key, data) => hex(await crypto.subtle.sign("HMAC", await hmacKey(key, hash), enc.encode(data)));
const sha256 = async (s) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));

// The signing secret comes from JWT_SECRET, or is generated once and kept in the database so nothing needs configuring.
let SECRET = "";
async function secret() {
  if (SECRET) return SECRET;
  let s = env("JWT_SECRET");
  if (!s) { const sys = store("sys"); s = await sys.get("jwt"); if (!s) { s = randHex(32); await sys.set("jwt", s); } }
  return (SECRET = s);
}
async function signJwt(payload, ttlSec) {
  const now = Math.floor(Date.now() / 1000), h = b64u(enc.encode('{"alg":"HS256","typ":"JWT"}')), p = b64u(enc.encode(JSON.stringify({ ...payload, iat: now, exp: now + ttlSec })));
  return `${h}.${p}.${b64u(await crypto.subtle.sign("HMAC", await hmacKey(await secret()), enc.encode(h + "." + p)))}`;
}
async function verifyJwt(t) {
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
async function hashPw(pw) { const salt = randBytes(16); return `pbkdf2$${ITER}$${b64u(salt)}$${b64u(await pbkdf2(String(pw), salt, ITER))}`; }
async function checkPw(pw, hash) {
  hash = String(hash || "");
  if (hash.startsWith("pbkdf2$")) { const [, it, s, h] = hash.split("$"); return safeEq(b64u(await pbkdf2(String(pw), unb64u(s), +it)), h); }
  if (/^\$2[aby]\$/.test(hash)) { try { return !!(await (await import("bcryptjs")).default.compare(String(pw), hash)); } catch { return false; } }
  return false;
}
const needsRehash = (hash) => !String(hash || "").startsWith("pbkdf2$");

const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
const body = async (req) => {
  const t = await req.text();
  if (!t) return {};
  try { return JSON.parse(t); } catch { throw new HttpError(400, "Invalid JSON body"); }
};
const str = (v, n) => String(v ?? "").trim().slice(0, n);
const num = (v, min, max) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new HttpError(400, "Invalid number");
  return Math.round(n * 100) / 100;
};
const phoneOf = (v, optional = false) => {
  let p = String(v || "").replace(/\D/g, "");
  if (!p && optional) return "";
  if (p.startsWith("0")) p = "234" + p.slice(1);
  if (!/^234[789]\d{9}$/.test(p)) throw new HttpError(400, "Enter a valid Nigerian phone number");
  return p;
};
const normPhone = (p) => {
  let d = String(p || "").replace(/\D/g, "");
  if (d.startsWith("234") && d.length === 13) d = "0" + d.slice(3);
  return d;
};
const wat = (t = Date.now()) => new Date(t + 36e5).toISOString().slice(0, 10);
const activeUntil = (o) => Math.max(o.trialEnds || 0, o.paidUntil || 0);
const addDays = (u, n) => { u.paidUntil = Math.max(Date.now(), u.paidUntil || 0, u.trialEnds || 0) + n * DAY; };
const ipOf = (req) => (req.headers.get("x-nf-client-connection-ip") || req.headers.get("x-forwarded-for") || "x").split(",")[0].trim();

const uk = (u) => u.key || u.phone;
const pub = (u, owner = u) => ({
  key: uk(u), phone: u.phone || "", name: u.name || "", position: u.position || "", shop: owner.shop,
  address: owner.address || "", shopPhone: owner.shopPhone || owner.phone || "",
  role: u.role === "staff" ? "staff" : "owner",
  trialEnds: owner.trialEnds, paidUntil: owner.paidUntil || 0, active: activeUntil(owner) > Date.now(),
  refCode: u.role === "staff" ? "" : owner.refCode || "", remind: !!owner.remind,
});

async function authed(req) {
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

async function track(kind, who = "", extra = {}, opts = {}) {
  try {
    const { evt = true, n = 1 } = opts, s = store("stats"), k = "d:" + wat(), d = (await s.get(k, { type: "json" })) || {};
    d[kind] = (d[kind] || 0) + n;
    if (extra.kobo) d.kobo = (d.kobo || 0) + extra.kobo;
    await s.setJSON(k, d);
    if (evt) await store("events").setJSON(String(Date.now()).padStart(13, "0") + "-" + uuid().slice(0, 5), { at: Date.now(), kind, who, ...extra });
  } catch (e) { console.error("track failed", e); }
}
async function markActive(shop) {
  try {
    const s = store("act"), k = "a:" + wat(), a = (await s.get(k, { type: "json" })) || [];
    if (!a.includes(shop)) { a.push(shop); await s.setJSON(k, a.slice(-5000)); }
  } catch {}
}
async function rateLimit(key, max, ms) {
  const s = store("rl"), k = key.replace(/[^\w:.-]/g, "_").slice(0, 120), now = Date.now();
  const r = (await s.get(k, { type: "json" })) || { n: 0, exp: now + ms };
  if (r.exp < now) { r.n = 0; r.exp = now + ms; }
  if (++r.n > max) throw new HttpError(429, "Too many attempts. Please wait a while and try again.");
  await s.setJSON(k, r);
}

async function sendSms(to, text) {
  const r = await fetch("https://api.ng.termii.com/api/sms/send", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ to, from: env("TERMII_SENDER_ID") || "KoboDesk", sms: text, type: "plain", channel: env("TERMII_CHANNEL") || "dnd", api_key: env("TERMII_API_KEY") }),
  });
  if (!r.ok) throw new HttpError(502, "Could not send SMS right now. Please try again.");
}
async function sendWhatsApp(to, shop) {
  const tok = env("WHATSAPP_TOKEN"), id = env("WHATSAPP_PHONE_ID");
  if (!tok || !id) throw new HttpError(503, "WhatsApp reminders are not set up yet.");
  const r = await fetch(`https://graph.facebook.com/v20.0/${id}/messages`, {
    method: "POST", headers: { authorization: "Bearer " + tok, "content-type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", to, type: "template", template: { name: env("WHATSAPP_TEMPLATE") || "daily_close_reminder", language: { code: env("WHATSAPP_LANG") || "en" }, components: [{ type: "body", parameters: [{ type: "text", text: shop }] }] } }),
  });
  if (!r.ok) { const d = await r.json().catch(() => ({})); throw new HttpError(502, (d.error && d.error.message) || "WhatsApp send failed"); }
      }
  

// ---- Web Push (needs VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY, and the optional "web-push" package on Node/Netlify)
const pushReady = () => !!(PUSH && env("VAPID_PUBLIC_KEY") && env("VAPID_PRIVATE_KEY"));
async function sendPush(ownerPhone, payload) {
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

/* ============ back office ============ */

/* ---------- back-office team: roles and permissions ---------- */
const ROLES = {
  admin: "Administrator (owner)",
  support: "Customer support",
  finance: "Finance and billing",
  sales: "Marketing and sales",
  it: "IT and technical",
};
const PERM = {
  overview: ["admin", "support", "finance", "sales", "it"],
  users: ["admin", "support", "finance", "sales", "it"],
  adjust: ["admin", "support", "finance"],      // add/remove trial or pass days
  suspend: ["admin", "support", "it"],
  password: ["admin", "support", "it"],         // reset a shop's password
  payments: ["admin", "finance"],
  refund: ["admin", "finance"],
  promos: ["admin", "finance", "sales"],
  promosWrite: ["admin", "sales"],
  activity: ["admin", "support", "it"],
  team: ["admin"],
};
const can = (role, a) => !!(PERM[a] && PERM[a].includes(role));
const permsOf = (role) => Object.keys(PERM).filter((a) => can(role, a));

// Seeded on first run. Only "admin" is active; the others are switched on by the administrator in the Team tab.
// SECURITY: the administrator password comes ONLY from the ADMIN_PASSWORD environment variable (8+ characters). No account is ever
// created with a password that appears in this code. The other seeded roles get random passwords and stay disabled until the
// administrator enables them and sets a password in Team > Reset password.
const SEED = [
  { username: "admin", name: "Administrator", role: "admin", on: true },
  { username: "support1", name: "Customer Support", role: "support" },
  { username: "finance1", name: "Finance and Billing", role: "finance" },
  { username: "sales1", name: "Marketing and Sales", role: "sales" },
  { username: "it1", name: "IT and Technical", role: "it" },
];
// Passwords that shipped in earlier versions of this project. Any account still using one is locked down automatically.
const LEGACY = { admin: "Admin@KoboDesk1", support1: "Support@KoboDesk1", finance1: "Finance@KoboDesk1", sales1: "Sales@KoboDesk1", it1: "It@KoboDesk1" };
const adminEnvPw = () => { const p = env("ADMIN_PASSWORD").trim(); return p.length >= 8 ? p : ""; };
let seeded = false;
async function seedTeam() {
  if (seeded) return;
  const team = store("team"), envPw = adminEnvPw();
  if (!(await team.list()).blobs.length) {
    for (const a of SEED) {
      const useEnv = a.username === "admin" && !!envPw;
      await team.setJSON(a.username, { username: a.username, name: a.name, role: a.role, hash: await hashPw(useEnv ? envPw : randHex(24)), mustChange: false, awaitingEnv: a.username === "admin" && !envPw, disabled: !a.on, created: Date.now(), createdBy: "system" });
    }
  } else {
    for (const a of SEED) {
      const acct = await team.get(a.username, { type: "json" });
      if (!acct || acct.createdBy !== "system") continue;
      if (acct.awaitingEnv && a.username === "admin" && envPw) { acct.hash = await hashPw(envPw); acct.awaitingEnv = false; acct.mustChange = false; await team.setJSON(a.username, acct); }
      else if (acct.mustChange && (await checkPw(LEGACY[a.username], acct.hash))) {   // untouched account from an old version, still on the published default password
        acct.hash = await hashPw(a.username === "admin" && envPw ? envPw : randHex(24));
        acct.mustChange = false; acct.awaitingEnv = a.username === "admin" && !envPw;
        await team.setJSON(a.username, acct);
      }
    }
  }
  seeded = true;
}
const publicAcct = ({ hash, ...a }) => a;
const lockKey = (u) => "team:" + u;

// Used by the shared sign-in form for usernames that start with a letter.
async function teamLogin(idRaw, pw) {
  await seedTeam();
  const id = String(idRaw || "").trim().toLowerCase(), team = store("team"), locks = store("locks");
  const a = await team.get(id, { type: "json" }), l = (await locks.get(lockKey(id), { type: "json" })) || {};
  if ((l.until || 0) > Date.now()) throw new HttpError(429, "Too many attempts. Try again in 15 minutes.");
  if (a && a.awaitingEnv) throw new HttpError(503, "The admin password has not been set. Add ADMIN_PASSWORD (8+ characters) to the site's environment variables and redeploy.");
  const ok = a ? await checkPw(pw, a.hash) : (await hashPw("x"), false);
  if (!ok) {
    const fails = (l.fails || 0) + 1;
    if (a) await locks.setJSON(lockKey(id), fails >= 5 ? { fails: 0, until: Date.now() + 15 * 60e3 } : { fails });
    throw new HttpError(401, "Invalid username or password");
  }
  if (a.disabled) throw new HttpError(403, "This account is not active yet. Ask the administrator to enable it.");
  if (l.fails || l.until) await locks.setJSON(lockKey(id), {});
  a.lastLogin = Date.now(); await team.setJSON(id, a);
  await track("staff_login", id);
  return json({ token: await signJwt({ sub: "staff:" + id, role: a.role }, 12 * 3600), role: a.role, user: { staff: true, name: a.name, username: id, role: a.role, mustChange: !!a.mustChange, perms: permsOf(a.role) } });
}

const all = async (s, limit = 5000) => {
  const keys = (await s.list()).blobs.slice(-limit);
  return Promise.all(keys.map(async (k) => ({ key: k.key, ...((await s.get(k.key, { type: "json" })) || {}) })));
};
const clean = ({ hash, fails, lockUntil, key, ...u }) => ({ ...u, active: activeUntil(u) > Date.now() });

async function adminRoute(req, path, m, url, b) {
  await seedTeam();
  let me, tokRole;
  try {
    const t = await verifyJwt((req.headers.get("authorization") || "").replace(/^Bearer /, ""));
    me = String(t.sub); tokRole = t.role;
  } catch { throw new HttpError(401, "Please log in"); }
  if (!me.startsWith("staff:") || !ROLES[tokRole]) throw new HttpError(403, "Team members only");
  const team = store("team"), username = me.slice(6), acct = await team.get(username, { type: "json" });
  if (!acct || acct.disabled) throw new HttpError(401, "Your account is no longer active");
  const role = acct.role, perms = permsOf(role);   // always the role stored now, so changes apply immediately
  const need = (a) => { if (!can(role, a)) throw new HttpError(403, "Your role (" + ROLES[role] + ") cannot do this"); };
  if (acct.mustChange && path !== "/password" && path !== "/me") throw new HttpError(403, "Please choose a new password first");

  if (m === "GET" && path === "/me") return json({ username, name: acct.name, role, roleName: ROLES[role], perms, mustChange: !!acct.mustChange });
  if (m === "POST" && path === "/password") {
    const pw = String(b.password || "");
    if (pw.length < 8) throw new HttpError(400, "Use at least 8 characters");
    if (!(await checkPw(String(b.current || ""), acct.hash))) throw new HttpError(401, "Current password is wrong");
    if (pw === String(b.current)) throw new HttpError(400, "Choose a different password");
    acct.hash = await hashPw(pw); acct.mustChange = false; await team.setJSON(username, acct);
    await track("admin_password_change", username);
    return json({ ok: true, token: await signJwt({ sub: "staff:" + username, role }, 12 * 3600) });
  }

  /* ----- team management (administrator only) ----- */
  if (path.startsWith("/team")) {
    need("team");
    const admins = async () => (await all(team)).filter((x) => x.role === "admin" && !x.disabled);
    const target = async () => (await team.get(String(b.username || "").trim().toLowerCase(), { type: "json" })) || (() => { throw new HttpError(404, "Team member not found"); })();
    if (m === "GET" && path === "/team") return json({ team: (await all(team)).map(({ key, ...x }) => publicAcct(x)).sort((a, c) => a.created - c.created), roles: ROLES, me: username });
    if (m === "POST" && path === "/team") {
      const u = String(b.username || "").trim().toLowerCase(), pw = String(b.password || "");
      if (!/^[a-z][a-z0-9._-]{2,19}$/.test(u)) throw new HttpError(400, "Username: 3-20 characters, start with a letter, use letters, numbers . _ -");
      if (!ROLES[b.role]) throw new HttpError(400, "Choose a role");
      if (pw.length < 8) throw new HttpError(400, "Temporary password must be at least 8 characters");
      if (await team.get(u, { type: "json" })) throw new HttpError(409, "That username is taken");
      await team.setJSON(u, { username: u, name: str(b.name, 60) || u, role: b.role, hash: await hashPw(pw), mustChange: true, disabled: false, created: Date.now(), createdBy: username });
      await track("admin_team_add", username, { member: u, role: b.role });
      return json({ ok: true });
    }
    if (m === "POST" && path === "/team/update") {
      const t = await target();
      if (b.role !== undefined && !ROLES[b.role]) throw new HttpError(400, "Unknown role");
      const losing = t.role === "admin" && ((b.role && b.role !== "admin") || b.disabled === true);
      if (losing && (await admins()).filter((x) => x.username !== t.username).length === 0) throw new HttpError(400, "There must always be one active administrator");
      if (t.username === username && b.disabled === true) throw new HttpError(400, "You cannot disable your own account");
      if (b.role) t.role = b.role;
      if (typeof b.name === "string" && str(b.name, 60)) t.name = str(b.name, 60);
      if (typeof b.disabled === "boolean") t.disabled = b.disabled;
      await team.setJSON(t.username, t);
      await track("admin_team_update", username, { member: t.username, role: t.role, disabled: !!t.disabled });
      return json({ ok: true });
    }
    if (m === "POST" && path === "/team/password") {
      const t = await target(), pw = String(b.password || "");
      if (pw.length < 8) throw new HttpError(400, "Temporary password must be at least 8 characters");
      t.hash = await hashPw(pw); t.mustChange = true; await team.setJSON(t.username, t);
      await store("locks").setJSON(lockKey(t.username), {});
      await track("admin_team_password", username, { member: t.username });
      return json({ ok: true });
    }
    if (m === "POST" && path === "/team/remove") {
      const t = await target();
      if (t.username === username) throw new HttpError(400, "You cannot remove your own account");
      if (t.role === "admin" && (await admins()).filter((x) => x.username !== t.username).length === 0) throw new HttpError(400, "There must always be one active administrator");
      await team.delete(t.username);
      await track("admin_team_remove", username, { member: t.username });
      return json({ ok: true });
    }
    throw new HttpError(404, "Not found");
  }

  /* ----- shop management ----- */
  const users = store("users");
  const toKey = (v) => { const d = String(v || "").replace(/\D/g, ""); return d.startsWith("0") ? "234" + d.slice(1) : d; };
  const getUser = async () => (await users.get(toKey(b.phone), { type: "json" })) || (() => { throw new HttpError(404, "User not found"); })();

  if (m === "GET" && path === "/overview") {
    need("overview");
    const now = Date.now(), us = (await all(users)).filter((u) => u.phone), owners = us.filter((u) => u.role !== "staff");
    const pays = (await all(store("payments"), 5000)).filter((p) => p.kobo), live = pays.filter((p) => !p.refunded);
    const sst = store("staff"), staffAccounts = (await Promise.all((await sst.list()).blobs.map((k) => sst.get(k.key, { type: "json" })))).reduce((a, l) => a + (Array.isArray(l) ? l.length : 0), 0);
    const days = [...Array(14)].map((_, i) => wat(now - (13 - i) * DAY));
    const series = await Promise.all(days.map(async (d) => ({ day: d, ...((await store("stats").get("d:" + d, { type: "json" })) || {}) })));
    const act = (await Promise.all([...Array(7)].map((_, i) => store("act").get("a:" + wat(now - i * DAY), { type: "json" })))).map((a) => a || []);
    return json({
      role, perms,
      metrics: {
        shops: owners.length, staffAccounts,
        paidActive: owners.filter((u) => (u.paidUntil || 0) > now).length,
        trialActive: owners.filter((u) => (u.paidUntil || 0) <= now && (u.trialEnds || 0) > now).length,
        expired: owners.filter((u) => activeUntil(u) <= now).length, suspended: us.filter((u) => u.suspended).length,
        new7: owners.filter((u) => u.created > now - 7 * DAY).length, new30: owners.filter((u) => u.created > now - 30 * DAY).length,
        revenue: live.reduce((a, p) => a + p.kobo, 0), revenue30: live.filter((p) => p.at > now - 30 * DAY).reduce((a, p) => a + p.kobo, 0),
        payments: live.length, refunded: pays.length - live.length, activeToday: act[0].length, active7: new Set(act.flat()).size,
        referred: owners.filter((u) => u.referredBy).length,
      },
      series,
      config: { paystack: !!env("PAYSTACK_SECRET_KEY"), paystackLive: env("PAYSTACK_SECRET_KEY").startsWith("sk_live_"), jwtSecretSet: !!env("JWT_SECRET"), siteUrlSet: !!env("SITE_URL"), sms: !!env("TERMII_API_KEY"), whatsapp: !!(env("WHATSAPP_TOKEN") && env("WHATSAPP_PHONE_ID")) },
    });
  }
  if (m === "GET" && path === "/users") {
    need("users");
    const q = (url.searchParams.get("q") || "").toLowerCase();
    const list = (await all(users)).filter((u) => u.phone && (!q || u.phone.includes(q) || String(u.shop).toLowerCase().includes(q) || String(u.name || "").toLowerCase().includes(q))).map(clean).sort((a, c) => c.created - a.created);
    return json({ users: list.slice(0, 300), total: list.length, role, perms });
  }
  if (m === "GET" && path === "/user") {
    need("users");
    const u = (await users.get(toKey(url.searchParams.get("phone")), { type: "json" })) || (() => { throw new HttpError(404, "User not found"); })();
    const shop = u.role === "staff" ? u.owner : u.phone;
    const entries = (await store("entries").get(shop, { type: "json" })) || [], stock = (await store("stock").get(shop, { type: "json" })) || [];
    const staff = (await store("staff").get(shop, { type: "json" })) || [];
    return json({ user: clean(u), shop, entries: entries.length, lastEntry: entries[0] ? entries[0].date : null, owing: entries.filter((e) => e.type === "debt" && !e.paid).reduce((a, e) => a + e.amount, 0), stockItems: stock.length, staff });
  }
  if (m === "POST" && path === "/users/adjust") {
    need("adjust");
    const u = await getUser(), d = parseInt(b.days, 10), reason = str(b.reason, 200);
    if (!d || Math.abs(d) > 365 || !reason) throw new HttpError(400, "Days (±365) and reason are required");
    const f = b.target === "trial" ? "trialEnds" : "paidUntil";
    u[f] = d > 0 ? Math.max(Date.now(), u[f] || 0) + d * DAY : Math.max(0, (u[f] || 0) + d * DAY);
    await users.setJSON(u.phone, u); await track("admin_adjust", me, { phone: u.phone, field: f, days: d, reason });
    return json({ ok: true });
  }
  if (m === "POST" && path === "/users/suspend") {
    need("suspend");
    const u = await getUser(); u.suspended = !!b.suspended;
    await users.setJSON(u.phone, u); await track(u.suspended ? "admin_suspend" : "admin_unsuspend", me, { phone: u.phone });
    return json({ ok: true });
  }
  if (m === "POST" && path === "/users/password") {
    need("password");
    const u = await getUser();
    if (String(b.password || "").length < 6) throw new HttpError(400, "Password must be at least 6 characters");
    u.hash = await hashPw(String(b.password)); u.fails = 0; u.lockUntil = 0;
    await users.setJSON(u.phone, u); await track("admin_reset_password", me, { phone: u.phone });
    return json({ ok: true });
  }
  if (m === "GET" && path === "/payments") {
    need("payments");
    const list = (await all(store("payments"), 500)).map(({ key, ...p }) => ({ reference: key, ...p, kobo: p.kobo || PLANS[p.plan]?.kobo })).sort((a, c) => (c.at || 0) - (a.at || 0));
    return json({ payments: list, role, perms });
  }
  if (m === "POST" && path === "/payments/refund") {
    need("refund");
    if (!env("PAYSTACK_SECRET_KEY")) throw new HttpError(503, "PAYSTACK_SECRET_KEY is not set");
    const pays = store("payments"), ref = String(b.reference || ""), rec = await pays.get(ref, { type: "json" });
    if (!rec) throw new HttpError(404, "Payment not found");
    if (rec.refunded) throw new HttpError(409, "Already refunded");
    const r = await fetch("https://api.paystack.co/refund", { method: "POST", headers: { authorization: "Bearer " + env("PAYSTACK_SECRET_KEY"), "content-type": "application/json" }, body: JSON.stringify({ transaction: ref }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.status === false) throw new HttpError(502, d.message || "Paystack refused the refund");
    rec.refunded = Date.now(); await pays.setJSON(ref, rec);
    const u = await users.get(rec.uid, { type: "json" });
    if (u && PLANS[rec.plan]) { u.paidUntil = Math.max(0, (u.paidUntil || 0) - PLANS[rec.plan].days * DAY); await users.setJSON(u.phone, u); }
    await track("admin_refund", me, { phone: rec.uid, reference: ref, plan: rec.plan });
    return json({ ok: true });
  }
  if (m === "GET" && path === "/promos") {
    need("promos");
    return json({ promos: (await all(store("promos"), 500)).map(({ key, ...p }) => p).sort((a, c) => (c.created || 0) - (a.created || 0)), role, perms });
  }
  if (m === "POST" && path === "/promos") {
    need("promosWrite");
    const code = String(b.code || "").trim().toUpperCase(), type = b.type === "days" ? "days" : "percent", value = parseInt(b.value, 10);
    if (!/^[A-Z0-9_-]{3,20}$/.test(code)) throw new HttpError(400, "Code must be 3-20 letters, numbers, - or _");
    if (!(value >= 1 && value <= (type === "percent" ? 90 : 365))) throw new HttpError(400, type === "percent" ? "Percent must be 1-90" : "Days must be 1-365");
    const validDays = parseInt(b.validDays, 10) || 0, ps = store("promos"), ex = await ps.get(code, { type: "json" });
    await ps.setJSON(code, { code, type, value, max: Math.max(0, parseInt(b.max, 10) || 0), used: ex ? ex.used || 0 : 0, exp: validDays > 0 ? Date.now() + validDays * DAY : 0, note: str(b.note, 80), active: true, created: ex ? ex.created : Date.now() });
    await track("admin_promo", me, { code, type, value });
    return json({ ok: true });
  }
  if (m === "POST" && path === "/promos/toggle") {
    need("promosWrite");
    const ps = store("promos"), p = await ps.get(String(b.code || ""), { type: "json" });
    if (!p) throw new HttpError(404, "Code not found");
    p.active = !p.active; await ps.setJSON(p.code, p); await track("admin_promo_toggle", me, { code: p.code, active: p.active });
    return json({ ok: true });
  }
  if (m === "GET" && path === "/activity") {
    need("activity");
    const only = url.searchParams.get("kind") === "admin", es = store("events");
    const keys = (await es.list()).blobs.map((k) => k.key).sort().slice(-400).reverse();
    const list = (await Promise.all(keys.map((k) => es.get(k, { type: "json" })))).filter((e) => e && (!only || String(e.kind).startsWith("admin_")));
    return json({ events: list.slice(0, 200) });
  }
  throw new HttpError(404, "Not found");
}

/* ============ shop features and Paystack ============ */

const U = () => store("users");
const userToken = (u) => signJwt({ sub: uk(u) }, (u.role === "staff" ? 14 : 30) * 86400);
const CH = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const refGen = () => "KD" + Array.from(randBytes(6), (x) => CH[x % 32]).join("");
const ownerOnly = (c) => { if (!c.isOwner) throw new HttpError(403, "Only the shop owner can do this."); };
const needAccess = (c) => { if (activeUntil(c.owner) <= Date.now()) throw new HttpError(402, c.isOwner ? "Your trial has ended. Activate a pass to continue." : "The shop's pass has expired. Ask the owner to renew."); };
async function ensureRef(o) {
  if (!o.refCode) { o.refCode = refGen(); await store("refs").setJSON(o.refCode, { phone: o.phone }); await U().setJSON(o.phone, o); }
  return o.refCode;
}

async function register(b, req) {
  await rateLimit("reg:" + ipOf(req), 10, 36e5);
  const phone = phoneOf(b.phone), shop = str(b.shop, 60), pw = String(b.password || "");
  if (shop.length < 2) throw new HttpError(400, "Enter your shop name");
  if (pw.length < 6) throw new HttpError(400, "Password must be at least 6 characters");
  if (await U().get(phone, { type: "json" })) throw new HttpError(409, "This number already has an account. Please log in.");
  let bonus = 0, referredBy = "";
  const code = str(b.ref, 12).toUpperCase();
  if (code) {
    const r = await store("refs").get(code, { type: "json" });
    if (!r || r.phone === phone) throw new HttpError(400, "Referral code not found. Check it or leave it empty.");
    referredBy = r.phone; bonus = 7;
  }
  const user = { phone, shop, address: str(b.address, 160), hash: await hashPw(pw), trialEnds: Date.now() + (14 + bonus) * DAY, paidUntil: 0, created: Date.now(), referredBy, refCode: refGen() };
  await U().setJSON(phone, user);
  await store("refs").setJSON(user.refCode, { phone });
  await track("signup", phone, { shop, referredBy });
  return json({ token: await userToken(user), user: pub(user) }, 201);
}

// One sign-in for everyone at /admin and on the public page: usernames that start with a letter are team accounts, numbers are shop owners.
async function login(b, req) {
  const idRaw = String(b.phone || b.username || "").trim(), pw = String(b.password || "");
  await rateLimit("login:" + ipOf(req), 60, 36e5);
  if (/^[a-z]/i.test(idRaw)) return await teamLogin(idRaw, pw);
  const phone = phoneOf(idRaw), s = U(), u = await s.get(phone, { type: "json" });
  if (!u || u.role === "staff") throw new HttpError(401, "Wrong phone number or password");
  if ((u.lockUntil || 0) > Date.now()) throw new HttpError(429, "Too many attempts. Try again in a few minutes.");
  if (!(await checkPw(pw, u.hash))) {
    u.fails = (u.fails || 0) + 1;
    if (u.fails >= 5) { u.lockUntil = Date.now() + 15 * 60e3; u.fails = 0; }
    await s.setJSON(phone, u);
    throw new HttpError(401, "Wrong phone number or password");
  }
  if (u.suspended) throw new HttpError(403, "Account suspended. Please contact support.");
  if (u.fails || u.lockUntil || needsRehash(u.hash)) { u.fails = 0; u.lockUntil = 0; if (needsRehash(u.hash)) u.hash = await hashPw(pw); await s.setJSON(phone, u); }
  await track("login", phone, {}, { evt: false });
  return json({ token: await userToken(u), user: pub(u) });
}

// Staff sign in with the shop's phone number + their own name (no password). Staff can only record entries.
const lc = (v) => String(v || "").trim().replace(/\s+/g, " ").toLowerCase();
async function staffLogin(b, req) {
  await rateLimit("stl:" + ipOf(req), 20, 36e5);
  const shopPhone = phoneOf(b.shopPhone || b.phone), name = lc(b.name);
  await rateLimit("stls:" + shopPhone, 40, 36e5);
  const notFound = () => new HttpError(401, "We could not find that staff member. Check the shop phone number and your name.");
  const owner = await U().get(shopPhone, { type: "json" });
  if (!owner || owner.role === "staff" || name.length < 2) throw notFound();
  const list = (await store("staff").get(shopPhone, { type: "json" })) || [];
  const us = (await Promise.all(list.map((k) => U().get(k, { type: "json" })))).filter(Boolean);
  const u = us.find((x) => lc(x.name) === name);
  if (!u) throw notFound();
  if (u.suspended || owner.suspended) throw new HttpError(403, "Account suspended. Please contact support.");
  await track("login", uk(u), {}, { evt: false });
  return json({ token: await userToken(u), user: pub(u, owner) });
}

const otpHash = async (phone, code) => sha256(`${code}:${phone}:${await secret()}`);
async function otpRequest(b, req) {
  if (!env("TERMII_API_KEY")) throw new HttpError(503, "SMS service is not set up yet. Please contact support.");
  const phone = phoneOf(b.phone);
  await rateLimit("otp:" + ipOf(req), 10, 36e5);
  await rateLimit("otpp:" + phone, 3, 36e5);
  const u = await U().get(phone, { type: "json" });
  if (u && !u.suspended && u.role !== "staff") {
    const code = String(randInt(100000, 1000000));
    await store("otp").setJSON(phone, { h: await otpHash(phone, code), exp: Date.now() + 6e5, tries: 0 });
    await sendSms(phone, `Your KoboDesk code is ${code}. It expires in 10 minutes. Never share it.`);
    await track("otp_sent", phone, {}, { evt: false });
  }
  return json({ ok: true, message: "If this number is registered, a code has been sent by SMS." });
}
async function otpReset(b) {
  const phone = phoneOf(b.phone), code = String(b.code || "").trim(), pw = String(b.password || "");
  if (pw.length < 6) throw new HttpError(400, "Password must be at least 6 characters");
  const os = store("otp"), o = await os.get(phone, { type: "json" }), u = await U().get(phone, { type: "json" });
  if (!o || !u || u.role === "staff" || o.exp < Date.now() || o.tries >= 5) throw new HttpError(400, "Code expired or invalid. Request a new one.");
  const good = safeEq(await otpHash(phone, code), o.h);
  if (!good) { o.tries++; await os.setJSON(phone, o); throw new HttpError(400, "Wrong code. Please check and try again."); }
  u.hash = await hashPw(pw); u.fails = 0; u.lockUntil = 0;
  await U().setJSON(phone, u); await os.delete(phone);
  await track("password_reset", phone);
  return json({ token: await userToken(u), user: pub(u) });
}

async function me(c) {
  if (c.isOwner) await ensureRef(c.owner);
  return json({ user: pub(c.u, c.owner), ref: { count: c.owner.refCount || 0 } });
}
async function settings(c, b) {
  if (c.isOwner) {
    if (typeof b.name === "string") c.u.name = str(b.name, 40);
    if (typeof b.shop === "string") { const v = str(b.shop, 60); if (v.length < 2) throw new HttpError(400, "Enter your shop name"); c.owner.shop = v; }
    if (typeof b.address === "string") c.owner.address = str(b.address, 160);
    if (typeof b.shopPhone === "string") {
      const v = str(b.shopPhone, 20);
      if (v && !/^[\d+\s()-]{7,20}$/.test(v)) throw new HttpError(400, "Enter a valid shop phone number");
      c.owner.shopPhone = v;
    }
    if (typeof b.remind === "boolean") c.owner.remind = b.remind;
  }
  await U().setJSON(uk(c.u), c.u);
  return json({ user: pub(c.u, c.owner) });
}
async function reminderTest(c) {
  ownerOnly(c);
  let ok = false, err = null;
  try { await sendWhatsApp(c.owner.phone, c.owner.shop); ok = true; } catch (e) { err = e; }
  if (await sendPush(c.owner.phone, { title: c.owner.shop + ": test reminder", body: "Push notifications are working.", url: "/?action=close", tag: "kd-test" })) ok = true;
  if (!ok) throw err || new HttpError(400, "No reminder channel is set up yet.");
  return json({ ok: true });
}

// ---- Web Push subscriptions
async function pushKey() { return json({ key: env("VAPID_PUBLIC_KEY") && env("VAPID_PRIVATE_KEY") ? env("VAPID_PUBLIC_KEY") : "" }); }
async function pushSubscribe(c, b) {
  ownerOnly(c);
  const s = b.subscription;
  if (!pushReady()) throw new HttpError(503, "Push notifications are not set up on the server yet.");
  if (!s || typeof s.endpoint !== "string" || !s.endpoint.startsWith("https://") || !s.keys || !s.keys.p256dh || !s.keys.auth) throw new HttpError(400, "Invalid subscription");
  const ps = store("push"), list = ((await ps.get(c.owner.phone, { type: "json" })) || []).filter((x) => x.endpoint !== s.endpoint);
  list.push({ endpoint: s.endpoint.slice(0, 600), keys: { p256dh: str(s.keys.p256dh, 200), auth: str(s.keys.auth, 100) } });
  await ps.setJSON(c.owner.phone, list.slice(-5));
  return json({ ok: true });
}
async function pushUnsubscribe(c, b) {
  ownerOnly(c);
  const ps = store("push"), list = ((await ps.get(c.owner.phone, { type: "json" })) || []).filter((x) => x.endpoint !== b.endpoint);
  await ps.setJSON(c.owner.phone, list);
  return json({ ok: true });
}

function cleanEntry(e) {
  if (!e || !/^[\w-]{8,40}$/.test(e.id || "") || !["sale", "expense", "debt"].includes(e.type)) throw new HttpError(400, "Invalid entry");
  const amount = Math.round(Number(e.amount));
  if (!(amount > 0 && amount < 1e9)) throw new HttpError(400, "Invalid amount");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(e.date)) throw new HttpError(400, "Invalid date");
  const item = e.type !== "expense" && /^[\w-]{8,40}$/.test(e.itemId || "") && Number(e.qty) > 0;
  return {
    id: e.id, type: e.type, amount, date: e.date, method: e.method === "transfer" ? "transfer" : "cash",
    party: str(e.party, 60), phone: phoneOf(e.phone, true), note: str(e.note, 200), paid: !!e.paid, del: !!e.del,
    ts: Number(e.ts) || Date.now(), itemId: item ? e.itemId : "", itemName: item ? str(e.itemName, 40) : "", qty: item ? num(e.qty, 0.01, 1e6) : 0,
  };
}
async function getEntries(c) {
  needAccess(c);
  return json({ entries: (await store("entries").get(c.shop, { type: "json" })) || [], user: pub(c.u, c.owner) });
}
async function saveEntries(c, b) {
  needAccess(c);
  if (!Array.isArray(b.entries) || b.entries.length < 1 || b.entries.length > 100) throw new HttpError(400, "Send 1-100 entries");
  const es = store("entries"), ss = store("stock");
  const map = new Map(((await es.get(c.shop, { type: "json" })) || []).map((e) => [e.id, e]));
  const sm = new Map(((await ss.get(c.shop, { type: "json" })) || []).map((i) => [i.id, i]));
  let touched = false;
  const move = (e, sign) => { const i = e && e.itemId && e.qty && sm.get(e.itemId); if (i) { i.qty = Math.round((i.qty + sign * e.qty) * 100) / 100; touched = true; } };
  for (const raw of b.entries) {
    const e = cleanEntry(raw), ex = map.get(e.id);
    if (!c.isOwner && ex && (e.del || e.amount !== ex.amount || e.type !== ex.type)) throw new HttpError(403, "Only the shop owner can edit or delete entries.");
    if (ex) move(ex, 1);
    if (e.del) { map.delete(e.id); continue; }
    const fin = !c.isOwner && ex ? { ...ex, paid: e.paid } : { ...e, by: ex ? ex.by : c.u.name || (c.isOwner ? "Owner" : "Staff") };
    move(fin, -1);
    map.set(fin.id, fin);
  }
  const next = [...map.values()].sort((a, d) => d.ts - a.ts).slice(0, 10000);
  await es.setJSON(c.shop, next);
  if (touched) await ss.setJSON(c.shop, [...sm.values()]);
  await markActive(c.shop);
  await track("entries", c.shop, {}, { evt: false, n: b.entries.length });
  return json({ ok: true, count: next.length });
}

const cleanItem = (i) => {
  if (!i || !/^[\w-]{8,40}$/.test(i.id || "") || !str(i.name, 40)) throw new HttpError(400, "Invalid item");
  return { id: i.id, name: str(i.name, 40), qty: num(i.qty, -1e6, 1e7), cost: num(i.cost || 0, 0, 1e9), price: num(i.price, 0, 1e9), low: num(i.low ?? 5, 0, 1e6) };
};
async function getStock(c) { return json({ items: (await store("stock").get(c.shop, { type: "json" })) || [] }); }
async function saveStock(c, b) {
  ownerOnly(c); needAccess(c);
  if (!Array.isArray(b.items) || !b.items.length || b.items.length > 50) throw new HttpError(400, "Send 1-50 items");
  const ss = store("stock"), m = new Map(((await ss.get(c.shop, { type: "json" })) || []).map((i) => [i.id, i]));
  b.items.map((raw) => cleanItem(raw && raw.keepQty && m.get(raw.id) ? { ...raw, qty: m.get(raw.id).qty } : raw)).forEach((i) => m.set(i.id, i));
  if (m.size > 500) throw new HttpError(400, "Stock list is full (500 items)");
  await ss.setJSON(c.shop, [...m.values()]);
  return json({ ok: true });
}
async function restock(c, b) {
  ownerOnly(c); needAccess(c);
  const ss = store("stock"), list = (await ss.get(c.shop, { type: "json" })) || [], i = list.find((x) => x.id === b.id);
  if (!i) throw new HttpError(404, "Item not found");
  i.qty = Math.round((i.qty + num(b.add, -1e6, 1e6)) * 100) / 100;
  await ss.setJSON(c.shop, list);
  return json({ ok: true });
}
async function removeStock(c, b) {
  ownerOnly(c);
  const ss = store("stock");
  await ss.setJSON(c.shop, ((await ss.get(c.shop, { type: "json" })) || []).filter((i) => i.id !== b.id));
  return json({ ok: true });
}

async function staffList(c) {
  ownerOnly(c);
  const ks = (await store("staff").get(c.shop, { type: "json" })) || [];
  const us = (await Promise.all(ks.map((k) => U().get(k, { type: "json" })))).filter(Boolean);
  return json({ staff: us.map((u) => ({ key: uk(u), name: u.name, position: u.position || "Staff", suspended: !!u.suspended })) });
}
async function staffAdd(c, b) {
  ownerOnly(c); needAccess(c);
  const name = str(b.name, 40).replace(/\s+/g, " "), position = str(b.position, 30);
  if (name.length < 2) throw new HttpError(400, "Enter the staff member's name");
  if (position.length < 2) throw new HttpError(400, "Enter the staff position, e.g. Cashier");
  const ss = store("staff"), list = (await ss.get(c.shop, { type: "json" })) || [];
  if (list.length >= 5) throw new HttpError(400, "You can add up to 5 staff accounts");
  const us = (await Promise.all(list.map((k) => U().get(k, { type: "json" })))).filter(Boolean);
  if (us.some((x) => String(x.name || "").trim().toLowerCase() === name.toLowerCase())) throw new HttpError(409, "A staff member with this name already exists");
  const key = "s_" + randHex(8);
  await U().setJSON(key, { key, role: "staff", owner: c.shop, name, position, shop: c.owner.shop, created: Date.now() });
  list.push(key); await ss.setJSON(c.shop, list);
  await track("staff_added", c.shop, { staff: key });
  return json({ ok: true });
}
async function staffRemove(c, b) {
  ownerOnly(c);
  const key = str(b.key || b.phone, 40), ss = store("staff"), list = (await ss.get(c.shop, { type: "json" })) || [];
  if (!list.includes(key)) throw new HttpError(404, "Staff account not found");
  await U().delete(key);
  await ss.setJSON(c.shop, list.filter((p) => p !== key));
  return json({ ok: true });
}

async function usablePromo(codeRaw, owner) {
  const code = String(codeRaw || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, ""), p = code && (await store("promos").get(code, { type: "json" }));
  if (!p || !p.active) throw new HttpError(400, "Invalid promo code");
  if (p.exp && p.exp < Date.now()) throw new HttpError(400, "This code has expired");
  if (p.max && (p.used || 0) >= p.max) throw new HttpError(400, "This code has been fully used");
  if (await store("promouse").get(code + "." + owner.phone, { type: "json" })) throw new HttpError(400, "You have already used this code");
  return p;
}
async function markPromo(p, owner) {
  p.used = (p.used || 0) + 1;
  await store("promos").setJSON(p.code, p);
  await store("promouse").setJSON(p.code + "." + owner.phone, { at: Date.now() });
  await track("promo_used", owner.phone, { code: p.code });
}
async function promoApply(c, b) {
  ownerOnly(c);
  await rateLimit("promo:" + c.shop, 20, 36e5);
  const p = await usablePromo(b.code, c.owner);
  if (p.type === "days") {
    addDays(c.owner, p.value); await U().setJSON(c.owner.phone, c.owner); await markPromo(p, c.owner);
    return json({ type: "days", value: p.value, user: pub(c.u, c.owner) });
  }
  return json({ type: "percent", value: p.value });
}

async function billingInit(c, b, req) {
  ownerOnly(c);
  if (!env("PAYSTACK_SECRET_KEY")) throw new HttpError(503, "Payments are not set up yet. Please contact support.");
  const p = PLANS[b.plan];
  if (!p) throw new HttpError(400, "Unknown plan");
  let kobo = p.kobo, code = "";
  if (b.code) {
    const pr = await usablePromo(b.code, c.owner);
    if (pr.type !== "percent") throw new HttpError(400, "This code gives free days. Tap Apply to redeem it.");
    kobo = Math.max(5000, Math.round((p.kobo * (100 - pr.value)) / 100)); code = pr.code;
  }
  const ref = "kd_" + uuid().replace(/-/g, "");
  const r = await fetch("https://api.paystack.co/transaction/initialize", {
    method: "POST", headers: { authorization: "Bearer " + env("PAYSTACK_SECRET_KEY"), "content-type": "application/json" },
    body: JSON.stringify({ email: `${c.shop}@kobodesk.ng`, amount: kobo, currency: "NGN", reference: ref, callback_url: (env("SITE_URL").replace(/\/+$/, "") || new URL(req.url).origin) + "/", metadata: { uid: c.shop, plan: b.plan, code } }),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.data) { console.error("paystack initialize failed", r.status, d.message || ""); throw new HttpError(502, "Payment provider unavailable. Try again."); }
  await store("pending").setJSON(ref, { uid: c.shop, plan: b.plan, kobo, code, at: Date.now() });
  return json({ url: d.data.authorization_url });
}
async function applyPayment(ref) {
  if (!env("PAYSTACK_SECRET_KEY")) throw new HttpError(503, "Payments are not set up yet.");
  const pend = ref && /^kd_[a-f0-9]{32}$/.test(ref) && (await store("pending").get(ref, { type: "json" }));
  if (!pend) return null;
  const pays = store("payments");
  if (await pays.get(ref, { type: "json" })) return await U().get(pend.uid, { type: "json" });   // already credited

  // Never trust the redirect or the webhook body alone: ask Paystack, and check status, reference, amount and currency.
  const r = await fetch("https://api.paystack.co/transaction/verify/" + encodeURIComponent(ref), { headers: { authorization: "Bearer " + env("PAYSTACK_SECRET_KEY") } });
  const d = (await r.json().catch(() => ({}))).data;
  if (!r.ok || !d || d.status !== "success" || d.reference !== ref || d.amount !== pend.kobo || d.currency !== "NGN") return null;
  if (!(await U().get(pend.uid, { type: "json" }))) return null;

  // The browser return and Paystack's webhook usually arrive together. Only the one that creates this record may credit the account.
  if (!(await pays.setIfNew(ref, { uid: pend.uid, plan: pend.plan, kobo: pend.kobo, code: pend.code, at: Date.now() }))) return await U().get(pend.uid, { type: "json" });
  try {
    const owner = await U().get(pend.uid, { type: "json" });   // read after claiming, so we edit the freshest copy
    addDays(owner, PLANS[pend.plan].days);
    if (owner.referredBy && !owner.refPaid) {
      owner.refPaid = true;
      const rr = await U().get(owner.referredBy, { type: "json" });
      if (rr) { addDays(rr, 7); rr.refCount = (rr.refCount || 0) + 1; await U().setJSON(rr.phone, rr); await track("referral_reward", rr.phone, { from: owner.phone }); }
    }
    await U().setJSON(owner.phone, owner);
    if (pend.code) { const p = await store("promos").get(pend.code, { type: "json" }); if (p) await markPromo(p, owner); }
    await track("payment", owner.phone, { kobo: pend.kobo, plan: pend.plan, ref });
    return owner;
  } catch (e) {
    await pays.delete(ref).catch(() => {});   // crediting failed: release the claim so Paystack's webhook retry can try again
    throw e;
  }
}
async function billingVerify(c, req) {
  ownerOnly(c);
  const paid = await applyPayment(new URL(req.url).searchParams.get("reference") || "");
  const fresh = await U().get(c.shop, { type: "json" });
  return json({ user: pub(fresh, fresh), verified: !!paid && paid.phone === c.shop });
}
async function webhook(req) {
  if (!env("PAYSTACK_SECRET_KEY")) throw new HttpError(503, "Payments are not set up yet.");
  const raw = await req.text();
  const sig = await hmacHex("SHA-512", env("PAYSTACK_SECRET_KEY"), raw);
  if (!safeEq(sig, req.headers.get("x-paystack-signature") || "")) return json({ error: "Bad signature" }, 401);
  let ev; try { ev = JSON.parse(raw); } catch { return json({ error: "Invalid body" }, 400); }
  // Errors here bubble up as 5xx on purpose: Paystack retries the webhook until we answer 200.
  if (ev && ev.event === "charge.success" && ev.data) await applyPayment(String(ev.data.reference || ""));
  return json({ ok: true });
}

/* ============ daily reminders ============ */

async function runReminders() {
  const wa = !!(env("WHATSAPP_TOKEN") && env("WHATSAPP_PHONE_ID")), push = pushReady();
  if (!wa && !push) { console.log("Reminders skipped: neither WhatsApp nor Web Push is configured"); return { sent: 0, skipped: true }; }
  const t0 = Date.now(), us = store("users"), day = wat(), keys = (await us.list()).blobs.map((b) => b.key);
  let sent = 0, failed = 0;
  for (let i = 0; i < keys.length && Date.now() - t0 < 24000; i += 10) {
    const batch = (await Promise.all(keys.slice(i, i + 10).map((k) => us.get(k, { type: "json" })))).filter((u) => u && u.role !== "staff" && u.remind && !u.suspended && activeUntil(u) > Date.now() && u.lastRem !== day);
    await Promise.all(batch.map(async (u) => {
      try {
        const es = (await store("entries").get(u.phone, { type: "json" })) || [];
        if (es.some((e) => e.date === day)) return;
        let ok = false;
        if (wa) { try { await sendWhatsApp(u.phone, u.shop); ok = true; } catch (e) { console.error("whatsapp reminder failed", u.phone, e.message); } }
        if (push && (await sendPush(u.phone, { title: u.shop + ": close your day", body: "Record today's sales, expenses and debtors before you lock up.", url: "/?action=close", tag: "kd-reminder" }))) ok = true;
        if (!ok) { failed++; return; }
        u.lastRem = day; await us.setJSON(u.phone, u); sent++;
      } catch (e) { failed++; console.error("reminder failed", u.phone, e.message); }
    }));
  }
  if (sent || failed) await track("reminders_sent", "system", { sent, failed }, { n: sent });
  return { sent, failed };
}

/* ============ router ============ */
/* KoboDesk API router. Every request to /api/* lands here. */

const MAX_BODY = 1e6; // 1 MB is far more than any legitimate request

// Public routes (no login needed): handler(body, req)
const PUBLIC = {
  "POST /auth/register": register,
  "POST /auth/login": login,
  "POST /admin/login": login, // same sign-in form for shop owners and the back-office team
  "POST /auth/staff": staffLogin,
  "POST /auth/otp/request": otpRequest,
  "POST /auth/otp/reset": otpReset,
};

// Signed-in routes: handler(ctx, body, req)
const PRIVATE = {
  "GET /me": (c) => me(c),
  "POST /me/settings": (c, b) => settings(c, b),
  "POST /me/reminder-test": (c) => reminderTest(c),
  "GET /entries": (c) => getEntries(c),
  "POST /entries": (c, b) => saveEntries(c, b),
  "GET /stock": (c) => getStock(c),
  "POST /stock": (c, b) => saveStock(c, b),
  "POST /stock/restock": (c, b) => restock(c, b),
  "POST /stock/remove": (c, b) => removeStock(c, b),
  "GET /staff": (c) => staffList(c),
  "POST /staff": (c, b) => staffAdd(c, b),
  "POST /staff/remove": (c, b) => staffRemove(c, b),
  "POST /promo/apply": (c, b) => promoApply(c, b),
  "POST /billing/init": (c, b, req) => billingInit(c, b, req),
  "GET /billing/verify": (c, _b, req) => billingVerify(c, req),
  "POST /push/subscribe": (c, b) => pushSubscribe(c, b),
  "POST /push/unsubscribe": (c, b) => pushUnsubscribe(c, b),
};

async function handle(req) {
  const url = new URL(req.url), m = req.method.toUpperCase();
  const path = url.pathname.replace(/^\/api/, "").replace(/\/+$/, "") || "/";
  const route = m + " " + path;
  try {
    if (route === "GET /health") return json({ ok: true });
    if (route === "GET /push/key") return await pushKey();

    // Paystack calls this. It needs the raw body to check the signature, so it is handled before JSON parsing.
    if (route === "POST /billing/webhook") return await webhook(req);

    if (Number(req.headers.get("content-length") || 0) > MAX_BODY) throw new HttpError(413, "Request too large");
    const b = m === "GET" || m === "HEAD" ? {} : await body(req);

    if (PUBLIC[route]) return await PUBLIC[route](b, req);
    if (path.startsWith("/admin/")) return await adminRoute(req, path.slice(6), m, url, b);
    if (PRIVATE[route]) return await PRIVATE[route](await authed(req), b, req);
    throw new HttpError(404, "Not found");
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.s);
    console.error("api error", route, e);
    return json({ error: "Something went wrong on our side. Please try again." }, 500);
  }
}

/* ============ Netlify wiring: Netlify Blobs is the database ============ */
const blobs = async (ns) => (await import("@netlify/blobs")).getStore({ name: ns, consistency: "strong" });
let ready;
export function setup() {
  return (ready ||= (async () => {
    let push = null;
    try { push = (await import("web-push")).default; } catch {}
    configure({
      push,
      storage: {
        name: "netlify-blobs",
        get: async (ns, k) => (await blobs(ns)).get(k),
        set: async (ns, k, v) => { await (await blobs(ns)).set(k, v); },
        // Write only if the key does not exist yet. Makes sure one Paystack payment is never credited twice.
        setIfNew: async (ns, k, v) => { const r = await (await blobs(ns)).set(k, v, { onlyIfNew: true }); return !(r && r.modified === false); },
        del: async (ns, k) => { await (await blobs(ns)).delete(k); },
        keys: async (ns) => (await (await blobs(ns)).list()).blobs.map((b) => b.key),
      },
    });
  })());
}

/* ============ Netlify entry ============ */
export default async (req) => {
  await setup();
  return handle(req);
};
export const config = { path: "/api/*" };
export { configure, memoryStorage, runReminders, handle };

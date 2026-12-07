import { DAY, PLANS, HttpError, env, store, json, str, wat, activeUntil, track, hashPw, checkPw, signJwt, verifyJwt, randHex } from "./core.mjs";

/* ---------- back-office team: roles and permissions ---------- */
export const ROLES = {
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
export async function teamLogin(idRaw, pw) {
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

export async function adminRoute(req, path, m, url, b) {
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

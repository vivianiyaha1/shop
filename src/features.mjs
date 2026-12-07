import { DAY, PLANS, HttpError, env, store, json, str, num, phoneOf, activeUntil, addDays, pub, uk, track, markActive, rateLimit, ipOf, sendSms, sendWhatsApp, sendPush, hashPw, checkPw, needsRehash, signJwt, randBytes, randHex, randInt, uuid, safeEq, sha256, hmacHex, secret } from "./core.mjs";
import { teamLogin } from "./admin.mjs";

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

export async function register(b, req) {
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
export async function login(b, req) {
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
export async function staffLogin(b, req) {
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
export async function otpRequest(b, req) {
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
export async function otpReset(b) {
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

export async function me(c) {
  if (c.isOwner) await ensureRef(c.owner);
  return json({ user: pub(c.u, c.owner), ref: { count: c.owner.refCount || 0 } });
}
export async function settings(c, b) {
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
export async function reminderTest(c) {
  ownerOnly(c);
  let ok = false, err = null;
  try { await sendWhatsApp(c.owner.phone, c.owner.shop); ok = true; } catch (e) { err = e; }
  if (await sendPush(c.owner.phone, { title: c.owner.shop + ": test reminder", body: "Push notifications are working.", url: "/?action=close", tag: "kd-test" })) ok = true;
  if (!ok) throw err || new HttpError(400, "No reminder channel is set up yet.");
  return json({ ok: true });
}

// ---- Web Push subscriptions
export async function pushKey() { return json({ key: env("VAPID_PUBLIC_KEY") && env("VAPID_PRIVATE_KEY") ? env("VAPID_PUBLIC_KEY") : "" }); }
export async function pushSubscribe(c, b) {
  ownerOnly(c);
  const s = b.subscription;
  if (!pushReady()) throw new HttpError(503, "Push notifications are not set up on the server yet.");
  if (!s || typeof s.endpoint !== "string" || !s.endpoint.startsWith("https://") || !s.keys || !s.keys.p256dh || !s.keys.auth) throw new HttpError(400, "Invalid subscription");
  const ps = store("push"), list = ((await ps.get(c.owner.phone, { type: "json" })) || []).filter((x) => x.endpoint !== s.endpoint);
  list.push({ endpoint: s.endpoint.slice(0, 600), keys: { p256dh: str(s.keys.p256dh, 200), auth: str(s.keys.auth, 100) } });
  await ps.setJSON(c.owner.phone, list.slice(-5));
  return json({ ok: true });
}
export async function pushUnsubscribe(c, b) {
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
export async function getEntries(c) {
  needAccess(c);
  return json({ entries: (await store("entries").get(c.shop, { type: "json" })) || [], user: pub(c.u, c.owner) });
}
export async function saveEntries(c, b) {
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
export async function getStock(c) { return json({ items: (await store("stock").get(c.shop, { type: "json" })) || [] }); }
export async function saveStock(c, b) {
  ownerOnly(c); needAccess(c);
  if (!Array.isArray(b.items) || !b.items.length || b.items.length > 50) throw new HttpError(400, "Send 1-50 items");
  const ss = store("stock"), m = new Map(((await ss.get(c.shop, { type: "json" })) || []).map((i) => [i.id, i]));
  b.items.map((raw) => cleanItem(raw && raw.keepQty && m.get(raw.id) ? { ...raw, qty: m.get(raw.id).qty } : raw)).forEach((i) => m.set(i.id, i));
  if (m.size > 500) throw new HttpError(400, "Stock list is full (500 items)");
  await ss.setJSON(c.shop, [...m.values()]);
  return json({ ok: true });
}
export async function restock(c, b) {
  ownerOnly(c); needAccess(c);
  const ss = store("stock"), list = (await ss.get(c.shop, { type: "json" })) || [], i = list.find((x) => x.id === b.id);
  if (!i) throw new HttpError(404, "Item not found");
  i.qty = Math.round((i.qty + num(b.add, -1e6, 1e6)) * 100) / 100;
  await ss.setJSON(c.shop, list);
  return json({ ok: true });
}
export async function removeStock(c, b) {
  ownerOnly(c);
  const ss = store("stock");
  await ss.setJSON(c.shop, ((await ss.get(c.shop, { type: "json" })) || []).filter((i) => i.id !== b.id));
  return json({ ok: true });
}

export async function staffList(c) {
  ownerOnly(c);
  const ks = (await store("staff").get(c.shop, { type: "json" })) || [];
  const us = (await Promise.all(ks.map((k) => U().get(k, { type: "json" })))).filter(Boolean);
  return json({ staff: us.map((u) => ({ key: uk(u), name: u.name, position: u.position || "Staff", suspended: !!u.suspended })) });
}
export async function staffAdd(c, b) {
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
export async function staffRemove(c, b) {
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
export async function promoApply(c, b) {
  ownerOnly(c);
  await rateLimit("promo:" + c.shop, 20, 36e5);
  const p = await usablePromo(b.code, c.owner);
  if (p.type === "days") {
    addDays(c.owner, p.value); await U().setJSON(c.owner.phone, c.owner); await markPromo(p, c.owner);
    return json({ type: "days", value: p.value, user: pub(c.u, c.owner) });
  }
  return json({ type: "percent", value: p.value });
}

export async function billingInit(c, b, req) {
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
export async function billingVerify(c, req) {
  ownerOnly(c);
  const paid = await applyPayment(new URL(req.url).searchParams.get("reference") || "");
  const fresh = await U().get(c.shop, { type: "json" });
  return json({ user: pub(fresh, fresh), verified: !!paid && paid.phone === c.shop });
}
export async function webhook(req) {
  if (!env("PAYSTACK_SECRET_KEY")) throw new HttpError(503, "Payments are not set up yet.");
  const raw = await req.text();
  const sig = await hmacHex("SHA-512", env("PAYSTACK_SECRET_KEY"), raw);
  if (!safeEq(sig, req.headers.get("x-paystack-signature") || "")) return json({ error: "Bad signature" }, 401);
  let ev; try { ev = JSON.parse(raw); } catch { return json({ error: "Invalid body" }, 400); }
  // Errors here bubble up as 5xx on purpose: Paystack retries the webhook until we answer 200.
  if (ev && ev.event === "charge.success" && ev.data) await applyPayment(String(ev.data.reference || ""));
  return json({ ok: true });
}

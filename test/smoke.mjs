/* Offline end-to-end test: runs the real API with in-memory storage and a fake Paystack. Run:  npm test */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { configure, memoryStorage, DAY } from "../src/core.mjs";
import { handle } from "../src/api.mjs";

const KEY = "sk_test_unit";
/* Storage with realistic latency. Without it everything resolves in one tick and concurrent requests never interleave,
   which would hide race conditions. NO_ATOMIC=1 removes the atomic write: the "credited ONCE" check below must then FAIL. */
const base = memoryStorage(), lag = () => new Promise((r) => setTimeout(r, 2));
const storage = { name: "memory+latency", get: async (...a) => (await lag(), base.get(...a)), set: async (...a) => (await lag(), base.set(...a)), del: async (...a) => (await lag(), base.del(...a)), keys: async (...a) => (await lag(), base.keys(...a)) };
if (!process.env.NO_ATOMIC) storage.setIfNew = async (...a) => (await lag(), base.setIfNew(...a));
configure({ env: { PAYSTACK_SECRET_KEY: KEY, ADMIN_PASSWORD: "A-long-test-password-1", JWT_SECRET: "x".repeat(64), SITE_URL: "https://shop.test" }, storage });

/* ---- fake Paystack ---- */
const paystack = { inits: [], verifies: 0, paid: new Set(), amountOverride: null };
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, o = {}) => {
  url = String(url);
  const reply = (d, s = 200) => new Response(JSON.stringify(d), { status: s });
  if (!url.startsWith("https://api.paystack.co")) return realFetch(url, o);
  assert.equal(o.headers.authorization, "Bearer " + KEY, "Paystack secret key must be sent");
  if (url.endsWith("/transaction/initialize")) {
    const b = JSON.parse(o.body); paystack.inits.push(b);
    return reply({ status: true, data: { authorization_url: "https://checkout.paystack.com/" + b.reference, reference: b.reference } });
  }
  if (url.includes("/transaction/verify/")) {
    paystack.verifies++; const ref = decodeURIComponent(url.split("/verify/")[1]), init = paystack.inits.find((i) => i.reference === ref);
    if (!init) return reply({ status: false, message: "Transaction reference not found" }, 400);
    return reply({ status: true, data: { status: paystack.paid.has(ref) ? "success" : "abandoned", reference: ref, amount: paystack.amountOverride ?? init.amount, currency: "NGN" } });
  }
  return reply({ status: false }, 404);
};

const call = async (method, path, body, token, extra = {}) => {
  const r = await handle(new Request("https://shop.test/api" + path, { method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}), ...extra }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) }));
  return { s: r.status, d: await r.json().catch(() => null) };
};
let n = 0; const ok = (name) => console.log("  ✓ " + name) || n++;

/* ---- basics ---- */
assert.equal((await call("GET", "/health")).s, 200); ok("health");
assert.equal((await call("GET", "/nope")).s, 404); ok("unknown route -> JSON 404");
assert.equal((await call("GET", "/me")).s, 401); ok("protected route needs login");

const at = (await call("POST", "/admin/login", { phone: "admin", password: "A-long-test-password-1" })).d.token;

/* ---- owner signs up, records data ---- */
let r = await call("POST", "/auth/register", { phone: "08031234567", shop: "Mama Ngozi Stores", password: "secret12" });
assert.equal(r.s, 201); const tok = r.d.token, shopId = r.d.user.phone; ok("register (14-day trial)");
assert.equal((await call("POST", "/auth/login", { phone: "08031234567", password: "wrong!!" })).s, 401); ok("wrong password rejected");
r = await call("POST", "/auth/login", { phone: "08031234567", password: "secret12" }); assert.equal(r.s, 200); ok("login");
r = await call("POST", "/entries", { entries: [{ id: "entry-0001", type: "sale", amount: 5000, date: "2026-12-07", ts: Date.now() }] }, tok); assert.equal(r.s, 200);
r = await call("GET", "/entries", undefined, tok); assert.equal(r.d.entries.length, 1); ok("save + read entries");
r = await call("POST", "/stock", { items: [{ id: "item-00001", name: "Rice 50kg", qty: 10, cost: 60000, price: 70000 }] }, tok); assert.equal(r.s, 200);
r = await call("POST", "/staff", { name: "Tunde", position: "Cashier" }, tok); assert.equal(r.s, 200);
r = await call("POST", "/auth/staff", { shopPhone: "08031234567", name: "tunde" }); assert.equal(r.s, 200); ok("stock + staff + staff login");

/* ---- Paystack: initialize ---- */
const before = (await call("GET", "/me", undefined, tok)).d.user;
r = await call("POST", "/billing/init", { plan: "monthly" }, tok); assert.equal(r.s, 200); assert.match(r.d.url, /^https:\/\/checkout\.paystack\.com\/kd_/);
const init = paystack.inits[0], ref = init.reference;
assert.equal(init.amount, 150000); assert.equal(init.currency, "NGN"); assert.equal(init.callback_url, "https://shop.test/"); ok("initialize: ₦1,500 monthly, correct callback");
assert.equal((await call("POST", "/billing/init", { plan: "bogus" }, tok)).s, 400); ok("unknown plan rejected");

/* ---- Paystack: unpaid / tampered ---- */
r = await call("GET", "/billing/verify?reference=" + ref, undefined, tok); assert.equal(r.d.verified, false); ok("unpaid transaction is not credited");
paystack.paid.add(ref); paystack.amountOverride = 100;
r = await call("GET", "/billing/verify?reference=" + ref, undefined, tok); assert.equal(r.d.verified, false); ok("wrong amount is not credited");
paystack.amountOverride = null;

/* ---- Paystack: webhook security ---- */
const evt = JSON.stringify({ event: "charge.success", data: { reference: ref } });
assert.equal((await call("POST", "/billing/webhook", evt, null, { "x-paystack-signature": "deadbeef" })).s, 401); ok("webhook: bad signature rejected");
assert.equal((await call("POST", "/billing/webhook", evt)).s, 401); ok("webhook: missing signature rejected");

/* ---- Paystack: browser return + webhook at the same instant => credited exactly once ---- */
const sig = createHmac("sha512", KEY).update(evt).digest("hex");
const race = await Promise.all([
  call("GET", "/billing/verify?reference=" + ref, undefined, tok),
  call("POST", "/billing/webhook", evt, null, { "x-paystack-signature": sig }),
  call("POST", "/billing/webhook", evt, null, { "x-paystack-signature": sig }),
  call("GET", "/billing/verify?reference=" + ref, undefined, tok),
]);
assert.ok(race.every((x) => x.s === 200));
const after = (await call("GET", "/me", undefined, tok)).d.user;
const gained = Math.round((after.paidUntil - Math.max(Date.now(), before.trialEnds)) / DAY);
assert.ok(gained >= 29 && gained <= 30, "expected one 30-day credit, got " + gained + " days");
// A double-apply can hide in the days total (both copies write the same record), but it still runs the side effects twice:
// referral rewards, promo use, revenue stats. Every apply logs a "payment" event, so count those.
const applied = (await call("GET", "/admin/activity", undefined, at)).d.events.filter((e) => e.kind === "payment" && e.ref === ref).length;
assert.equal(applied, 1, "payment was applied " + applied + " times"); ok("concurrent verify + webhooks apply the payment exactly ONCE");
await call("POST", "/billing/webhook", evt, null, { "x-paystack-signature": sig });
assert.equal((await call("GET", "/me", undefined, tok)).d.user.paidUntil, after.paidUntil); ok("replayed webhook does nothing");
assert.equal((await call("POST", "/billing/webhook", "not json", null, { "x-paystack-signature": createHmac("sha512", KEY).update("not json").digest("hex") })).s, 400); ok("webhook: garbage body -> 400");

/* ---- admin security ---- */
assert.equal((await call("POST", "/admin/login", { phone: "admin", password: "Admin@KoboDesk1" })).s, 401); ok("old default admin password no longer works");
assert.equal((await call("POST", "/admin/login", { phone: "support1", password: "Support@KoboDesk1" })).s, 401); ok("old default support password no longer works");
r = await call("POST", "/admin/login", { phone: "admin", password: "A-long-test-password-1" }); assert.equal(r.s, 200); assert.ok(r.d.token); ok("admin login with ADMIN_PASSWORD");
assert.equal((await call("GET", "/admin/overview", undefined, tok)).s, 403); ok("shop owner cannot open admin API");
r = await call("GET", "/admin/overview", undefined, at); assert.equal(r.s, 200);
assert.equal(r.d.metrics.shops, 1); assert.equal(r.d.metrics.revenue, 150000); assert.equal(r.d.config.paystack, true); assert.equal(r.d.config.paystackLive, false); ok("admin overview: 1 shop, ₦1,500 revenue, sees test-mode key");
r = await call("GET", "/admin/payments", undefined, at); assert.equal(r.d.payments.length, 1); ok("admin payments list");

console.log(`\n${n} checks passed`);

/* KoboDesk API router. Every request to /api/* lands here. */
import { HttpError, json, body, authed } from "./core.mjs";
import * as F from "./features.mjs";
import { adminRoute } from "./admin.mjs";

const MAX_BODY = 1e6; // 1 MB is far more than any legitimate request

// Public routes (no login needed): handler(body, req)
const PUBLIC = {
  "POST /auth/register": F.register,
  "POST /auth/login": F.login,
  "POST /admin/login": F.login, // same sign-in form for shop owners and the back-office team
  "POST /auth/staff": F.staffLogin,
  "POST /auth/otp/request": F.otpRequest,
  "POST /auth/otp/reset": F.otpReset,
};

// Signed-in routes: handler(ctx, body, req)
const PRIVATE = {
  "GET /me": (c) => F.me(c),
  "POST /me/settings": (c, b) => F.settings(c, b),
  "POST /me/reminder-test": (c) => F.reminderTest(c),
  "GET /entries": (c) => F.getEntries(c),
  "POST /entries": (c, b) => F.saveEntries(c, b),
  "GET /stock": (c) => F.getStock(c),
  "POST /stock": (c, b) => F.saveStock(c, b),
  "POST /stock/restock": (c, b) => F.restock(c, b),
  "POST /stock/remove": (c, b) => F.removeStock(c, b),
  "GET /staff": (c) => F.staffList(c),
  "POST /staff": (c, b) => F.staffAdd(c, b),
  "POST /staff/remove": (c, b) => F.staffRemove(c, b),
  "POST /promo/apply": (c, b) => F.promoApply(c, b),
  "POST /billing/init": (c, b, req) => F.billingInit(c, b, req),
  "GET /billing/verify": (c, _b, req) => F.billingVerify(c, req),
  "POST /push/subscribe": (c, b) => F.pushSubscribe(c, b),
  "POST /push/unsubscribe": (c, b) => F.pushUnsubscribe(c, b),
};

export async function handle(req) {
  const url = new URL(req.url), m = req.method.toUpperCase();
  const path = url.pathname.replace(/^\/api/, "").replace(/\/+$/, "") || "/";
  const route = m + " " + path;
  try {
    if (route === "GET /health") return json({ ok: true });
    if (route === "GET /push/key") return await F.pushKey();

    // Paystack calls this. It needs the raw body to check the signature, so it is handled before JSON parsing.
    if (route === "POST /billing/webhook") return await F.webhook(req);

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

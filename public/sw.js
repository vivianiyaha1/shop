/* KoboDesk service worker: offline cache, Background Sync, Periodic Sync, Push, Widgets */
const C = "kd-v5";
const SHELL = ["/", "/styles.css", "/app.js", "/manifest.json", "/icon.svg", "/icon-192.png", "/icon-512.png", "/widgets/today.json"];

/* ---------- tiny IndexedDB key-value helper (the page mirrors auth, queue and summary here) ---------- */
const kv = (mode, key, val) => new Promise((res, rej) => {
  const r = indexedDB.open("kd-bg", 1);
  r.onupgradeneeded = () => r.result.createObjectStore("kv");
  r.onerror = () => rej(r.error);
  r.onsuccess = () => {
    const db = r.result, tx = db.transaction("kv", mode === "get" ? "readonly" : "readwrite"), s = tx.objectStore("kv");
    const q = mode === "get" ? s.get(key) : s.put(val, key);
    tx.oncomplete = () => { db.close(); res(mode === "get" ? q.result : true); };
    tx.onerror = () => { db.close(); rej(tx.error); };
  };
});
const ngn = (n) => "₦" + Math.round(n || 0).toLocaleString("en-NG");
const wat = () => new Date(Date.now() + 36e5).toISOString().slice(0, 10);
const tellClients = async (msg) => { for (const c of await self.clients.matchAll({ type: "window", includeUncontrolled: true })) c.postMessage(msg); };

/* ---------- install / activate ---------- */
self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(C).then((c) => Promise.all(SHELL.map((u) => c.add(u).catch(() => {})))));
  self.skipWaiting();
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((x) => x !== C).map((x) => caches.delete(x)))));
  self.clients.claim();
});

/* ---------- offline support: images/icons cache-first, everything else network-first (4s) with cache fallback ---------- */
const timeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);
self.addEventListener("fetch", (e) => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== "GET" || u.origin !== location.origin || u.pathname.startsWith("/api") || u.pathname.startsWith("/.well-known")) return;
  const keep = (x) => { if (x.ok) { const cp = x.clone(); caches.open(C).then((c) => c.put(r, cp)); } return x; };
  if (r.destination === "image") {
    e.respondWith(caches.match(r).then((m) => m || fetch(r).then(keep)));
    return;
  }
  e.respondWith(
    timeout(fetch(r), r.mode === "navigate" || /\.(js|css)$/.test(u.pathname) ? 4000 : 15000).then(keep)
      .catch(() => caches.match(r).then((m) => m || (r.mode === "navigate" ? caches.match("/") : Response.error())))
  );
});

/* ---------- Background Sync: push queued entries when the connection returns, even if the app is closed ---------- */
self.addEventListener("sync", (e) => { if (e.tag === "kd-sync") e.waitUntil(flushQueue()); });
async function flushQueue() {
  const a = await kv("get", "auth");
  if (!a || !a.token || !a.queue || !a.queue.length) return;
  let q = a.queue.slice();
  while (q.length) {
    const b = q.slice(0, 100);
    const r = await fetch("/api/entries", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + a.token }, body: JSON.stringify({ entries: b }) });
    if (r.status >= 400 && r.status < 500) return;          // login expired / trial ended: let the open app deal with it
    if (!r.ok) throw new Error("server error, retry later"); // throwing makes the browser retry the sync
    q = q.slice(b.length);
    await kv("put", "auth", { ...a, queue: q });
  }
  await tellClients({ type: "kd-synced" });
}

/* ---------- Periodic Background Sync: refresh numbers so the app and widget show fresh data instantly ---------- */
self.addEventListener("periodicsync", (e) => { if (e.tag === "kd-daily") e.waitUntil(refreshSummary()); });
async function refreshSummary() {
  const a = await kv("get", "auth");
  if (!a || !a.token) return;
  const r = await fetch("/api/entries", { headers: { authorization: "Bearer " + a.token } });
  if (!r.ok) return;
  const d = await r.json(), all = (d.entries || []).filter((x) => !x.del), day = wat();
  let s = 0, ex = 0, n = 0;
  all.forEach((x) => { if (x.date !== day) return; n++; if (x.type === "expense") ex += x.amount; else if (x.type === "sale" || (x.type === "debt" && x.paid)) s += x.amount; });
  const owing = all.filter((x) => x.type === "debt" && !x.paid);
  const prev = (await kv("get", "summary")) || {};
  await kv("put", "summary", { ...prev, date: day, net: s - ex, sales: s, exp: ex, owed: owing.reduce((t, x) => t + x.amount, 0), debtors: owing.length, count: n, ts: Date.now() });
  await updateWidget();
  await tellClients({ type: "kd-synced" });
}

/* ---------- Push notifications ---------- */
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || "KoboDesk", {
    body: d.body || "Time to close your shop for today.", icon: "/icon-192.png", tag: d.tag || "kd-reminder", data: { url: d.url || "/?action=close" },
  }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || "/";
  e.waitUntil((async () => {
    for (const c of await self.clients.matchAll({ type: "window", includeUncontrolled: true })) {
      if ("focus" in c) { await c.focus(); try { await c.navigate(url); } catch {} return; }
    }
    return self.clients.openWindow(url);
  })());
});

/* ---------- Windows Widgets board ("Today's profit") ---------- */
const WTAG = "kd-today";
async function updateWidget() {
  if (!self.widgets) return;
  const s = (await kv("get", "summary")) || {};
  const tpl = await (await fetch("/widgets/today.json")).text();
  const data = { shop: s.shop || "KoboDesk", net: ngn(s.net), sales: ngn(s.sales), exp: ngn(s.exp), owed: ngn(s.owed), debtors: s.debtors || 0, hint: s.shop ? "Updated " + new Date(s.ts || Date.now()).toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit" }) : "Open KoboDesk and log in" };
  await self.widgets.updateByTag(WTAG, { template: tpl, data: JSON.stringify(data) });
}
self.addEventListener("widgetinstall", (e) => e.waitUntil(updateWidget()));
self.addEventListener("widgetresume", (e) => e.waitUntil(updateWidget()));
self.addEventListener("widgetclick", (e) => { if (e.action === "sale") e.waitUntil(self.clients.openWindow("/?action=sale")); else e.waitUntil(self.clients.openWindow("/")); });
self.addEventListener("widgetuninstall", () => {});

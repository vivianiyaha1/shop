import { env, store, wat, activeUntil, sendWhatsApp, sendPush, pushReady, track } from "./core.mjs";

export async function runReminders() {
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

/* Netlify wiring: Netlify Blobs as the database, plus optional Web Push. Shared by every function. */
import { getStore } from "@netlify/blobs";
import { configure } from "./core.mjs";

const blobs = (ns) => getStore({ name: ns, consistency: "strong" });
let ready;

export function setup() {
  return (ready ||= (async () => {
    let push = null;
    try { push = (await import("web-push")).default; } catch {}
    configure({
      push,
      storage: {
        name: "netlify-blobs",
        get: (ns, k) => blobs(ns).get(k),
        set: async (ns, k, v) => { await blobs(ns).set(k, v); },
        // Write only if the key does not exist yet. Used so one Paystack payment can never be credited twice.
        setIfNew: async (ns, k, v) => { const r = await blobs(ns).set(k, v, { onlyIfNew: true }); return !(r && r.modified === false); },
        del: async (ns, k) => { await blobs(ns).delete(k); },
        keys: async (ns) => (await blobs(ns).list()).blobs.map((b) => b.key),
      },
    });
  })());
}

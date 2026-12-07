# KoboDesk on Netlify

Static site in `public/`, backend in `netlify/functions/` (one `/api` function + a daily reminder job), data in **Netlify Blobs** (built in, nothing to set up), payments by **Paystack**.

## Deploy

1. Push this folder to a GitHub repo and **Add new site > Import an existing project** in Netlify. (Don't drag-and-drop the folder: that skips installing the functions' dependencies.) Or from a terminal: `npm i -g netlify-cli && netlify deploy --prod`.
2. **Site configuration > Environment variables**: add everything marked REQUIRED in `.env.example`. Deploy again after changing any variable.
3. Open `https://YOUR-SITE/admin`, sign in as `admin` with your `ADMIN_PASSWORD`.

## Paystack setup

1. Paystack dashboard > **Settings > API Keys & Webhooks**. Copy the **secret** key into `PAYSTACK_SECRET_KEY`.
2. In the same page set the **Webhook URL** to `https://YOUR-SITE/api/billing/webhook`. Test and Live modes have separate webhook URLs and keys: set both.
3. Test first with a `sk_test_` key and Paystack's test cards. Check that after paying you land back on the app with "Payment received" and the admin **Payments** tab shows it.
4. To launch, switch `PAYSTACK_SECRET_KEY` to your `sk_live_` key (your Paystack business must be activated), redeploy, and make one real ₦50+ payment yourself.

How a payment is protected: the amount, currency and reference are re-checked against Paystack's own API (never trusted from the browser), the webhook is HMAC-SHA512 signed, and an atomic write guarantees one payment is credited exactly once even when the browser return and the webhook arrive together.

## Launch checklist

- [ ] `PAYSTACK_SECRET_KEY` is `sk_live_...` (admin Overview `config.paystackLive` is true)
- [ ] Webhook URL set on Paystack (Live mode)
- [ ] `ADMIN_PASSWORD`, `JWT_SECRET`, `SITE_URL` set
- [ ] Signed in at `/admin`, enabled team accounts you need (Team tab > Reset password for each; they ship disabled)
- [ ] Made one real payment and refunded it from the admin Payments tab
- [ ] Optional: `TERMII_API_KEY` (SMS password reset is off without it), WhatsApp / VAPID keys (reminders)
- [ ] If you use a custom domain, update `public/.well-known/web-app-origin-association` and `SITE_URL`

## Local development and tests

`npm install`, then `npm test` (offline end-to-end test with a fake Paystack, no keys needed). `npm run dev` runs the real site with Netlify CLI (copy `.env.example` to `.env`).

## Notes

- Daily reminders run at 17:30 UTC (6:30 PM Nigeria) as a Netlify scheduled function, on production deploys only.
- Admin team accounts: there are no default passwords. `admin` uses `ADMIN_PASSWORD`; the other seeded roles stay disabled with random passwords until the administrator sets one.

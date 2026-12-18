# Tall Timbers General Store – Charges

A phone-friendly web app for billing property managers when their guests shop at the store.

- **Property managers**: save each manager's name, company and email.
- **New charge**: pick the manager, enter the amount, guest name, house, what they bought, and snap a receipt photo.
- **Send**: one tap opens your phone's Mail app with the manager's email, subject and an itemized message (including your payment link) already filled in. Or use **Share with receipt photo** to attach the picture.
- **Charges list**: see what's outstanding per manager, and mark charges paid.
- **Logins**: email + password. The first person to open the app creates the admin account; the admin adds staff logins under **Settings → Staff logins**. There's no public sign-up.
- **Install on your phone**: open the site in Safari (iPhone) or Chrome (Android) → Share / menu → **Add to Home Screen**.

## How it's built

| Piece | Cloudflare service | Name |
|---|---|---|
| App + API | Worker | `tall-timbers-charges` |
| Data (users, managers, charges) | D1 database | `tall-timbers-charges` |
| Receipt photos | R2 bucket | `tall-timbers-receipts` |
| Web address | Custom domain | `invoices.talltimbersgeneralstore.com` |

- `public/` – the web app (HTML/CSS/JS, installable as a phone app); bundled into the Worker at build time by `scripts/build-assets.js`
- `src/worker.js` – the API: logins/sessions, managers, charges, receipts, settings, staff accounts
- `schema.sql` – database tables (already applied to the production D1 database)
- `wrangler.jsonc` – Cloudflare config

Passwords are stored as salted PBKDF2-SHA256 hashes. Sessions use an HttpOnly, Secure cookie that lasts 30 days. After 8 failed logins, that email is locked out for 15 minutes.

## Deploying

**Before the first deploy:** `talltimbersgeneralstore.com` must be a site (zone) in the same Cloudflare account. Cloudflare dashboard → *Add a site* → change the nameservers at your registrar to Cloudflare's. If your current website is hosted elsewhere, Cloudflare imports its DNS records, so it keeps working. The app only uses the `invoices.` subdomain.

**Option A – auto-deploy from GitHub (recommended):**
Cloudflare dashboard → *Workers & Pages* → *Create* → *Import a repository* → pick this repo.
Build command: *(none)*, Deploy command: `npx wrangler deploy`. Every push to the production branch redeploys.

**Option B – from a computer:**
```
npm install
npx wrangler login
npx wrangler deploy
```

Then open https://invoices.talltimbersgeneralstore.com and create the admin account. **Do this right away**: until the admin account exists, whoever opens the site first gets to create it.

## Local development
```
npm install
npm run db:init:local
npm run dev        # http://localhost:8787
```

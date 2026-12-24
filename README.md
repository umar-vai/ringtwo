# Ring Hut BD

Storefront and order system for [ringhutbd.com](https://ringhutbd.com): Turkish style 925 sterling silver rings for men, priced in BDT, Cash on Delivery.

Stack: Astro (server rendered) on Cloudflare Workers, Hono for `/api`, D1 with Drizzle, R2 for product photos, Vitest.

## Setup

Requires Node 22.23 or newer.

```bash
npm install
cp .dev.vars.example .dev.vars   # then fill in the two secrets (see comments in the file)
npm run db:reset:local           # create local D1, apply migrations, load sample data
npm run dev                      # http://localhost:4321
```

On Windows PowerShell use `npm.cmd` / `npx.cmd` if script execution is disabled.

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Local dev server on the real Workers runtime, with local D1 and R2 |
| `npm test` | Unit tests and D1 tests (orders, stock, idempotency) |
| `npm run check` | Type checks |
| `npm run build` | Production build |
| `npm run db:generate` | Create a migration after editing `src/db/schema.ts` |
| `npm run db:migrate:local` | Apply migrations to the local database |
| `npm run db:reset:local` | Wipe local database and reload sample data |

## Real catalogue

`scripts/import-qa-catalog.mjs` reads the old QA catalogue (remote D1 and R2, read only), resizes every photo to 400/800/1200 px WebP and writes `local-data/import/` (git ignored), including `report.json` with sizes and stock that need a human decision.

```bash
node scripts/import-qa-catalog.mjs build
node scripts/import-qa-catalog.mjs load --local
node scripts/import-qa-catalog.mjs load --remote --env staging
```

## Admin

`/admin` (orders, products, stock, delivery fees). Locally it opens without sign-in when `.dev.vars` has `ADMIN_DEV_BYPASS=1`. Elsewhere it requires Cloudflare Access: set `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` and `ADMIN_EMAILS` in the wrangler config.

## Sales receipts and offline orders

Admin: `/admin/receipts` offers **Website** and **Offline** invoice tabs. Confirmed
orders on the new shop automatically receive a unique sequential number
(`RH-INV-000001`, `RH-INV-000002`, ...). Legacy WooCommerce orders keep their
historical references and are **not** silently re-invoiced.

Staff can use **New offline sale** to choose a current ring size, enter customer
and sales channel (WhatsApp, Messenger, phone, or walk-in), and optionally set a
lower negotiated total. The entire confirmed offline order, size-level stock
decrement and invoice issuance are atomic in one D1 batch. Repeated submissions
with the same key cannot take stock twice. Normal manual orders can still be
entered as pending through `/admin/orders/new`.

Each invoice prints as A4 HTML (browser **Print / Save PDF**). It is **not a
money-received receipt** until a staff member explicitly records a verified
payment. Separate append-only cash collection/refund events, with DB-enforced
balance limits, determine **unpaid**, **partially paid** and **paid**.

Database migration: `db/migrations/0013_sales_invoices.sql`. Before any
production migration, take a verified D1 backup and restore it in isolation.
Release only after D1/stock race, authentication, print, cancellation and
customer encryption checks pass. Existing invoices are backfilled only for
new-platform orders with an actual confirmation event.

## Released receipts feature (12 Nov 2026, Asia/Dhaka)

Merged [PR #1](https://github.com/umar-vai/ringtwo/pull/1), commit
[`e659861d`](https://github.com/umar-vai/ringtwo/commit/e659861d4e6104253f0d2eecfd0a05ea058ee73a).
The [main CI and staging deployment](https://github.com/umar-vai/ringtwo/actions/runs/43105089698)
passed 123/123 tests, TypeScript checking, Astro build, staging D1 migration and
preview health. The gated [production deployment](https://github.com/umar-vai/ringtwo/actions/runs/43106142881)
completed, and an independent [live smoke check](https://github.com/umar-vai/ringtwo/actions/runs/43106640123)
confirmed the store responds 200 and unauthenticated admin receipts/orders
routes are redirected to Cloudflare Access (302).

Production D1 has migration `0013_sales_invoices.sql`. Its initial reconciliation
found 3 invoices for 3 confirmed events, with no duplicate/mismatched invoices,
negative stock, or orphan confirmations. Existing orders remained at 8. No
payments were automatically marked collected. Cloudflare Time Travel bookmarks
were captured before deployment; **a downloaded backup and separate restore
drill were not completed**, so restoration remains an operational check. A
staff-authenticated visual/print/payment acceptance walkthrough is also still
required; CI plus unauthenticated HTTP checks do not prove those interactions.

One-time dispatch/smoke workflows were created only on a disposable release
branch, then removed from that branch. The standard manually confirmed
`deploy-production.yml` on `main` was not changed. Do not auto-mark COD orders
as paid; staff must record actual collection.

## Deploying from GitHub

No laptop is needed. GitHub Actions does it with two repository secrets (Settings → Secrets and variables → Actions): `CLOUDFLARE_API_TOKEN` (a Cloudflare API token from the "Edit Cloudflare Workers" template plus D1 Edit) and `CLOUDFLARE_ACCOUNT_ID`.

- **Preview:** every push to `main` that passes the checks (types, tests, build) is deployed to https://preview.ringhutbd.com, migrations first. Workflow `.github/workflows/ci.yml`.
- **Production:** only by hand. Actions → **Deploy production** → Run workflow, type `deploy production`. It runs the checks again, applies production migrations, deploys, and checks the admin still asks for sign in. Workflow `.github/workflows/deploy-production.yml`. Check the change on preview first.

Cloudflare secrets (`wrangler secret put …`) are never in GitHub; set them from a computer logged in to Cloudflare. The manual commands below still work.

## Meta catalog feed

`https://ringhutbd.com/feed/meta.xml` lists every size of every active ring (id = size id, the same id the Pixel sends), with price and stock. In Commerce Manager add it as a scheduled feed, hourly. It cannot be edited by hand; change products in the admin and the feed follows.

## New Year 2027 campaign

`/new-year-2027` is a stand-alone Bangla campaign page with its own look; the yellow banner above the home page header links to it. Staff run both from `/admin/new-year`: page and banner on or off, last banner day, texts, percentages, dates and rings (saved in `settings` as `new_year_2027`). Prices, sizes and stock always come from the catalogue. Buying uses the normal cart and checkout. `campaign_picks` counts which rings visitors took to WhatsApp or checkout, without personal details. The coupon and member percentages are text only: create the codes in Coupons.

## Logo film

The logo is a 7.6 second film in 3D metal: it melts into its ring, the ring spins, a drop falls, the ring lands and silver runs back into the letters. It plays over the still logo in the header, the footer, the New Year page (`LogoFilm.astro`) and the first home page slide (`HeroSlider.astro`).

- The page always loads the still logo first. The film is fetched after the page has loaded, at low priority, and is shown only while it really plays. If it fails, is refused, or the visitor has reduced motion, data saver or 2G, the still logo stays (`src/client/film.ts`).
- The mark is one 165 KB file for all small logos. The slide has a full and a small version; slow connections and weak phones get the small one, and so does a phone that drops many frames, from the next showing on. Only one film runs at a time, the slide first. Its start is played unseen behind the still logo, so the decoder is warm and a weak phone is found out before anything shows. A film that has started always runs to its end; after a decoder error it starts again, and only after several errors does the still logo stay.
- Files: `public/hero/logo-story-*`, rendered from `scripts/logo-story/scene.js` (three.js); see the top of `scripts/logo-story/render.mjs`. They are cached for a week, so give a changed film a new name.

## Staging

Staging is at https://preview.ringhutbd.com (admin: https://admin.ringhutbd.com). `env.staging` in `wrangler.jsonc` deploys a separate Worker with its own D1 (`ringhut-staging`) and R2 (`ringhut-media-staging`). `STAGING_LOCK=1` makes every page require Cloudflare Access.

```bash
npx wrangler d1 migrations apply DB --remote --env staging
CLOUDFLARE_ENV=staging npm run build && npx wrangler deploy
```

Secrets per environment: `npx wrangler secret put CUSTOMER_DATA_KEY --env staging` (and `PHONE_HASH_SECRET`, `ADMIN_EMAILS`).

## Production

`env.production`: Worker `ringhut-bd`, D1 `ringhut-prod`, R2 `ringhut-media-prod`. The admin is at https://admin.ringhutbd.com (Cloudflare Access). The shop is public (`STAGING_LOCK=0`).

```bash
npx wrangler d1 migrations apply DB --remote --env production
CLOUDFLARE_ENV=production npm run build && npx wrangler deploy
```

The production `CUSTOMER_DATA_KEY` must be kept in the owner's password manager: without it, customer details on orders cannot be decrypted. Never rotate it without a re-encryption step.

Launched on 8 Nov 2026 with the owner's go-ahead: `ringhutbd.com` and `www` are custom domains in `env.production.routes` and `STAGING_LOCK` is `"0"`.

## Layout

```
src/
  pages/      Astro pages (storefront)
  api/        Hono routes: /api/*, /img/*
  server/     Database access: catalog queries, order creation, status changes
  domain/     Pure logic: cart, pricing, checkout validation, BD districts, encryption
  db/         Drizzle schema
  worker.ts   Worker entry: routes /api and /img to Hono, the rest to Astro
db/
  migrations/ SQL migrations (generated by drizzle-kit, plus hand written triggers)
  seed/       Sample data for local development
test/         Vitest tests, run inside workerd
```

## How orders stay correct

- Prices come from the database at checkout. The browser sends only variant ids and quantities.
- An order is one D1 batch (one transaction). Stock has `CHECK (stock >= 0)`, so an order that would oversell fails as a whole.
- Every checkout carries an `Idempotency-Key`. Submitting twice returns the same order.
- Customer name, phone and address are encrypted with AES-GCM (`CUSTOMER_DATA_KEY`). The phone is also stored as an HMAC for lookup.

## Caching

Public pages and `/img/*` photos go through the Cloudflare edge cache (`src/server/edge-cache.ts`, used in `src/worker.ts`). A page is cached only if it answers 200, sets no cookie and has `s-maxage` in its `Cache-Control`. Ad click ids (`fbclid`, `utm_*`, `gclid`) are ignored in the cache key. Responses carry `X-Edge-Cache: HIT` or `MISS`. Admin, checkout, account and `/api/me` are `no-store` and never cached. The Cache API does not run on `workers.dev`, only on the real domains.

## Dashboard reports and date ranges (30 Nov 2026)

The dashboard KPI and today-strip cards link to protected read-only reports with the same Dhaka calendar range. Booked and delivered order values use current statuses and order creation dates; cash reports use invoice issuance dates and net verified payment events. Open orders remain a live workflow queue. The shared date picker has presets, two calendars, manual date inputs, explicit Update/Cancel and a 1,100-day limit. Reports include paginated records and relevant breakdowns; customer groups do not expose phone hashes. CI and authenticated preview acceptance are required before production deployment.


## Unified dashboard date range (5 Dec 2026)

The Performance header uses one right-aligned date range control instead of separate quick buttons. Presets now include Last year and Custom range; the comparison checkbox controls the previous-period indicators and trend series. Comparison defaults off and is retained in detail report links and pagination. Existing days/month/from/to URLs remain valid. Dates use inclusive Dhaka calendar days, up to 1,100 days. Live operational queues remain live regardless of date range. Release requires CI and authenticated preview verification; use the existing manually confirmed production workflow. No database or deployment configuration changes.

## Storefront copy update (7 Dec 2026)

Retired the advertised seven-day size exchange offer at the owner's request. Removed the banner default (including previously saved matching banner lines at read time), homepage band and policy/FAQ references. Existing return/refund eligibility and operational records are unchanged. Added banner regression coverage; CI and preview verification remain release gates. No production workflow or database schema changes.

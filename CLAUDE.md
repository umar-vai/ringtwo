# Working on Ring Hut BD

Talk to the owner in simple Bangla. Code, commit messages and technical names in English. Do not use dash characters in text written for the owner.

## Hard rules
1. Never touch the live ringhutbd.com, WordPress, DNS or payment settings without explicit permission.
2. No passwords, API tokens or real customer data in Git. Use `.dev.vars` locally and Cloudflare secrets remotely.
3. Bring only data (products, categories, variations, images) from the old WordPress site. No PHP, plugin or theme code.
4. Orders and stock: prices are always computed on the server, a double submit makes one order, stock never goes negative. Keep the tests in `test/orders.test.ts` passing.
5. Ask first before: deleting or making big changes to a production database, anything that costs money, going live, copying real D1 `database_id` values from the old repo.
6. Never report something as done when it is not.

## How we work
- Small steps; after each, tell the owner in 2 to 4 lines what changed, with a link or screenshot if there is something to see.
- Commit straight to `main` until launch. After launch, feature branches and PRs.
- A push to `main` deploys to preview by itself (GitHub Actions). Standing permission from the owner (given 2026-11-08): after every important change that passes the tests, push it to `main`, wait for the preview run to be green, then run the "Deploy production" workflow so it reaches ringhutbd.com, and tell the owner. Never touch DNS, payment settings or secrets, and never deploy a change with failing checks. See README, "Deploying from GitHub".
- Docs are only this file and README.md. No status logs, proof scripts or gate scripts.
- One design system: tokens in `src/styles/tokens.css`. When the design changes, change the tokens and components themselves, never add an override layer on top.
- Real product photos only. No AI images, fake reviews or made up numbers.
- Old repo `umar-vai/ringhut` is read only reference. Never push or edit it.

## Performance
- D1 free tier read limits matter. Listing and filters must use the indexed, denormalised columns on `products` (`min_price_minor`, `in_stock`) and the indexes in `src/db/schema.ts`. No per row subqueries over variants. Call the in stock refresh whenever stock changes.
- Public GET responses set `Cache-Control` with `s-maxage`.

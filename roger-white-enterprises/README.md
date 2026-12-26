# Roger White Enterprises rental system

Replaces pen-and-paper records for about 200 units, with an assistant that drafts work for a person to approve.

- Opened as a file, `index.html` is a **demo** with made-up tenants and simulated payments and messages.
- Served by Cloudflare or Node, the same page is the **real system**: saved records, sign-ins and an activity log.

**Never put real tenant records, backups or passwords in this repository.**

## What works in the real system

| Area | Works now | Not built yet |
|---|---|---|
| Records | Units, tenants, balances and history. Add one at a time or import a sheet, which is checked before anything saves | Scans of paper leases |
| Rent | Bills rent on the 1st, records cash and checks, returned payments, late fees (off until an owner sets one) | Card and bank payments, matching to the bank |
| Repairs | Requests, contractor to call, prices, bills. Over $500 needs an owner. Flags duplicate bills | Calling or texting contractors |
| Assistant | Rule-based drafts and answers, all approved by a person | Live AI, texting, phone calls |
| Tenants and website | Vacancy list. Tenant sign-in, applications and showings are built but **off** until an owner turns them on | Online lease signing |
| Safety | Owner, office and tenant permissions, activity log, daily separate copy, backup download, tested restore | Two-step sign-in inside the app |

## Turn things on in this order

1. **Office records:** written permission from someone with authority, private code, one sign-in per person, and a backup saved outside the hosting account. Load one property, match its totals to the paper, then do the next.
2. **Tenant sign-in:** after balances hold up through one rent cycle.
3. **Online rent, applications and leases:** confirmed signer, company-owned bank and payment accounts, a deposit plan and daily bank matching.
4. **Late fees and notices:** after lease terms and state rules are checked by a qualified professional.
5. **Texting, then live AI, then calls:** with tenant consent, and a person approving.

## Put it on roger.goredocean.com

Same Cloudflare account as the goredocean.com zone. From this folder, once:

```bash
npm ci
npx wrangler r2 bucket create roger-white-backups
npm run deploy
npx wrangler secret put SETUP_CODE     # make up a long random code
```

Open `https://roger.goredocean.com/#/setup`, enter that code, and create the owner sign-in. Setup then locks itself. Later updates are just `npm run deploy`. If your shell sets a `CLOUDFLARE_API_TOKEN` that cannot deploy, start each command with `env -u CLOUDFLARE_API_TOKEN`.

To move to their own domain, change the `routes` line in `wrangler.jsonc` and deploy. Everyone signs in again at the new address.

## Backups and restoring

- A full copy goes to the `roger-white-backups` bucket every day as `daily/YYYY-MM-DD.json`. Old copies are kept until deleted.
- That bucket is in the same Cloudflare account, so an owner should also use **Properties, Download backup** weekly and keep the file somewhere else that is private.
- Backups leave out passwords and sign-ins.
- To restore: deploy to an empty system (a new Worker name, or the Node server with a new `RWE_DB`), open `#/setup`, and choose the backup file while creating the owner. Then add office sign-ins again.

## Run and test

```bash
npm test          # rules, sign-in, permissions, import, restart, backup and restore
npm run dev       # Cloudflare version at http://localhost:8787, setup code: local-setup
```

`node server.js` also runs it on any computer with Node 22.13 or newer.

## Files

`index.html` page and shared rules, `app.js` sign-in, permissions, saving and backups, `worker.js` Cloudflare, `server.js` Node.

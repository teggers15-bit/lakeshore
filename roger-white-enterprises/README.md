# Roger White Enterprises: rental management demo

Open `index.html` in a browser. There is nothing to install. Properties, people and payments are samples, and changes are saved only in that browser.

## What the demo covers

| Area | Working in the demo |
| --- | --- |
| Rentals | Open units, filter by type, online application |
| Tenants | Balance, month-by-month payment history, simulated bank draft or card payment, autopay choice, lease signing, repair requests |
| Assistant | Answers balance, lease and payment questions from the ledger, logs repairs, drafts reminders and renewal messages for approval, passes money and legal questions to a person |
| Office | Who owes and how late, record cash or checks, charges, waive fees, returned payments, applications to signed lease, renewals, move-outs, repairs, units, late rules, rent roll CSV, nonpayment notice draft |

Payments cover rent first, then deposit, then fees. An unpaid late fee therefore never makes the next month's rent late. Rule changes do not alter past months.

## The assistant, and Loby

The reference product is Loby (Loby.uk). Its [public Facebook ad](https://www.facebook.com/reel/1675345887591555/) calls it "the first fully AI property manager" and says it connects to an existing property management system in 5 minutes. Its features, integrations and price could not be verified: the video's contents and the company's site were not readable. Coverage of a 2025 [pre-seed round](https://www.startupmag.co.uk/funding/loby-raised-377000/) describes a UK company named Loby as a renting app; that it is the same company is likely but not confirmed.

Loby is described as an add-on to an existing system. This build includes the records and the assistant together. The demo assistant uses keyword rules, not a live AI model.

## How it compares (searched December 2026; confirm prices with each vendor)

| | DoorLoop | AppFolio | This build |
| --- | --- | --- | --- |
| Price found | Sources conflict: $69 to $199+ a month to start | Core from $1.49 per unit a month, 50-unit minimum plus a minimum spend | Hosting, texting and payment fees |
| Rent, portal, applications, e-signing | Yes | Leasing and accounting included; portal details not confirmed | In the demo |
| Tenant screening | Built in, about $35 a report | Not confirmed | Needs a screening partner |
| Full accounting, listing on Zillow | Yes | Accounting yes; listing not confirmed | Not included |

Sources: [DoorLoop pricing](https://www.doorloop.com/pricing), [DoorLoop on Capterra](https://www.capterra.com/p/211768/DoorLoop/), [AppFolio pricing](https://www.appfolio.com/pricing), [Stripe bank debits](https://stripe.com/payments/us-bank-debits).

## Needed before real tenants use it

1. A server and database, real sign-in, separate office and tenant permissions, backups and an activity log. **The demo has no security.**
2. A payment processor such as Stripe. Published US rates found: bank draft 0.8% up to $5, card 2.9% plus 30 cents.
3. Text, email and possibly phone service with tenant consent, plus a language model behind the assistant. Its permissions stay as limited as they are here.
4. A screening partner, so the company never stores Social Security numbers.
5. A Mississippi attorney's review of the lease, late fees, e-signing and notices. Miss. Code 89-8-13 is described by secondary sources as requiring three days' written notice for nonpayment. The current official text was not checked.
6. Import of real units, leases, deposits and opening balances.

Tests: `node --test roger-white-enterprises/core.test.js`

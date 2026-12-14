# Falmouth Area Auction

A local marketplace for Falmouth, Woods Hole and the Upper Cape: timed **auctions** (optional starting bid, hidden reserve, end time, optional Buy-it-now) and fixed-price **Buy it now** listings. Users sign up, post items with photos, browse and search, bid, and message the seller.

**No payment processing.** Buyer and seller arrange payment and pickup themselves, and the site says so on every listing, on the home page and in the terms.

**Live:** https://platinum00001.github.io/falmouth-area-auction/

## Stack
- Static site (HTML, CSS, vanilla JS modules, hash router, no build step) on GitHub Pages.
- Backend: the shared **james-sites** Supabase project (`oiousqgzqcjanikglkxl`). Same backend pattern as Cape Cycle / Give & Get, but everything here is namespaced `auction_*`; nothing existing is touched.
- `js/config.js` holds the project URL and the **publishable** key only. Never commit a service_role / secret key.

## Database (see `supabase/migrations`)
Tables (RLS on for all, column-level grants): `auction_profiles`, `auction_listings`, `auction_bids`, `auction_messages`, `auction_reports`, `auction_admins`. Private helper schema `auction_private` (not exposed). Storage bucket `auction-photos` (public read, upload only into your own `<uid>/` folder, 5 MB, jpeg/png/webp).

Rules enforced in Postgres, not in the browser:
- `auction_place_bid`: auction only, active, before the end time, not the seller, at least the current bid plus the increment ($1 under $25, $2 under $100, $5 under $500, $10 above). A bid in the last 2 minutes pushes the end time to now + 2 minutes (soft close).
- `auction_buy_now`: fixed price (or an auction's Buy-it-now while bidding is still below it) marks the item sold to the caller. No money moves.
- `auction_close_ended`: idempotent; the site calls it on load. Ends auctions, sold to the high bidder when the reserve is met.
- Listing guard trigger: clients can't forge bid state, change an auction's price/end time once bids exist, or touch removal fields. Auctions run at most 14 days. A server-side blocklist rejects the clearest prohibited items (firearms/ammo, peptides, controlled drugs…).
- Messages: one thread per (listing, buyer); only the two parties can read it.
- Reports: any signed-in user can report a listing once; only admins can read all reports.

## Owner / admin
Admins are rows in `auction_admins` (by verified sign-in email). Admins get an **Admin** page (open reports, recent listings) and can remove or restore any listing (`auction_admin_remove` / `auction_admin_restore`), and dismiss reports. To add another admin: `insert into public.auction_admins(email) values ('someone@example.com');`

## Auth
Email + password sign-up (with email confirmation), password sign-in, or an emailed magic link (PKCE). **Set up in the Supabase dashboard (Authentication):**
1. URL Configuration → add `https://platinum00001.github.io/falmouth-area-auction/` to **Redirect URLs** (and the custom domain if you add one).
2. SMTP Settings → configure a custom SMTP sender before a public launch. The built-in sender only delivers to your Supabase org members and is heavily rate limited, so strangers won't receive confirmation emails.

## Tests
- `supabase/tests/live_rollback_test.sql`: bidding, buy-now, messages, reports, admin and RLS checks against the real database in one transaction that always rolls back.
- `tests/e2e.mjs`: headless Chrome through sign-in, posting with a photo, a rejected prohibited item, search, bidding, buy-now, messaging, reporting and admin removal. Needs three confirmed test users (`at-seller@/at-buyer@/at-admin@example.invalid`, the last in `auction_admins`). `npm i puppeteer-core`.

## Custom domain
To use e.g. `auction.capeislandcafe.com`: add a `CNAME auction → platinum00001.github.io` DNS record, put `auction.capeislandcafe.com` in a `CNAME` file at the repo root (or in Settings → Pages), then add that URL to the Supabase redirect URLs.

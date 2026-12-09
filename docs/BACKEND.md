# Threshold K9 backend: plan and status

Started Dec 6, 2026. Updated Dec 9.
Model: Claudia's `krazy-island-site` (Hono on Cloudflare Workers, D1 database, R2 files, Resend, Square, Claude API),
adapted to deploy through Cloudflare Workers Builds. Admin lives at `/admin` on the same site.
Drafting rules for Stevie's notes and plans: `docs/field-notes-style.md`.

## Locked decisions
- Square stays for booking and card payments. The backend reads bookings and payments from Square.
- Deploys stay on Cloudflare Workers Builds (no move to GitHub Actions). The database sets up its own tables on first use.
- **Field Notes are private to Stevie.** Clients only ever get the Integration Plan.
- Integration Plan columns are fixed: `CUE/BEHAVIOR` · `3D FOCUS (Dist, Dur, Distract)` · `GOAL MARKER / CRITERIA` · `SHADOW/VEIL`.
  No "Why" column, no "10% version" section (she covers that in person).
- Homework is optional per session (not every session gets one).
- Stevie always reviews before anything reaches a client.

## Status at a glance

| Piece | Status |
|---|---|
| Admin login (stays logged in 30 days on each device) | ✅ Live Dec 6 |
| Client + dog files created automatically from each intake | ✅ Live Dec 6 |
| Document vault: signed agreement + rabies certificate per dog; rabies "good until" date | ✅ Live Dec 6 |
| Dog photos (from the intake or uploaded in the admin) | ✅ Live Dec 6 |
| Add / edit / remove clients by hand (existing clients who never did the website intake) | ✅ Live Dec 9 |
| Private Client Pages (secret link per client) + publish & email plans | ✅ Live Dec 9 |
| Rabies expiry reminders (dashboard list, client emails, certificate upload) | ✅ Live Dec 9 |
| Field Notes → Integration Plan (AI drafting), first version | ✅ Live Dec 9 (client copy: brand design, prints on letter pages) |
| Package tracker (sessions used/left, 12-month expiry, auto-credited from Square) | ✅ Live Dec 9 (`src/packages.js`, `src/admin/packages.tsx`); instant updates from Square (webhook) + hourly backup check |

## Phase 1, remaining, in build order

1. **Client admin basics** (live Dec 9: `src/admin/clients.tsx`)
   - Add a client and dog by hand, edit contact and dog details, add or remove a dog, remove a test or duplicate client.
   - Removing a client deletes its files; its Square packages and bookings go back to the unmatched lists.
   - No Square customer import (decided Dec 9: not needed).
2. **Private Client Pages** (live Dec 9: `src/client-page.tsx`, `/client/<token>`)
   - One secret link per client (like Krazy Island's Private Buyer Pages): dog photos, upcoming sessions (Square),
     sessions left, published Integration Plans (each printable), signed agreement and rabies certificate.
   - Never shows Field Notes, Stevie's private notes or unpublished plans. noindex, no-referrer, not cached.
   - Admin client page: Open / Copy link / Email link to client / Make a new link (old link stops working).
   - Threshold Evaluation (paid at booking) bookings are read from Square so a new client's first visit shows; never counted.
3. **Rabies expiry reminders** (live Dec 9: `src/rabies.js`)
   - Admin home "Rabies vaccines" list: expiring within 30 days, expired, or no date entered (clients not marked past).
   - Automatic emails (hourly check): to the client 30 days before the date, and once more after it passes; summary to Stevie.
     Entering a new date resets them. Client uploads the new certificate on their client page (Stevie gets an email) or replies.
4. **Field Notes → Integration Plan** (first version built Dec 9: `src/admin/sessions.tsx`, `src/notes-ai.js`)
   - Done: session per dog (details, typed/dictated notes, photos of handwritten pages) → **Draft Field Notes** →
     edit → **Draft Integration Plan** (four fixed columns + Shadow/Veil, Protocol per row, Forward Path) → edit →
     printable client copy (Save as PDF). Draft and final both saved; her "finished" notes/plans are the examples
     for later drafts. Last session's notes feed the next draft (carry-forward). "No homework this session" option.
   - AI: Claude Opus 5.5 on **Stevie's own Anthropic account** (`ANTHROPIC_API_KEY` secret, added Dec 9), about
     10–12¢ per draft, so 20–25¢ per session. Each session page shows what its drafts cost. Photos go to Claude's
     Files API once (kept 90 days there). Prompt = `docs/field-notes-style.md`, so editing that file changes the drafts.
   - Voice memos: use the phone keyboard's microphone in the notes box (Claude can't take audio files directly).
   - Still to do:
     - ~~Publish~~ Done Dec 9: "Publish & email client" (or without emailing); the email links to the plan (no PDF attachment;
       the plan page has Print / Save as PDF). Publishing marks the plan finished.
     - **Protocol + Shadow/Veil library**, seeded from her 6 sample dogs (written generically), grows from her edits.
       (For now her finished plans serve as the examples.)
     - Dashboard reminder if a session has no published plan after 48 hours (if she wants it).
5. **Package tracker** (built Dec 9)
   - How it works: every hour (cron at :17) and on "Check Square now", the Worker reads completed payments
     (line items named "N-Session …" = a package; "Evaluation" in the name = Eval included) and Package Session /
     Prepaid Evaluation bookings from 31 days back to 62 days ahead. Read-only; it never changes Square.
   - Buyers are matched to clients by Square customer, email, then phone. Unmatched ones wait on the admin home page.
   - Counting: oldest unexpired package first. Cancelled 48+ hours ahead or by Stevie = not used; late cancel or
     no-show = used. Stevie can override any booking. Email alert for a booking with no package behind it,
     a booking from an unknown customer, or an unmatched purchase.
   - Packages can be added by hand (Venmo, Ascension, comps, sessions used before tracking).
   - Phase: Stevie sets it on each package in the admin. The "Phase: Foundations or Crossing?" checkout question was
     removed from the 6/12 payment links on Dec 9 (Services page now has one "Purchase sessions" button → /start/).
   - Square purchase → package credited automatically (6 or 12 sessions, expires 12 months after purchase).
   - Package Session booked → session counted; alert Stevie if the client has none left.
   - Shown in the admin and on the Client Page.
   - Instant updates (Dec 9): `/api/square-webhook` gets booking.created/updated and payment.created/updated from Square,
     checks the signature, reads the booking back from Square, and stores it the same way the hourly check does.
     Turned on from the admin home ("Turn on instant updates"): the site creates its own webhook subscription with
     `SQUARE_ACCESS_TOKEN` and keeps the signature key in D1 `settings` (`webhook_subscription_id`, `webhook_signature_key`).
     "Send a test" asks Square to send a test event. The hourly check stays on as the backup.

## Waiting on

| What | Who | Why |
|---|---|---|
| ~~Square developer app~~ Done Dec 9: Production token saved as `SQUARE_ACCESS_TOKEN`. Webhook added Dec 9 (see item 5). | | |

## Phase 2 (Claudia's list, Dec 6)
1. Person-to-person payments (Venmo, PayPal, Cash App, etc.) like Krazy Island, plus recording those payments.
2. Monthly and year-to-date income reports (Square + recorded P2P payments).
3. **Threshold K9 Dashboard app** for her computer and phone (installable web app): today's schedule from Square,
   everything a daily email would say (new intakes, plans due, rabies expiring, packages running low), and a button to the Admin.

## Ideas parked
- Replacing Square booking with our own (only if Square becomes limiting).
- Ascension Track membership management.

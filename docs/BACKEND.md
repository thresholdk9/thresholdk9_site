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
| Add / edit / remove clients by hand (existing clients who never did the website intake) | 🔜 Next |
| Private Client Pages (secret link per client) | 🔜 Next |
| Rabies expiry reminders | 🔜 Next |
| Field Notes → Integration Plan (AI drafting), first version | 🧪 Built Dec 9, waiting for Claudia's OK to go live |
| Package tracker (sessions used/left, 12-month expiry, auto-credited from Square) | ⏳ Waiting on a Square developer app for Stevie |

## Phase 1, remaining, in build order

1. **Client admin basics** (no waiting)
   - Add a client and dog by hand, edit contact details, remove a test or duplicate client.
   - Optional: import Stevie's existing customers from Square in one go.
2. **Private Client Pages** (no waiting)
   - One secret link per client (like Krazy Island's Private Buyer Pages): dog photo, published Integration Plans,
     next session (from Square), sessions left (once the tracker exists), signed agreement copy.
   - Never shows Field Notes or Stevie's private notes.
3. **Rabies expiry reminders** (no waiting)
   - Flag on the dashboard 30 days before the "good until" date; optional reminder email to the client.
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
     - **Publish:** plan appears on the Client Page + "Your Integration Plan is ready" email (link + PDF). Needs item 2.
     - **Protocol + Shadow/Veil library**, seeded from her 6 sample dogs (written generically), grows from her edits.
       (For now her finished plans serve as the examples.)
     - Dashboard reminder if a session has no published plan after 48 hours (if she wants it).
5. **Package tracker** (needs a Square developer app, see "Waiting on")
   - Square purchase → package credited automatically (6 or 12 sessions, expires 12 months after purchase).
   - Package Session booked → session counted; alert Stevie if the client has none left.
   - Shown in the admin and on the Client Page.

## Waiting on

| What | Who | Why |
|---|---|---|
| Square developer app for Stevie: access token, location ID, webhook signature key | Claudia | Package tracker and Client Page "next session". Same steps as Krazy Island's README step C. |

## Phase 2 (Claudia's list, Dec 6)
1. Person-to-person payments (Venmo, PayPal, Cash App, etc.) like Krazy Island, plus recording those payments.
2. Monthly and year-to-date income reports (Square + recorded P2P payments).
3. **Threshold K9 Dashboard app** for her computer and phone (installable web app): today's schedule from Square,
   everything a daily email would say (new intakes, plans due, rabies expiring, packages running low), and a button to the Admin.

## Ideas parked
- Replacing Square booking with our own (only if Square becomes limiting).
- Ascension Track membership management.

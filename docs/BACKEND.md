# Threshold K9 backend: plan and wish list

Started Dec 6, 2026. The public site launches first (Square to-dos, then domain); the backend is built after, in phases.
Model: Claudia's `krazy-island-site` (Hono on Cloudflare Workers, D1 database, R2 files, Resend, Square, Claude API).
Stevie's public pages stay as they are; the admin and client pages are added beside them.

## Locked so far
- Square stays for booking and card payments. The backend pulls bookings and payments from Square automatically.
- Deploys stay on Cloudflare Workers Builds. When the database is added, the build token needs **D1 Edit** added
  (Cloudflare's auto-created build token has Workers, KV and R2, but not D1).

## Phase 1
- **Admin login** (one password, stays logged in on her phone), same as Krazy Island.
- **Client + dog files**, created automatically from each `/intake/` submission (email stays as a backup record).
- **Document vault**: signed agreements and rabies certificates in R2; rabies expiry reminders.
- **Package tracker**: sessions used and left, 12-month expiry, credited automatically when a Square purchase comes in.
- **Private Client Pages** (secret link, like Krazy Island's Private Buyer Pages).
- **Field Notes → Integration Plan (homework)**:
  - Field Notes are Stevie's private session notes (her "TK9: Field Notes" template). Never shown to the client.
  - The Integration Plan is the client's homework (her "TK9: HW Template"), drafted from the Field Notes:
    | Integration Plan section | Comes from |
    |---|---|
    | 1. The Weekly Intention | Field Notes: Intention, The Shift, Friction |
    | 2. Data table: cue, 3D focus, goal marker | Field Notes: Integration table (copied over) |
    | 2. Data table: Shadow / Veil | Drafted from Friction & Thresholds + intake triggers (optional Shadow/Veil column in Field Notes) |
    | Shadow / Veil definitions | Fixed text |
    | 3. The Protocol (How-To) | **Protocol library**: Stevie's standard steps per cue, personalized for the dog and household |
    | 4. The Forward Path | Next session from Square + North Star goal from intake goals |
  - Voice memo or quick notes → Field Notes drafted for her (transcription on Cloudflare Workers AI).
  - Learns from her edits: keeps her draft vs. final versions as voice examples; edited cue steps can be saved
    back into the protocol library. She always reviews before publishing.
  - Publish → plan appears on the Client Page + "Your plan is ready" email with a link and a PDF copy.
  - **What Stevie's real files show (Dec 6, 6 dogs, 2–7 sessions each; client names kept out of the repo):**
    - The Field Notes' Integration table already *is* the homework. The Homework copies it row for row and adds
      the Shadow/Veil column, so Field Notes alone are enough to draft the Homework.
    - Weekly Intention = the Field Notes "Intention" boiled down to one sentence.
    - Shadow/Veil per row is written as "Shadow: … Veil: …" and the same phrases repeat across dogs for the same cue
      (e.g. Off, Place, Drop It, Leash). That becomes a Shadow/Veil library, like the protocol library.
    - The Protocol (How-To) steps repeat almost word for word across dogs for core cues (Clicker loading, Name
      Recognition, Position changes, Off, Place, Door Routine, Stop & Wait, Leave It games, Drop It, Recall games,
      Structured feeding). Seed the protocol library from these, written generically (no client names).
    - Forward Path = next session date + time, focus/"audit" list, resources needed, sometimes one "North Star" sentence.
    - Not every session got a separate Homework; later sessions often stop at the Field Notes table. Homework is
      optional per session.
    - Formatting drifts (titles, bullet styles, a "The Why" column once, "building on Session 2" cross-references).
      The admin fixes this with one consistent layout.
  - **Carry-forward**: the Forward Path's focus/audit list pre-fills the next session's Field Notes as a checklist,
    and the last Homework shows next to the new Field Notes form.

## Later (Claudia's list, Dec 6)
1. Person-to-person payment options (Venmo, PayPal, Cash App, etc.) like Krazy Island, plus recording those payments.
2. Monthly and year-to-date income reports.
3. **Threshold K9 Dashboard app** she keeps open on her computer and phone (installable web app): today's schedule
   and everything the daily email would have said, shown visually, plus a button to the Admin area.

## Ideas parked
- Replacing Square booking with our own (only if Square becomes limiting).
- Ascension Track membership management.

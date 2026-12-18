# Threshold K9 website

Static marketing site for Threshold K9 LLC (Stevie Rossi, dog training, Longmont CO), deployed on Cloudflare Workers static assets.

**Read `docs/PLAN.md` first.** It holds the locked decisions (Square free plan, intake + waiver on the site, prices, business rules) and the build order. Don't re-open locked decisions.

## How the site works

- `src/pages/*.html`: one file per page. The first line is a JSON comment with `path`, `title`, `description`.
- `src/layout.html`: shared header, nav and footer.
- `site.json`: single source of truth for prices, email, phone, service area, and `indexable`. Pages use `{{key}}` placeholders.
- `node build.js` builds everything into `dist/`. `npm run preview` builds and serves it locally.
- Deploys happen automatically: Cloudflare Workers Builds deploys every push to `main`. Test URL: https://thresholdk9-site.thresholdk9llc.workers.dev
- Launched Dec 9 (`"indexable": true` in `site.json`). Pages with `"noindex": true` stay out of search and the sitemap.

## Progress against docs/PLAN.md

- [x] Deployed to the free Cloudflare address (`noindex`).
- [x] 3.6 Contact form: Worker + Resend, verified end to end (Nov 16, 2026). Real Turnstile key since Dec 6.
- [x] 3.7 Policy pages drafted (`/policies/`, `/privacy/`). Refunds: none, all sales final (decided Nov 16).
- [x] The 7 Keys page and new photos (Home, About, 7 Keys).
- [x] §2 Square API part (Nov 16, via Square connector): services = Threshold Evaluation ($275, 90 min, bookable), Prepaid Evaluation + Package Session (hidden), 60-min buffers; old items archived; 4 payment links in `site.json` → `payLinks`; hours set; 808 phone removed.
  - Payment links' `redirect_url` → real domain (done Dec 6).
- [x] §2 dashboard-only part (Claudia). Verified via API Dec 5: prepayment, booking settings (24h notice, 60-day window, customer location), cancellation text, Text Us all done.
  - Done: bookable availability and "Prepaid" price display (Dec 7); embed codes live Dec 9. Both pages use Advanced widgets: "Evaluation Only" (dayku4kpg9w631) on `/book-evaluation/`, "Client Booking" (pa6gpo0dy7xsl1, Package Session + Prepaid Evaluation) on `/client-booking/`. Square's general booking flow can't filter services, so it isn't used.
  - Dec 17: Square widget box tidied (site.css `.square-embed`): Square fixes its iframe at 500px; services open in a new tab, so the iframe is sized to the list (400px / 310px for `.one-service`, taller on phones) and framed with square corners (Claudia: no rounded corners, they look AI-built). Recheck heights if services are added to a widget.
  - Branch pushes get a Cloudflare preview build that fails (likely the D1 binding with no `database_id`); main deploys fine. Not a code problem.
  - Cloudflare full connector (https://mcp.cloudflare.com/mcp, Stevie's login) still not loaded as of Dec 5.
- [x] 3.1 / 3.3 / 3.4 / 3.5 built Dec 5: `/start/` (two doors), `/intake/` (placeholder until 3.2), `/book-evaluation/` (Option 1 embed spot + Eval+bundle links), `/client-booking/` (embed spot). `bookUrl` → `/start/`; Purchase buttons → `/start/`. Pages with `"noindex": true` are hidden from search and the sitemap.
- [x] 3.2 Intake + waiver built Dec 5: `/intake/` → `/api/intake` (src/intake.js) → `/book-evaluation/`. Agreement text lives in `src/partials/agreement.html` (generated from the Aug 27 Drive doc; Section 10 equipment list updated Dec 17 from the revised doc) and `/agreement/`. Version in `site.json` → `agreementVersion`; bump it whenever the text changes.
  - Client copy email only delivers after the domain is verified in Resend (until then only Stevie's copy arrives).
  - Google Sheet backup (`docs/intake-sheet.gs`, `SHEET_WEBHOOK_URL`): dropped from Claudia's list Dec 9; email + admin are the record. The code still supports it if ever wanted.
  - Waiver questions settled Dec 17: Section 10 equipment list updated (adds slip leads, gentle leader; version 2026-12-17); Section 15 (refund of unused sessions if Stevie ends services for safety reasons) confirmed as written.
  - Dec 18: support is text only (video only for service dog clients, handled case by case): footer, Policies and agreement Section 23 say "Text support"; version 2026-12-18. Policies → Refunds lists the Section 15 exception. Integration Plan copy: header and Weekly Intention centered, rest left; square corners.
- [x] §4 Domain + email, then 3.8 launch SEO.
  - Done Dec 6: domain on Stevie's Cloudflare (nameservers changed at Squarespace; registration stays there, renews Apr 2027). Custom domains `thresholdk9training.com` + `www` on the Worker; Redirect Rule www → root. Email Routing `stevie@` + `hello@` → Gmail (tested). Resend domain verified; `MAIL_FROM` = hello@ (client intake copies now send). DMARC `p=none`.
  - Real Turnstile widget live Dec 6.
  - Payment links redirect to the real domain; public email = stevie@ (Dec 6).
  - Dec 9: moved to `thresholdk9llc.com` (bought on Stevie's Cloudflare). Worker custom domains for both domains; Email Routing `stevie@` + `hello@` on the new domain (tested); Resend verified; `MAIL_FROM` = hello@thresholdk9llc.com; Turnstile hostname added; Square payment links redirect + support email, Square location email/website updated. Old domain: Redirect Rule → `https://thresholdk9llc.com` + path (301); keep its Email Routing until it lapses (renews Apr 2027 at Squarespace; plan is to let it lapse). Square location type = Mobile (booking pages show "We'll come to you", no address).
  - LAUNCHED Dec 9: `indexable: true`; LocalBusiness JSON-LD on the homepage (built in build.js from `site.json` → `areaServed`, `sameAs`; city/region only, no street address); robots.txt blocks /admin and /api/. Old domain auto-renew off at Squarespace (Dec 9).
  - Dec 9: Cloudflare Web Analytics on (automatic setup; beacon injected at the edge, only for browser requests, so it isn't in the repo). Google Search Console: Domain property verified, sitemap submitted (use the full URL https://thresholdk9llc.com/sitemap.xml for a Domain property).
  - Left: Google Business Profile (service-area, hidden address, category "Dog trainer"; Stevie's login).
- [x] Backend phase 1 start live Dec 6 (see `docs/BACKEND.md`): `/admin` login (`ADMIN_PASSWORD` secret), client + dog files from intakes, document storage, dog photos. D1 `thresholdk9-db` and R2 `thresholdk9-site-files` were auto-created by the build (needed D1 Edit on the build token and R2 enabled on the account).
  - Dec 9: Field Notes → Integration Plan first version built (`src/admin/sessions.tsx`, `src/notes-ai.js`; details in `docs/BACKEND.md` item 4). Stevie's own Anthropic Console account; key is the `ANTHROPIC_API_KEY` secret in Cloudflare. Local testing: `.dev.vars` points `ANTHROPIC_BASE_URL` at a stand-in server so no real calls are made.
  - Dec 9: package tracker built (`src/packages.js`, `src/admin/packages.tsx`): reads Square hourly with the `SQUARE_ACCESS_TOKEN` secret (Stevie's developer app, Production). Local testing: `.dev.vars` points `SQUARE_BASE_URL` at a stand-in server.
  - Dec 9: client admin basics live (`src/admin/clients.tsx`): add a client by hand, edit contact and dog details, add/remove a dog, remove a client (Square packages/bookings go back to unmatched). No Square customer import (Claudia: not needed).
  - Dec 9: Private Client Pages live (`src/client-page.tsx`, `/client/<token>`): upcoming sessions, sessions left, published plans, agreement + rabies cert. Session page: "Publish & email client" / "Publish without emailing" / "Email again" / "Take off client page". Client emails via `src/mail.js` (reply-to stevie@). Threshold Evaluation bookings now read from Square (kind `evaluation`, never counted). Local testing: `.dev.vars` `RESEND_URL` → stand-in server.
  - Dec 9: rabies reminders live (`src/rabies.js`): admin home "Rabies vaccines" list; hourly check emails the client 30 days before the "good until" date and once more after it passes (clients not marked past), plus a summary to Stevie; new date resets reminders. Certificate upload on the dog card and on the client page (Stevie gets an email). The cron now runs even without the Square token.
  - Dec 9: instant Square updates (`/api/square-webhook`, src/packages.js): admin home → "Turn on instant updates" registers the site with Square (webhook subscription on Stevie's developer app; signature key kept in D1 `settings`, no extra secret). Bookings and purchases arrive within about a minute; the hourly check stays as backup. Local testing: `.dev.vars` `SQUARE_WEBHOOK_URL` → local worker.
  - Dec 9 review fixes: Services → two buttons (new → `/start/#new`, returning → `/start/#returning`); Start page pack buttons labelled "Returning"; intake confirmation email includes the client page link; "Booking check" emails to Stevie also flag Evaluations booked with no intake/waiver and bundle buyers who book a Package Session before their Evaluation; bank (ACH) payments that clear late are credited (webhook looks up the payment; hourly check overlaps 10 days); a booking webhook checks purchases first (pay-then-book race). Bank payments stay on the 4 payment links (Claudia, Dec 9: lower fees; a rare false "no sessions left" email while one clears is accepted). Open: footer "Text and video support" with no phone number (Stevie to decide); Google Business Profile booking link → /start/.
  - Phase 1 done. Remaining ideas: review-request email (needs the Google review link), Protocol/Shadow-Veil library, phase 2 list in `docs/BACKEND.md`.

## Secrets and settings

- Deploys run in **Cloudflare Workers Builds** (Cloudflare pulls from GitHub). There is no GitHub Actions workflow, so GitHub repository secrets are never seen by this site.
- Runtime secrets live in Cloudflare: Workers & Pages → thresholdk9-site → Settings → **Variables and Secrets** (not the Build variables section, which only exists during the build).
  - `RESEND_API_KEY`: contact and intake form email.
  - `TURNSTILE_SECRET`: spam check. Swap it at the same time as `turnstileSiteKey` in `site.json`.
- Non-secret settings (`MAIL_TO`, `MAIL_FROM`) are in `wrangler.jsonc`.
- This is different from Claudia's `krazy-island-site`, which deploys through GitHub Actions with secrets stored in GitHub.

## Working rules

- Claudia is learning this stack. When something is done differently from her other sites (or from an earlier step), say so and explain why before asking her to do it.

- Show changes with screenshots (desktop and phone) before moving them to `main`.
  - Exception (Claudia, Dec 6): small wording, contact-detail and settings changes she asked for go straight to `main`; show the screenshots after. New features, layout changes and anything client-facing she hasn't seen still get screenshots and a yes first.
- Photos: Claudia supplies full-size images through Google Drive folders shared by link. Convert them to `.webp` at about 1400px wide.
- Never show the EIN anywhere on the site.

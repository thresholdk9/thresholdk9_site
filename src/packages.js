// Package tracker: credits packages from Square purchases and counts Package Session bookings against them.
//
// Runs every hour (cron in wrangler.jsonc), when Stevie presses "Check Square now" in the admin, and (once instant
// updates are on) whenever Square sends a booking or payment event to /api/square-webhook.
// It only reads bookings, payments and customers; the one thing it writes in Square is its own webhook subscription.
//
// Needs the SQUARE_ACCESS_TOKEN secret (Stevie's Square developer app, Production access token).
// Local testing: .dev.vars sets SQUARE_BASE_URL to a stand-in server, so no real Square calls are made.
//
// Rules (docs/PLAN.md, business rules):
// - Packages: the 6- and 12-session payment links, with or without an Evaluation. Expire 12 months after purchase.
// - A Package Session booking uses one session. Cancelled 48+ hours ahead: not used. Cancelled later by the client,
//   or a no-show: used (forfeited). Cancelled by Stevie: not used. Stevie can override any booking in the admin.
// - Sessions come off the oldest package that still has some left and hasn't expired.
// - A Prepaid Evaluation booking uses the Evaluation in an Evaluation + bundle purchase.

import site from '../site.json';

export const LOCATION_ID = 'LWXF819RKPSJX';
// Package Session, Prepaid Evaluation, and the pay-at-booking Threshold Evaluation. The last one is only read so
// it shows as the next session on the client's page; it never counts against a package and never triggers an alert.
export const SERVICES = { S7IAWL4QLNZLGYABAXC36GKD: 'package', ENV5FXEAJ3IKGTM7PFKVHPGV: 'eval', '2FO4JJTXVKUGD4JJR3IFNGLE': 'evaluation' };
export const KIND_LABEL = { package: 'Package Session', eval: 'Prepaid Evaluation', evaluation: 'Threshold Evaluation' };
const START = '2026-11-16T00:00:00Z'; // the payment links went live Nov 16
const API = 'https://connect.squareup.com/v2';
const TZ = 'America/Denver';
const DAY = 86400000;

// ---------- counting (pure; used by the admin pages and the alerts) ----------

const LIVE = new Set(['PENDING', 'ACCEPTED']);

/** Does this booking use a session? */
export function counts(b) {
  if (b.override === 0 || b.override === 1) return b.override === 1;
  if (LIVE.has(b.status) || b.status === 'NO_SHOW') return true;
  if (b.status === 'CANCELLED_BY_CUSTOMER') return !!b.cancelled_at && Date.parse(b.start_at) - Date.parse(b.cancelled_at) < 48 * 3600000;
  return false;
}

/** Plain-words status for a booking. */
export function bookingStatus(b, now = Date.now()) {
  const past = Date.parse(b.start_at) < now;
  const label = {
    PENDING: 'Waiting for your OK', ACCEPTED: past ? 'Done' : 'Booked', NO_SHOW: 'No-show',
    CANCELLED_BY_SELLER: 'Cancelled by you', DECLINED: 'Declined',
    CANCELLED_BY_CUSTOMER: counts({ ...b, override: null }) ? 'Late cancel (under 48 hours)' : 'Cancelled in time',
  }[b.status] || b.status;
  return label;
}

export const coloradoDate = (d = new Date()) => new Date(d).toLocaleDateString('en-CA', { timeZone: TZ }); // YYYY-MM-DD
export const plusMonths = (ymd, n) => {
  const [y, m, d] = ymd.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 + n, d));
  return t.toISOString().slice(0, 10);
};

/**
 * Where each client's sessions stand.
 * packages: this client's packages; bookings: this client's Square bookings.
 * Returns { packs: [{...pkg, used, left, expired, bookings: []}], unpaid: [bookings with no package to use],
 *           evalUnpaid: [...], counted: Set of booking ids that use a session }.
 */
export function summarize(packages, bookings, today = coloradoDate()) {
  const packs = packages.slice().sort((a, b) => a.purchased_on.localeCompare(b.purchased_on) || a.id - b.id)
    .map((p) => ({ ...p, used: p.used_before || 0, bookings: [], evalBooking: null }));
  const unpaid = [];
  const evalUnpaid = [];
  const counted = new Set();
  for (const b of bookings.slice().sort((a, b) => a.start_at.localeCompare(b.start_at))) {
    if (b.kind === 'evaluation' || !counts(b)) continue; // paid at booking: nothing to count
    counted.add(b.id);
    const day = coloradoDate(b.start_at);
    if (b.kind === 'eval') {
      const p = packs.find((x) => x.eval_included && !x.evalBooking && x.purchased_on <= day && day <= x.expires_on);
      if (p) p.evalBooking = b; else evalUnpaid.push(b);
      continue;
    }
    const p = packs.find((x) => x.used < x.size && x.purchased_on <= day && day <= x.expires_on);
    if (p) { p.used++; p.bookings.push(b); } else unpaid.push(b);
  }
  for (const p of packs) { p.left = Math.max(0, p.size - p.used); p.expired = p.expires_on < today; }
  return { packs, unpaid, evalUnpaid, counted };
}

/** Sessions left across a client's active packages. */
export const sessionsLeft = (s) => s.packs.filter((p) => !p.expired).reduce((n, p) => n + p.left, 0);

// ---------- Square ----------

async function sq(env, path, body, method) {
  const res = await fetch((env.SQUARE_BASE_URL || API) + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { authorization: `Bearer ${env.SQUARE_ACCESS_TOKEN}`, 'content-type': 'application/json', accept: 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new Error(`Square ${res.status} ${path.split('?')[0]}: ${(out.errors || []).map((x) => x.code || x.detail).join(', ')}`);
    e.status = res.status;
    throw e;
  }
  return out;
}

const digits = (s) => String(s || '').replace(/\D/g, '').slice(-10);

/** What a paid order bought, from its line item names ("6-Session Training Pack", "Threshold Evaluation + 12-Session Bundle"). */
export function packageFromOrder(order) {
  let size = 0, evalIncluded = 0;
  const names = [];
  for (const li of order.line_items || []) {
    const m = /(\d+)\s*-?\s*Session/i.exec(li.name || '');
    if (!m) continue;
    const qty = Math.max(1, Math.round(Number(li.quantity) || 1));
    size += Number(m[1]) * qty;
    if (/evaluation/i.test(li.name)) evalIncluded = 1;
    names.push(qty > 1 ? `${li.name} ×${qty}` : li.name);
  }
  return size ? { size, evalIncluded, label: names.join(' + ') } : null;
}

async function setting(env, key, value) {
  if (value === undefined) return (await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first())?.value;
  await env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(key, String(value)).run();
}
export const getSetting = (env, key) => setting(env, key);

async function matchClient(env, cust) {
  if (!cust) return null;
  const db = env.DB;
  let row = cust.id && (await db.prepare('SELECT id FROM clients WHERE square_customer_id = ?').bind(cust.id).first());
  if (!row && cust.email) row = await db.prepare('SELECT id FROM clients WHERE lower(email) = lower(?)').bind(cust.email).first();
  if (!row && digits(cust.phone).length === 10) {
    const all = (await db.prepare('SELECT id, phone FROM clients WHERE phone IS NOT NULL').all()).results;
    row = all.find((c) => digits(c.phone) === digits(cust.phone));
  }
  if (row && cust.id) await db.prepare('UPDATE clients SET square_customer_id = ? WHERE id = ? AND square_customer_id IS NULL').bind(cust.id, row.id).run();
  return row ? row.id : null;
}

function customerCache(env) {
  const seen = new Map();
  return async (id, fallback = {}) => {
    if (!id) return fallback.email || fallback.phone ? { ...fallback } : null;
    if (!seen.has(id)) {
      const c = await sq(env, `/customers/${id}`).then((r) => r.customer).catch(() => null);
      seen.set(id, c && {
        id, email: c.email_address || fallback.email, phone: c.phone_number || fallback.phone,
        name: [c.given_name, c.family_name].filter(Boolean).join(' ') || c.company_name || fallback.name || '',
      });
    }
    return seen.get(id) || { id, ...fallback };
  };
}

/** A fresh "run" shared by the steps below: one customer lookup cache, the alerts to email, and a count for the admin. */
function newRun(env) {
  return { customer: customerCache(env), alerts: [], fresh: [], report: { packages: 0, unmatched: 0, bookings: 0, alerts: 0 } };
}

/** Credits one completed Square payment as a package, if its order is a package. Already-stored orders are skipped. */
async function savePurchase(env, pay, order, run) {
  const db = env.DB;
  const pkg = order && packageFromOrder(order);
  if (!pkg) return;
  const cust = await run.customer(pay.customer_id || order.customer_id, { email: pay.buyer_email_address, name: '' });
  const clientId = await matchClient(env, cust);
  const day = coloradoDate(pay.created_at);
  const note = [order.note, pay.note].filter(Boolean).join(' · ') || null;
  const phase = /crossing/i.test(note || '') ? 'Crossing' : /foundation/i.test(note || '') ? 'Foundations' : null;
  const r = await db.prepare(`INSERT INTO packages (client_id, label, size, eval_included, phase, purchased_on, expires_on, amount_cents,
      square_order_id, square_payment_id, buyer_name, buyer_email, buyer_phone, square_customer_id, note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(square_order_id) DO NOTHING`)
    .bind(clientId, pkg.label, pkg.size, pkg.evalIncluded, phase, day, plusMonths(day, 12), pay.amount_money?.amount ?? null,
      order.id, pay.id, cust?.name || null, cust?.email || null, cust?.phone || null, cust?.id || null, note).run();
  if (!r.meta.changes) return;
  run.report.packages++;
  if (!clientId) {
    run.report.unmatched++;
    run.alerts.push(`New purchase that isn't matched to a client yet: ${pkg.label}, ${cust?.name || cust?.email || 'unknown buyer'} (${day}). Match it on the admin home page.`);
  }
}

/** 1. Purchases: completed payments since the last check. The 10-day overlap catches bank (ACH) payments, which can
 *  take several business days to complete after they're made. Orders already stored are skipped. */
async function syncPurchases(env, run) {
  const db = env.DB;
  const since = (await setting(env, 'payments_synced_to')) || START;
  let newest = since;
  let cursor;
  do {
    const q = new URLSearchParams({ location_id: LOCATION_ID, begin_time: new Date(Date.parse(since) - 10 * DAY).toISOString(), sort_order: 'ASC', limit: '100' });
    if (cursor) q.set('cursor', cursor);
    const page = await sq(env, `/payments?${q}`);
    const pays = (page.payments || []).filter((p) => p.status === 'COMPLETED' && p.order_id);
    if (pays.length) {
      const known = new Set((await db.prepare(`SELECT square_order_id FROM packages WHERE square_order_id IN (${pays.map(() => '?').join(',')})`)
        .bind(...pays.map((p) => p.order_id)).all()).results.map((r) => r.square_order_id));
      const todo = pays.filter((p) => !known.has(p.order_id));
      const orders = todo.length ? (await sq(env, '/orders/batch-retrieve', { location_id: LOCATION_ID, order_ids: todo.map((p) => p.order_id) })).orders || [] : [];
      for (const pay of todo) await savePurchase(env, pay, orders.find((o) => o.id === pay.order_id), run);
    }
    for (const p of page.payments || []) if (p.created_at > newest) newest = p.created_at;
    cursor = page.cursor;
  } while (cursor);
  await setting(env, 'payments_synced_to', newest);
}

/** Stores one Square booking (new, or a changed status/time). Skips services the tracker doesn't follow. */
async function saveBooking(env, b, run) {
  const db = env.DB;
  const kind = (b.appointment_segments || []).map((s) => SERVICES[s.service_variation_id]).find(Boolean);
  if (!kind || (b.location_id && b.location_id !== LOCATION_ID)) return;
  const old = await db.prepare('SELECT * FROM square_bookings WHERE id = ?').bind(b.id).first();
  const cancelled = /^CANCELLED|^DECLINED/.test(b.status);
  const cancelledAt = cancelled ? (old?.cancelled_at || b.updated_at) : null;
  if (old && old.status === b.status && old.start_at === b.start_at) return;
  let clientId = old?.client_id ?? null, cust = null;
  if (!old) { cust = await run.customer(b.customer_id); clientId = await matchClient(env, cust); }
  await db.prepare(`INSERT INTO square_bookings (id, client_id, square_customer_id, customer_name, customer_email, kind, start_at, status, cancelled_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET start_at = excluded.start_at, status = excluded.status, cancelled_at = excluded.cancelled_at, updated_at = datetime('now')`)
    .bind(b.id, clientId, b.customer_id || null, cust?.name || null, cust?.email || null, kind, b.start_at, b.status, cancelledAt).run();
  run.report.bookings++;
  if (!old && !cancelled && Date.parse(b.start_at) > Date.now() - DAY) run.fresh.push(b.id);
}

/** 2. Bookings: Package Sessions and Prepaid Evaluations from 31 days back to 62 days ahead (Square allows 31 days per request). */
async function syncBookings(env, run) {
  const now = Date.now();
  for (const [from, to] of [[-31, 0], [0, 31], [31, 62]]) {
    let bc;
    do {
      const q = new URLSearchParams({ location_id: LOCATION_ID, start_at_min: new Date(now + from * DAY).toISOString(), start_at_max: new Date(now + to * DAY).toISOString(), limit: '100' });
      if (bc) q.set('cursor', bc);
      const page = await sq(env, `/bookings?${q}`);
      for (const b of page.bookings || []) await saveBooking(env, b, run);
      bc = page.cursor;
    } while (bc);
  }
}

/** 3. Alerts for new bookings that have no package behind them, then one email to Stevie with everything. */
async function sendAlerts(env, run) {
  const db = env.DB;
  const alerts = run.alerts;
  for (const id of run.fresh) {
    // Claim the booking first, so the hourly check and an instant update can't both alert about it.
    const claimed = await db.prepare('UPDATE square_bookings SET alerted = 1 WHERE id = ? AND alerted = 0').bind(id).run();
    if (!claimed.meta.changes) continue;
    const b = await db.prepare('SELECT * FROM square_bookings WHERE id = ?').bind(id).first();
    if (!b) continue;
    const what = KIND_LABEL[b.kind] || b.kind;
    const when = new Date(b.start_at).toLocaleString('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const who = b.customer_name || b.customer_email || 'Someone';
    const isEval = b.kind === 'eval' || b.kind === 'evaluation';
    let problem = null;
    if (!b.client_id) {
      problem = isEval
        ? `${who} booked a ${what} for ${when}, but there's no intake or signed waiver on file under their email or phone. If they did the intake with a different email, match the booking on the admin home page; if not, send them to ${site.url}/intake/ before the visit.`
        : `${who} booked a ${what} for ${when}, but they don't match a client in the admin, so there's no package to check.`;
    } else {
      const name = (await db.prepare('SELECT name FROM clients WHERE id = ?').bind(b.client_id).first())?.name || who;
      const signed = isEval && (await db.prepare('SELECT 1 FROM intakes WHERE client_id = ? LIMIT 1').bind(b.client_id).first());
      const s = b.kind === 'evaluation' ? null : await clientSummary(env, b.client_id);
      const issues = [];
      if (isEval && !signed) issues.push(`there's no intake or signed waiver on file (send them to ${site.url}/intake/ before the visit)`);
      if (b.kind === 'eval' && s.evalUnpaid.some((x) => x.id === b.id)) issues.push('there\'s no Evaluation + bundle purchase on file');
      if (b.kind === 'package' && s.unpaid.some((x) => x.id === b.id)) issues.push('there are no sessions left on an active package');
      if (b.kind === 'package' && !issues.length && s.packs.some((p) => p.eval_included && !p.expired && !p.evalBooking)) {
        issues.push('they haven\'t booked the Evaluation from their bundle yet. If this was meant to be their Evaluation, change the service to Prepaid Evaluation in Square');
      }
      if (issues.length) problem = `${name} booked a ${what} for ${when}, but ${issues.join('; and ')}.`;
    }
    if (problem) alerts.push(problem);
  }

  if (alerts.length && env.RESEND_API_KEY) {
    await fetch(env.RESEND_URL || 'https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        from: env.MAIL_FROM, to: env.MAIL_TO,
        subject: alerts.length === 1 ? 'Booking check: 1 thing to look at' : `Booking check: ${alerts.length} things to look at`,
        text: `${alerts.map((a) => `• ${a}`).join('\n\n')}\n\nAdmin: ${site.url}/admin/\n\nSquare may still need you to cancel or follow up; this email only flags it.`,
      }),
    }).then((r) => { if (!r.ok) console.error('alert email', r.status); }).catch((e) => console.error('alert email', e));
    run.report.alerts = alerts.length;
  }
}

/** Pulls new purchases and recent bookings from Square. Returns a short report for the admin. */
export async function syncSquare(env) {
  if (!env.SQUARE_ACCESS_TOKEN) throw Object.assign(new Error('SQUARE_ACCESS_TOKEN is not set in Cloudflare.'), { status: 0 });
  const run = newRun(env);
  await syncPurchases(env, run);
  await syncBookings(env, run);
  await sendAlerts(env, run);
  await setting(env, 'synced_at', new Date().toISOString());
  await setting(env, 'sync_error', '');
  return run.report;
}

// ---------- instant updates (Square webhooks) ----------
//
// Square calls /api/square-webhook within about a minute of a booking or payment. The hourly check stays as the backup.
// Stevie turns it on with one button in the admin ("Turn on instant updates"): the site registers itself with Square
// using SQUARE_ACCESS_TOKEN and keeps the signature key Square hands back (settings → webhook_*), so there is no
// extra secret to copy. Every call is checked against that key; anything unsigned is refused.

export const WEBHOOK_PATH = '/api/square-webhook';
const WEBHOOK_EVENTS = ['booking.created', 'booking.updated', 'payment.created', 'payment.updated'];
const webhookUrl = (env) => env.SQUARE_WEBHOOK_URL || `${site.url}${WEBHOOK_PATH}`;

/** Registers (or re-keys) this site's webhook subscription in Square. */
export async function enableWebhook(env) {
  const url = webhookUrl(env);
  const list = await sq(env, '/webhooks/subscriptions?include_disabled=true');
  const mine = (list.subscriptions || []).find((s) => s.notification_url === url);
  let sub;
  if (!mine) {
    sub = (await sq(env, '/webhooks/subscriptions', {
      idempotency_key: crypto.randomUUID(),
      subscription: { name: 'Threshold K9 website', event_types: WEBHOOK_EVENTS, notification_url: url, enabled: true },
    })).subscription;
  } else {
    // Already there (e.g. turned on before): make sure it's on with the right events, then get a fresh key we can store.
    await sq(env, `/webhooks/subscriptions/${mine.id}`, { subscription: { enabled: true, event_types: WEBHOOK_EVENTS } }, 'PUT');
    const k = await sq(env, `/webhooks/subscriptions/${mine.id}/signature-key`, { idempotency_key: crypto.randomUUID() });
    sub = { ...mine, signature_key: k.signature_key };
  }
  if (!sub?.signature_key) throw new Error('Square did not return a signature key.');
  await setting(env, 'webhook_subscription_id', sub.id);
  await setting(env, 'webhook_signature_key', sub.signature_key);
  return sub.id;
}

/** Asks Square to send a test event, and reports what our endpoint answered. */
export async function testWebhook(env) {
  const id = await setting(env, 'webhook_subscription_id');
  if (!id) throw new Error('Instant updates are not turned on.');
  const r = await sq(env, `/webhooks/subscriptions/${id}/test`, { event_type: 'booking.updated' });
  return r.subscription_test_result?.status_code;
}

export async function webhookStatus(env) {
  const [id, last] = await Promise.all([setting(env, 'webhook_subscription_id'), setting(env, 'webhook_last_at')]);
  return { on: !!id, last };
}

async function validSignature(key, url, body, given) {
  if (!key || !given) return false;
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(url + body)));
  const want = btoa(String.fromCharCode(...mac));
  if (want.length !== given.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

/** POST /api/square-webhook. Answers Square right away; the work happens after. */
export async function handleSquareWebhook(request, env, ctx) {
  const body = await request.text();
  const key = await setting(env, 'webhook_signature_key');
  if (!(await validSignature(key, webhookUrl(env), body, request.headers.get('x-square-hmacsha256-signature')))) {
    return new Response('bad signature', { status: 401 });
  }
  let event;
  try { event = JSON.parse(body); } catch { return new Response('bad json', { status: 400 }); }
  ctx.waitUntil(processEvent(env, event).catch((e) => console.error('square webhook', event?.type, e)));
  return new Response('ok');
}

/** GET from Square; a 404 comes back as null. */
const getOrNull = (env, path, key) => sq(env, path).then((r) => r[key] || null).catch((e) => (e.status === 404 ? null : Promise.reject(e)));

async function processEvent(env, event) {
  await setting(env, 'webhook_last_at', new Date().toISOString());
  if (!env.SQUARE_ACCESS_TOKEN) return;
  const run = newRun(env);
  if (String(event.type).startsWith('booking.')) {
    // Read the booking back from Square rather than trusting the event body.
    const id = event.data?.object?.booking?.id || String(event.data?.id || '').split(':')[0];
    if (!id) return;
    const b = await getOrNull(env, `/bookings/${encodeURIComponent(id)}`, 'booking');
    if (!b) return; // e.g. Square's test event, which names a made-up booking
    await saveBooking(env, b, run);
    // A brand-new booking: pick up a purchase made just before it, so a buyer who pays and books right away
    // isn't flagged as having no sessions.
    if (run.fresh.length) await syncPurchases(env, run).catch((e) => console.error('purchases before alert', e));
  } else if (String(event.type).startsWith('payment.')) {
    const id = event.data?.object?.payment?.id || event.data?.id;
    if (!id) return;
    const pay = await getOrNull(env, `/payments/${encodeURIComponent(id)}`, 'payment');
    if (!pay || pay.status !== 'COMPLETED' || !pay.order_id) return;
    if (pay.location_id && pay.location_id !== LOCATION_ID) return;
    const known = await env.DB.prepare('SELECT 1 FROM packages WHERE square_order_id = ?').bind(pay.order_id).first();
    if (known) return;
    // Looked up by id, so a bank payment that clears days later is still credited.
    const order = ((await sq(env, '/orders/batch-retrieve', { location_id: LOCATION_ID, order_ids: [pay.order_id] })).orders || [])[0];
    await savePurchase(env, pay, order, run);
  } else return;
  await sendAlerts(env, run);
}

/** Runs the sync and records any error for the admin to show. */
export async function syncAndRecord(env) {
  try {
    return { ok: true, ...(await syncSquare(env)) };
  } catch (e) {
    console.error('square sync', e);
    const msg = e.status === 401 || e.status === 403
      ? 'Square refused the access token. It may be the Sandbox token instead of Production, or it was replaced. Save a fresh Production token as SQUARE_ACCESS_TOKEN in Cloudflare.'
      : e.status === 0 ? e.message : `Couldn't reach Square (${e.message}). It will try again next hour.`;
    await setting(env, 'sync_error', msg).catch(() => {});
    return { ok: false, error: msg };
  }
}

export async function clientSummary(env, clientId) {
  const [p, b] = await env.DB.batch([
    env.DB.prepare('SELECT * FROM packages WHERE client_id = ?').bind(clientId),
    env.DB.prepare('SELECT * FROM square_bookings WHERE client_id = ?').bind(clientId),
  ]);
  return { ...summarize(p.results, b.results), bookings: b.results };
}

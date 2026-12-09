// Package tracker: credits packages from Square purchases and counts Package Session bookings against them.
//
// Runs every hour (cron in wrangler.jsonc) and when Stevie presses "Check Square now" in the admin.
// It only reads from Square; it never changes anything there.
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

async function sq(env, path, body) {
  const res = await fetch((env.SQUARE_BASE_URL || API) + path, {
    method: body ? 'POST' : 'GET',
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

/** Pulls new purchases and recent bookings from Square. Returns a short report for the admin. */
export async function syncSquare(env) {
  const report = { packages: 0, unmatched: 0, bookings: 0, alerts: 0 };
  if (!env.SQUARE_ACCESS_TOKEN) throw Object.assign(new Error('SQUARE_ACCESS_TOKEN is not set in Cloudflare.'), { status: 0 });
  const db = env.DB;
  const customer = customerCache(env);
  const alerts = [];

  // 1. Purchases: completed payments since the last check (a day of overlap; orders already stored are skipped).
  const since = (await setting(env, 'payments_synced_to')) || START;
  let newest = since;
  let cursor;
  do {
    const q = new URLSearchParams({ location_id: LOCATION_ID, begin_time: new Date(Date.parse(since) - DAY).toISOString(), sort_order: 'ASC', limit: '100' });
    if (cursor) q.set('cursor', cursor);
    const page = await sq(env, `/payments?${q}`);
    const pays = (page.payments || []).filter((p) => p.status === 'COMPLETED' && p.order_id);
    if (pays.length) {
      const known = new Set((await db.prepare(`SELECT square_order_id FROM packages WHERE square_order_id IN (${pays.map(() => '?').join(',')})`)
        .bind(...pays.map((p) => p.order_id)).all()).results.map((r) => r.square_order_id));
      const todo = pays.filter((p) => !known.has(p.order_id));
      const orders = todo.length ? (await sq(env, '/orders/batch-retrieve', { location_id: LOCATION_ID, order_ids: todo.map((p) => p.order_id) })).orders || [] : [];
      for (const pay of todo) {
        const order = orders.find((o) => o.id === pay.order_id);
        const pkg = order && packageFromOrder(order);
        if (!pkg) continue;
        const cust = await customer(pay.customer_id || order.customer_id, { email: pay.buyer_email_address, name: '' });
        const clientId = await matchClient(env, cust);
        const day = coloradoDate(pay.created_at);
        const note = [order.note, pay.note].filter(Boolean).join(' · ') || null;
        const phase = /crossing/i.test(note || '') ? 'Crossing' : /foundation/i.test(note || '') ? 'Foundations' : null;
        const r = await db.prepare(`INSERT INTO packages (client_id, label, size, eval_included, phase, purchased_on, expires_on, amount_cents,
            square_order_id, square_payment_id, buyer_name, buyer_email, buyer_phone, square_customer_id, note)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(square_order_id) DO NOTHING`)
          .bind(clientId, pkg.label, pkg.size, pkg.evalIncluded, phase, day, plusMonths(day, 12), pay.amount_money?.amount ?? null,
            order.id, pay.id, cust?.name || null, cust?.email || null, cust?.phone || null, cust?.id || null, note).run();
        if (!r.meta.changes) continue;
        report.packages++;
        if (!clientId) {
          report.unmatched++;
          alerts.push(`New purchase that isn't matched to a client yet: ${pkg.label}, ${cust?.name || cust?.email || 'unknown buyer'} (${day}). Match it on the admin home page.`);
        }
      }
    }
    for (const p of page.payments || []) if (p.created_at > newest) newest = p.created_at;
    cursor = page.cursor;
  } while (cursor);
  await setting(env, 'payments_synced_to', newest);

  // 2. Bookings: Package Sessions and Prepaid Evaluations from 31 days back to 62 days ahead (Square allows 31 days per request).
  const now = Date.now();
  const touched = new Set();
  const fresh = [];
  for (const [from, to] of [[-31, 0], [0, 31], [31, 62]]) {
    let bc;
    do {
      const q = new URLSearchParams({ location_id: LOCATION_ID, start_at_min: new Date(now + from * DAY).toISOString(), start_at_max: new Date(now + to * DAY).toISOString(), limit: '100' });
      if (bc) q.set('cursor', bc);
      const page = await sq(env, `/bookings?${q}`);
      for (const b of page.bookings || []) {
        const kind = (b.appointment_segments || []).map((s) => SERVICES[s.service_variation_id]).find(Boolean);
        if (!kind) continue;
        const old = await db.prepare('SELECT * FROM square_bookings WHERE id = ?').bind(b.id).first();
        const cancelled = /^CANCELLED|^DECLINED/.test(b.status);
        const cancelledAt = cancelled ? (old?.cancelled_at || b.updated_at) : null;
        if (old && old.status === b.status && old.start_at === b.start_at) continue;
        let clientId = old?.client_id ?? null, cust = null;
        if (!old) { cust = await customer(b.customer_id); clientId = await matchClient(env, cust); }
        await db.prepare(`INSERT INTO square_bookings (id, client_id, square_customer_id, customer_name, customer_email, kind, start_at, status, cancelled_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET start_at = excluded.start_at, status = excluded.status, cancelled_at = excluded.cancelled_at, updated_at = datetime('now')`)
          .bind(b.id, clientId, b.customer_id || null, cust?.name || null, cust?.email || null, kind, b.start_at, b.status, cancelledAt).run();
        report.bookings++;
        if (clientId) touched.add(clientId);
        if (!old && !cancelled && kind !== 'evaluation' && Date.parse(b.start_at) > now - DAY) fresh.push(b.id);
      }
      bc = page.cursor;
    } while (bc);
  }

  // 3. Alerts for new bookings that have no package behind them.
  for (const id of fresh) {
    const b = await db.prepare('SELECT * FROM square_bookings WHERE id = ? AND alerted = 0').bind(id).first();
    if (!b) continue;
    const what = b.kind === 'eval' ? 'Prepaid Evaluation' : 'Package Session';
    const when = new Date(b.start_at).toLocaleString('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    let problem = null;
    if (!b.client_id) problem = `${b.customer_name || b.customer_email || 'Someone'} booked a ${what} for ${when}, but they don't match a client in the admin, so there's no package to check.`;
    else {
      const s = await clientSummary(env, b.client_id);
      if ((b.kind === 'eval' ? s.evalUnpaid : s.unpaid).some((x) => x.id === b.id)) {
        const name = (await db.prepare('SELECT name FROM clients WHERE id = ?').bind(b.client_id).first())?.name;
        problem = b.kind === 'eval'
          ? `${name} booked a Prepaid Evaluation for ${when}, but has no Evaluation + bundle purchase on file.`
          : `${name} booked a Package Session for ${when}, but has no sessions left on an active package.`;
      }
    }
    if (problem) alerts.push(problem);
    await db.prepare('UPDATE square_bookings SET alerted = 1 WHERE id = ?').bind(id).run();
  }

  if (alerts.length && env.RESEND_API_KEY) {
    await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        from: env.MAIL_FROM, to: env.MAIL_TO,
        subject: alerts.length === 1 ? 'Package check: 1 thing to look at' : `Package check: ${alerts.length} things to look at`,
        text: `${alerts.map((a) => `• ${a}`).join('\n\n')}\n\nAdmin: https://thresholdk9llc.com/admin/\n\nSquare may still need you to cancel or follow up; this email only flags it.`,
      }),
    }).then((r) => { if (!r.ok) console.error('alert email', r.status); }).catch((e) => console.error('alert email', e));
    report.alerts = alerts.length;
  }
  await setting(env, 'synced_at', new Date().toISOString());
  await setting(env, 'sync_error', '');
  return report;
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

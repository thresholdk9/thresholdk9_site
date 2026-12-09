/** @jsxImportSource hono/jsx */
// Package tracker in the admin: packages on each client page, "needs attention" on the home page.
// The Square side (purchases, bookings, counting rules) lives in src/packages.js.
import { Hono } from 'hono';
import { KIND_LABEL, bookingStatus, clientSummary, coloradoDate, counts, getSetting, plusMonths, sessionsLeft, summarize, syncAndRecord, enableWebhook, testWebhook, webhookStatus } from '../packages.js';

type Env = { DB: D1Database; SQUARE_ACCESS_TOKEN?: string };
const app = new Hono<{ Bindings: Env }>();

const PHASES = ['Foundations', 'Crossing', 'Ascension', 'Other'];
const ymd = (v: any) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? String(v) : null);
const int = (v: any, min = 0, max = 500) => Math.min(max, Math.max(min, Math.round(Number(v) || 0)));
const back = (c: any, fallback: string) => {
  const ref = c.req.header('referer') || '';
  try { const u = new URL(ref); if (u.pathname.startsWith('/admin')) return u.pathname; } catch {}
  return fallback;
};

app.post('/admin/square/sync', async (c) => {
  const r: any = await syncAndRecord(c.env);
  const q = r.ok ? `sync=ok&n=${r.packages}&b=${r.bookings}` : 'sync=err';
  return c.redirect(`${back(c, '/admin/')}?${q}`);
});

// Instant updates: the site registers itself with Square (src/packages.js → enableWebhook), then asks Square for a test.
app.post('/admin/square/instant', async (c) => {
  let q = 'instant=on';
  try {
    await enableWebhook(c.env);
    const code = await testWebhook(c.env).catch(() => null);
    if (code && (code < 200 || code > 299)) q = `instant=test&code=${code}`;
  } catch (e: any) {
    console.error('enable webhook', e);
    q = 'instant=err';
  }
  return c.redirect(`${back(c, '/admin/')}?${q}#packages`);
});

app.post('/admin/square/instant-test', async (c) => {
  const code = await testWebhook(c.env).catch(() => null);
  return c.redirect(`${back(c, '/admin/')}?instant=${code && code >= 200 && code < 300 ? 'tested' : `test&code=${code || 0}`}#packages`);
});

/** Match a Square purchase (and that buyer's bookings) to a client. */
app.post('/admin/packages/:id/assign', async (c) => {
  const id = Number(c.req.param('id'));
  const clientId = Number((await c.req.parseBody()).client_id);
  const p: any = await c.env.DB.prepare('SELECT * FROM packages WHERE id = ?').bind(id).first();
  if (!p || !clientId) return c.redirect('/admin/');
  const db = c.env.DB;
  await db.batch([
    db.prepare('UPDATE packages SET client_id = ? WHERE id = ?').bind(clientId, id),
    ...(p.square_customer_id ? [
      db.prepare('UPDATE clients SET square_customer_id = ? WHERE id = ? AND square_customer_id IS NULL').bind(p.square_customer_id, clientId),
      db.prepare('UPDATE square_bookings SET client_id = ? WHERE square_customer_id = ? AND client_id IS NULL').bind(clientId, p.square_customer_id),
      db.prepare('UPDATE packages SET client_id = ? WHERE square_customer_id = ? AND client_id IS NULL').bind(clientId, p.square_customer_id),
    ] : []),
  ]);
  return c.redirect(`/admin/clients/${clientId}?saved=1#packages`);
});

/** Match a booking from someone the tracker didn't recognize. */
app.post('/admin/bookings/:id/assign', async (c) => {
  const id = c.req.param('id');
  const clientId = Number((await c.req.parseBody()).client_id);
  const b: any = await c.env.DB.prepare('SELECT * FROM square_bookings WHERE id = ?').bind(id).first();
  if (!b || !clientId) return c.redirect('/admin/');
  const db = c.env.DB;
  await db.batch([
    db.prepare('UPDATE square_bookings SET client_id = ? WHERE id = ?').bind(clientId, id),
    ...(b.square_customer_id ? [
      db.prepare('UPDATE clients SET square_customer_id = ? WHERE id = ? AND square_customer_id IS NULL').bind(b.square_customer_id, clientId),
      db.prepare('UPDATE square_bookings SET client_id = ? WHERE square_customer_id = ? AND client_id IS NULL').bind(clientId, b.square_customer_id),
    ] : []),
  ]);
  return c.redirect(`/admin/clients/${clientId}?saved=1#packages`);
});

/** Stevie's call on one booking: counts, doesn't count, or follow the 48-hour rule. */
app.post('/admin/bookings/:id/override', async (c) => {
  const v = String((await c.req.parseBody()).override);
  const o = v === '1' ? 1 : v === '0' ? 0 : null;
  const b: any = await c.env.DB.prepare('UPDATE square_bookings SET override = ? WHERE id = ? RETURNING client_id').bind(o, c.req.param('id')).first();
  return c.redirect(b?.client_id ? `/admin/clients/${b.client_id}?saved=1#packages` : '/admin/');
});

/** Add a package by hand (paid outside the payment links, Ascension, a comp, or sessions from before tracking). */
app.post('/admin/clients/:id/packages', async (c) => {
  const clientId = Number(c.req.param('id'));
  const f = await c.req.parseBody();
  const bought = ymd(f.purchased_on) || coloradoDate();
  const size = int(f.size, 1);
  await c.env.DB.prepare(`INSERT INTO packages (client_id, label, size, eval_included, phase, purchased_on, expires_on, used_before, note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(clientId, String(f.label || `${size}-session package`).slice(0, 120), size, f.eval_included ? 1 : 0,
      PHASES.includes(String(f.phase)) ? String(f.phase) : null, bought, ymd(f.expires_on) || plusMonths(bought, 12),
      int(f.used_before), String(f.note || '').slice(0, 500) || null).run();
  return c.redirect(`/admin/clients/${clientId}?saved=1#packages`);
});

app.post('/admin/packages/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const f = await c.req.parseBody();
  const p: any = await c.env.DB.prepare('SELECT * FROM packages WHERE id = ?').bind(id).first();
  if (!p) return c.notFound();
  const to = p.client_id ? `/admin/clients/${p.client_id}?saved=1#packages` : '/admin/';
  if (f.action === 'delete') { await c.env.DB.prepare('DELETE FROM packages WHERE id = ?').bind(id).run(); return c.redirect(to); }
  const bought = ymd(f.purchased_on) || p.purchased_on;
  await c.env.DB.prepare(`UPDATE packages SET label = ?, size = ?, eval_included = ?, phase = ?, purchased_on = ?, expires_on = ?, used_before = ?, note = ? WHERE id = ?`)
    .bind(String(f.label || p.label).slice(0, 120), int(f.size, 1), f.eval_included ? 1 : 0, PHASES.includes(String(f.phase)) ? String(f.phase) : null,
      bought, ymd(f.expires_on) || plusMonths(bought, 12), int(f.used_before), String(f.note || '').slice(0, 500) || null, id).run();
  return c.redirect(to);
});

export default app;

// ---------- data for the pages ----------

export async function syncStatus(env: any) {
  const [at, err, hook] = await Promise.all([getSetting(env, 'synced_at'), getSetting(env, 'sync_error'), webhookStatus(env)]);
  return { at, err, token: !!env.SQUARE_ACCESS_TOKEN, hook };
}

/** Everything the home page flags: unmatched purchases and bookings, bookings with no package, packages running low or expiring. */
export async function attention(env: any) {
  const db = env.DB;
  const [pk, bk, cl] = await db.batch([
    db.prepare('SELECT * FROM packages'),
    db.prepare('SELECT * FROM square_bookings'),
    db.prepare(`SELECT c.id, c.name, group_concat(d.name, ' & ') AS dogs FROM clients c LEFT JOIN dogs d ON d.client_id = c.id GROUP BY c.id ORDER BY c.name`),
  ]);
  const clients = cl.results;
  const name = (id: number) => { const x = clients.find((c: any) => c.id === id); return x ? `${x.dogs || '?'} · ${x.name}` : '?'; };
  const now = Date.now();
  const today = coloradoDate();
  const soon = plusMonths(today, 1);
  const unmatchedPacks = pk.results.filter((p: any) => !p.client_id);
  const unmatchedBookings = bk.results.filter((b: any) => !b.client_id && counts(b) && Date.parse(b.start_at) > now - 14 * 86400000);
  const problems: any[] = [];
  const low: any[] = [];
  for (const id of new Set(pk.results.filter((p: any) => p.client_id).map((p: any) => p.client_id).concat(bk.results.filter((b: any) => b.client_id).map((b: any) => b.client_id)))) {
    const s = summarize(pk.results.filter((p: any) => p.client_id === id), bk.results.filter((b: any) => b.client_id === id), today);
    for (const b of [...s.unpaid, ...s.evalUnpaid]) if (Date.parse(b.start_at) > now - 14 * 86400000) problems.push({ ...b, who: name(id as number) });
    const active = s.packs.filter((p) => !p.expired);
    if (!active.length) continue;
    const left = sessionsLeft(s);
    const expiring = active.find((p) => p.left > 0 && p.expires_on <= soon);
    if (left <= 1 || expiring) low.push({ id, who: name(id as number), left, expiring });
  }
  return { unmatchedPacks, unmatchedBookings, problems, low, clients };
}

// ---------- views ----------

const fmtDay = (ymdStr: string) => (ymdStr ? new Date(ymdStr + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '');
const fmtWhen = (iso: string) => new Date(iso).toLocaleString('en-US', { timeZone: 'America/Denver', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const money = (cents: number | null) => (cents == null ? '' : `$${(cents / 100).toLocaleString('en-US')}`);
const ago = (iso: string) => {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 2 ? 'just now' : m < 90 ? `${m} minutes ago` : m < 48 * 60 ? `${Math.round(m / 60)} hours ago` : fmtDay(iso.slice(0, 10));
};

export const SyncLine = ({ s, q, home }: { s: any; q?: Record<string, string>; home?: boolean }) => (
  <div class="sync-line">
    {q?.sync === 'ok' && <p class="ok small">Checked Square: {q.n || 0} new purchase{q.n === '1' ? '' : 's'}, {q.b || 0} booking update{q.b === '1' ? '' : 's'}.</p>}
    {!s.token ? <p class="warn small">Square isn't connected: the SQUARE_ACCESS_TOKEN secret is missing in Cloudflare.</p>
      : s.err ? <p class="warn small">{s.err}</p> : null}
    <form method="post" action="/admin/square/sync" class="inline-row">
      <span class="muted small">{s.at ? `Square checked ${ago(s.at)} · ${s.hook?.on ? 'backup check' : 'checks'} every hour` : 'Square not checked yet · checks every hour'}</span>
      <button class="btn small ghost" disabled={!s.token} data-busy="Checking…">Check Square now</button>
    </form>
    {q?.instant === 'on' && <p class="ok small">Instant updates are on. Square sent a test and the site answered.</p>}
    {q?.instant === 'tested' && <p class="ok small">Test sent: the site answered Square.</p>}
    {q?.instant === 'test' && <p class="warn small">Square's test didn't get through (answer {q.code || 'none'}). The hourly check still runs. Tell Claude.</p>}
    {q?.instant === 'err' && <p class="warn small">Couldn't turn on instant updates: Square refused. The hourly check still runs. Tell Claude.</p>}
    {home && s.token && (s.hook?.on ? (
      <form method="post" action="/admin/square/instant-test" class="inline-row">
        <span class="muted small">Instant updates on{s.hook.last ? ` · last one ${ago(s.hook.last)}` : ''}</span>
        <button class="link small" data-busy="Testing…">Send a test</button>
      </form>
    ) : (
      <form method="post" action="/admin/square/instant" class="inline-row">
        <span class="muted small">Bookings can show up within a minute instead of within the hour.</span>
        <button class="btn small" data-busy="Turning on…">Turn on instant updates</button>
      </form>
    ))}
  </div>
);

const ClientPick = ({ action, clients }: { action: string; clients: any[] }) => (
  <form method="post" action={action} class="inline-row">
    <select name="client_id" required>
      <option value="">Match to client…</option>
      {clients.map((c) => <option value={c.id}>{c.dogs || '(no dog)'} · {c.name}</option>)}
    </select>
    <button class="btn small ghost">Match</button>
  </form>
);

export const Attention = ({ a, s, q }: { a: any; s: any; q: Record<string, string> }) => {
  const nothing = !a.unmatchedPacks.length && !a.unmatchedBookings.length && !a.problems.length && !a.low.length;
  return (
    <section class="card" id="packages">
      <h2>Packages</h2>
      <SyncLine s={s} q={q} home />
      {nothing && <p class="muted">Nothing needs you. New package purchases from Square show up on each client's page automatically.</p>}
      {a.problems.length > 0 && <>
        <h3>Booked without a package</h3>
        <div class="rows">{a.problems.map((b: any) => (
          <a class="row" href={`/admin/clients/${b.client_id}#packages`}>
            <span class="row-main"><strong>{b.who}</strong> <span class="muted">· {KIND_LABEL[b.kind] || b.kind} {fmtWhen(b.start_at)}</span></span>
            <span class="pill red">{b.kind === 'eval' ? 'No Eval bundle on file' : 'No sessions left'}</span>
          </a>))}
        </div>
      </>}
      {a.unmatchedPacks.length > 0 && <>
        <h3>Purchases to match</h3>
        <p class="muted small">Square buyers who don't match a client's email or phone. Pick who it belongs to.</p>
        {a.unmatchedPacks.map((p: any) => (
          <div class="match-row">
            <p><strong>{p.label}</strong> · {money(p.amount_cents)} · {fmtDay(p.purchased_on)}<br />
              <span class="muted small">{[p.buyer_name, p.buyer_email, p.buyer_phone].filter(Boolean).join(' · ') || 'No buyer details from Square'}</span></p>
            <ClientPick action={`/admin/packages/${p.id}/assign`} clients={a.clients} />
          </div>))}
      </>}
      {a.unmatchedBookings.length > 0 && <>
        <h3>Bookings to match</h3>
        {a.unmatchedBookings.map((b: any) => (
          <div class="match-row">
            <p><strong>{KIND_LABEL[b.kind] || b.kind}</strong> · {fmtWhen(b.start_at)}<br />
              <span class="muted small">{[b.customer_name, b.customer_email].filter(Boolean).join(' · ') || 'No customer details from Square'}</span></p>
            <ClientPick action={`/admin/bookings/${b.id}/assign`} clients={a.clients} />
          </div>))}
      </>}
      {a.low.length > 0 && <>
        <h3>Running low or expiring</h3>
        <div class="rows">{a.low.map((x: any) => (
          <a class="row" href={`/admin/clients/${x.id}#packages`}>
            <span class="row-main"><strong>{x.who}</strong></span>
            <span class="row-sub">
              {x.left <= 1 && <span class="pill amber">{x.left === 0 ? 'No sessions left' : '1 session left'}</span>}
              {x.expiring && <span class="pill amber">{x.expiring.left} left, expires {fmtDay(x.expiring.expires_on)}</span>}
            </span>
          </a>))}
        </div>
      </>}
    </section>
  );
};

const PackageForm = ({ p, action }: { p: any; action: string }) => (
  <form method="post" action={action} class="pkg-form">
    <div class="fields-3">
      <label>Name<input type="text" name="label" value={p.label || ''} placeholder="e.g. 6-session pack" /></label>
      <label>Training sessions<input type="number" name="size" min="1" max="500" value={p.size ?? 6} required /></label>
      <label>Phase<select name="phase"><option value="">—</option>{PHASES.map((x) => <option selected={p.phase === x}>{x}</option>)}</select></label>
    </div>
    <div class="fields-3">
      <label>Bought<input type="date" name="purchased_on" value={p.purchased_on || coloradoDate()} /></label>
      <label>Expires <span class="hint">Blank = 12 months later</span><input type="date" name="expires_on" value={p.expires_on || ''} /></label>
      <label>Already used <span class="hint">Before tracking, or not booked in Square</span><input type="number" name="used_before" min="0" value={p.used_before || 0} /></label>
    </div>
    <label class="check"><input type="checkbox" name="eval_included" value="1" checked={!!p.eval_included} /> Includes a prepaid Evaluation</label>
    <label>Note<input type="text" name="note" value={p.note || ''} /></label>
    <div class="actions">
      <button class="btn small">{p.id ? 'Save' : 'Add package'}</button>
      {p.id && <button class="link small danger" name="action" value="delete" data-confirm="Delete this package? Its sessions will show as unpaid.">Delete package</button>}
    </div>
  </form>
);

export const PackagesCard = ({ client, sum, s, q }: { client: any; sum: any; s: any; q: Record<string, string> }) => {
  const left = sessionsLeft(sum);
  const now = Date.now();
  const recent = sum.bookings.slice().sort((a: any, b: any) => b.start_at.localeCompare(a.start_at)).slice(0, 12);
  return (
    <section class="card" id="packages">
      <div class="head"><h2>Packages</h2>{sum.packs.length > 0 && <span class={`pill ${left <= 1 ? 'amber' : 'active'}`}>{left} session{left === 1 ? '' : 's'} left</span>}</div>
      {sum.unpaid.length > 0 && <p class="warn">{sum.unpaid.length} Package Session{sum.unpaid.length === 1 ? ' is' : 's are'} booked with no sessions left to cover {sum.unpaid.length === 1 ? 'it' : 'them'}.</p>}
      {sum.evalUnpaid.length > 0 && <p class="warn">A Prepaid Evaluation is booked, but there's no Evaluation + bundle purchase on file.</p>}
      {sum.packs.length ? sum.packs.slice().reverse().map((p: any) => (
        <details class="pkg">
          <summary>
            <span><strong>{p.label}</strong>{p.phase && <span class="muted"> · {p.phase}</span>}</span>
            <span class="row-sub">
              <span class="muted small">{p.used} of {p.size} used · bought {fmtDay(p.purchased_on)} · {p.expired ? 'expired' : 'expires'} {fmtDay(p.expires_on)}</span>
              {p.eval_included ? <span class="pill">{p.evalBooking ? 'Evaluation booked' : 'Evaluation not booked yet'}</span> : null}
              <span class={`pill ${p.expired ? 'past' : p.left <= 1 ? 'amber' : 'active'}`}>{p.expired ? 'Expired' : `${p.left} left`}</span>
            </span>
          </summary>
          {(p.amount_cents != null || p.buyer_email) && <p class="muted small">From Square: {money(p.amount_cents)}{p.buyer_email ? ` · ${p.buyer_email}` : ''}{p.note ? ` · "${p.note}"` : ''}</p>}
          <PackageForm p={p} action={`/admin/packages/${p.id}`} />
        </details>
      )) : <p class="muted">No packages yet. Square purchases from the website's payment links appear here within the hour.</p>}

      {recent.length > 0 && <>
        <h3>Square bookings</h3>
        <div class="rows bookings">{recent.map((b: any) => {
          const on = sum.counted.has(b.id);
          return (
            <div class="row">
              <span class="row-main">{fmtWhen(b.start_at)} <span class="muted">· {KIND_LABEL[b.kind] || b.kind}</span></span>
              <span class="row-sub">
                <span class={`pill ${b.status === 'NO_SHOW' || (b.status === 'CANCELLED_BY_CUSTOMER' && on) ? 'amber' : Date.parse(b.start_at) > now && on ? 'new' : ''}`}>{bookingStatus(b)}</span>
                {b.kind === 'evaluation' ? <span class="muted small">Paid at booking</span> :
                <form method="post" action={`/admin/bookings/${b.id}/override`} class="override">
                  <select name="override" class="auto" aria-label="Does this booking use a session?">
                    <option value="" selected={b.override == null}>{on ? 'Uses a session (rule)' : "Doesn't use one (rule)"}</option>
                    <option value="1" selected={b.override === 1}>Uses a session</option>
                    <option value="0" selected={b.override === 0}>Doesn't use a session</option>
                  </select>
                  <noscript><button class="btn small ghost">Save</button></noscript>
                </form>}
              </span>
            </div>);
        })}</div>
        <p class="muted small">Rule: cancelled 48+ hours ahead doesn't use a session; later cancellations and no-shows do; cancelled by you doesn't.</p>
      </>}

      <details class="pkg add">
        <summary><span class="link">+ Add a package by hand</span></summary>
        <p class="muted small">For payments outside the website links (cash, Venmo, Ascension), a comp, or a package bought before tracking started.</p>
        <PackageForm p={{}} action={`/admin/clients/${client.id}/packages`} />
      </details>
      <SyncLine s={s} q={q} />
    </section>
  );
};

export { clientSummary };

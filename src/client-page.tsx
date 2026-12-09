/** @jsxImportSource hono/jsx */
// Private Client Pages: /client/<secret link>. One per client; the link is the only key, like Krazy Island's Private Buyer Pages.
// Shows: dog photos, upcoming sessions (from Square), sessions left, published Integration Plans, signed agreement and
// rabies certificate. Never shows Field Notes, Stevie's private notes, or plans she hasn't published.
import { Hono } from 'hono';
import site from '../site.json';
import { ensureSchema } from './db.js';
import { clientSummary, KIND_LABEL, sessionsLeft } from './packages.js';
import { PlanCopy } from './admin/sessions';
import { rabiesState, saveRabiesCert } from './rabies.js';

type Env = { DB: D1Database; FILES: R2Bucket; RESEND_API_KEY?: string; RESEND_URL?: string; MAIL_FROM?: string; MAIL_TO?: string };
const app = new Hono<{ Bindings: Env }>();
const TZ = 'America/Denver';

app.use('/client/*', async (c, next) => {
  if (!c.env.DB || !c.env.FILES) return c.text('Not available yet.', 503);
  await ensureSchema(c.env);
  await next();
  c.header('X-Robots-Tag', 'noindex, nofollow');
  c.header('Referrer-Policy', 'no-referrer'); // the link is the key: don't pass it on to other sites
  if (!c.res.headers.get('cache-control')) c.header('Cache-Control', 'private, no-store');
});

const byToken = (db: D1Database, token: string) =>
  /^[A-Za-z0-9_-]{16,64}$/.test(token) ? db.prepare('SELECT * FROM clients WHERE token = ?').bind(token).first<any>() : Promise.resolve(null);

const NotFound = () => (
  <Shell title="Page not found">
    <section class="cp-card"><h1>This link doesn't work</h1>
      <p>It may be mistyped, or Stevie may have sent you a new one. Email <a href={`mailto:${site.email}`}>{site.email}</a> and she'll send your current link.</p></section>
  </Shell>
);

app.get('/client/:token', async (c) => {
  const db = c.env.DB;
  const client = await byToken(db, c.req.param('token'));
  if (!client) return c.html(<NotFound />, 404);
  const [dogs, plans, docs] = await db.batch([
    db.prepare('SELECT id, name, photo_key, rabies_expires, rabies_reminded_at FROM dogs WHERE client_id = ? ORDER BY id').bind(client.id),
    db.prepare(`SELECT id, dog_id, session_no, session_date, plan, published_at FROM sessions
      WHERE client_id = ? AND published_at IS NOT NULL AND plan IS NOT NULL ORDER BY session_date DESC, id DESC`).bind(client.id),
    db.prepare(`SELECT id, dog_id, kind, label, created_at FROM documents WHERE client_id = ? AND kind IN ('agreement', 'rabies') ORDER BY id DESC`).bind(client.id),
  ]);
  const sum = await clientSummary(c.env, client.id);
  return c.html(<ClientHome client={client} dogs={dogs.results} plans={plans.results} docs={docs.results} sum={sum} base={`/client/${client.token}`} q={c.req.query()} />);
});

// New rabies certificate from the client. Stevie gets an email to check it and enter the new "good until" date.
app.post('/client/:token/dogs/:id/rabies', async (c) => {
  const client = await byToken(c.env.DB, c.req.param('token'));
  if (!client) return c.html(<NotFound />, 404);
  const dog: any = await c.env.DB.prepare('SELECT * FROM dogs WHERE id = ? AND client_id = ?').bind(Number(c.req.param('id')), client.id).first();
  if (!dog) return c.html(<NotFound />, 404);
  const f = await c.req.parseBody();
  const r = await saveRabiesCert(c.env, dog, f.cert, 'uploaded');
  if (r !== 'ok') return c.redirect(`/client/${client.token}?cert=${r}#rabies`);
  if (c.env.RESEND_API_KEY) {
    const admin = `${new URL(c.req.url).origin}/admin/clients/${client.id}#dog-card-${dog.id}`;
    await fetch(c.env.RESEND_URL || 'https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${c.env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: c.env.MAIL_FROM, to: c.env.MAIL_TO, reply_to: client.email,
        subject: `New rabies certificate: ${dog.name} (${client.name})`,
        text: `${client.name} uploaded a new rabies certificate for ${dog.name}.\n\nOpen it and enter its "good until" date on ${dog.name}'s card:\n${admin}\n\nUntil the date is updated, ${dog.name} stays on the rabies list on your admin home page.` }),
    }).then((x) => { if (!x.ok) console.error('cert notice', x.status); }).catch((e) => console.error('cert notice', e));
  }
  return c.redirect(`/client/${client.token}?cert=ok#rabies`);
});

app.get('/client/:token/plan/:sid', async (c) => {
  const db = c.env.DB;
  const client = await byToken(db, c.req.param('token'));
  if (!client) return c.html(<NotFound />, 404);
  const s: any = await db.prepare('SELECT * FROM sessions WHERE id = ? AND client_id = ? AND published_at IS NOT NULL AND plan IS NOT NULL')
    .bind(Number(c.req.param('sid')), client.id).first();
  if (!s) return c.html(<NotFound />, 404);
  const dog = await db.prepare('SELECT * FROM dogs WHERE id = ?').bind(s.dog_id).first();
  return c.html(<PlanCopy s={s} dog={dog} client={client} plan={JSON.parse(s.plan)} back={`/client/${client.token}`} />);
});

app.get('/client/:token/dogs/:id/photo', async (c) => {
  const client = await byToken(c.env.DB, c.req.param('token'));
  const dog: any = client && (await c.env.DB.prepare('SELECT photo_key FROM dogs WHERE id = ? AND client_id = ?').bind(Number(c.req.param('id')), client.id).first());
  const obj = dog?.photo_key && (await c.env.FILES.get(dog.photo_key));
  if (!obj) return c.notFound();
  return new Response(obj.body, { headers: { 'content-type': obj.httpMetadata?.contentType || 'image/jpeg', 'cache-control': 'private, max-age=86400' } });
});

app.get('/client/:token/files/:id', async (c) => {
  const client = await byToken(c.env.DB, c.req.param('token'));
  const doc: any = client && (await c.env.DB.prepare(`SELECT * FROM documents WHERE id = ? AND client_id = ? AND kind IN ('agreement', 'rabies')`)
    .bind(Number(c.req.param('id')), client.id).first());
  const obj = doc && (await c.env.FILES.get(doc.r2_key));
  if (!obj) return c.html(<NotFound />, 404);
  return new Response(obj.body, {
    headers: {
      'content-type': doc.content_type || 'application/octet-stream', 'content-disposition': 'inline', 'cache-control': 'private, no-store',
      'x-robots-tag': 'noindex', 'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'none'; img-src data: 'self'; style-src 'unsafe-inline'",
    },
  });
});

export default app;

// ---------- views ----------
const day = (ymd: string) => (ymd ? new Date(ymd + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) : '');
const longDay = (ymd: string) => (ymd ? new Date(ymd + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', day: 'numeric', year: 'numeric' }) : '');
const at = (iso: string) => new Date(iso).toLocaleString('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const first = (name: string) => String(name || '').trim().split(/\s+/)[0];

function Shell({ title, children }: { title: string; children: any }) {
  return (
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="robots" content="noindex,nofollow" />
        <meta name="referrer" content="no-referrer" />
        <meta name="theme-color" content="#0b0612" />
        <title>{title} · Threshold K9</title>
        <link rel="icon" type="image/png" href="/assets/img/favicon.png" />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin="" />
        <link href="https://fonts.googleapis.com/css2?family=Montserrat:wght@400;500;600&family=Playfair+Display:wght@500;600&display=swap" rel="stylesheet" />
        <link rel="stylesheet" href="/assets/client.css" />
      </head>
      <body>
        <header class="cp-top"><a href="/"><img src="/assets/img/logo-horizontal.png" alt="Threshold K9" width="243" height="110" /></a></header>
        <main class="cp-wrap">{children}</main>
        <footer class="cp-foot">
          <p>Questions? Email Stevie at <a href={`mailto:${site.email}`}>{site.email}</a>.</p>
          <p>This page is private to you. Please don't share the link.</p>
        </footer>
      </body>
    </html>
  );
}

const Photo = ({ base, d, size }: { base: string; d: any; size: string }) =>
  d.photo_key ? <img class={`cp-photo ${size}`} src={`${base}/dogs/${d.id}/photo?v=${encodeURIComponent(d.photo_key)}`} alt={`Photo of ${d.name}`} />
    : <span class={`cp-photo ${size} empty`} aria-hidden="true">{(d.name || '?').charAt(0).toUpperCase()}</span>;

const ClientHome = ({ client, dogs, plans, docs, sum, base, q }: { client: any; dogs: any[]; plans: any[]; docs: any[]; sum: any; base: string; q: Record<string, string> }) => {
  const now = Date.now();
  const upcoming = (sum.bookings as any[]).filter((b) => ['PENDING', 'ACCEPTED'].includes(b.status) && Date.parse(b.start_at) > now)
    .sort((a, b) => a.start_at.localeCompare(b.start_at));
  const packs = (sum.packs as any[]).filter((p) => !p.expired);
  const open = packs.filter((p) => p.left > 0);
  const left = sessionsLeft(sum);
  const names = dogs.map((d) => d.name).join(' & ');
  return (
    <Shell title={names || first(client.name)}>
      <div class="cp-hello">
        {dogs.length > 0 && <div class="cp-photos">{dogs.map((d) => <Photo base={base} d={d} size="lg" />)}</div>}
        <div>
          <p class="cp-eyebrow">Client page</p>
          <h1>{names || 'Welcome'}</h1>
          <p class="cp-sub">Hi {first(client.name)}. Everything for your training with Stevie, in one place.</p>
        </div>
      </div>

      <section class="cp-card">
        <h2>Upcoming sessions</h2>
        {upcoming.length ? (
          <ul class="cp-list">{upcoming.map((b) => (
            <li><strong>{at(b.start_at)}</strong> <span class="cp-muted">· {KIND_LABEL[b.kind] || 'Session'}{b.status === 'PENDING' ? ' · waiting for Stevie to confirm' : ''}</span></li>))}
          </ul>
        ) : <p class="cp-muted">Nothing booked right now.</p>}
        <p class="cp-actions"><a class="cp-btn" href="/client-booking/">Book a session</a></p>
        <p class="cp-small cp-muted">Need to cancel or reschedule? Use the link in your Square booking email at least 48 hours ahead.</p>
      </section>

      {packs.length > 0 && (
        <section class="cp-card">
          <h2>Sessions left</h2>
          <p class="cp-big"><b>{left}</b> {left === 1 ? 'session' : 'sessions'} left</p>
          {open.length > 0 && <ul class="cp-list">{open.map((p) => (
            <li>{p.label}: {p.left} of {p.size} left <span class="cp-muted">· use by {longDay(p.expires_on)}</span></li>))}
          </ul>}
          {left === 0 && <p class="cp-muted">Ready for more? <a href="/start/#returning">Add a package</a>.</p>}
        </section>
      )}

      <section class="cp-card">
        <h2>Homework: Integration Plans</h2>
        {plans.length ? (
          <ul class="cp-plans">{plans.map((s) => {
            const plan = JSON.parse(s.plan);
            const dog = dogs.find((d) => d.id === s.dog_id);
            return (
              <li><a href={`${base}/plan/${s.id}`}>
                <span class="cp-plan-head"><strong>Session {s.session_no || ''}{dogs.length > 1 && dog ? ` · ${dog.name}` : ''}</strong> <span class="cp-muted">{day(s.session_date)}</span></span>
                {plan.weekly_intention && <span class="cp-plan-sub">{plan.weekly_intention}</span>}
              </a></li>);
          })}</ul>
        ) : <p class="cp-muted">After a session with homework, Stevie posts your Integration Plan here.</p>}
      </section>

      {dogs.length > 0 && (
        <section class="cp-card" id="rabies">
          <h2>Rabies vaccine</h2>
          {q.cert === 'ok' && <p class="cp-ok">Thank you! Stevie will check the certificate and update the date.</p>}
          {q.cert === 'bad' && <p class="cp-warn">That file couldn't be used. Please choose a photo or PDF under 15 MB.</p>}
          {q.cert === 'none' && <p class="cp-warn">Please choose a photo or PDF of the certificate first.</p>}
          {dogs.map((d) => {
            const state = rabiesState(d.rabies_expires);
            const sent = docs.some((x) => x.kind === 'rabies' && x.dog_id === d.id && d.rabies_reminded_at && x.created_at > d.rabies_reminded_at);
            return (
              <div class="cp-rabies">
                <p class={state === 'expired' || state === 'soon' ? 'cp-due' : ''}>
                  <strong>{d.name}:</strong>{' '}
                  {state === 'none' ? 'Stevie will add the date from your certificate.'
                    : state === 'expired' ? `expired ${longDay(d.rabies_expires)}.`
                    : `good until ${longDay(d.rabies_expires)}.`}
                  {sent ? ' New certificate received; Stevie will update the date.' : state === 'expired' || state === 'soon' ? ' Please upload the new certificate.' : ''}
                </p>
                <form method="post" action={`${base}/dogs/${d.id}/rabies`} enctype="multipart/form-data" class="cp-upload">
                  <label>New certificate for {d.name} <span class="cp-small cp-muted">(photo or PDF)</span>
                    <input type="file" name="cert" accept="image/*,application/pdf" required /></label>
                  <button class="cp-btn small">Upload</button>
                </form>
              </div>);
          })}
        </section>
      )}

      {docs.length > 0 && (
        <section class="cp-card">
          <h2>Documents on file</h2>
          <ul class="cp-list">{docs.map((x) => <li><a href={`${base}/files/${x.id}`} target="_blank" rel="noopener noreferrer">{x.label}</a></li>)}</ul>
        </section>
      )}
    </Shell>
  );
};

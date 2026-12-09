/** @jsxImportSource hono/jsx */
// Admin pages (server-rendered HTML; no app to install). Styles: src/assets/admin.css.
import { SECTIONS } from '../intake-fields.js';
import { DogSessions } from './sessions';
import { Attention, PackagesCard } from './packages';
import { AddDog, ClientPageCard, ContactEdit, DogEdit, RemoveClient } from './clients';
import { longDay, rabiesState } from '../rabies.js';

const TZ = 'America/Denver';
// D1 stores UTC as "YYYY-MM-DD HH:MM:SS"; show it in Colorado time.
export const when = (utc: string, withTime = true) => {
  if (!utc) return '';
  const d = new Date(utc.replace(' ', 'T') + 'Z');
  return d.toLocaleString('en-US', withTime
    ? { timeZone: TZ, month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }
    : { timeZone: TZ, month: 'short', day: 'numeric', year: 'numeric' });
};

const STATUS: Record<string, string> = { new: 'New intake', active: 'Active client', past: 'Past client' };

export function Layout(p: { title: string; children: any; bare?: boolean }) {
  return (
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="robots" content="noindex,nofollow" />
        <title>{p.title} · Threshold K9 Admin</title>
        <link rel="icon" href="/assets/img/favicon.png" />
        <link rel="stylesheet" href="/assets/admin.css" />
      </head>
      <body>
        {!p.bare && (
          <header class="top">
            <a class="brand" href="/admin">Threshold K9 <span>Admin</span></a>
            <nav>
              <a href="/admin">Home</a>
              <a href="/admin/clients">Clients</a>
              <a href="/" target="_blank" rel="noopener">Website</a>
              <form method="post" action="/admin/logout"><button class="link">Log out</button></form>
            </nav>
          </header>
        )}
        <main class="wrap">{p.children}</main>
        {!p.bare && <script src="/assets/admin.js" defer></script>}
      </body>
    </html>
  );
}

export const LoginPage = (p: { error?: string; configured: boolean }) => (
  <Layout title="Log in" bare>
    <form class="card login" method="post" action="/admin/login">
      <h1>Threshold K9 Admin</h1>
      {!p.configured && <p class="warn">The admin password hasn't been set up yet (ADMIN_PASSWORD secret in Cloudflare).</p>}
      {p.error && <p class="warn">{p.error}</p>}
      <label>Password <input type="password" name="password" autocomplete="current-password" autofocus required /></label>
      <button class="btn">Log in</button>
      <p class="muted small">You'll stay logged in on this device for 30 days.</p>
    </form>
  </Layout>
);

export const NotReady = () => (
  <Layout title="Almost ready">
    <div class="card"><h1>Almost ready</h1>
      <p>The admin is installed, but its database and file storage aren't connected yet. Once they are, every new intake will show up here automatically.</p></div>
  </Layout>
);

type Flagged = { bite_history?: string; designation?: string; rabies_docs?: number };
const Flags = ({ f }: { f: Flagged }) => (f.bite_history !== 'Yes' && f.designation !== 'Yes' && f.rabies_docs !== 0) ? null : (
  <span class="flags">
    {f.bite_history === 'Yes' && <span class="pill red">Bite history</span>}
    {f.designation === 'Yes' && <span class="pill red">Dangerous/nuisance designation</span>}
    {f.rabies_docs === 0 && <span class="pill amber">No rabies certificate</span>}
  </span>
);

// The dog's photo, or a soft placeholder with the first letter of its name.
export const DogPhoto = ({ id, name, photoKey, size }: { id?: number; name: string; photoKey?: string; size: 'sm' | 'md' | 'lg' }) =>
  photoKey ? <img class={`dog-photo ${size}`} src={`/admin/dogs/${id}/photo?v=${encodeURIComponent(photoKey)}`} alt={`Photo of ${name}`} loading="lazy" />
    : <span class={`dog-photo ${size} empty`} aria-hidden="true">{(name || '?').trim().charAt(0).toUpperCase()}</span>;

const ClientRow = ({ r }: { r: any }) => (
  <a class="row" href={`/admin/clients/${r.id}`}>
    <DogPhoto id={r.photo_dog} name={r.dogs || r.name} photoKey={r.photo_key} size="sm" />
    <span class="row-main"><strong>{r.dogs || '(no dog yet)'}</strong> <span class="muted">· {r.name}</span></span>
    <span class="row-sub"><Flags f={r} /><span class="muted small">{r.city}{r.city ? ' · ' : ''}{when(r.last_intake || r.created_at, false)}</span></span>
  </a>
);

export const Dashboard = (p: { fresh: any[]; counts: Record<string, number>; att: any; sync: any; rabies: any[]; q: Record<string, string> }) => (
  <Layout title="Home">
    <h1>Hi Stevie</h1>
    <div class="stats">
      <a class="stat" href="/admin/clients?status=new"><b>{p.counts.new || 0}</b> new intakes</a>
      <a class="stat" href="/admin/clients?status=active"><b>{p.counts.active || 0}</b> active clients</a>
      <a class="stat" href="/admin/clients?status=past"><b>{p.counts.past || 0}</b> past clients</a>
    </div>
    <section class="card">
      <h2>New intakes to review</h2>
      {p.fresh.length ? <div class="rows">{p.fresh.map((r) => <ClientRow r={r} />)}</div>
        : <p class="muted">Nothing new. New intakes from the website appear here automatically.</p>}
    </section>
    <Attention a={p.att} s={p.sync} q={p.q} />
    <RabiesCard rows={p.rabies} />
  </Layout>
);

export const ClientsList = (p: { rows: any[]; q: string; status: string; removed?: boolean }) => (
  <Layout title="Clients">
    <div class="head"><h1>Clients</h1><a class="btn small" href="/admin/clients/new">+ Add client</a></div>
    {p.removed && <p class="ok">Client removed.</p>}
    <form class="filters" method="get">
      <input type="search" name="q" value={p.q} placeholder="Search name, dog, email, phone" />
      <select name="status">
        <option value="" selected={!p.status}>All</option>
        {Object.entries(STATUS).map(([v, l]) => <option value={v} selected={p.status === v}>{l}</option>)}
      </select>
      <button class="btn small">Search</button>
    </form>
    <section class="card">
      {p.rows.length ? <div class="rows">{p.rows.map((r) => <ClientRow r={r} />)}</div> : <p class="muted">No clients found.</p>}
    </section>
  </Layout>
);

const Answers = ({ a }: { a: Record<string, string> }) => (
  <div class="answers">
    {SECTIONS.filter(([title]) => title !== 'The Handler' && title !== 'Agreement').map(([title, fields]: any) => (
      <details open={title.startsWith('III') || title.startsWith('V.')}>
        <summary>{title}</summary>
        <dl>{fields.filter(([k]: any) => a[k]).map(([k, label]: any) => (<><dt>{label}</dt><dd>{a[k]}</dd></>))}</dl>
      </details>
    ))}
  </div>
);

export const ClientPage = (p: { c: any; dogs: any[]; intakes: any[]; docs: any[]; sessions?: any[]; saved?: string; err?: string; other?: string; photoError?: boolean; sum: any; sync: any; q: Record<string, string>; origin: string }) => {
  const { c } = p;
  return (
    <Layout title={c.name}>
      <p class="crumbs"><a href="/admin/clients">← Clients</a></p>
      <div class="head">
        <div class="title-photos">
          {p.dogs.map((d) => <DogPhoto id={d.id} name={d.name} photoKey={d.photo_key} size="md" />)}
          <h1>{p.dogs.map((d) => d.name).join(' & ') || c.name} <span class="muted">· {c.name}</span></h1>
        </div>
        <span class={`pill ${c.status}`}>{STATUS[c.status] || c.status}</span>
      </div>
      {p.saved && <p class="ok">{SAVED[p.saved] || 'Saved.'}</p>}
      {p.err && <p class="warn">{ERRORS[p.err] || 'Something was missing. Please try again.'}{p.err === 'email' && p.other && <> <a href={`/admin/clients/${p.other}`}>Open their file</a></>}</p>}
      {p.photoError && <p class="warn">That photo couldn't be used. Please choose a JPEG, PNG or HEIC photo under 15 MB.</p>}

      <div class="grid">
        <section class="card" id="contact">
          <h2>Contact</h2>
          <dl class="tight">
            <dt>Email</dt><dd><a href={`mailto:${c.email}`}>{c.email}</a></dd>
            <dt>Phone</dt><dd><a href={`tel:${(c.phone || '').replace(/[^\d+]/g, '')}`}>{c.phone}</a> · <a href={`sms:${(c.phone || '').replace(/[^\d+]/g, '')}`}>text</a></dd>
            <dt>Area</dt><dd>{c.city} {c.zip}</dd>
            <dt>Emergency</dt><dd>{c.emergency_name || c.emergency_phone ? <>{c.emergency_name}{c.emergency_name && c.emergency_phone ? ' · ' : ''}<a href={`tel:${(c.emergency_phone || '').replace(/[^\d+]/g, '')}`}>{c.emergency_phone}</a></> : <span class="muted">none on file</span>}</dd>
            <dt>Client since</dt><dd>{when(c.created_at, false)}</dd>
          </dl>
          <ContactEdit c={c} />
        </section>

        <section class="card">
          <h2>Status &amp; private notes</h2>
          <form method="post" action={`/admin/clients/${c.id}`}>
            <label>Status
              <select name="status">{Object.entries(STATUS).map(([v, l]) => <option value={v} selected={c.status === v}>{l}</option>)}</select>
            </label>
            <label>Notes (only you see these)<textarea name="notes" rows={4}>{c.notes || ''}</textarea></label>
            <button class="btn small">Save</button>
          </form>
        </section>
      </div>

      <ClientPageCard c={c} origin={p.origin} published={(p.sessions || []).filter((x) => x.published_at).length} />
      <PackagesCard client={c} sum={p.sum} s={p.sync} q={p.q} />

      {p.dogs.map((d) => {
        const docs = p.docs.filter((x) => x.dog_id === d.id);
        const intake = p.intakes.find((i) => i.dog_id === d.id);
        const a = intake ? JSON.parse(intake.answers) : {};
        return (
          <section class="card" id={`dog-card-${d.id}`}>
            <div class="dog-head">
              <div class="dog-photo-spot">
                <DogPhoto id={d.id} name={d.name} photoKey={d.photo_key} size="lg" />
                <form method="post" action={`/admin/dogs/${d.id}/photo`} enctype="multipart/form-data" class="photo-form">
                  <label class="btn small ghost">{d.photo_key ? 'Change photo' : 'Add photo'}
                    <input type="file" name="photo" accept="image/*" class="visually-hidden" />
                  </label>
                </form>
              </div>
              <div class="dog-info">
                <div class="head"><h2>{d.name}</h2><Flags f={{ ...d, rabies_docs: docs.filter((x) => x.kind === 'rabies').length }} /></div>
                <p class="muted">{[d.breed_age, d.weight, d.sex, d.fixed === 'Yes' ? 'spayed/neutered' : d.fixed === 'No' ? 'intact' : ''].filter(Boolean).join(' · ')}</p>
                <DogEdit d={d} />
              </div>
            </div>
            <DogSessions dog={d} sessions={(p.sessions || []).filter((s) => s.dog_id === d.id)} />
            <h3>Rabies vaccine <RabiesPill d={d} /></h3>
            <form class="rabies-form" method="post" action={`/admin/dogs/${d.id}/rabies`} enctype="multipart/form-data">
              <div class="fields-2">
                <label>Good until (from the certificate)<input type="date" name="rabies_expires" value={d.rabies_expires || ''} /></label>
                <label>New certificate <span class="hint">Optional. Photo or PDF.</span><input type="file" name="cert" accept="image/*,application/pdf" /></label>
              </div>
              <button class="btn small ghost">Save</button>
              <span class="muted small"> {d.rabies_reminded_at ? `Reminder emailed ${when(d.rabies_reminded_at, false)}${d.rabies_overdue_at ? `; "expired" email ${when(d.rabies_overdue_at, false)}` : ''}. A new date resets reminders.` : 'The client is emailed 30 days before this date, and again if it passes.'}</span>
            </form>
            <h3>Documents</h3>
            <ul class="docs">{docs.map((x) => <li><a href={`/admin/files/${x.id}`} target="_blank" rel="noopener">{x.label}</a> <span class="muted small">{when(x.created_at, false)}</span></li>)}</ul>
            {intake && <>
              <h3>Intake answers <span class="muted small">submitted {when(intake.created_at)} · agreement v{intake.agreement_version} signed by {a.signature}{a.media_optout === 'Yes' ? ' · declined marketing photos' : ''}</span></h3>
              <Answers a={a} />
            </>}
          </section>
        );
      })}
      <AddDog c={c} open={!p.dogs.length || p.err === 'dog'} />
      <RemoveClient c={c} open={p.err === 'sure'} />
    </Layout>
  );
};

const RABIES_PILL: Record<string, [string, string]> = { soon: ['Expires soon', 'amber'], expired: ['Expired', 'red'], none: ['No date entered', 'amber'] };
const RabiesPill = ({ d }: { d: any }) => {
  const p = RABIES_PILL[rabiesState(d.rabies_expires)];
  return p ? <span class={`pill ${p[1]}`}>{p[0]}</span> : null;
};

/** Home page: dogs whose rabies vaccine expires within 30 days, has expired, or has no date entered. */
export const RabiesCard = ({ rows }: { rows: any[] }) => {
  const dated = rows.filter((r) => r.state !== 'none');
  const undated = rows.filter((r) => r.state === 'none');
  return (
    <section class="card" id="rabies">
      <h2>Rabies vaccines</h2>
      {!rows.length && <p class="muted">Nothing due. Dogs show up here 30 days before their rabies vaccine expires.</p>}
      {dated.length > 0 && <div class="rows">{dated.map((r) => (
        <a class="row" href={`/admin/clients/${r.client_id}#dog-card-${r.id}`}>
          <span class="row-main"><strong>{r.name}</strong> <span class="muted">· {r.client_name}</span></span>
          <span class="row-sub">
            <span class={`pill ${r.state === 'expired' ? 'red' : 'amber'}`}>{r.state === 'expired' ? 'Expired' : 'Expires'} {longDay(r.rabies_expires)}</span>
            {r.newCert ? <span class="pill active">New certificate uploaded: enter its date</span>
              : <span class="muted small">{r.rabies_overdue_at ? 'Both reminders sent' : r.rabies_reminded_at ? 'Reminder sent' : 'Reminder goes out within the hour'}</span>}
          </span>
        </a>))}</div>}
      {undated.length > 0 && <>
        <h3>No "good until" date entered</h3>
        <p class="muted small">Reminders need the date from the certificate. Open the dog's card and enter it.</p>
        <div class="rows">{undated.map((r) => (
          <a class="row" href={`/admin/clients/${r.client_id}#dog-card-${r.id}`}>
            <span class="row-main"><strong>{r.name}</strong> <span class="muted">· {r.client_name}</span></span>
            <span class="row-sub">{r.last_cert ? <span class="muted small">Certificate on file</span> : <span class="pill amber">No certificate</span>}</span>
          </a>))}</div>
      </>}
    </section>
  );
};

const SAVED: Record<string, string> = { added: 'Client added.', 'page-emailed': 'Client page link emailed.', 'new-link': 'New link made. The old one no longer works.' };
const ERRORS: Record<string, string> = {
  cert: "That certificate couldn't be used. Please choose a photo or PDF under 15 MB. The date was saved.",
  mail: "The email didn't go out. Try again in a minute; if it keeps failing, tell Claudia.",
  nomail: 'Email isn\'t set up (RESEND_API_KEY secret in Cloudflare).',
  contact: 'Contact details need a name and a valid email.',
  email: 'Another client already has that email, so nothing was changed.',
  dog: "Please add the dog's name.",
  sure: 'Tick the box to confirm before removing.',
};

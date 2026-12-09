/** @jsxImportSource hono/jsx */
// Client admin basics: add a client by hand, edit contact and dog details, add or remove a dog,
// remove a whole client (for tests and duplicates). Mounted by src/admin/app.tsx behind the admin login.
import { Hono } from 'hono';
import { randomToken } from '../db.js';
import { forgetPage } from '../notes-ai.js';
import { firstName, mailReady, sendClientEmail } from '../mail.js';
import { Layout } from './views';

type Env = { DB: D1Database; FILES: R2Bucket; ANTHROPIC_API_KEY?: string; ANTHROPIC_BASE_URL?: string; RESEND_API_KEY?: string; MAIL_FROM?: string };
const app = new Hono<{ Bindings: Env }>();

const str = (v: any, max = 200) => String(Array.isArray(v) ? v[0] ?? '' : v ?? '').trim().slice(0, max);
const yesNo = (v: any) => (['Yes', 'No'].includes(str(v)) ? str(v) : null);
const STATUSES = ['new', 'active', 'past'];
const emailOk = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

const contactFrom = (f: Record<string, any>) => ({
  name: str(f.name), email: str(f.email).toLowerCase(), phone: str(f.phone, 40), city: str(f.city, 80), zip: str(f.zip, 12),
  emergency_name: str(f.emergency_name), emergency_phone: str(f.emergency_phone, 40),
});
const dogFrom = (f: Record<string, any>, prefix = '') => ({
  name: str(f[prefix + 'name'], 80), breed_age: str(f[prefix + 'breed_age']), weight: str(f[prefix + 'weight'], 40),
  sex: ['Male', 'Female'].includes(str(f[prefix + 'sex'])) ? str(f[prefix + 'sex']) : null,
  fixed: yesNo(f[prefix + 'fixed']), bite_history: yesNo(f[prefix + 'bite_history']), designation: yesNo(f[prefix + 'designation']),
});
const sameEmail = (db: D1Database, email: string, notId = 0) =>
  db.prepare('SELECT id, name FROM clients WHERE lower(email) = lower(?) AND id != ?').bind(email, notId).first<any>();

// ---------- add a client ----------
app.get('/admin/clients/new', (c) => c.html(<NewClient f={{ status: 'active' }} />));

app.post('/admin/clients/new', async (c) => {
  const f = await c.req.parseBody();
  const k = contactFrom(f);
  const dog = dogFrom(f, 'dog_');
  const status = STATUSES.includes(str(f.status)) ? str(f.status) : 'active';
  const notes = str(f.notes, 20000);
  let error = '';
  if (!k.name) error = "Please add the client's name.";
  else if (!emailOk(k.email)) error = 'Please add a valid email address. Plans and reminders go to it, and it links future intakes to this file.';
  const dup = !error && (await sameEmail(c.env.DB, k.email));
  if (dup) error = `${dup.name} already has that email.`;
  if (error) return c.html(<NewClient f={{ ...f, status }} error={error} dupId={dup ? dup.id : undefined} />, 400);

  const row: any = await c.env.DB.prepare(`INSERT INTO clients (token, name, email, phone, city, zip, emergency_name, emergency_phone, status, notes)
    VALUES (?,?,?,?,?,?,?,?,?,?) RETURNING id`)
    .bind(randomToken(), k.name, k.email, k.phone, k.city, k.zip, k.emergency_name, k.emergency_phone, status, notes || null).first();
  if (dog.name) await insertDog(c.env.DB, row.id, dog);
  return c.redirect(`/admin/clients/${row.id}?saved=added`);
});

const insertDog = (db: D1Database, clientId: number, d: ReturnType<typeof dogFrom>) =>
  db.prepare('INSERT INTO dogs (client_id, name, breed_age, weight, sex, fixed, bite_history, designation) VALUES (?,?,?,?,?,?,?,?)')
    .bind(clientId, d.name, d.breed_age, d.weight, d.sex, d.fixed, d.bite_history, d.designation).run();

// ---------- edit contact details ----------
app.post('/admin/clients/:id/contact', async (c) => {
  const id = Number(c.req.param('id'));
  const k = contactFrom(await c.req.parseBody());
  if (!k.name || !emailOk(k.email)) return c.redirect(`/admin/clients/${id}?err=contact#contact`);
  const dup = await sameEmail(c.env.DB, k.email, id);
  if (dup) return c.redirect(`/admin/clients/${id}?err=email&other=${dup.id}#contact`);
  await c.env.DB.prepare(`UPDATE clients SET name=?, email=?, phone=?, city=?, zip=?, emergency_name=?, emergency_phone=?, updated_at=datetime('now') WHERE id=?`)
    .bind(k.name, k.email, k.phone, k.city, k.zip, k.emergency_name, k.emergency_phone, id).run();
  return c.redirect(`/admin/clients/${id}?saved=1`);
});

// ---------- dogs ----------
app.post('/admin/clients/:id/dogs', async (c) => {
  const id = Number(c.req.param('id'));
  const d = dogFrom(await c.req.parseBody());
  if (!d.name) return c.redirect(`/admin/clients/${id}?err=dog#add-dog`);
  if (!(await c.env.DB.prepare('SELECT id FROM clients WHERE id = ?').bind(id).first())) return c.notFound();
  await insertDog(c.env.DB, id, d);
  return c.redirect(`/admin/clients/${id}?saved=1`);
});

app.post('/admin/dogs/:id/edit', async (c) => {
  const id = Number(c.req.param('id'));
  const d = dogFrom(await c.req.parseBody());
  const dog: any = await c.env.DB.prepare('SELECT client_id FROM dogs WHERE id = ?').bind(id).first();
  if (!dog) return c.notFound();
  if (!d.name) return c.redirect(`/admin/clients/${dog.client_id}?err=dog#dog-${id}`);
  await c.env.DB.prepare('UPDATE dogs SET name=?, breed_age=?, weight=?, sex=?, fixed=?, bite_history=?, designation=? WHERE id=?')
    .bind(d.name, d.breed_age, d.weight, d.sex, d.fixed, d.bite_history, d.designation, id).run();
  return c.redirect(`/admin/clients/${dog.client_id}?saved=1`);
});

// Removing a dog removes its sessions, intake answers, documents and photos, from the database and from storage.
app.post('/admin/dogs/:id/delete', async (c) => {
  const db = c.env.DB;
  const id = Number(c.req.param('id'));
  const dog: any = await db.prepare('SELECT * FROM dogs WHERE id = ?').bind(id).first();
  if (!dog) return c.notFound();
  const [pages, docs] = await db.batch([
    db.prepare('SELECT p.* FROM session_pages p JOIN sessions s ON s.id = p.session_id WHERE s.dog_id = ?').bind(id),
    db.prepare('SELECT r2_key FROM documents WHERE dog_id = ?').bind(id),
  ]);
  for (const p of pages.results as any[]) await forgetPage(c.env, p);
  const keys = [...(pages.results as any[]).map((p) => p.r2_key), ...(docs.results as any[]).map((d) => d.r2_key), dog.photo_key].filter(Boolean);
  if (keys.length) await c.env.FILES.delete(keys);
  await db.batch([
    db.prepare('DELETE FROM session_pages WHERE session_id IN (SELECT id FROM sessions WHERE dog_id = ?)').bind(id),
    db.prepare('DELETE FROM sessions WHERE dog_id = ?').bind(id),
    db.prepare('DELETE FROM documents WHERE dog_id = ?').bind(id),
    db.prepare('DELETE FROM intakes WHERE dog_id = ?').bind(id),
    db.prepare('DELETE FROM dogs WHERE id = ?').bind(id),
  ]);
  return c.redirect(`/admin/clients/${dog.client_id}?saved=1`);
});

// ---------- Private Client Page (src/client-page.tsx) ----------
export const pageUrl = (origin: string, c: any) => `${origin}/client/${c.token}`;

app.post('/admin/clients/:id/page-email', async (c) => {
  const id = Number(c.req.param('id'));
  const client: any = await c.env.DB.prepare('SELECT * FROM clients WHERE id = ?').bind(id).first();
  if (!client) return c.notFound();
  if (!mailReady(c.env)) return c.redirect(`/admin/clients/${id}?err=nomail#client-page`);
  const dogs = (await c.env.DB.prepare('SELECT name FROM dogs WHERE client_id = ? ORDER BY id').bind(id).all()).results.map((d: any) => d.name).join(' & ');
  try {
    await sendClientEmail(c.env, {
      to: client.email, subject: 'Your Threshold K9 client page',
      lines: [`Hi ${firstName(client.name)},`,
        `Here's your private client page${dogs ? ` for ${dogs}` : ''}. It has your upcoming sessions, sessions left, your homework (Integration Plans) after each session, and your signed agreement.`],
      button: { text: 'Open your client page', href: pageUrl(new URL(c.req.url).origin, client) },
      after: ['Bookmark it or keep this email. The link is private to you, so please don\'t share it.'],
    });
  } catch (e) { console.error('page email', e); return c.redirect(`/admin/clients/${id}?err=mail#client-page`); }
  await c.env.DB.prepare(`UPDATE clients SET page_emailed_at = datetime('now') WHERE id = ?`).bind(id).run();
  return c.redirect(`/admin/clients/${id}?saved=page-emailed#client-page`);
});

// A fresh link, if the old one was forwarded or shared. The old link stops working right away.
app.post('/admin/clients/:id/new-link', async (c) => {
  const id = Number(c.req.param('id'));
  await c.env.DB.prepare('UPDATE clients SET token = ?, page_emailed_at = NULL WHERE id = ?').bind(randomToken(), id).run();
  return c.redirect(`/admin/clients/${id}?saved=new-link#client-page`);
});

// ---------- remove a whole client ----------
// Everything in the file goes, including stored files. Square purchases and bookings stay in the
// package tracker, unassigned, so a real purchase is never lost; it shows up under "Purchases to match" again.
app.post('/admin/clients/:id/delete', async (c) => {
  const db = c.env.DB;
  const id = Number(c.req.param('id'));
  const f = await c.req.parseBody();
  const client: any = await db.prepare('SELECT id FROM clients WHERE id = ?').bind(id).first();
  if (!client) return c.notFound();
  if (str(f.sure) !== 'yes') return c.redirect(`/admin/clients/${id}?err=sure#remove`);
  const pages = (await db.prepare('SELECT p.* FROM session_pages p JOIN sessions s ON s.id = p.session_id WHERE s.client_id = ?').bind(id).all()).results as any[];
  for (const p of pages) await forgetPage(c.env, p);
  // Every stored file for a client lives under clients/<id>/.
  let cursor: string | undefined;
  do {
    const listed = await c.env.FILES.list({ prefix: `clients/${id}/`, cursor });
    if (listed.objects.length) await c.env.FILES.delete(listed.objects.map((o) => o.key));
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);
  const stray = pages.map((p) => p.r2_key).filter((k) => !k.startsWith(`clients/${id}/`));
  if (stray.length) await c.env.FILES.delete(stray);
  await db.batch([
    db.prepare('DELETE FROM session_pages WHERE session_id IN (SELECT id FROM sessions WHERE client_id = ?)').bind(id),
    db.prepare('DELETE FROM sessions WHERE client_id = ?').bind(id),
    db.prepare('DELETE FROM documents WHERE client_id = ?').bind(id),
    db.prepare('DELETE FROM intakes WHERE client_id = ?').bind(id),
    db.prepare('DELETE FROM dogs WHERE client_id = ?').bind(id),
    db.prepare('UPDATE packages SET client_id = NULL WHERE client_id = ?').bind(id),
    db.prepare('UPDATE square_bookings SET client_id = NULL WHERE client_id = ?').bind(id),
    db.prepare('DELETE FROM clients WHERE id = ?').bind(id),
  ]);
  return c.redirect('/admin/clients?removed=1');
});

export default app;

// ---------- views ----------
const Opt = ({ v, cur, label }: { v: string; cur: any; label?: string }) => <option value={v} selected={(cur ?? '') === v}>{label ?? (v || '—')}</option>;

export const ContactFields = ({ c }: { c: any }) => (
  <>
    <div class="fields-2">
      <label>Name<input name="name" value={c.name || ''} required autocomplete="off" /></label>
      <label>Email<input type="email" name="email" value={c.email || ''} required autocomplete="off" /></label>
      <label>Phone<input type="tel" name="phone" value={c.phone || ''} autocomplete="off" /></label>
      <div class="fields-city">
        <label>City<input name="city" value={c.city || ''} autocomplete="off" /></label>
        <label>ZIP<input name="zip" value={c.zip || ''} inputmode="numeric" autocomplete="off" /></label>
      </div>
      <label>Emergency contact<input name="emergency_name" value={c.emergency_name || ''} autocomplete="off" /></label>
      <label>Emergency phone<input type="tel" name="emergency_phone" value={c.emergency_phone || ''} autocomplete="off" /></label>
    </div>
  </>
);

export const DogFields = ({ d, prefix = '' }: { d: any; prefix?: string }) => (
  <>
    <div class="fields-2">
      <label>Dog's name<input name={prefix + 'name'} value={d.name || ''} required={!prefix} autocomplete="off" /></label>
      <label>Breed &amp; age<input name={prefix + 'breed_age'} value={d.breed_age || ''} autocomplete="off" /></label>
    </div>
    <div class="fields-3">
      <label>Weight<input name={prefix + 'weight'} value={d.weight || ''} autocomplete="off" /></label>
      <label>Sex<select name={prefix + 'sex'}><Opt v="" cur={d.sex} /><Opt v="Male" cur={d.sex} /><Opt v="Female" cur={d.sex} /></select></label>
      <label>Spayed/neutered<select name={prefix + 'fixed'}><Opt v="" cur={d.fixed} /><Opt v="Yes" cur={d.fixed} /><Opt v="No" cur={d.fixed} /></select></label>
    </div>
    <div class="fields-2">
      <label>Bite history<select name={prefix + 'bite_history'}><Opt v="" cur={d.bite_history} /><Opt v="No" cur={d.bite_history} /><Opt v="Yes" cur={d.bite_history} /></select></label>
      <label>Dangerous/nuisance designation<select name={prefix + 'designation'}><Opt v="" cur={d.designation} /><Opt v="No" cur={d.designation} /><Opt v="Yes" cur={d.designation} /></select></label>
    </div>
  </>
);

const NewClient = ({ f, error, dupId }: { f: any; error?: string; dupId?: number }) => {
  const dog = Object.fromEntries(Object.entries(f).filter(([k]) => k.startsWith('dog_')).map(([k, v]) => [k.slice(4), v]));
  return (
    <Layout title="Add a client">
      <p class="crumbs"><a href="/admin/clients">← Clients</a></p>
      <h1>Add a client</h1>
      <p class="muted">For clients who haven't filled out the intake form, like the ones you already work with. If they fill it out later with the same email, it joins this file.</p>
      {error && <p class="warn">{error}{dupId && <> <a href={`/admin/clients/${dupId}`}>Open their file</a></>}</p>}
      <form method="post" action="/admin/clients/new">
        <section class="card">
          <h2>Client</h2>
          <ContactFields c={f} />
          <div class="fields-2">
            <label>Status
              <select name="status"><Opt v="active" cur={f.status} label="Active client" /><Opt v="new" cur={f.status} label="New intake" /><Opt v="past" cur={f.status} label="Past client" /></select>
            </label>
          </div>
          <label>Notes (only you see these)<textarea name="notes" rows={3}>{f.notes || ''}</textarea></label>
        </section>
        <section class="card">
          <h2>Dog</h2>
          <p class="muted small">Optional. You can add more dogs from the client's page.</p>
          <DogFields d={dog} prefix="dog_" />
        </section>
        <button class="btn">Add client</button>
      </form>
    </Layout>
  );
};

export const ClientPageCard = ({ c, origin, published }: { c: any; origin: string; published: number }) => {
  const url = pageUrl(origin, c);
  return (
    <section class="card" id="client-page">
      <div class="head"><h2>Client page</h2><span class="muted small">{published} {published === 1 ? 'plan' : 'plans'} published</span></div>
      <p class="muted small">Their private page: upcoming sessions, sessions left, published plans and signed agreement. Never your Field Notes or private notes.</p>
      <p class="link-box"><code>{url}</code></p>
      <div class="actions">
        <a class="btn small ghost" href={url} target="_blank" rel="noopener">Open</a>
        <button type="button" class="btn small ghost" data-copy={url}>Copy link</button>
        <form method="post" action={`/admin/clients/${c.id}/page-email`}>
          <button class="btn small" data-confirm={`Email ${c.name} (${c.email}) a link to their client page?`}>Email link to client</button>
        </form>
      </div>
      <p class="muted small">{c.page_emailed_at ? `Link emailed ${new Date(c.page_emailed_at.replace(' ', 'T') + 'Z').toLocaleDateString('en-US', { timeZone: 'America/Denver', month: 'short', day: 'numeric', year: 'numeric' })}. ` : 'Link not emailed yet. '}
        Plan emails include the link too.</p>
      <form method="post" action={`/admin/clients/${c.id}/new-link`}>
        <button class="link small" data-confirm="Make a new link? The old one stops working right away, so send the client the new one.">Make a new link</button>
        <span class="muted small"> (if the link got shared)</span>
      </form>
    </section>
  );
};

// On the client page: edit contact (inside the Contact card), edit or remove a dog, add a dog, remove the client.
export const ContactEdit = ({ c }: { c: any }) => (
  <details class="pkg edit"><summary><span class="link">Edit contact details</span></summary>
    <form method="post" action={`/admin/clients/${c.id}/contact`}>
      <ContactFields c={c} />
      <button class="btn small">Save contact details</button>
    </form>
  </details>
);

export const DogEdit = ({ d }: { d: any }) => (
  <details class="pkg edit" id={`dog-${d.id}`}><summary><span class="link">Edit dog details</span></summary>
    <form method="post" action={`/admin/dogs/${d.id}/edit`}>
      <DogFields d={d} />
      <div class="foot-row">
        <button class="btn small">Save dog details</button>
        <button class="link small danger" formaction={`/admin/dogs/${d.id}/delete`}
          data-confirm={`Remove ${d.name} from this client? This deletes ${d.name}'s sessions, plans, intake answers, signed agreement, documents and photo. It can't be undone.`}>Remove {d.name}</button>
      </div>
    </form>
  </details>
);

export const AddDog = ({ c, open }: { c: any; open?: boolean }) => (
  <details class="card" id="add-dog" open={open}>
    <summary><h2>Add a dog</h2></summary>
    <form method="post" action={`/admin/clients/${c.id}/dogs`}>
      <DogFields d={{}} />
      <button class="btn small">Add dog</button>
    </form>
  </details>
);

export const RemoveClient = ({ c, open }: { c: any; open?: boolean }) => (
  <details class="card" id="remove" open={open}>
    <summary><h2 class="danger">Remove this client</h2></summary>
    <p>For test entries and duplicates. This deletes {c.name}'s whole file: dogs, sessions, plans, intake answers, signed agreements, documents and photos. It can't be undone.</p>
    <p class="muted small">Square purchases and bookings aren't deleted. They go back to "Purchases to match" and "Bookings to match" on the home page.</p>
    <form method="post" action={`/admin/clients/${c.id}/delete`}>
      <label class="check"><input type="checkbox" name="sure" value="yes" required /> Yes, remove {c.name} and everything in their file</label>
      <button class="btn small danger-btn" data-confirm={`Remove ${c.name}'s whole file? This can't be undone.`}>Remove client</button>
    </form>
  </details>
);

/** @jsxImportSource hono/jsx */
// Stevie's admin area: /admin. Everything here requires the admin login.
import { Hono } from 'hono';
import { ensureSchema } from '../db.js';
import { checkPassword, endSession, isAdmin, startSession } from './auth.js';
import { ClientPage, ClientsList, Dashboard, LoginPage, NotReady } from './views';
import sessions from './sessions';
import clientsAdmin from './clients';
import packages, { attention, clientSummary, syncStatus } from './packages';
import { rabiesList, saveRabiesCert } from '../rabies.js';

type Env = { DB: D1Database; FILES: R2Bucket; RESEND_API_KEY?: string; MAIL_FROM?: string; MAIL_TO?: string; ADMIN_PASSWORD?: string; SESSION_SECRET?: string; ANTHROPIC_API_KEY?: string; ANTHROPIC_BASE_URL?: string; SQUARE_ACCESS_TOKEN?: string };
const app = new Hono<{ Bindings: Env }>();

app.use('/admin/*', async (c, next) => {
  await next();
  c.header('X-Robots-Tag', 'noindex, nofollow');
  c.header('Cache-Control', 'no-store');
});

app.get('/admin/login', async (c) => ((await isAdmin(c)) ? c.redirect('/admin') : c.html(<LoginPage configured={!!c.env.ADMIN_PASSWORD} />)));

app.post('/admin/login', async (c) => {
  const form = await c.req.parseBody();
  if (await checkPassword(c, form.password)) {
    await startSession(c);
    return c.redirect('/admin');
  }
  await new Promise((r) => setTimeout(r, 800)); // slows down password guessing
  return c.html(<LoginPage configured={!!c.env.ADMIN_PASSWORD} error="That password didn't match." />, 401);
});

app.post('/admin/logout', (c) => { endSession(c); return c.redirect('/admin/login'); });

// Everything below needs a login, plus the database.
app.use('/admin/*', async (c, next) => {
  if (!(await isAdmin(c))) return c.redirect('/admin/login');
  if (!c.env.DB || !c.env.FILES) return c.html(<NotReady />);
  await ensureSchema(c.env);
  return next();
});
app.get('/admin', (c) => c.redirect('/admin/'));

// Add, edit and remove clients and dogs by hand (src/admin/clients.tsx). Mounted before /admin/clients/:id so "new" isn't read as an id.
app.route('/', clientsAdmin);

// One row per client: dog names, flags, and whether a rabies certificate is on file.
const CLIENT_ROWS = `
  SELECT c.*, group_concat(d.name, ' & ') AS dogs,
    max(CASE WHEN d.bite_history = 'Yes' THEN 'Yes' END) AS bite_history,
    max(CASE WHEN d.designation = 'Yes' THEN 'Yes' END) AS designation,
    (SELECT count(*) FROM documents x WHERE x.client_id = c.id AND x.kind = 'rabies') AS rabies_docs,
    (SELECT max(created_at) FROM intakes i WHERE i.client_id = c.id) AS last_intake,
    (SELECT d3.id FROM dogs d3 WHERE d3.client_id = c.id AND d3.photo_key IS NOT NULL ORDER BY d3.id LIMIT 1) AS photo_dog,
    (SELECT d3.photo_key FROM dogs d3 WHERE d3.client_id = c.id AND d3.photo_key IS NOT NULL ORDER BY d3.id LIMIT 1) AS photo_key
  FROM clients c LEFT JOIN dogs d ON d.client_id = c.id`;

app.get('/admin/', async (c) => {
  const db = c.env.DB;
  const fresh = (await db.prepare(`${CLIENT_ROWS} WHERE c.status = 'new' GROUP BY c.id ORDER BY last_intake DESC`).all()).results;
  const counts = Object.fromEntries((await db.prepare('SELECT status, count(*) n FROM clients GROUP BY status').all()).results.map((r: any) => [r.status, r.n]));
  const [att, sync, rabies] = await Promise.all([attention(c.env), syncStatus(c.env), rabiesList(c.env)]);
  return c.html(<Dashboard fresh={fresh} counts={counts} att={att} sync={sync} rabies={rabies} q={c.req.query()} />);
});

app.get('/admin/clients', async (c) => {
  const q = (c.req.query('q') || '').trim();
  const status = c.req.query('status') || '';
  const where: string[] = [];
  const args: any[] = [];
  if (status) { where.push('c.status = ?'); args.push(status); }
  if (q) {
    where.push(`(c.name LIKE ?1x OR c.email LIKE ?1x OR c.phone LIKE ?1x OR EXISTS (SELECT 1 FROM dogs d2 WHERE d2.client_id = c.id AND d2.name LIKE ?1x))`.replace(/\?1x/g, '?'));
    args.push(...Array(4).fill(`%${q}%`));
  }
  const sql = `${CLIENT_ROWS} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} GROUP BY c.id ORDER BY coalesce(last_intake, c.created_at) DESC LIMIT 200`;
  const rows = (await c.env.DB.prepare(sql).bind(...args).all()).results;
  return c.html(<ClientsList rows={rows} q={q} status={status} removed={c.req.query('removed') === '1'} />);
});

app.get('/admin/clients/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const db = c.env.DB;
  const client = await db.prepare('SELECT * FROM clients WHERE id = ?').bind(id).first();
  if (!client) return c.notFound();
  const [dogs, intakes, docs, sess] = await db.batch([
    db.prepare('SELECT * FROM dogs WHERE client_id = ? ORDER BY id').bind(id),
    db.prepare('SELECT * FROM intakes WHERE client_id = ? ORDER BY id DESC').bind(id),
    db.prepare('SELECT * FROM documents WHERE client_id = ? ORDER BY id DESC').bind(id),
    db.prepare('SELECT id, dog_id, session_no, session_date, notes_status, plan_status, published_at FROM sessions WHERE client_id = ? ORDER BY session_date DESC, id DESC').bind(id),
  ]);
  const [sum, sync] = await Promise.all([clientSummary(c.env, id), syncStatus(c.env)]);
  return c.html(<ClientPage c={client} dogs={dogs.results} intakes={intakes.results} docs={docs.results} sessions={sess.results} saved={c.req.query('saved')} err={c.req.query('err')} other={c.req.query('other')} photoError={c.req.query('photo') === 'bad'}
    sum={sum} sync={sync} q={c.req.query()} origin={new URL(c.req.url).origin} />);
});

app.post('/admin/clients/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const f = await c.req.parseBody();
  const status = ['new', 'active', 'past'].includes(String(f.status)) ? String(f.status) : 'new';
  await c.env.DB.prepare(`UPDATE clients SET status = ?, notes = ?, updated_at = datetime('now') WHERE id = ?`)
    .bind(status, String(f.notes || '').slice(0, 20000), id).run();
  return c.redirect(`/admin/clients/${id}?saved=1`);
});

// Rabies: the "good until" date from the certificate, and optionally the certificate itself.
// A new date resets the reminders (src/rabies.js), so the next ones go out 30 days before it.
app.post('/admin/dogs/:id/rabies', async (c) => {
  const id = Number(c.req.param('id'));
  const f = await c.req.parseBody();
  const dog: any = await c.env.DB.prepare('SELECT * FROM dogs WHERE id = ?').bind(id).first();
  if (!dog) return c.notFound();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(f.rabies_expires)) ? String(f.rabies_expires) : null;
  if (date !== dog.rabies_expires) {
    await c.env.DB.prepare('UPDATE dogs SET rabies_expires = ?, rabies_reminded_at = NULL, rabies_overdue_at = NULL WHERE id = ?').bind(date, id).run();
  }
  const cert = await saveRabiesCert(c.env, dog, f.cert, 'added by Stevie');
  return c.redirect(`/admin/clients/${dog.client_id}?${cert === 'bad' ? 'err=cert' : 'saved=1'}#dog-card-${id}`);
});

// Dog photo. The browser shrinks it to about 1200px before uploading (src/assets/admin.js), so phone photos stay small.
const MAX_PHOTO = 15 * 1024 * 1024;
app.post('/admin/dogs/:id/photo', async (c) => {
  const id = Number(c.req.param('id'));
  const dog: any = await c.env.DB.prepare('SELECT client_id, photo_key FROM dogs WHERE id = ?').bind(id).first();
  if (!dog) return c.notFound();
  const f = await c.req.parseBody();
  const file: any = f.photo;
  if (!file || typeof file === 'string' || !file.size || file.size > MAX_PHOTO || !/^image\/(jpeg|png|webp|gif|heic|heif)$/.test(file.type)) {
    return c.redirect(`/admin/clients/${dog.client_id}?photo=bad`);
  }
  const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' }[file.type] || 'img';
  const key = `clients/${dog.client_id}/dog-${id}-photo-${Date.now()}.${ext}`;
  await c.env.FILES.put(key, await file.arrayBuffer(), { httpMetadata: { contentType: file.type } });
  await c.env.DB.prepare('UPDATE dogs SET photo_key = ? WHERE id = ?').bind(key, id).run();
  if (dog.photo_key) await c.env.FILES.delete(dog.photo_key);
  return c.redirect(`/admin/clients/${dog.client_id}?saved=1`);
});

app.get('/admin/dogs/:id/photo', async (c) => {
  const dog: any = await c.env.DB.prepare('SELECT photo_key FROM dogs WHERE id = ?').bind(Number(c.req.param('id'))).first();
  const obj = dog?.photo_key && (await c.env.FILES.get(dog.photo_key));
  if (!obj) return c.notFound();
  return new Response(obj.body, { headers: { 'content-type': obj.httpMetadata?.contentType || 'image/jpeg', 'cache-control': 'private, max-age=86400' } });
});

// Stored files (signed agreements, rabies certificates) are only ever served to the logged-in admin.
app.get('/admin/files/:id', async (c) => {
  const doc: any = await c.env.DB.prepare('SELECT * FROM documents WHERE id = ?').bind(Number(c.req.param('id'))).first();
  if (!doc) return c.notFound();
  const obj = await c.env.FILES.get(doc.r2_key);
  if (!obj) return c.text('File missing from storage.', 404);
  return new Response(obj.body, {
    headers: {
      'content-type': doc.content_type || 'application/octet-stream',
      'content-disposition': 'inline',
      'cache-control': 'private, no-store',
      'x-robots-tag': 'noindex',
      'content-security-policy': "default-src 'none'; img-src data: 'self'; style-src 'unsafe-inline'",
    },
  });
});

// Training sessions: Field Notes → Integration Plan (src/admin/sessions.tsx).
app.route('/', sessions);
// Package tracker (src/admin/packages.tsx, src/packages.js).
app.route('/', packages);

export default app;

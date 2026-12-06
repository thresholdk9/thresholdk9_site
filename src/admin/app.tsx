/** @jsxImportSource hono/jsx */
// Stevie's admin area: /admin. Everything here requires the admin login.
import { Hono } from 'hono';
import { ensureSchema } from '../db.js';
import { checkPassword, endSession, isAdmin, startSession } from './auth.js';
import { ClientPage, ClientsList, Dashboard, LoginPage, NotReady } from './views';

type Env = { DB: D1Database; FILES: R2Bucket; ADMIN_PASSWORD?: string; SESSION_SECRET?: string };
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

// One row per client: dog names, flags, and whether a rabies certificate is on file.
const CLIENT_ROWS = `
  SELECT c.*, group_concat(d.name, ' & ') AS dogs,
    max(CASE WHEN d.bite_history = 'Yes' THEN 'Yes' END) AS bite_history,
    max(CASE WHEN d.designation = 'Yes' THEN 'Yes' END) AS designation,
    (SELECT count(*) FROM documents x WHERE x.client_id = c.id AND x.kind = 'rabies') AS rabies_docs,
    (SELECT max(created_at) FROM intakes i WHERE i.client_id = c.id) AS last_intake
  FROM clients c LEFT JOIN dogs d ON d.client_id = c.id`;

app.get('/admin/', async (c) => {
  const db = c.env.DB;
  const fresh = (await db.prepare(`${CLIENT_ROWS} WHERE c.status = 'new' GROUP BY c.id ORDER BY last_intake DESC`).all()).results;
  const counts = Object.fromEntries((await db.prepare('SELECT status, count(*) n FROM clients GROUP BY status').all()).results.map((r: any) => [r.status, r.n]));
  return c.html(<Dashboard fresh={fresh} counts={counts} />);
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
  return c.html(<ClientsList rows={rows} q={q} status={status} />);
});

app.get('/admin/clients/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const db = c.env.DB;
  const client = await db.prepare('SELECT * FROM clients WHERE id = ?').bind(id).first();
  if (!client) return c.notFound();
  const [dogs, intakes, docs] = await db.batch([
    db.prepare('SELECT * FROM dogs WHERE client_id = ? ORDER BY id').bind(id),
    db.prepare('SELECT * FROM intakes WHERE client_id = ? ORDER BY id DESC').bind(id),
    db.prepare('SELECT * FROM documents WHERE client_id = ? ORDER BY id DESC').bind(id),
  ]);
  return c.html(<ClientPage c={client} dogs={dogs.results} intakes={intakes.results} docs={docs.results} saved={c.req.query('saved') === '1'} />);
});

app.post('/admin/clients/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const f = await c.req.parseBody();
  const status = ['new', 'active', 'past'].includes(String(f.status)) ? String(f.status) : 'new';
  await c.env.DB.prepare(`UPDATE clients SET status = ?, notes = ?, updated_at = datetime('now') WHERE id = ?`)
    .bind(status, String(f.notes || '').slice(0, 20000), id).run();
  return c.redirect(`/admin/clients/${id}?saved=1`);
});

app.post('/admin/dogs/:id/rabies', async (c) => {
  const id = Number(c.req.param('id'));
  const f = await c.req.parseBody();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(f.rabies_expires)) ? String(f.rabies_expires) : null;
  const dog: any = await c.env.DB.prepare('UPDATE dogs SET rabies_expires = ? WHERE id = ? RETURNING client_id').bind(date, id).first();
  return dog ? c.redirect(`/admin/clients/${dog.client_id}?saved=1`) : c.notFound();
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

export default app;

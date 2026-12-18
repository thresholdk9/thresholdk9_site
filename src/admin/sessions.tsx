/** @jsxImportSource hono/jsx */
// Training sessions in the admin: Field Notes (private to Stevie) → Integration Plan (client homework).
// AI drafting lives in src/notes-ai.js. Mounted by src/admin/app.tsx behind the admin login.
import { Hono } from 'hono';
import { aiReady, draftFieldNotes, draftPlan, emptyPlan, forgetPage, preUploadPage, SHADOW_TEXT, VEIL_TEXT } from '../notes-ai.js';
import { DogPhoto, Layout, when } from './views';
import { firstName, mailReady, sendClientEmail } from '../mail.js';

type Env = { DB: D1Database; FILES: R2Bucket; ANTHROPIC_API_KEY?: string; ANTHROPIC_BASE_URL?: string; RESEND_API_KEY?: string; MAIL_FROM?: string };
const app = new Hono<{ Bindings: Env }>();

const MAX_PAGE = 15 * 1024 * 1024;
const MAX_PAGES = 20;
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Denver' });
const str = (v: any, max = 20000) => String(Array.isArray(v) ? v[0] ?? '' : v ?? '').replace(/\r\n?/g, '\n').trim().slice(0, max);
const list = (v: any): any[] => (Array.isArray(v) ? v : v == null ? [] : [v]);
const isFile = (f: any) => f && typeof f !== 'string' && f.size > 0;
const prettyDate = (d: string) => (d ? new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) : '');

async function loadSession(db: D1Database, id: number) {
  const s: any = await db.prepare('SELECT * FROM sessions WHERE id = ?').bind(id).first();
  if (!s) return null;
  const [dog, client, pages] = await db.batch([
    db.prepare('SELECT * FROM dogs WHERE id = ?').bind(s.dog_id),
    db.prepare('SELECT * FROM clients WHERE id = ?').bind(s.client_id),
    db.prepare('SELECT * FROM session_pages WHERE session_id = ? ORDER BY id').bind(id),
  ]);
  return { s, dog: dog.results[0] as any, client: client.results[0] as any, pages: pages.results as any[] };
}

// The session just before this one for the same dog (for carry-forward).
const previousSession = (db: D1Database, s: any) => {
  const d = s.session_date || '';
  return db.prepare(`SELECT * FROM sessions WHERE dog_id = ? AND id != ? AND (coalesce(session_date, '') < ? OR (coalesce(session_date, '') = ? AND id < ?))
    ORDER BY session_date DESC, id DESC LIMIT 1`).bind(s.dog_id, s.id, d, d, s.id).first<any>();
};

async function savePages(env: Env, sessionId: number, clientId: number, files: any[]) {
  const have: any = await env.DB.prepare('SELECT count(*) n FROM session_pages WHERE session_id = ?').bind(sessionId).first();
  let room = MAX_PAGES - (have?.n || 0);
  let bad = 0;
  for (const f of files.filter(isFile)) {
    if (room <= 0 || f.size > MAX_PAGE || !/^image\/(jpeg|png|webp|gif)$/.test(f.type)) { bad++; continue; }
    const ext = { 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' }[f.type] || 'jpg';
    const key = `clients/${clientId}/session-${sessionId}-page-${Date.now()}-${room}.${ext}`;
    await env.FILES.put(key, await f.arrayBuffer(), { httpMetadata: { contentType: f.type } });
    const page = await env.DB.prepare('INSERT INTO session_pages (session_id, r2_key, content_type, size) VALUES (?,?,?,?) RETURNING *')
      .bind(sessionId, key, f.type, f.size).first();
    await preUploadPage(env, page);
    room--;
  }
  return bad;
}

const touch = (db: D1Database, id: number) => db.prepare(`UPDATE sessions SET updated_at = datetime('now') WHERE id = ?`).bind(id).run();

// ---------- routes ----------

app.get('/admin/dogs/:id/sessions/new', async (c) => {
  const db = c.env.DB;
  const dog: any = await db.prepare('SELECT * FROM dogs WHERE id = ?').bind(Number(c.req.param('id'))).first();
  if (!dog) return c.notFound();
  const client: any = await db.prepare('SELECT * FROM clients WHERE id = ?').bind(dog.client_id).first();
  const last: any = await db.prepare('SELECT * FROM sessions WHERE dog_id = ? ORDER BY session_date DESC, id DESC LIMIT 1').bind(dog.id).first();
  return c.html(<NewSession dog={dog} client={client} last={last} />);
});

app.post('/admin/dogs/:id/sessions', async (c) => {
  const db = c.env.DB;
  const dog: any = await db.prepare('SELECT * FROM dogs WHERE id = ?').bind(Number(c.req.param('id'))).first();
  if (!dog) return c.notFound();
  const f = await c.req.parseBody({ all: true });
  const s: any = await db.prepare(`INSERT INTO sessions (client_id, dog_id, session_no, session_date, session_time, location, handler, raw_notes) VALUES (?,?,?,?,?,?,?,?) RETURNING id`)
    .bind(dog.client_id, dog.id, Number(str(f.session_no)) || null, /^\d{4}-\d{2}-\d{2}$/.test(str(f.session_date)) ? str(f.session_date) : null,
      str(f.session_time, 40) || null, str(f.location, 200) || null, str(f.handler, 200) || null, str(f.raw_notes, 50000) || null).first();
  const bad = await savePages(c.env, s.id, dog.client_id, list(f.pages));
  return c.redirect(`/admin/sessions/${s.id}${bad ? '?pages=bad' : ''}`);
});

app.get('/admin/sessions/:id', async (c) => {
  const db = c.env.DB;
  const got = await loadSession(db, Number(c.req.param('id')));
  if (!got) return c.notFound();
  const prev = await previousSession(db, got.s);
  const cost: any = await db.prepare('SELECT sum(cost_cents) cents, count(*) n FROM ai_calls WHERE session_id = ?').bind(got.s.id).first();
  return c.html(<SessionPage {...got} prev={prev} aiOn={aiReady(c.env)} cents={cost?.cents || 0} q={c.req.query()} />);
});

app.post('/admin/sessions/:id/details', async (c) => {
  const id = Number(c.req.param('id'));
  const f = await c.req.parseBody();
  await c.env.DB.prepare(`UPDATE sessions SET session_no=?, session_date=?, session_time=?, location=?, handler=?, raw_notes=?, updated_at=datetime('now') WHERE id=?`)
    .bind(Number(str(f.session_no)) || null, /^\d{4}-\d{2}-\d{2}$/.test(str(f.session_date)) ? str(f.session_date) : null,
      str(f.session_time, 40) || null, str(f.location, 200) || null, str(f.handler, 200) || null, str(f.raw_notes, 50000) || null, id).run();
  return c.redirect(`/admin/sessions/${id}?saved=details#details`);
});

app.post('/admin/sessions/:id/pages', async (c) => {
  const id = Number(c.req.param('id'));
  const s: any = await c.env.DB.prepare('SELECT client_id FROM sessions WHERE id = ?').bind(id).first();
  if (!s) return c.notFound();
  const f = await c.req.parseBody({ all: true });
  const bad = await savePages(c.env, id, s.client_id, list(f.pages));
  await touch(c.env.DB, id);
  return c.redirect(`/admin/sessions/${id}?${bad ? 'pages=bad' : 'saved=pages'}#details`);
});

app.get('/admin/pages/:pid', async (c) => {
  const p: any = await c.env.DB.prepare('SELECT * FROM session_pages WHERE id = ?').bind(Number(c.req.param('pid'))).first();
  const obj = p && (await c.env.FILES.get(p.r2_key));
  if (!obj) return c.notFound();
  return new Response(obj.body, { headers: { 'content-type': p.content_type || 'image/jpeg', 'cache-control': 'private, max-age=86400' } });
});

app.post('/admin/pages/:pid/delete', async (c) => {
  const p: any = await c.env.DB.prepare('SELECT * FROM session_pages WHERE id = ?').bind(Number(c.req.param('pid'))).first();
  if (!p) return c.notFound();
  await c.env.DB.prepare('DELETE FROM session_pages WHERE id = ?').bind(p.id).run();
  await c.env.FILES.delete(p.r2_key);
  await forgetPage(c.env, p);
  return c.redirect(`/admin/sessions/${p.session_id}?saved=pages#details`);
});

app.post('/admin/sessions/:id/draft-notes', async (c) => {
  const db = c.env.DB;
  const got = await loadSession(db, Number(c.req.param('id')));
  if (!got) return c.notFound();
  const { s, dog, pages } = got;
  if (!aiReady(c.env)) return c.redirect(`/admin/sessions/${s.id}?err=nokey#notes`);
  if (!s.raw_notes && !pages.length) return c.redirect(`/admin/sessions/${s.id}?err=empty#details`);
  const prev = await previousSession(db, s);
  const intake = await db.prepare('SELECT * FROM intakes WHERE dog_id = ? ORDER BY id DESC LIMIT 1').bind(dog.id).first();
  const examples = (await db.prepare(`SELECT notes FROM sessions WHERE notes_status = 'final' AND id NOT IN (?, ?) ORDER BY updated_at DESC LIMIT 2`)
    .bind(s.id, prev?.id || 0).all()).results.map((r: any) => r.notes);
  try {
    const notes = await draftFieldNotes(c.env, { session: s, dog, intake, pages, previous: prev ? { notes: prev.notes, plan: prev.plan } : null, examples });
    await db.prepare(`UPDATE sessions SET notes = ?, notes_ai = ?, notes_status = 'draft', updated_at = datetime('now') WHERE id = ?`).bind(notes, notes, s.id).run();
    return c.redirect(`/admin/sessions/${s.id}?saved=drafted#notes`);
  } catch (err) {
    console.error('draft-notes', err);
    return c.redirect(`/admin/sessions/${s.id}?err=ai#notes`);
  }
});

app.post('/admin/sessions/:id/notes', async (c) => {
  const id = Number(c.req.param('id'));
  const f = await c.req.parseBody();
  const status = f.action === 'final' ? 'final' : 'draft';
  await c.env.DB.prepare(`UPDATE sessions SET notes = ?, notes_status = ?, updated_at = datetime('now') WHERE id = ?`).bind(str(f.notes, 60000) || null, status, id).run();
  return c.redirect(`/admin/sessions/${id}?saved=notes#notes`);
});

app.post('/admin/sessions/:id/draft-plan', async (c) => {
  const db = c.env.DB;
  const got = await loadSession(db, Number(c.req.param('id')));
  if (!got) return c.notFound();
  const { s, dog } = got;
  if (!aiReady(c.env)) return c.redirect(`/admin/sessions/${s.id}?err=nokey#plan`);
  if (!s.notes) return c.redirect(`/admin/sessions/${s.id}?err=nonotes#plan`);
  const prev = await previousSession(db, s);
  const examples = (await db.prepare(`SELECT plan FROM sessions WHERE plan_status = 'final' AND id NOT IN (?, ?) ORDER BY updated_at DESC LIMIT 3`)
    .bind(s.id, prev?.id || 0).all()).results.map((r: any) => r.plan);
  try {
    const plan = JSON.stringify(await draftPlan(c.env, { session: s, dog, previousPlan: prev?.plan_status === 'final' ? prev.plan : null, examples }));
    await db.prepare(`UPDATE sessions SET plan = ?, plan_ai = ?, plan_status = 'draft', updated_at = datetime('now') WHERE id = ?`).bind(plan, plan, s.id).run();
    return c.redirect(`/admin/sessions/${s.id}?saved=drafted#plan`);
  } catch (err) {
    console.error('draft-plan', err);
    return c.redirect(`/admin/sessions/${s.id}?err=ai#plan`);
  }
});

app.post('/admin/sessions/:id/plan', async (c) => {
  const id = Number(c.req.param('id'));
  const f = await c.req.parseBody({ all: true });
  if (f.action === 'skip' || f.action === 'unskip') {
    const s: any = await c.env.DB.prepare('SELECT plan FROM sessions WHERE id = ?').bind(id).first();
    await c.env.DB.prepare(`UPDATE sessions SET plan_status = ?, updated_at = datetime('now') WHERE id = ?`).bind(f.action === 'skip' ? 'skip' : s?.plan ? 'draft' : 'none', id).run();
    return c.redirect(`/admin/sessions/${id}#plan`);
  }
  const cols = ['cue_behavior', 'focus_3d', 'criteria', 'shadow', 'veil', 'steps'].map((k) => list(f[`row_${k}`]));
  const rows = cols[0].map((_, i) => ({
    cue_behavior: str(cols[0][i], 500), focus_3d: str(cols[1][i], 300), criteria: str(cols[2][i], 2000),
    shadow: str(cols[3][i], 1000), veil: str(cols[4][i], 1000),
    steps: str(cols[5][i], 5000).split('\n').map((x) => x.replace(/^\s*(\d+[.)]|[-•*])\s*/, '').trim()).filter(Boolean),
  })).filter((r) => r.cue_behavior || r.criteria || r.steps.length);
  const plan = { ...emptyPlan(), weekly_intention: str(f.weekly_intention, 1000), rows, next_session: str(f.next_session, 1000), resources: str(f.resources, 2000), north_star: str(f.north_star, 500) };
  const action = str(f.action);
  // Publishing (or anything once published) marks the plan finished: it's what the client sees.
  const before: any = await c.env.DB.prepare('SELECT plan_status, published_at FROM sessions WHERE id = ?').bind(id).first();
  const publishing = action === 'publish' || action === 'publish-quiet';
  const status = action === 'final' || publishing || (before?.published_at && action !== 'unpublish') ? 'final' : 'draft';
  await c.env.DB.prepare(`UPDATE sessions SET plan = ?, plan_status = ?, updated_at = datetime('now') WHERE id = ?`).bind(JSON.stringify(plan), status, id).run();
  if (publishing) await c.env.DB.prepare(`UPDATE sessions SET published_at = coalesce(published_at, datetime('now')) WHERE id = ?`).bind(id).run();
  if (action === 'unpublish') {
    await c.env.DB.prepare('UPDATE sessions SET published_at = NULL WHERE id = ?').bind(id).run();
    return c.redirect(`/admin/sessions/${id}?saved=unpublished#plan`);
  }
  if (action === 'publish' || action === 'email-again') {
    const sent = await emailPlan(c.env, id, new URL(c.req.url).origin);
    if (sent !== true) return c.redirect(`/admin/sessions/${id}?saved=${publishing ? 'published' : 'plan'}&err=${sent}#plan`);
    return c.redirect(`/admin/sessions/${id}?saved=emailed#plan`);
  }
  return c.redirect(`/admin/sessions/${id}?saved=${action === 'publish-quiet' ? 'published' : 'plan'}#plan`);
});

/** "Your Integration Plan is ready" email to the client, with links to the plan and their client page. */
async function emailPlan(env: Env, id: number, origin: string): Promise<true | string> {
  const got = await loadSession(env.DB, id);
  if (!got) return 'mail';
  if (!mailReady(env)) return 'nomail';
  const { s, dog, client } = got;
  const page = `${origin}/client/${client.token}`;
  try {
    await sendClientEmail(env, {
      to: client.email, subject: `${dog.name}'s Integration Plan is ready`,
      lines: [`Hi ${firstName(client.name)},`, `${dog.name}'s homework from Session ${s.session_no || ''}${s.session_date ? ` (${prettyDate(s.session_date)})` : ''} is ready. You can print it or save it as a PDF from the page.`],
      button: { text: 'Open the Integration Plan', href: `${page}/plan/${s.id}` },
      after: [`All of ${dog.name}'s plans, your upcoming sessions and sessions left are on your private client page: ${page}`, 'Please keep that link to yourself.'],
    });
  } catch (e) { console.error('plan email', e); return 'mail'; }
  await env.DB.prepare(`UPDATE sessions SET emailed_at = datetime('now') WHERE id = ?`).bind(id).run();
  return true;
}

// The client copy: printable (Save as PDF from the browser) until Private Client Pages can publish it.
app.get('/admin/sessions/:id/plan', async (c) => {
  const got = await loadSession(c.env.DB, Number(c.req.param('id')));
  if (!got || !got.s.plan) return c.notFound();
  return c.html(<PlanCopy s={got.s} dog={got.dog} client={got.client} plan={JSON.parse(got.s.plan)} />);
});

app.post('/admin/sessions/:id/delete', async (c) => {
  const got = await loadSession(c.env.DB, Number(c.req.param('id')));
  if (!got) return c.notFound();
  for (const p of got.pages) { await c.env.FILES.delete(p.r2_key); await forgetPage(c.env, p); }
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM session_pages WHERE session_id = ?').bind(got.s.id),
    c.env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(got.s.id),
  ]);
  return c.redirect(`/admin/clients/${got.s.client_id}?saved=1`);
});

export default app;

// ---------- views ----------

const NOTES_STATUS: Record<string, [string, string]> = { none: ['No Field Notes yet', ''], draft: ['Field Notes: draft', 'amber'], final: ['Field Notes: finished', 'active'] };
const PLAN_STATUS: Record<string, [string, string]> = { none: ['No plan yet', ''], draft: ['Plan: draft', 'amber'], final: ['Plan: finished', 'active'], skip: ['No homework this session', 'past'] };
const PlanPill = ({ s }: { s: any }) => (s.published_at ? <span class="pill published">Plan: on client page</span> : <Status map={PLAN_STATUS} v={s.plan_status} />);
const Status = ({ map, v }: { map: Record<string, [string, string]>; v: string }) => <span class={`pill ${map[v]?.[1] || ''}`}>{map[v]?.[0] || v}</span>;

/** Sessions list for one dog, shown on the client page. */
export const DogSessions = ({ dog, sessions }: { dog: any; sessions: any[] }) => (
  <>
    <div class="head"><h3>Sessions</h3><a class="btn small" href={`/admin/dogs/${dog.id}/sessions/new`}>+ New session</a></div>
    {sessions.length ? (
      <div class="rows">{sessions.map((s) => (
        <a class="row" href={`/admin/sessions/${s.id}`}>
          <span class="row-main"><strong>Session {s.session_no || '?'}</strong> <span class="muted">· {prettyDate(s.session_date) || 'no date'}</span></span>
          <span class="row-sub"><Status map={NOTES_STATUS} v={s.notes_status} /><PlanPill s={s} /></span>
        </a>))}
      </div>
    ) : <p class="muted small">No sessions yet. Start one after each visit: type or dictate your notes, add photos of your pages, and the Field Notes draft themselves.</p>}
  </>
);

const DetailFields = ({ s }: { s: any }) => (
  <>
    <div class="fields-4">
      <label>Session #<input type="number" name="session_no" min="1" value={s.session_no ?? ''} /></label>
      <label>Date<input type="date" name="session_date" value={s.session_date || ''} /></label>
      <label>Time<input type="text" name="session_time" value={s.session_time || ''} placeholder="e.g. 10:00am" /></label>
      <label>Handler<input type="text" name="handler" value={s.handler || ''} /></label>
    </div>
    <label>Location<input type="text" name="location" value={s.location || ''} placeholder="e.g. Client's home, Golden Ponds park" /></label>
    <label>Your notes
      <span class="hint">Type, paste a session transcript, or tap the microphone on your phone's keyboard and talk. Shorthand is fine.</span>
      <textarea name="raw_notes" rows={8}>{s.raw_notes || ''}</textarea>
    </label>
  </>
);

const PagesInput = () => (
  <label>Photos of your handwritten pages
    <span class="hint">Field Notes sheets, legal-pad pages, margins and all. Up to {MAX_PAGES} per session.</span>
    <input type="file" name="pages" accept="image/*" multiple />
  </label>
);

export const NewSession = ({ dog, client, last }: { dog: any; client: any; last: any }) => (
  <Layout title={`New session · ${dog.name}`}>
    <p class="crumbs"><a href={`/admin/clients/${client.id}`}>← {dog.name} · {client.name}</a></p>
    <div class="title-photos"><DogPhoto id={dog.id} name={dog.name} photoKey={dog.photo_key} size="md" /><h1>New session for {dog.name}</h1></div>
    <form class="card shrink-form" method="post" action={`/admin/dogs/${dog.id}/sessions`} enctype="multipart/form-data">
      <DetailFields s={{ session_no: (last?.session_no || 0) + 1, session_date: today(), handler: client.name }} />
      <PagesInput />
      <button class="btn" data-busy="Saving…">Save session</button>
      <p class="muted small">Next you'll get a button to draft the Field Notes.</p>
    </form>
    {last?.notes && (
      <details class="card prev"><summary>Last session's Field Notes (Session {last.session_no || '?'}, {prettyDate(last.session_date)})</summary><pre class="notes-view">{last.notes}</pre></details>
    )}
  </Layout>
);

const Messages = ({ q }: { q: Record<string, string> }) => {
  const ok: Record<string, string> = { details: 'Saved.', pages: 'Photos updated.', notes: 'Field Notes saved.', plan: 'Plan saved.', drafted: 'Draft ready. Read it through and edit anything that\'s off.',
    published: 'Published to the client page.', emailed: 'Published and emailed to the client.', unpublished: 'Taken off the client page.' };
  const err: Record<string, string> = {
    nokey: 'AI drafting isn\'t connected: the ANTHROPIC_API_KEY secret is missing in Cloudflare.',
    ai: 'The draft didn\'t come through. Nothing was changed. Try again in a minute; if it keeps failing, tell Claudia.',
    empty: 'Add your notes or a photo of your pages first, then draft.',
    nonotes: 'Draft or write the Field Notes first; the plan is built from them.',
    mail: 'The email to the client didn\'t go out. Try "Email again" in a minute; if it keeps failing, tell Claudia.',
    nomail: 'Email isn\'t set up (RESEND_API_KEY secret in Cloudflare), so nothing was sent.',
  };
  return <>
    {q.saved && ok[q.saved] && <p class="ok">{ok[q.saved]}</p>}
    {q.err && err[q.err] && <p class="warn">{err[q.err]}</p>}
    {q.pages === 'bad' && <p class="warn">Some photos couldn't be used (JPEG or PNG under 15 MB, up to {MAX_PAGES} per session).</p>}
  </>;
};

const PlanRow = ({ r }: { r: any }) => (
  <fieldset class="plan-row">
    <div class="fields-3">
      <label>Cue / behavior<textarea name="row_cue_behavior" rows={2}>{r.cue_behavior}</textarea></label>
      <label>3D focus (Dist, Dur, Distract)<textarea name="row_focus_3d" rows={2}>{r.focus_3d}</textarea></label>
      <label>Goal marker / criteria<textarea name="row_criteria" rows={2}>{r.criteria}</textarea></label>
    </div>
    <div class="fields-2">
      <label>Shadow<textarea name="row_shadow" rows={2}>{r.shadow}</textarea></label>
      <label>Veil<textarea name="row_veil" rows={2}>{r.veil}</textarea></label>
    </div>
    <label>Protocol steps <span class="hint">One step per line.</span><textarea name="row_steps" rows={4}>{(r.steps || []).join('\n')}</textarea></label>
    <button type="button" class="link small remove-row">Remove this row</button>
  </fieldset>
);

export const SessionPage = (p: { s: any; dog: any; client: any; pages: any[]; prev: any; aiOn: boolean; cents: number; q: Record<string, string> }) => {
  const { s, dog, client } = p;
  const plan = s.plan ? JSON.parse(s.plan) : null;
  const notesEdited = s.notes && s.notes !== s.notes_ai;
  const planEdited = s.plan && s.plan !== s.plan_ai;
  const blanks = (s.plan || '').match(/\[[^\]\n]{1,80}\]/g)?.length || 0;
  return (
    <Layout title={`${dog.name} · Session ${s.session_no || ''}`}>
      <p class="crumbs"><a href={`/admin/clients/${client.id}`}>← {dog.name} · {client.name}</a></p>
      <div class="head">
        <div class="title-photos"><DogPhoto id={dog.id} name={dog.name} photoKey={dog.photo_key} size="md" />
          <h1>{dog.name} · Session {s.session_no || '?'} <span class="muted">· {prettyDate(s.session_date) || 'no date'}</span></h1></div>
        <span class="flags"><Status map={NOTES_STATUS} v={s.notes_status} /><PlanPill s={s} /></span>
      </div>
      <Messages q={p.q} />
      {!p.aiOn && <p class="warn">AI drafting isn't connected yet (ANTHROPIC_API_KEY secret in Cloudflare). You can still write and save everything by hand.</p>}

      <details class="card" id="details" open={!s.notes}>
        <summary><h2>Session details &amp; your notes</h2></summary>
        <form method="post" action={`/admin/sessions/${s.id}/details`}>
          <DetailFields s={s} />
          <button class="btn small">Save</button>
        </form>
        <h3>Photos of your pages</h3>
        {p.pages.length ? (
          <div class="pages">{p.pages.map((pg) => (
            <figure>
              <a href={`/admin/pages/${pg.id}`} target="_blank" rel="noopener"><img src={`/admin/pages/${pg.id}`} alt="Handwritten notes page" loading="lazy" /></a>
              <form method="post" action={`/admin/pages/${pg.id}/delete`}><button class="link small" data-confirm="Remove this photo?">Remove</button></form>
            </figure>))}
          </div>
        ) : <p class="muted small">None yet.</p>}
        <form class="shrink-form auto" method="post" action={`/admin/sessions/${s.id}/pages`} enctype="multipart/form-data">
          <label class="btn small ghost">Add photos<input type="file" name="pages" accept="image/*" multiple class="visually-hidden" /></label>
        </form>
      </details>

      <section class="card" id="notes">
        <div class="head"><h2>Field Notes</h2><span class="pill">Private: only you see these</span></div>
        {s.notes ? (
          <form method="post" action={`/admin/sessions/${s.id}/notes`}>
            <textarea name="notes" rows={28} class="notes-edit">{s.notes}</textarea>
            <div class="actions">
              <button class="btn small" name="action" value="save">Save</button>
              <button class="btn small ghost" name="action" value="final">Save as finished</button>
            </div>
            <p class="muted small">"Finished" notes teach future drafts your wording, so mark them once they read the way you'd write them.</p>
          </form>
        ) : <p class="muted">Add your notes or photos above, then draft. Takes about a minute.</p>}
        <form method="post" action={`/admin/sessions/${s.id}/draft-notes`} class="ai-form">
          <button class={`btn small ${s.notes ? 'ghost' : ''}`} disabled={!p.aiOn} data-busy="Drafting… (about a minute, keep this page open)"
            data-confirm={notesEdited ? 'Replace your edited Field Notes with a fresh draft? Your edits will be lost.' : undefined}>
            {s.notes ? 'Redraft from my notes' : 'Draft Field Notes'}
          </button>
        </form>
      </section>

      <section class="card" id="plan">
        <div class="head"><h2>Integration Plan</h2><span class="pill">Client homework</span></div>
        {s.plan_status === 'skip' ? (
          <form method="post" action={`/admin/sessions/${s.id}/plan`}><p class="muted">No homework for this session.</p>
            <button class="btn small ghost" name="action" value="unskip">Add homework after all</button></form>
        ) : <>
          {plan ? (
            <form method="post" action={`/admin/sessions/${s.id}/plan`} class="plan-form">
              {blanks > 0 && <p class="warn">{blanks === 1 ? '1 blank in [brackets] still needs' : `${blanks} blanks in [brackets] still need`} filling in before this goes to the client.</p>}
              <label>The Weekly Intention<input type="text" name="weekly_intention" value={plan.weekly_intention} /></label>
              <h3>Integration table &amp; protocol</h3>
              <div class="plan-rows">{plan.rows.map((r: any) => <PlanRow r={r} />)}</div>
              <template id="plan-row-template"><PlanRow r={{ cue_behavior: '', focus_3d: '', criteria: '', shadow: '', veil: '', steps: [] }} /></template>
              <button type="button" class="btn small ghost add-row">+ Add a row</button>
              <h3>The Forward Path</h3>
              <div class="fields-2">
                <label>Next session<input type="text" name="next_session" value={plan.next_session} /></label>
                <label>North Star <span class="hint">Optional, one line.</span><input type="text" name="north_star" value={plan.north_star} /></label>
              </div>
              <label>Resources needed <span class="hint">Optional. Only shows on the client copy if filled in.</span><textarea name="resources" rows={2}>{plan.resources}</textarea></label>
              {s.published_at ? <>
                <div class="actions">
                  <button class="btn small" name="action" value="save">Save</button>
                  <a class="btn small ghost" href={`/admin/sessions/${s.id}/plan`} target="_blank" rel="noopener">Client copy (print / PDF)</a>
                </div>
                <p class="published-line"><span class="pill published">On the client page</span> <span class="muted small">since {when(s.published_at, false)}{s.emailed_at ? ` · emailed ${when(s.emailed_at)}` : ' · not emailed'}. Saving changes updates their page right away.</span></p>
                <div class="actions">
                  <button class="btn small ghost" name="action" value="email-again" data-confirm={`Email ${client.name} (${client.email}) a link to this plan${s.emailed_at ? ' again' : ''}?`}>{s.emailed_at ? 'Email again' : 'Email to client'}</button>
                  <button class="link small" name="action" value="unpublish" data-confirm="Take this plan off the client's page? You can publish it again later.">Take off client page</button>
                </div>
              </> : <>
                <div class="actions">
                  <button class="btn small ghost" name="action" value="save">Save</button>
                  <a class="btn small ghost" href={`/admin/sessions/${s.id}/plan`} target="_blank" rel="noopener">Client copy (print / PDF)</a>
                  <button class="btn small" name="action" value="publish"
                    data-confirm={`${blanks ? `This plan still has ${blanks} [blank${blanks === 1 ? '' : 's'}]. ` : ''}Publish to ${client.name}'s page and email them (${client.email})?`}>Publish &amp; email client</button>
                </div>
                <p class="muted small">Publishing saves your changes, marks the plan finished and puts it on the client's page. <button class="link small" name="action" value="publish-quiet"
                  data-confirm={`${blanks ? `This plan still has ${blanks} [blank${blanks === 1 ? '' : 's'}]. ` : ''}Publish to ${client.name}'s page without emailing them?`}>Publish without emailing</button></p>
              </>}
              <p class="muted small">The Shadow/Veil definitions are added to the client copy automatically. "Finished" plans teach future drafts your wording.</p>
            </form>
          ) : <p class="muted">{s.notes ? 'Built from the Field Notes above. Takes about a minute.' : 'Draft the Field Notes first; the plan is built from them.'}</p>}
          <div class="actions">
            <form method="post" action={`/admin/sessions/${s.id}/draft-plan`} class="ai-form">
              <button class={`btn small ${plan ? 'ghost' : ''}`} disabled={!p.aiOn || !s.notes} data-busy="Drafting… (about a minute, keep this page open)"
                data-confirm={planEdited ? 'Replace your edited plan with a fresh draft? Your edits will be lost.' : undefined}>
                {plan ? 'Redraft from the Field Notes' : 'Draft Integration Plan'}
              </button>
            </form>
            {!plan && <form method="post" action={`/admin/sessions/${s.id}/plan`}><button class="btn small ghost" name="action" value="skip">No homework this session</button></form>}
          </div>
        </>}
      </section>

      {p.prev?.notes && (
        <details class="card prev"><summary>Last session's Field Notes (Session {p.prev.session_no || '?'}, {prettyDate(p.prev.session_date)})</summary><pre class="notes-view">{p.prev.notes}</pre></details>
      )}
      <div class="foot-row">
        <span class="muted small">{p.cents > 0 ? `AI drafting for this session so far: about ${p.cents < 1 ? 'under 1' : Math.round(p.cents)}¢` : ''}</span>
        <form method="post" action={`/admin/sessions/${s.id}/delete`}><button class="link small danger" data-confirm={`Delete this whole session (notes, photos and plan)? This can't be undone.`}>Delete session</button></form>
      </div>
    </Layout>
  );
};

// Client copy of the plan: light, printable, no admin chrome.
/** Steps already numbered or bulleted ("1. …", "- …") lose that prefix; the list adds Stevie's ➢ bullets. */
const stripNumber = (x: string) => x.replace(/^\s*(\d+\s*[.)]|[-•*➢❖])\s*/, '');

export const PlanCopy = ({ s, dog, client, plan, back }: { s: any; dog: any; client: any; plan: any; back?: string }) => (
  <html lang="en">
    <head>
      <meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><meta name="robots" content="noindex,nofollow" />
      <title>{`${dog.name} · Integration Plan · Session ${s.session_no || ''}`}</title>
      <link rel="stylesheet" href="/assets/plan.css" />
    </head>
    <body>
      <main class="plan">
        <p class="noprint">{back && <a class="back" href={back}>← Back to your page</a>}<button onclick="window.print()">Print or save as PDF</button></p>
        <header>
          <p class="brand">THRESHOLD K9</p>
          <h1>Integration Plan</h1>
          <p class="meta">{dog.name} · {s.handler || client.name} · Session {s.session_no || ''}{s.session_date ? ` · ${prettyDate(s.session_date)}` : ''}</p>
        </header>
        <section class="weekly"><h2>The Weekly Intention</h2><p class="intention">{plan.weekly_intention}</p></section>
        <section>
          <h2>Integration Data</h2>
          <table>
            <colgroup><col class="c-cue" /><col class="c-3d" /><col class="c-goal" /><col class="c-sv" /></colgroup>
            <thead><tr><th>CUE/BEHAVIOR</th><th>3D FOCUS (Dist, Dur, Distract)</th><th>GOAL MARKER / CRITERIA</th><th>SHADOW/VEIL</th></tr></thead>
            <tbody>{plan.rows.map((r: any) => (
              <tr><td class="cue"><strong>{r.cue_behavior}</strong></td><td data-label="3D Focus">{r.focus_3d}</td><td data-label="Goal">{r.criteria}</td>
                <td class="sv">{r.shadow && <p><strong>Shadow:</strong> {r.shadow}</p>}{r.veil && <p><strong>Veil:</strong> {r.veil}</p>}</td></tr>))}
            </tbody>
          </table>
          <div class="defs">
            <p><strong>The Shadow:</strong> {SHADOW_TEXT}</p>
            <p><strong>The Veil:</strong> {VEIL_TEXT}</p>
          </div>
        </section>
        <section>
          <h2>The Protocol (How-To)</h2>
          {plan.rows.filter((r: any) => r.steps?.length).map((r: any) => (<div class="protocol"><h3>{r.cue_behavior}</h3><ul class="steps">{r.steps.map((x: string) => <li>{stripNumber(x)}</li>)}</ul></div>))}
        </section>
        <section>
          <h2>The Forward Path</h2>
          {plan.next_session && <p><strong>Next session:</strong> {plan.next_session}</p>}
          {plan.resources && <p><strong>Resources needed:</strong> {plan.resources}</p>}
          {plan.north_star && <p class="north"><strong>North Star:</strong> {plan.north_star}</p>}
        </section>
        <footer>Threshold K9 LLC · Longmont, Colorado · thresholdk9llc.com</footer>
      </main>
    </body>
  </html>
);

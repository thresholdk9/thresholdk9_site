// Cloudflare Worker: serves the static site from dist/ and handles form submissions.
// Static files are served first; only requests that match no file reach this code.
//
// Settings (Cloudflare dashboard → Workers & Pages → thresholdk9-site → Settings → Variables and Secrets):
//   RESEND_API_KEY    secret. Without it the contact form reports "not set up yet" and shows the email address.
//   TURNSTILE_SECRET  secret. Without it the Cloudflare test key is used (accepts the test widget only).
//   SHEET_WEBHOOK_URL optional secret. Google Apps Script web app URL; each intake is added as a row.
//   ADMIN_PASSWORD    secret. Stevie's login for /admin.
//   SQUARE_ACCESS_TOKEN secret. Stevie's Square developer app (Production). Package tracker, checked hourly,
//                     plus instant updates once turned on in the admin (the webhook key is kept in D1 settings).
//   MAIL_TO / MAIL_FROM are plain vars set in wrangler.jsonc.
// Bindings: DB (D1 database) and FILES (R2 storage) hold the client files for the admin.

import { handleIntake } from './intake.js';
import admin from './admin/app.tsx';
import clientPage from './client-page.tsx';
import { syncAndRecord, handleSquareWebhook, WEBHOOK_PATH } from './packages.js';
import { ensureSchema } from './db.js';
import { sendRabiesReminders } from './rabies.js';

const TURNSTILE_TEST_SECRET = '1x0000000000000000000000000000000AA';

export const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });

const routes = {
  '/api/contact': (req, env) => handleContact(req, env),
  '/api/intake': (req, env) => handleIntake(req, env),
  [WEBHOOK_PATH]: (req, env, ctx) => handleSquareWebhook(req, env, ctx), // instant updates from Square (src/packages.js)
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) return admin.fetch(request, env, ctx);
    if (url.pathname.startsWith('/client/')) return clientPage.fetch(request, env, ctx); // Private Client Pages
    const route = routes[url.pathname];
    if (route) {
      if (request.method !== 'POST') return json({ ok: false, error: 'method' }, 405);
      try {
        return await route(request, env, ctx);
      } catch (err) {
        console.error(url.pathname, 'error', err);
        return json({ ok: false, error: 'server' }, 500);
      }
    }
    return env.ASSETS.fetch(request);
  },

  // Every hour (wrangler.jsonc → triggers): new package purchases and bookings from Square.
  // Also sends rabies reminders that are due (src/rabies.js).
  async scheduled(event, env, ctx) {
    if (!env.DB) return;
    await ensureSchema(env);
    if (env.SQUARE_ACCESS_TOKEN) ctx.waitUntil(syncAndRecord(env));
    ctx.waitUntil(sendRabiesReminders(env).catch((e) => console.error('rabies', e)));
  },
};

export const clean = (v, max) => String(v ?? '').replace(/\r\n?/g, '\n').trim().slice(0, max);

export async function verifyTurnstile(token, ip, env) {
  if (!token) return false;
  const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ secret: env.TURNSTILE_SECRET || TURNSTILE_TEST_SECRET, response: token, remoteip: ip }),
  });
  const out = await res.json();
  return out.success === true;
}

export async function handleContact(request, env) {
  const form = await request.formData();

  // Honeypot: real visitors never see or fill this field.
  if (clean(form.get('website'), 200)) return json({ ok: true });

  const data = {
    name: clean(form.get('name'), 120),
    email: clean(form.get('email'), 200),
    dog: clean(form.get('dog'), 200),
    message: clean(form.get('message'), 5000),
  };
  if (!data.name || !data.dog || !data.message || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) {
    return json({ ok: false, error: 'invalid' }, 400);
  }

  const ip = request.headers.get('CF-Connecting-IP') || '';
  if (!(await verifyTurnstile(form.get('cf-turnstile-response'), ip, env))) {
    return json({ ok: false, error: 'verify' }, 400);
  }

  if (!env.RESEND_API_KEY) return json({ ok: false, error: 'not-configured' }, 503);

  const text = [
    'New message from the Threshold K9 website contact form.',
    '',
    `The Handler: ${data.name}`,
    `The Frequency: ${data.email}`,
    `The Dog: ${data.dog}`,
    '',
    'The Current Reality:',
    data.message,
    '',
    'Reply to this email to answer them directly.',
  ].join('\n');

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      from: env.MAIL_FROM,
      to: [env.MAIL_TO],
      reply_to: data.email,
      subject: `Website message from ${data.name} (${data.dog})`.slice(0, 200),
      text,
    }),
  });
  if (!res.ok) {
    console.error('Resend error', res.status, await res.text());
    return json({ ok: false, error: 'send' }, 502);
  }
  return json({ ok: true });
}

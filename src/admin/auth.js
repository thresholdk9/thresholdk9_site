// Admin login: one password (ADMIN_PASSWORD secret), stays logged in for 30 days on each device.
// Same approach as Claudia's Krazy Island admin.
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';

const COOKIE = 'tk9_admin';
const MAX_AGE = 60 * 60 * 24 * 30;

// SESSION_SECRET is optional; without it the key comes from the password, so changing the password logs every device out.
const secretOf = (env) => env.SESSION_SECRET || (env.ADMIN_PASSWORD ? 'tk9-session:' + env.ADMIN_PASSWORD : '');

async function hmac(secret, data) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data));
  return btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

export async function checkPassword(c, pw) {
  const real = c.env.ADMIN_PASSWORD;
  if (!real) return false;
  const s = secretOf(c.env);
  return safeEqual(await hmac(s, String(pw || '')), await hmac(s, real));
}

export async function startSession(c) {
  const exp = Math.floor(Date.now() / 1000) + MAX_AGE;
  const payload = `admin.${exp}`;
  setCookie(c, COOKIE, `${payload}.${await hmac(secretOf(c.env), payload)}`, {
    httpOnly: true, secure: new URL(c.req.url).protocol === 'https:', sameSite: 'Lax', path: '/', maxAge: MAX_AGE,
  });
}

export const endSession = (c) => deleteCookie(c, COOKIE, { path: '/' });

export async function isAdmin(c) {
  const v = getCookie(c, COOKIE);
  if (!v || !secretOf(c.env)) return false;
  const [who, exp, sig] = v.split('.');
  if (who !== 'admin' || !sig || Number(exp) < Date.now() / 1000) return false;
  return safeEqual(sig, await hmac(secretOf(c.env), `${who}.${exp}`));
}

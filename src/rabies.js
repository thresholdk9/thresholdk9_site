// Rabies reminders. Runs with the hourly check (src/worker.js → scheduled).
//
// For dogs of clients who aren't marked "past", with a "good until" date Stevie entered from the certificate:
// - 30 days before that date: one email to the client asking for the new certificate.
// - Once the date has passed: one more email ("has expired").
// Stevie gets one summary email per run listing what went out. Entering a new date resets both.
// Clients upload the new certificate on their client page (src/client-page.tsx) or reply with a photo.
import site from '../site.json';
import { coloradoDate } from './packages.js';
import { firstName, mailReady, sendClientEmail } from './mail.js';

export const DAYS_AHEAD = 30;
const addDays = (ymd, n) => new Date(Date.parse(ymd + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);
export const longDay = (ymd) => new Date(ymd + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', day: 'numeric', year: 'numeric' });

/** Where a dog's rabies vaccine stands today: 'ok' | 'soon' | 'expired' | 'none' (no date entered). */
export function rabiesState(expires, today = coloradoDate()) {
  if (!expires) return 'none';
  if (expires < today) return 'expired';
  if (expires <= addDays(today, DAYS_AHEAD)) return 'soon';
  return 'ok';
}

/** For the admin home page: dogs expiring within 30 days or expired, plus dogs with no date (clients not marked past). */
export async function rabiesList(env) {
  const today = coloradoDate();
  const rows = (await env.DB.prepare(`
    SELECT d.id, d.name, d.rabies_expires, d.rabies_reminded_at, d.rabies_overdue_at, c.id AS client_id, c.name AS client_name, c.status,
      (SELECT max(x.created_at) FROM documents x WHERE x.dog_id = d.id AND x.kind = 'rabies') AS last_cert
    FROM dogs d JOIN clients c ON c.id = d.client_id
    WHERE c.status != 'past' AND (d.rabies_expires IS NULL OR d.rabies_expires <= ?)
    ORDER BY d.rabies_expires IS NULL, d.rabies_expires`).bind(addDays(today, DAYS_AHEAD)).all()).results;
  return rows.map((r) => ({ ...r, state: rabiesState(r.rabies_expires, today),
    // a certificate uploaded after the first reminder probably holds the new date
    newCert: !!(r.last_cert && r.rabies_reminded_at && r.last_cert > r.rabies_reminded_at) }));
}

/** Sends the reminders that are due. Returns how many went out. */
export async function sendRabiesReminders(env) {
  if (!env.DB || !mailReady(env)) return 0;
  const today = coloradoDate();
  const due = (await env.DB.prepare(`
    SELECT d.id, d.name, d.rabies_expires, d.rabies_reminded_at, d.rabies_overdue_at, c.name AS client_name, c.email, c.token
    FROM dogs d JOIN clients c ON c.id = d.client_id
    WHERE c.status != 'past' AND d.rabies_expires IS NOT NULL AND d.rabies_expires <= ?
      AND ((d.rabies_expires < ? AND d.rabies_overdue_at IS NULL) OR d.rabies_reminded_at IS NULL)`)
    .bind(addDays(today, DAYS_AHEAD), today).all()).results;
  const sent = [];
  for (const d of due) {
    const expired = d.rabies_expires < today;
    const page = `${site.url}/client/${d.token}#rabies`;
    const when = longDay(d.rabies_expires);
    try {
      await sendClientEmail(env, {
        to: d.email,
        subject: expired ? `${d.name}'s rabies vaccine has expired` : `${d.name}'s rabies vaccine expires ${when}`,
        lines: [`Hi ${firstName(d.client_name)},`,
          expired ? `Our records show ${d.name}'s rabies vaccine expired on ${when}. Please send the new certificate before your next session.`
            : `A quick heads-up: ${d.name}'s rabies vaccine is good until ${when}. Your client agreement asks for a current rabies certificate, so please send the new one once ${d.name} has the booster.`,
          'You can upload a photo or PDF of the certificate on your client page, or just reply to this email with it attached.'],
        button: { text: 'Upload the new certificate', href: page },
        after: [`If you've already sent it, thank you, and you can ignore this email.`],
      });
    } catch (e) { console.error('rabies email', d.id, e); continue; }
    await env.DB.prepare(`UPDATE dogs SET rabies_reminded_at = coalesce(rabies_reminded_at, datetime('now'))${expired ? `, rabies_overdue_at = datetime('now')` : ''} WHERE id = ?`).bind(d.id).run();
    sent.push(`${d.client_name} (${d.name}): ${expired ? 'expired' : 'good until'} ${when}`);
  }
  if (sent.length) {
    await fetch(env.RESEND_URL || 'https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: env.MAIL_FROM, to: env.MAIL_TO, subject: `Rabies reminders sent: ${sent.length}`,
        text: `These clients were emailed to send a new rabies certificate:\n\n${sent.map((x) => `• ${x}`).join('\n')}\n\nWhen the new certificate comes in, enter its "good until" date on the dog's card in the admin: ${site.url}/admin/` }),
    }).then((r) => { if (!r.ok) console.error('rabies summary', r.status); }).catch((e) => console.error('rabies summary', e));
  }
  return sent.length;
}

// Rabies certificate upload (admin dog card, or the client page). Photo or PDF, up to 15 MB.
const CERT_TYPES = /^(image\/(jpeg|png|webp|gif|heic|heif)|application\/pdf)$/;
export const MAX_CERT = 15 * 1024 * 1024;
/** Stores the file as the dog's rabies document. Returns 'ok', 'none' (no file chosen) or 'bad'. who: "added" or "uploaded by client". */
export async function saveRabiesCert(env, dog, file, who) {
  if (!file || typeof file === 'string' || !file.size) return 'none';
  if (file.size > MAX_CERT || !CERT_TYPES.test(file.type)) return 'bad';
  const ext = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/heic': 'heic', 'image/heif': 'heif' }[file.type] || 'jpg';
  const key = `clients/${dog.client_id}/dog-${dog.id}-rabies-${Date.now()}.${ext}`;
  await env.FILES.put(key, await file.arrayBuffer(), { httpMetadata: { contentType: file.type } });
  const day = new Date().toLocaleDateString('en-US', { timeZone: 'America/Denver', month: 'short', day: 'numeric', year: 'numeric' });
  await env.DB.prepare('INSERT INTO documents (client_id, dog_id, kind, label, r2_key, content_type, size) VALUES (?,?,?,?,?,?,?)')
    .bind(dog.client_id, dog.id, 'rabies', `Rabies certificate (${dog.name}), ${who} ${day}`, key, file.type, file.size).run();
  return 'ok';
}

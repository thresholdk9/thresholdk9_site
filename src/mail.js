// Emails to clients (Resend). Replies go to Stevie's public address, which forwards to her Gmail.
import site from '../site.json';

export const mailReady = (env) => !!env.RESEND_API_KEY;

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** Sends a short client email. lines: paragraphs; button: { text, href } shown as a link button in the HTML version. */
export async function sendClientEmail(env, { to, subject, lines, button, after = [] }) {
  if (!mailReady(env)) throw new Error('RESEND_API_KEY missing');
  const sign = ['Stevie', 'Threshold K9'];
  const text = [...lines, button ? `${button.text}: ${button.href}` : '', ...after, sign.join('\n')].filter(Boolean).join('\n\n');
  const p = (t) => `<p style="margin:0 0 16px">${esc(t)}</p>`;
  const html = `<div style="font:16px/1.55 Helvetica,Arial,sans-serif;color:#1d1426;max-width:560px">
${lines.map(p).join('\n')}
${button ? `<p style="margin:24px 0"><a href="${esc(button.href)}" style="background:#6b2fa0;color:#fff;text-decoration:none;padding:12px 22px;border-radius:999px;font-weight:600;display:inline-block">${esc(button.text)}</a></p>` : ''}
${after.map(p).join('\n')}
<p style="margin:0">${sign.map(esc).join('<br>')}</p>
</div>`;
  const res = await fetch(env.RESEND_URL || 'https://api.resend.com/emails', { // RESEND_URL: local testing only (.dev.vars)
    method: 'POST',
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from: env.MAIL_FROM, to: [to], reply_to: site.email, subject, text, html }),
  });
  if (!res.ok) throw new Error(`Resend ${res.status}: ${await res.text()}`);
}

export const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || 'there';

// POST /api/intake: new-client intake form + signed Client Service Agreement.
// 1. Validates answers and the Turnstile spam check.
// 2. Emails Stevie everything, with the rabies certificate and a signed copy of the agreement attached.
// 3. Emails the client their signed copy (only works once the domain is verified in Resend).
// 4. Adds a row to the Client Intake Google Sheet if SHEET_WEBHOOK_URL is set.
// Nothing is stored on Cloudflare; the email and the Sheet are the records.

import { json, clean, verifyTurnstile } from './worker.js';

const MAX_FILE = 8 * 1024 * 1024;
const ACK_COUNT = 10;

// [field, label, required, maxLength]
const SECTIONS = [
  ['The Handler', [
    ['handler_name', 'Name', true, 120], ['email', 'Email', true, 200], ['phone', 'Phone', true, 40],
    ['city', 'City', true, 80], ['zip', 'Zip', true, 12],
    ['emergency_name', 'Emergency contact', true, 120], ['emergency_phone', 'Emergency contact phone', true, 40],
    ['program', 'Looking for', true, 80],
  ]],
  ['I. The Raw Identity', [
    ['dog_name', "Dog's name", true, 80], ['dog_breed_age', 'Breed & age', true, 160], ['dog_weight', 'Weight', false, 40],
    ['dog_sex', 'Sex', false, 20], ['dog_fixed', 'Spayed/neutered', false, 10], ['dog_origin', 'Origin', false, 500],
  ]],
  ['II. The Biological Reality', [
    ['medical', 'Medical baseline', false, 2000], ['handling', 'Handling sensitivities', false, 500],
    ['vet', 'Primary vet', true, 200], ['emergency_vet', 'After-hours emergency vet', false, 200], ['rabies', 'Rabies', true, 80],
  ]],
  ['III. The Friction & Triggers', [
    ['bite_history', 'Bite history (broken skin)', true, 10], ['bite_details', 'Bite details', false, 4000],
    ['designation', 'Dangerous/nuisance designation', true, 10], ['designation_details', 'Designation details', false, 1000],
    ['triggers', 'Triggers', false, 500], ['reactions', 'Reactions', false, 300],
  ]],
  ['IV. The Environmental Matrix', [
    ['tools', 'Tools used', false, 500], ['commands', 'Reliable cues', false, 300],
    ['household_adults', 'Adults in home', false, 20], ['household_children', 'Children (ages)', false, 200], ['other_pets', 'Other pets', false, 500],
    ['yard', 'Yard', false, 300], ['fence_height', 'Fence height', false, 40], ['previous_training', 'Previous training', false, 3000],
  ]],
  ['V. The Human Anchor', [
    ['breaking_point', 'Breaking point', true, 3000], ['goals', 'Top three goals', true, 3000], ['vision', 'Six-month vision', false, 3000],
  ]],
  ['VI. The Handler\'s Covenant', [
    ['time_pledge', 'Minutes per day', true, 80], ['lifestyle_pledge', 'Lifestyle pledge', true, 10],
  ]],
  ['Agreement', [
    ['agreement_version', 'Agreement version', true, 20], ['agree', 'Agreed to Client Service Agreement', true, 10],
    ['signature', 'Signature (typed legal name)', true, 160], ['media_optout', 'Declined marketing photos/video', false, 10],
  ]],
];

const MULTI = new Set(['triggers', 'reactions', 'tools', 'commands', 'yard']);

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

async function sendEmail(env, payload) {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from: env.MAIL_FROM, ...payload }),
  });
  if (!res.ok) throw new Error(`Resend ${res.status}: ${await res.text()}`);
}

// Builds a standalone signed copy: the agreement text exactly as published, plus the signature record.
async function signedAgreement(request, env, d, signedAt, ip) {
  const page = await env.ASSETS.fetch(new Request(new URL('/agreement/', request.url)));
  const htmlPage = await page.text();
  const body = (htmlPage.match(/<section class="prose">([\s\S]*?)<\/section>/) || [, '<p>[Agreement text unavailable]</p>'])[1];
  const acks = [
    'Dog training carries real risk of serious injury, including bites, and that risk cannot be eliminated. I am accepting that risk. (Section 7)',
    'I am giving up my right to sue Threshold K9 for negligence. (Section 11)',
    'If my dog injures someone or damages something, I am financially responsible, including for claims brought by other people, and including their legal costs. (Sections 8 and 11)',
    "I have told Threshold K9 everything I know about my dog's bite history and behavior. If I have not, services can end without a refund and I am responsible for what results. (Section 5)",
    'I must follow the safety, containment, and muzzle instructions I am given, including when the trainer is not present. If I do not, Threshold K9 is not responsible for what happens. (Section 9)',
    'No outcome is guaranteed. My dog may never be safe at a dog park, off leash, or around strangers. (Section 3)',
    'I must provide a current rabies certificate before the first session. (Section 6)',
    'Cancellations require forty-eight hours notice. Sessions are prepaid and late cancellations are forfeited. (Sections 18 and 19)',
    'Bites may have to be reported to public health or animal control by law. (Section 14)',
    "Photos and video of my dog may be used in Threshold K9's marketing. My face, name, and address will not be published without separate written permission, and I can limit or withdraw this at any time. (Section 20)",
  ];
  return `<!doctype html><html><head><meta charset="utf-8"><title>Threshold K9 Client Service Agreement - ${esc(d.handler_name)}</title>
<style>body{font-family:Georgia,serif;max-width:760px;margin:2rem auto;padding:0 1rem;line-height:1.5;color:#111}h4{margin:1.4rem 0 .3rem}.sig{border:2px solid #333;padding:1rem 1.2rem;margin-top:2rem}</style></head><body>
${body}
<h4>28. ACKNOWLEDGMENT AND SIGNATURE</h4>
<p>The client checked each of the following:</p><ol>${acks.map((a) => `<li>&#9745; ${esc(a)}</li>`).join('')}</ol>
<p>Marketing photos/video of the dog: ${d.media_optout === 'Yes' ? '<strong>DECLINED by client</strong>' : 'permitted under Section 20'}</p>
<div class="sig">
<p><strong>Signed electronically</strong> (Section 27, Electronic Signature)</p>
<p>Client: ${esc(d.signature)}<br>Dog: ${esc(d.dog_name)}<br>Email: ${esc(d.email)}<br>
Signed: ${esc(signedAt)} (UTC)<br>Agreement version: ${esc(d.agreement_version)}<br>Submitted from IP address: ${esc(ip || 'unknown')}</p>
<p>For: Threshold K9 LLC</p></div></body></html>`;
}

export async function handleIntake(request, env) {
  const form = await request.formData();
  if (clean(form.get('website'), 200)) return json({ ok: true }); // honeypot

  const d = {};
  for (const [, fields] of SECTIONS) {
    for (const [key, , required, max] of fields) {
      d[key] = MULTI.has(key) ? form.getAll(key).map((v) => clean(v, 60)).filter(Boolean).join(', ').slice(0, max) : clean(form.get(key), max);
      if (required && !d[key]) return json({ ok: false, error: 'invalid', field: key }, 400);
    }
  }
  const acks = new Set(form.getAll('ack').map(String));
  if (acks.size < ACK_COUNT || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email) || d.agree !== 'Yes') {
    return json({ ok: false, error: 'invalid' }, 400);
  }

  const file = form.get('rabies_file');
  const hasFile = file && typeof file === 'object' && file.size > 0;
  if (hasFile && (file.size > MAX_FILE || !/^(image\/|application\/pdf)/.test(file.type || ''))) {
    return json({ ok: false, error: 'file' }, 400);
  }

  const ip = request.headers.get('CF-Connecting-IP') || '';
  if (!(await verifyTurnstile(form.get('cf-turnstile-response'), ip, env))) return json({ ok: false, error: 'verify' }, 400);
  if (!env.RESEND_API_KEY) return json({ ok: false, error: 'not-configured' }, 503);

  const signedAt = new Date().toISOString().replace('T', ' ').slice(0, 19);
  const agreementHtml = await signedAgreement(request, env, d, signedAt, ip);
  const safeName = (d.dog_name + '-' + d.handler_name).replace(/[^A-Za-z0-9]+/g, '-').slice(0, 60);
  const agreementAttachment = { filename: `TK9-Agreement-${safeName}.html`, content: toBase64(new TextEncoder().encode(agreementHtml)) };

  const text = [
    `New client intake: ${d.dog_name} (${d.handler_name})`,
    d.bite_history === 'Yes' ? '*** BITE HISTORY REPORTED ***' : '',
    d.designation === 'Yes' ? '*** DANGEROUS/NUISANCE DESIGNATION REPORTED ***' : '',
    '',
    ...SECTIONS.flatMap(([title, fields]) => [`== ${title} ==`, ...fields.filter(([k]) => d[k]).map(([k, label]) => `${label}: ${d[k]}`), '']),
    `Acknowledgments checked: ${acks.size} of ${ACK_COUNT}`,
    `Signed: ${signedAt} UTC from IP ${ip || 'unknown'}`,
    '',
    `Attached: signed agreement${hasFile ? ' and rabies certificate' : ' (no rabies certificate uploaded)'}.`,
    'Reply to this email to reach the client directly.',
  ].filter((l, i, a) => l !== '' || a[i - 1] !== '').join('\n');

  const attachments = [agreementAttachment];
  if (hasFile) {
    const ext = (file.name.match(/\.[A-Za-z0-9]{1,5}$/) || [''])[0];
    attachments.push({ filename: `Rabies-${safeName}${ext}`, content: toBase64(await file.arrayBuffer()) });
  }

  // Stevie's copy is the record of the signature, so it must succeed.
  await sendEmail(env, {
    to: [env.MAIL_TO], reply_to: d.email,
    subject: `New client intake: ${d.dog_name} (${d.handler_name})${d.bite_history === 'Yes' ? ' - bite history' : ''}`.slice(0, 200),
    text, attachments,
  });

  // Client copy. Resend only delivers to outside addresses once the domain is verified, so a failure here is logged, not fatal.
  try {
    await sendEmail(env, {
      to: [d.email], reply_to: env.MAIL_TO,
      subject: 'Your Threshold K9 intake and signed agreement',
      text: `Hi ${d.handler_name},\n\nThank you for completing the intake for ${d.dog_name}. A copy of the Client Service Agreement you signed on ${signedAt} UTC is attached for your records.\n\nNext step: book your Threshold Evaluation at ${new URL('/book-evaluation/', request.url).href}\n\nStevie\nThreshold K9`,
      attachments: [agreementAttachment],
    });
  } catch (err) {
    console.warn('client copy not sent', String(err).slice(0, 300));
  }

  if (env.SHEET_WEBHOOK_URL) {
    try {
      const row = { submitted_utc: signedAt, ip, acknowledgments: acks.size, rabies_file: hasFile ? 'attached to email' : 'none', ...d };
      const res = await fetch(env.SHEET_WEBHOOK_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(row), redirect: 'follow' });
      if (!res.ok) console.warn('sheet webhook', res.status);
    } catch (err) {
      console.warn('sheet webhook failed', String(err).slice(0, 300));
    }
  }

  return json({ ok: true });
}

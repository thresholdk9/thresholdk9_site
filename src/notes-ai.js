// AI drafting for Stevie's sessions (Claude API, Stevie's own Anthropic account).
//   1. Field Notes: from what she typed or dictated plus photos of her handwritten pages.
//   2. Integration Plan: the client's homework, built from the Field Notes.
// Stevie always edits and approves the drafts. Her finished ("final") notes and plans become the
// examples for later drafts, so the drafts move toward her own wording over time.
//
// Settings (Cloudflare → Workers & Pages → thresholdk9-site → Settings → Variables and Secrets):
//   ANTHROPIC_API_KEY   secret. Without it the drafting buttons explain that AI isn't connected.
//   ANTHROPIC_BASE_URL  optional, only for local testing against a stand-in server.
// The drafting rules live in docs/field-notes-style.md; edit that file to change how drafts are written.

import Anthropic from '@anthropic-ai/sdk';
import STYLE_GUIDE from '../docs/field-notes-style.md';
import { SECTIONS } from './intake-fields.js';

export const MODEL = 'claude-opus-5-5';
const PRICE = { input: 4, output: 20 }; // US$ per million tokens (Claude Opus 5.5, Dec 2026)
const FILE_DAYS = 90; // photos sent to Claude expire there after 90 days; we re-send from our own storage when needed

export const aiReady = (env) => !!env.ANTHROPIC_API_KEY;

const client = (env) => new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, ...(env.ANTHROPIC_BASE_URL ? { baseURL: env.ANTHROPIC_BASE_URL } : {}) });

export const SHADOW_TEXT = 'The dog is on the edge of the threshold. Tension is rising, and reactivity is imminent. If you see the shadow, you have already pushed too far. Increase distance, reset your own energy, and allow them to return to center.';
export const VEIL_TEXT = 'The dog\'s "thinking brain" has gone offline. They are no longer present or capable of processing cues. If the veil is down, stop immediately—you cannot teach a dog that has disappeared.';

const SYSTEM = `You draft training-session documents for Stevie Rossi, owner and trainer at Threshold K9 (in-home behavior and service dog training in Longmont, Colorado). You write as Stevie would, following her style guide below exactly. Every draft is reviewed and edited by Stevie before anything reaches a client, so leave a clear placeholder in [square brackets] wherever something is missing or unreadable rather than guessing.

<style_guide>
${STYLE_GUIDE}
</style_guide>`;

const FIELD_NOTES_TEMPLATE = `# Field Notes: [Dog]
**Handler:** … · **Date/Time:** … · **Session #:** … · **Location:** …

## The Read (State Zero)
## The Intention
## Friction & Thresholds
## The Shift
## The Human Element
## The Integration
| CUE / BEHAVIOR | 3D FOCUS (Dist, Dur, Distract) | GOAL MARKER / CRITERIA |
|---|---|---|
## The Forward Path
**Next Session:** …
**Audit targets:** …
**Resources Needed:** …`;

const PLAN_SCHEMA = {
  type: 'object',
  properties: {
    weekly_intention: { type: 'string', description: 'One or two short sentences.' },
    rows: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          cue_behavior: { type: 'string', description: 'The full name, with any abbreviation in parentheses: "Loose Leash Walking (LLW): Left / Right Circles", "Name Recognition (NR)". Never the abbreviation alone.' },
          focus_3d: { type: 'string', description: 'A short label, one to three words: Distance / Duration / Distraction, a combination, or a non-3D label such as Mechanics or Impulse control.' },
          criteria: { type: 'string', description: 'Goal marker / criteria in one or two short plain sentences (no arrow chains).' },
          shadow: { type: 'string', description: 'What the Shadow looks like for this dog in this exercise: a short phrase, a few words.' },
          veil: { type: 'string', description: 'What the Veil looks like for this dog in this exercise: a short phrase, a few words.' },
          steps: { type: 'array', items: { type: 'string' }, description: 'The Protocol (How-To) steps for this row, in order: usually 2 to 5, one short action each.' },
        },
        required: ['cue_behavior', 'focus_3d', 'criteria', 'shadow', 'veil', 'steps'],
        additionalProperties: false,
      },
    },
    next_session: { type: 'string', description: 'The date and time only, or "Pending scheduling".' },
    resources: { type: 'string', description: 'Only gear the handler needs to get; empty string if none.' },
    north_star: { type: 'string', description: 'Primary North Star Goal: one sentence; empty string if nothing fits.' },
  },
  required: ['weekly_intention', 'rows', 'next_session', 'resources', 'north_star'],
  additionalProperties: false,
};

export const emptyPlan = () => ({ weekly_intention: '', rows: [], next_session: '', resources: '', north_star: '' });

/** The plan as plain text, used to show Stevie's finished plans to the model as examples. */
export function planText(plan) {
  if (!plan) return '';
  const p = typeof plan === 'string' ? JSON.parse(plan) : plan;
  const lines = [`The Weekly Intention: ${p.weekly_intention}`, '', 'CUE/BEHAVIOR | 3D FOCUS (Dist, Dur, Distract) | GOAL MARKER / CRITERIA | SHADOW/VEIL'];
  for (const r of p.rows) lines.push(`${r.cue_behavior} | ${r.focus_3d} | ${r.criteria} | Shadow: ${r.shadow} Veil: ${r.veil}`);
  lines.push('', 'The Protocol (How-To):');
  for (const r of p.rows) lines.push(`${r.cue_behavior}:`, ...r.steps.map((s, i) => `  ${i + 1}. ${s}`));
  lines.push('', `Next Session: ${p.next_session}`);
  if (p.resources) lines.push(`Resources Needed: ${p.resources}`);
  if (p.north_star) lines.push(`Primary North Star Goal: ${p.north_star}`);
  return lines.join('\n');
}

// What the model needs to know about the dog, from the intake (contact details and the agreement left out).
function dogProfile(dog, intake) {
  const a = intake ? JSON.parse(intake.answers) : {};
  const lines = [`Dog: ${dog.name}`, dog.breed_age && `Breed & age: ${dog.breed_age}`, dog.sex && `Sex: ${dog.sex}`, dog.weight && `Weight: ${dog.weight}`].filter(Boolean);
  for (const [title, fields] of SECTIONS) {
    if (title === 'The Handler' || title === 'Agreement' || title.startsWith('I.')) continue;
    for (const [k, label] of fields) if (a[k] && !['vet', 'emergency_vet'].includes(k)) lines.push(`${label}: ${a[k]}`);
  }
  return lines.join('\n');
}

const sessionHeader = (s) =>
  `Session #: ${s.session_no || '[Session #]'}\nDate: ${s.session_date || '[Date]'}${s.session_time ? ' ' + s.session_time : ''}\nHandler: ${s.handler || '[Handler]'}\nLocation: ${s.location || '(not given; infer from the notes if possible)'}`;

// Photos of handwritten pages go to the Claude Files API once, then are referenced by id (no large uploads per draft).
async function pageBlocks(env, pages) {
  const ai = client(env);
  const blocks = [];
  for (const p of pages) {
    const fresh = p.ai_file_id && p.ai_uploaded_at && Date.now() - Date.parse(p.ai_uploaded_at + 'Z') < (FILE_DAYS - 2) * 864e5;
    if (!fresh) {
      const obj = await env.FILES.get(p.r2_key);
      if (!obj) continue;
      const file = new File([await obj.arrayBuffer()], `page-${p.id}.jpg`, { type: p.content_type || 'image/jpeg' });
      const up = await ai.files.upload({ file, expires_in_seconds: FILE_DAYS * 86400 });
      p.ai_file_id = up.id;
      await env.DB.prepare(`UPDATE session_pages SET ai_file_id = ?, ai_uploaded_at = datetime('now') WHERE id = ?`).bind(up.id, p.id).run();
    }
    blocks.push({ type: 'image', source: { type: 'file', file_id: p.ai_file_id } });
  }
  return blocks;
}

/** Sends one note page to Claude right after it's uploaded, so drafting later doesn't have to. Failures are ignored. */
export async function preUploadPage(env, page) {
  if (!aiReady(env)) return;
  try { await pageBlocks(env, [page]); } catch (err) { console.error('page pre-upload', err); }
}

export async function forgetPage(env, page) {
  if (!aiReady(env) || !page.ai_file_id) return;
  try { await client(env).files.delete(page.ai_file_id); } catch (err) { console.error('file delete', err); }
}

async function call(env, sessionId, kind, params) {
  const started = Date.now();
  let res;
  try {
    res = await client(env).beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      thinking: { type: 'adaptive' },
      // If Claude declines (rare; its safety filters can misfire), the request is retried on another model automatically.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
      ...params,
      output_config: { effort: 'medium', ...(params.output_config || {}) },
    });
  } catch (err) {
    await logCall(env, sessionId, kind, null, started, false);
    throw err;
  }
  await logCall(env, sessionId, kind, res, started, res.stop_reason === 'end_turn');
  if (res.stop_reason === 'refusal') throw new Error('Claude declined to draft this one.');
  if (res.stop_reason === 'max_tokens') throw new Error('The draft ran too long and was cut off.');
  const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
  if (!text) throw new Error('The draft came back empty.');
  return text;
}

async function logCall(env, sessionId, kind, res, started, ok) {
  const u = res?.usage || {};
  const input = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) * 1.25 + (u.cache_read_input_tokens || 0) * 0.05;
  const cents = res ? ((input * PRICE.input + (u.output_tokens || 0) * PRICE.output) / 1e6) * 100 : 0;
  await env.DB.prepare('INSERT INTO ai_calls (session_id, kind, model, input_tokens, output_tokens, cost_cents, seconds, ok) VALUES (?,?,?,?,?,?,?,?)')
    .bind(sessionId, kind, res?.model || MODEL, Math.round(input), u.output_tokens || 0, Math.round(cents * 100) / 100, (Date.now() - started) / 1000, ok ? 1 : 0).run();
}

/**
 * Drafts the Field Notes for a session.
 * ctx: { session, dog, intake, pages, previous: {notes, plan} | null, examples: [notes text] }
 */
export async function draftFieldNotes(env, ctx) {
  const { session, dog, intake, pages, previous, examples } = ctx;
  const parts = [
    `Draft the Field Notes for this session.\n\n<dog_profile>\n${dogProfile(dog, intake)}\n</dog_profile>\n\n<session>\n${sessionHeader(session)}\n</session>`,
  ];
  if (previous?.notes) parts.push(`<previous_session_field_notes>\n${previous.notes}\n</previous_session_field_notes>`);
  if (previous?.plan) parts.push(`<previous_session_integration_plan>\n${planText(previous.plan)}\n</previous_session_integration_plan>`);
  if (examples.length) parts.push(`Stevie's finished Field Notes from other sessions, as examples of her structure and voice (don't reuse their content):\n${examples.map((e) => `<example>\n${e}\n</example>`).join('\n')}`);
  parts.push(`<stevie_raw_notes>\n${session.raw_notes || '(none typed; see the photographed pages)'}\n</stevie_raw_notes>`);
  if (pages.length) parts.push(`The ${pages.length} photo${pages.length > 1 ? 's' : ''} below ${pages.length > 1 ? 'are' : 'is'} Stevie's handwritten notes for this session. Read every line, including margins, tally marks and checkmarks.`);
  parts.push(`Use exactly this layout (Markdown):\n\n${FIELD_NOTES_TEMPLATE}\n\nBuild on the previous session where it fits (audit of last week's homework, progress numbers). Use only drills and details that are in her notes; where something she ran isn't readable or isn't stated, write a [bracketed placeholder] for her to fill in. Reply with the Field Notes only: no preface and no closing remarks.`);

  const content = [{ type: 'text', text: parts.join('\n\n') }, ...(await pageBlocks(env, pages))];
  return call(env, session.id, 'field_notes', { messages: [{ role: 'user', content }] });
}

/**
 * Drafts the Integration Plan (client homework) from the session's Field Notes.
 * ctx: { session, dog, previousPlan, examples: [plan JSON] }
 */
export async function draftPlan(env, ctx) {
  const { session, dog, previousPlan, examples } = ctx;
  const parts = [
    `Draft the client's Integration Plan for ${dog.name} from this session's Field Notes. The handler reads this at home, so write to them directly and plainly.`,
    `<field_notes>\n${session.notes}\n</field_notes>`,
  ];
  if (previousPlan) parts.push(`<previous_integration_plan>\n${planText(previousPlan)}\n</previous_integration_plan>`);
  if (examples.length) parts.push(`Stevie's finished Integration Plans from other sessions, as examples of her structure and voice (don't reuse their content):\n${examples.map((e) => `<example>\n${planText(e)}\n</example>`).join('\n')}`);
  parts.push(`Rules for this plan:
- Keep it as short as Stevie's own plans. A finished plan fits on two or three printed pages: the table cells are a few words to two short sentences each, never paragraphs.
- rows: one per line of the Field Notes Integration table, in the same order, keeping her cues and numbers.
- cue_behavior: always the full term with the abbreviation in parentheses, e.g. "Loose Leash Walking (LLW)", "Door Routine (DR)", never "LLW" alone. Use the same name in the table and the Protocol.
- criteria: one or two short plain sentences, e.g. "Hold on the blanket for 15-45 seconds." or "M&R the exact moment all four paws are on the floor."
- shadow / veil: a few words each for what they look like for this dog in that exercise, e.g. Shadow "Hovering, tense posture." Veil "Repeated jumping, pawing, or scratching." (The general definitions are added to the plan automatically; don't repeat them.)
- steps: the Protocol (How-To) for that row, usually 2 to 5 steps, one short action each, without numbers or bullets (the list adds them), using this dog's cues and numbers. A step can start with a short label and a colon (e.g. "Load the Clicker: Offer a treat and click the moment it goes in his mouth.").
- Leave a [bracketed blank] only where the handler can't follow the step without the missing detail, and use as few as possible. If a detail isn't in the notes and the step works without it, leave it out instead.
- next_session: the date and time only, or "Pending scheduling". Don't list audit targets; those stay in the Field Notes.
- resources: only gear the handler needs to get; empty string otherwise. north_star: one sentence, or an empty string if nothing fits.
- Never mention Field Notes, Stevie's private observations about the handler, or anything she asked to leave out.`);

  const text = await call(env, session.id, 'plan', {
    messages: [{ role: 'user', content: parts.join('\n\n') }],
    output_config: { format: { type: 'json_schema', schema: PLAN_SCHEMA } },
  });
  return JSON.parse(text);
}

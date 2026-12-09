// Database (Cloudflare D1, binding DB) and file storage (Cloudflare R2, binding FILES).
//
// The Worker sets up its own tables: each entry in MIGRATIONS runs once, in order, the first time
// the new version is used. To change the database, ADD a new entry at the end; never edit an old one.
// (Krazy Island uses a migrations/ folder that its GitHub workflow applies at deploy time. Threshold K9
// deploys through Cloudflare's builder instead, so the Worker applies them itself and the build settings stay simple.)

const MIGRATIONS = [
  // 1: clients, dogs, intakes, documents (Dec 2026)
  [
    `CREATE TABLE clients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token TEXT NOT NULL UNIQUE,            -- secret for the client's private page link
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      phone TEXT, city TEXT, zip TEXT,
      emergency_name TEXT, emergency_phone TEXT,
      status TEXT NOT NULL DEFAULT 'new',    -- new | active | past
      notes TEXT,                            -- Stevie's private notes
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE UNIQUE INDEX clients_email ON clients (lower(email))`,
    `CREATE TABLE dogs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_id INTEGER NOT NULL REFERENCES clients(id),
      name TEXT NOT NULL,
      breed_age TEXT, weight TEXT, sex TEXT, fixed TEXT,
      bite_history TEXT, designation TEXT,
      rabies_expires TEXT,                   -- YYYY-MM-DD, entered by Stevie from the certificate
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX dogs_client ON dogs (client_id)`,
    `CREATE TABLE intakes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_id INTEGER NOT NULL REFERENCES clients(id),
      dog_id INTEGER NOT NULL REFERENCES dogs(id),
      answers TEXT NOT NULL,                 -- JSON of every form answer
      agreement_version TEXT,
      signed_at TEXT, ip TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_id INTEGER NOT NULL REFERENCES clients(id),
      dog_id INTEGER REFERENCES dogs(id),
      intake_id INTEGER REFERENCES intakes(id),
      kind TEXT NOT NULL,                    -- agreement | rabies | other
      label TEXT NOT NULL,
      r2_key TEXT NOT NULL,
      content_type TEXT,
      size INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX documents_client ON documents (client_id)`,
  ],
  // 2: a photo for each dog (Dec 2026)
  [`ALTER TABLE dogs ADD COLUMN photo_key TEXT`],
  // 3: training sessions: Field Notes (private to Stevie) and the Integration Plan (client homework) (Dec 2026)
  [
    `CREATE TABLE sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_id INTEGER NOT NULL REFERENCES clients(id),
      dog_id INTEGER NOT NULL REFERENCES dogs(id),
      session_no INTEGER, session_date TEXT, session_time TEXT, location TEXT, handler TEXT,
      raw_notes TEXT,                        -- what Stevie typed, dictated or pasted (photos are in session_pages)
      notes TEXT,                            -- Field Notes as Stevie last saved them (private, never shown to clients)
      notes_ai TEXT,                         -- the AI's last draft, kept so finished notes can be compared with it
      notes_status TEXT NOT NULL DEFAULT 'none',  -- none | draft | final
      plan TEXT,                             -- Integration Plan JSON as Stevie last saved it
      plan_ai TEXT,                          -- the AI's last draft (JSON)
      plan_status TEXT NOT NULL DEFAULT 'none',   -- none | draft | final | skip (homework is optional)
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX sessions_dog ON sessions (dog_id)`,
    `CREATE TABLE session_pages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id INTEGER NOT NULL REFERENCES sessions(id),
      r2_key TEXT NOT NULL, content_type TEXT, size INTEGER NOT NULL DEFAULT 0,
      ai_file_id TEXT, ai_uploaded_at TEXT,  -- copy held by the Claude Files API (expires after 90 days; re-sent when needed)
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX session_pages_session ON session_pages (session_id)`,
    `CREATE TABLE ai_calls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id INTEGER, kind TEXT NOT NULL, model TEXT,
      input_tokens INTEGER, output_tokens INTEGER, cost_cents REAL, seconds REAL, ok INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
  ],
  // 4: package tracker, fed from Square every hour (Dec 2026)
  [
    `CREATE TABLE packages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_id INTEGER REFERENCES clients(id),  -- NULL until a Square purchase is matched to a client
      label TEXT NOT NULL,                   -- e.g. "Threshold Evaluation + 6-Session Bundle"
      size INTEGER NOT NULL,                 -- training sessions included
      eval_included INTEGER NOT NULL DEFAULT 0,
      phase TEXT,                            -- Foundations | Crossing | Ascension | other (Stevie sets it)
      purchased_on TEXT NOT NULL,            -- YYYY-MM-DD (Colorado date)
      expires_on TEXT NOT NULL,              -- purchase + 12 months unless changed
      used_before INTEGER NOT NULL DEFAULT 0, -- sessions used before tracking started, or not booked through Square
      amount_cents INTEGER,
      square_order_id TEXT UNIQUE, square_payment_id TEXT,
      buyer_name TEXT, buyer_email TEXT, buyer_phone TEXT, square_customer_id TEXT,
      note TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX packages_client ON packages (client_id)`,
    `CREATE TABLE square_bookings (
      id TEXT PRIMARY KEY,                   -- Square booking id
      client_id INTEGER REFERENCES clients(id),
      square_customer_id TEXT, customer_name TEXT, customer_email TEXT,
      kind TEXT NOT NULL,                    -- package (Package Session) | eval (Prepaid Evaluation)
      start_at TEXT NOT NULL,                -- ISO UTC
      status TEXT NOT NULL,                  -- Square status: PENDING, ACCEPTED, CANCELLED_BY_CUSTOMER, CANCELLED_BY_SELLER, DECLINED, NO_SHOW
      cancelled_at TEXT,
      override INTEGER,                      -- Stevie's call: 1 counts, 0 doesn't, NULL = follow the 48-hour rule
      alerted INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX square_bookings_client ON square_bookings (client_id)`,
    `ALTER TABLE clients ADD COLUMN square_customer_id TEXT`,
    `CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)`,
  ],
  // 5: Private Client Pages: plans Stevie has published, and when emails went out (Dec 2026)
  [
    `ALTER TABLE sessions ADD COLUMN published_at TEXT`,   // set when the plan is on the client's page; NULL = not shown
    `ALTER TABLE sessions ADD COLUMN emailed_at TEXT`,     // last "Your Integration Plan is ready" email
    `ALTER TABLE clients ADD COLUMN page_emailed_at TEXT`, // last time the page link was emailed to the client
  ],
  // 6: rabies reminders (Dec 2026). Both reset when Stevie enters a new "good until" date.
  [
    `ALTER TABLE dogs ADD COLUMN rabies_reminded_at TEXT`, // "expires soon" email sent (30 days ahead)
    `ALTER TABLE dogs ADD COLUMN rabies_overdue_at TEXT`,  // "has expired" email sent
  ],
];

let schemaReady = false;

export async function ensureSchema(env) {
  if (schemaReady || !env.DB) return;
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS _schema (version INTEGER NOT NULL)').run();
  const row = await env.DB.prepare('SELECT version FROM _schema').first();
  let version = row ? row.version : 0;
  if (!row) await env.DB.prepare('INSERT INTO _schema (version) VALUES (0)').run();
  for (; version < MIGRATIONS.length; version++) {
    const steps = MIGRATIONS[version].map((sql) => env.DB.prepare(sql));
    steps.push(env.DB.prepare('UPDATE _schema SET version = ?').bind(version + 1));
    await env.DB.batch(steps); // all-or-nothing per migration
  }
  schemaReady = true;
}

export const randomToken = (bytes = 18) =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(bytes)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function putFile(env, key, body, contentType) {
  await env.FILES.put(key, body, { httpMetadata: { contentType } });
}

/**
 * Saves an intake as a client file: finds or creates the client (matched by email) and the dog
 * (matched by name within that client), stores every answer, and files the signed agreement and
 * rabies certificate. Returns the client id, or null when the database isn't connected yet.
 */
export async function saveIntake(env, d, { signedAt, ip, agreementHtml, file, photo }) {
  if (!env.DB || !env.FILES) return null;
  await ensureSchema(env);
  const db = env.DB;

  const contact = [d.handler_name, d.phone, d.city, d.zip, d.emergency_name, d.emergency_phone];
  let client = await db.prepare('SELECT id FROM clients WHERE lower(email) = lower(?)').bind(d.email).first();
  if (client) {
    await db.prepare(`UPDATE clients SET name=?, phone=?, city=?, zip=?, emergency_name=?, emergency_phone=?, updated_at=datetime('now') WHERE id=?`)
      .bind(...contact, client.id).run();
  } else {
    client = await db.prepare(`INSERT INTO clients (token, email, name, phone, city, zip, emergency_name, emergency_phone) VALUES (?,?,?,?,?,?,?,?) RETURNING id`)
      .bind(randomToken(), d.email, ...contact).first();
  }

  const dogFields = [d.dog_breed_age, d.dog_weight, d.dog_sex, d.dog_fixed, d.bite_history, d.designation];
  let dog = await db.prepare('SELECT id FROM dogs WHERE client_id = ? AND lower(name) = lower(?)').bind(client.id, d.dog_name).first();
  if (dog) {
    await db.prepare('UPDATE dogs SET breed_age=?, weight=?, sex=?, fixed=?, bite_history=?, designation=? WHERE id=?').bind(...dogFields, dog.id).run();
  } else {
    dog = await db.prepare('INSERT INTO dogs (client_id, name, breed_age, weight, sex, fixed, bite_history, designation) VALUES (?,?,?,?,?,?,?,?) RETURNING id')
      .bind(client.id, d.dog_name, ...dogFields).first();
  }

  const intake = await db.prepare('INSERT INTO intakes (client_id, dog_id, answers, agreement_version, signed_at, ip) VALUES (?,?,?,?,?,?) RETURNING id')
    .bind(client.id, dog.id, JSON.stringify(d), d.agreement_version, signedAt, ip).first();

  const base = `clients/${client.id}/intake-${intake.id}`;
  const docs = [];
  const agreementKey = `${base}-agreement.html`;
  await putFile(env, agreementKey, agreementHtml, 'text/html; charset=utf-8');
  docs.push(['agreement', `Signed Client Service Agreement (${d.dog_name})`, agreementKey, 'text/html; charset=utf-8', agreementHtml.length]);
  if (file) {
    const ext = (file.name.match(/\.[A-Za-z0-9]{1,5}$/) || [''])[0].toLowerCase();
    const key = `${base}-rabies${ext}`;
    await putFile(env, key, await file.arrayBuffer(), file.type);
    docs.push(['rabies', `Rabies certificate (${d.dog_name})`, key, file.type, file.size]);
  }
  await db.batch(docs.map(([kind, label, key, type, size]) =>
    db.prepare('INSERT INTO documents (client_id, dog_id, intake_id, kind, label, r2_key, content_type, size) VALUES (?,?,?,?,?,?,?,?)')
      .bind(client.id, dog.id, intake.id, kind, label, key, type, size)));

  if (photo) {
    const old = await db.prepare('SELECT photo_key FROM dogs WHERE id = ?').bind(dog.id).first();
    const ext = { 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' }[photo.type] || 'jpg';
    const key = `clients/${client.id}/dog-${dog.id}-photo-${Date.now()}.${ext}`;
    await putFile(env, key, await photo.arrayBuffer(), photo.type);
    await db.prepare('UPDATE dogs SET photo_key = ? WHERE id = ?').bind(key, dog.id).run();
    if (old && old.photo_key) await env.FILES.delete(old.photo_key);
  }

  // A returning client who fills out a new intake goes back to the "new" list for Stevie to review.
  await db.prepare(`UPDATE clients SET status='new' WHERE id=? AND status='past'`).bind(client.id).run();
  return client.id;
}

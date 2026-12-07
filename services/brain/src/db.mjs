import pg from "pg";

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS brain_threads (
  id text PRIMARY KEY,
  worker_id text NOT NULL,
  title text,
  channel text NOT NULL DEFAULT 'app',
  external_id text,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS brain_threads_worker ON brain_threads (worker_id, updated_at DESC);
-- Claude's code sandbox for this conversation (files and variables persist between messages).
ALTER TABLE brain_threads ADD COLUMN IF NOT EXISTS container text;
-- Who a chat belongs to (username). Non-admins only see and continue their own chats.
ALTER TABLE brain_threads ADD COLUMN IF NOT EXISTS owner text;

CREATE TABLE IF NOT EXISTS brain_messages (
  id bigserial PRIMARY KEY,
  thread_id text NOT NULL REFERENCES brain_threads(id) ON DELETE CASCADE,
  role text NOT NULL,
  content jsonb NOT NULL,
  author text,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS brain_messages_thread ON brain_messages (thread_id, id);

CREATE TABLE IF NOT EXISTS brain_memories (
  id bigserial PRIMARY KEY,
  worker_id text NOT NULL,
  kind text NOT NULL DEFAULT 'note',
  text text NOT NULL,
  source text,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS brain_memories_worker ON brain_memories (worker_id, created_at DESC);
CREATE INDEX IF NOT EXISTS brain_memories_fts ON brain_memories USING gin (to_tsvector('simple', text));

CREATE TABLE IF NOT EXISTS brain_routines (
  id text PRIMARY KEY,
  worker_id text NOT NULL,
  name text NOT NULL,
  schedule text NOT NULL,
  prompt text NOT NULL,
  deliver jsonb NOT NULL DEFAULT '[]'::jsonb,
  enabled boolean NOT NULL DEFAULT true,
  next_run_at timestamptz,
  last_run_at timestamptz,
  last_result text,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS brain_approvals (
  id text PRIMARY KEY,
  worker_id text NOT NULL,
  thread_id text,
  tool text NOT NULL,
  input jsonb NOT NULL,
  reason text,
  asked_by text,
  status text NOT NULL DEFAULT 'pending',
  result jsonb,
  decided_by text,
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz
);

CREATE TABLE IF NOT EXISTS brain_contacts (
  channel text NOT NULL,
  external_id text NOT NULL,
  name text,
  worker_id text,
  allowed boolean NOT NULL DEFAULT false,
  last_seen timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (channel, external_id)
);

CREATE TABLE IF NOT EXISTS brain_counters (
  prefix text PRIMARY KEY,
  n      integer NOT NULL
);
CREATE TABLE IF NOT EXISTS brain_activity (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  worker_id text,
  kind text NOT NULL,
  text text NOT NULL,
  data jsonb
);
CREATE INDEX IF NOT EXISTS brain_activity_at ON brain_activity (at DESC);

CREATE TABLE IF NOT EXISTS brain_reviews (
  id text PRIMARY KEY,
  event_id text,
  step_id text,
  model text NOT NULL,
  alert text,
  zone text,
  camera text,
  snapshot_id text,
  score real,
  threshold real,
  question text,
  reason text,
  status text NOT NULL DEFAULT 'pending',
  verdict text,
  note text,
  decided_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz
);

CREATE TABLE IF NOT EXISTS brain_model_runs (
  id bigserial PRIMARY KEY,
  model text NOT NULL,
  event_id text,
  score real,
  threshold real,
  route text NOT NULL,
  verdict text,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS brain_model_runs_model ON brain_model_runs (model, at DESC);

CREATE TABLE IF NOT EXISTS brain_model_stats (
  model text PRIMARY KEY,
  threshold real NOT NULL,
  start_threshold real NOT NULL,
  target_precision real NOT NULL DEFAULT 0.95,
  history jsonb NOT NULL DEFAULT '[]'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS brain_people (
  id text PRIMARY KEY,
  name text NOT NULL,
  role text,
  zone text,
  language text,
  phone text,
  whatsapp text,
  telegram text,
  email text,
  shift text,
  channels jsonb NOT NULL DEFAULT '["whatsapp","call","email"]'::jsonb,
  notes text,
  active boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- Which workers may reach this person. Empty = every worker.
ALTER TABLE brain_people ADD COLUMN IF NOT EXISTS workers jsonb NOT NULL DEFAULT '[]'::jsonb;
-- The ID in the HRMS or attendance system (matches punches to people).
ALTER TABLE brain_people ADD COLUMN IF NOT EXISTS employee_id text;
-- Older rosters used another name for the operations head.
UPDATE brain_people SET role = 'ops_head', name = CASE WHEN lower(name) = 'pl' || 'ant head' THEN 'Operations head' ELSE name END WHERE role = 'pl' || 'ant_head';
UPDATE brain_memories SET text = replace(replace(text, 'Pl' || 'ant', 'Enterprise'), 'pl' || 'ant', 'enterprise') WHERE text ILIKE '%pl' || 'ant%';

-- Model use per worker per day (for the daily budget guardrail and the usage view).
CREATE TABLE IF NOT EXISTS brain_usage (
  day date NOT NULL,
  worker_id text NOT NULL,
  input_tokens bigint NOT NULL DEFAULT 0,
  output_tokens bigint NOT NULL DEFAULT 0,
  calls integer NOT NULL DEFAULT 0,
  PRIMARY KEY (day, worker_id)
);
ALTER TABLE brain_usage ADD COLUMN IF NOT EXISTS cached_tokens bigint NOT NULL DEFAULT 0;
ALTER TABLE brain_usage ADD COLUMN IF NOT EXISTS usd numeric(12,4) NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS brain_settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS brain_users (
  username text PRIMARY KEY,
  name text,
  role text NOT NULL DEFAULT 'operator',
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_login timestamptz
);
UPDATE brain_threads t SET owner = u.username FROM brain_users u
 WHERE t.owner IS NULL AND t.channel = 'app' AND (t.created_by = u.username OR t.created_by = u.name);

-- The desk: cases (one piece of work, first signal to close), their history, saved waits on people,
-- workflow runs that survive restarts, lessons, and the notes sent at shift ends and stand-ups.
CREATE TABLE IF NOT EXISTS desk_cases (
  id text PRIMARY KEY,
  title text NOT NULL,
  worker_id text NOT NULL,
  status text NOT NULL DEFAULT 'new',
  priority int NOT NULL DEFAULT 2,
  due_at timestamptz,
  next_at timestamptz,
  source text,
  key text,
  event_id text,
  playbook boolean NOT NULL DEFAULT false,
  summary text,
  people jsonb NOT NULL DEFAULT '[]'::jsonb,
  stuck int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz
);
CREATE INDEX IF NOT EXISTS desk_cases_open ON desk_cases (worker_id, status, priority) WHERE status <> 'done';
CREATE INDEX IF NOT EXISTS desk_cases_key ON desk_cases (key) WHERE status <> 'done';
CREATE INDEX IF NOT EXISTS desk_cases_event ON desk_cases (event_id);
CREATE TABLE IF NOT EXISTS desk_log (
  id bigserial PRIMARY KEY,
  case_id text NOT NULL,
  at timestamptz NOT NULL DEFAULT now(),
  by_who text,
  kind text NOT NULL,
  text text,
  data jsonb
);
CREATE INDEX IF NOT EXISTS desk_log_case ON desk_log (case_id, id);
CREATE TABLE IF NOT EXISTS desk_waits (
  id text PRIMARY KEY,
  code text NOT NULL,
  case_id text,
  event_id text,
  step_id text,
  worker_id text NOT NULL,
  kind text NOT NULL DEFAULT 'answer',
  question text NOT NULL,
  answers jsonb NOT NULL,
  target text,
  zone text,
  ladder jsonb NOT NULL DEFAULT '[]'::jsonb,
  rung int NOT NULL DEFAULT 0,
  rung_at timestamptz NOT NULL DEFAULT now(),
  deadline timestamptz NOT NULL,
  answer_by jsonb NOT NULL DEFAULT '["person"]'::jsonb,
  asked jsonb NOT NULL DEFAULT '[]'::jsonb,
  approval_id text,
  colleague text,
  colleague_case text,
  language text,
  status text NOT NULL DEFAULT 'open',
  answer text,
  answered_by text,
  channel text,
  said text,
  answered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS desk_waits_open ON desk_waits (status, created_at) WHERE status = 'open';
-- Answers that finish the case by rule (no AI session needed), e.g. ["done","closed"].
ALTER TABLE desk_waits ADD COLUMN IF NOT EXISTS close_on jsonb;
CREATE INDEX IF NOT EXISTS desk_waits_code ON desk_waits (code);
CREATE TABLE IF NOT EXISTS desk_runs (
  event_id text PRIMARY KEY,
  case_id text,
  trigger jsonb,
  memo jsonb,
  queue jsonb NOT NULL DEFAULT '[]'::jsonb,
  waiting_step text,
  status text NOT NULL DEFAULT 'running',
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS desk_lessons (
  id text PRIMARY KEY,
  worker_id text NOT NULL,
  text text NOT NULL,
  case_id text,
  proposed_by text,
  status text NOT NULL DEFAULT 'pending',
  decided_by text,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS desk_reports (key text PRIMARY KEY, at timestamptz NOT NULL DEFAULT now());
-- Voice: PA announcement clips (kept 7 days).
CREATE TABLE IF NOT EXISTS voice_clips (id text PRIMARY KEY, type text, audio bytea, text text, created_at timestamptz NOT NULL DEFAULT now());
-- Quality test set: each run of the 30 tasks, with right-first-time and cost per task.
CREATE TABLE IF NOT EXISTS eval_runs (id bigserial PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(), by_who text, model text, status text NOT NULL DEFAULT 'running',
  passed int, total int, usd double precision, results jsonb NOT NULL DEFAULT '[]');
-- Knowledge: SOPs and manuals, split into passages, searched with Postgres full-text (no AI, no embeddings).
CREATE TABLE IF NOT EXISTS kb_docs (id bigserial PRIMARY KEY, title text NOT NULL, source text, tags text[] NOT NULL DEFAULT '{}', chars int, added_by text, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS kb_chunks (id bigserial PRIMARY KEY, doc_id bigint NOT NULL REFERENCES kb_docs(id) ON DELETE CASCADE, n int NOT NULL, heading text, text text NOT NULL,
  tsv tsvector GENERATED ALWAYS AS (to_tsvector('simple', coalesce(heading,'') || ' ' || text)) STORED);
CREATE INDEX IF NOT EXISTS kb_chunks_tsv ON kb_chunks USING gin (tsv);
CREATE TABLE IF NOT EXISTS desk_notes (id bigserial PRIMARY KEY, kind text NOT NULL, text text NOT NULL, sent_to text, at timestamptz NOT NULL DEFAULT now());
-- VariPhi Foundry trainings already noted (finished or failed), so each is told once.
CREATE TABLE IF NOT EXISTS foundry_seen (id text PRIMARY KEY, status text, told boolean NOT NULL DEFAULT true, seen_at timestamptz NOT NULL DEFAULT now());

-- VIOT alarms already turned into jobs (or noted), so none starts twice.
CREATE TABLE IF NOT EXISTS viot_alarms_seen (id text PRIMARY KEY, fired boolean NOT NULL DEFAULT true, seen_at timestamptz NOT NULL DEFAULT now());

-- VariPhi Vision VMS alerts already turned into jobs (or noted), so none starts twice.
CREATE TABLE IF NOT EXISTS vms_alerts_seen (
  id text PRIMARY KEY,
  fired boolean NOT NULL DEFAULT true,
  seen_at timestamptz NOT NULL DEFAULT now()
);

-- Calls and messages placed through SUMI, so a result can find the follow-up that asked for it.
CREATE TABLE IF NOT EXISTS sumi_conversations (
  id text PRIMARY KEY,
  channel text NOT NULL,
  person text,
  followup_id text,
  event_id text,
  worker_id text,
  message text,
  omni boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'dispatched',
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  done_at timestamptz
);
CREATE INDEX IF NOT EXISTS sumi_open ON sumi_conversations (created_at) WHERE done_at IS NULL;
ALTER TABLE sumi_conversations ADD COLUMN IF NOT EXISTS wait_id text;
ALTER TABLE sumi_conversations ADD COLUMN IF NOT EXISTS agent_id text;
-- The chat a call or message was asked from: its result is reported there.
ALTER TABLE sumi_conversations ADD COLUMN IF NOT EXISTS thread_id text;
-- Each worker's own SUMI agents (worker_id '*' = the shared agent). kind: call, or omni (WhatsApp / email).
CREATE TABLE IF NOT EXISTS sumi_agents (
  worker_id text NOT NULL,
  kind text NOT NULL DEFAULT 'call',
  language text NOT NULL DEFAULT '*',
  agent_id text NOT NULL,
  agent_name text,
  managed boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'draft',
  prompt text,
  mapping jsonb,
  note text,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (worker_id, kind, language)
);
ALTER TABLE sumi_agents ADD COLUMN IF NOT EXISTS options jsonb;
-- Channels and routing: endpoints from connected integrations, one routing table, every delivery attempt.
CREATE TABLE IF NOT EXISTS channel_endpoints (id text PRIMARY KEY, connector text NOT NULL, vendor_id text, name text, channels text[] NOT NULL DEFAULT '{}',
  languages text[] NOT NULL DEFAULT '{}', kind text, status text NOT NULL DEFAULT 'live', health text, health_at timestamptz, health_note text, synced_at timestamptz);
CREATE TABLE IF NOT EXISTS channel_routes (id bigserial PRIMARY KEY, channel text NOT NULL, language text, purpose text, zone text, worker text,
  endpoints text[] NOT NULL DEFAULT '{}', priority int NOT NULL DEFAULT 0, enabled boolean NOT NULL DEFAULT true, note text, updated_by text, updated_at timestamptz NOT NULL DEFAULT now());
CREATE UNIQUE INDEX IF NOT EXISTS channel_routes_key ON channel_routes (channel, (coalesce(language,'')), (coalesce(purpose,'')), (coalesce(zone,'')), (coalesce(worker,'')));
CREATE TABLE IF NOT EXISTS channel_deliveries (id bigserial PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(), channel text, endpoint text, worker text, person text, event_id text,
  status text, vendor_ref text, reason text);
CREATE INDEX IF NOT EXISTS channel_deliveries_at ON channel_deliveries (at);
-- How a worker presents itself on every channel (sent to the endpoint as data).
CREATE TABLE IF NOT EXISTS worker_identity (worker_id text PRIMARY KEY, persona text, about text, voice_gender text, voice text, signature text, updated_by text, updated_at timestamptz NOT NULL DEFAULT now());

CREATE TABLE IF NOT EXISTS brain_proposals (
  id text PRIMARY KEY,
  worker_id text NOT NULL,
  workflow_id text,
  event_id text,
  title text NOT NULL,
  detail text NOT NULL,
  spec jsonb,
  status text NOT NULL DEFAULT 'open',
  decided_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz
);
-- Field work: photos from the floor, checklists filled on a phone link.
CREATE TABLE IF NOT EXISTS field_photos (
  id text PRIMARY KEY, channel text, external_id text, person text, worker_id text, caption text, mime text NOT NULL, bytes bytea NOT NULL,
  run_id text, item int, case_id text, note text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS field_photos_at ON field_photos (created_at DESC);
CREATE TABLE IF NOT EXISTS field_checklists (
  id text PRIMARY KEY, name text NOT NULL, items jsonb NOT NULL, zone text, created_by text, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS field_runs (
  id text PRIMARY KEY, token text UNIQUE NOT NULL, checklist_id text NOT NULL REFERENCES field_checklists(id) ON DELETE CASCADE,
  person text, person_id text, channel text, worker_id text, case_id text, status text NOT NULL DEFAULT 'open',
  answers jsonb, findings jsonb, missing jsonb, filled_by text, created_at timestamptz NOT NULL DEFAULT now(), done_at timestamptz, expires_at timestamptz NOT NULL
);
-- People systems: attendance punches from any HRMS or biometric system, and shared calendars.
CREATE TABLE IF NOT EXISTS attendance (
  id bigserial PRIMARY KEY, person_id text, name text, employee_id text, kind text NOT NULL, at timestamptz NOT NULL, source text, raw jsonb,
  UNIQUE (employee_id, kind, at)
);
CREATE INDEX IF NOT EXISTS attendance_at ON attendance (at DESC);
-- Maintenance work orders (kept here; also raised in the connected maintenance system).
CREATE TABLE IF NOT EXISTS maintenance_orders (
  id text PRIMARY KEY, title text NOT NULL, details text, priority text NOT NULL DEFAULT 'normal', asset text, location text, zone text, kind text,
  case_id text, event_id text, owner text, status text NOT NULL DEFAULT 'open', notes jsonb NOT NULL DEFAULT '[]'::jsonb,
  system text, ext_ref text, ext_status text, ext_link text, ext_error text, created_by text,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), done_at timestamptz
);
-- Who is where: badge readers, location tags and safety devices.
CREATE TABLE IF NOT EXISTS presence_events (id bigserial PRIMARY KEY, person_id text, name text, badge text, zone text, kind text NOT NULL, at timestamptz NOT NULL, source text);
CREATE INDEX IF NOT EXISTS presence_events_at ON presence_events (at DESC);
ALTER TABLE brain_people ADD COLUMN IF NOT EXISTS badge text;
-- Emergency mustering (roll calls).
CREATE TABLE IF NOT EXISTS musters (id text PRIMARY KEY, reason text, zone text, case_id text, status text NOT NULL DEFAULT 'open', expected jsonb, started_by text, ended_by text,
  started_at timestamptz NOT NULL DEFAULT now(), ended_at timestamptz);
CREATE TABLE IF NOT EXISTS muster_people (muster_id text NOT NULL REFERENCES musters(id) ON DELETE CASCADE, name text NOT NULL, wait_id text, status text NOT NULL, note text, at timestamptz,
  PRIMARY KEY (muster_id, name));
-- SOP files synced into Enterprise knowledge.
CREATE TABLE IF NOT EXISTS kb_sync (source text NOT NULL, file_id text NOT NULL, name text, modified text, doc_id bigint, synced_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (source, file_id));
-- Safety incidents, near misses and observations.
CREATE TABLE IF NOT EXISTS incidents (id text PRIMARY KEY, kind text NOT NULL, title text NOT NULL, details text, zone text, severity text NOT NULL, people jsonb, photo_ids jsonb, reported_by text,
  case_id text, ext_ref text, occurred_at timestamptz NOT NULL DEFAULT now(), created_by text, created_at timestamptz NOT NULL DEFAULT now());
`;

export function connect(url) {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  pool.on("error", (err) => console.warn(`db: ${err.message}`));
  return pool;
}

export async function migrate(db) {
  for (let i = 0; ; i++) {
    try { await db.query(SCHEMA); return; }
    catch (err) {
      if (i >= 30) throw err;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

/** Short readable ids such as APR-0007. One atomic counter per prefix, so two chats or approvals
 *  started at the same moment never get the same id (a shared thread id would mix two people's chats). */
export async function nextId(db, table, prefix) {
  for (let i = 0; i < 50; i++) {
    const r = await db.query(
      `INSERT INTO brain_counters (prefix, n)
         VALUES ($1, COALESCE((SELECT max(NULLIF(regexp_replace(id, '^' || $1 || '-', ''), '')::int) FROM ${table} WHERE id ~ ('^' || $1 || '-[0-9]+$')), 0) + 1)
       ON CONFLICT (prefix) DO UPDATE SET n = brain_counters.n + 1
       RETURNING n`, [prefix]);
    const id = `${prefix}-${String(r.rows[0].n).padStart(4, "0")}`;
    const hit = await db.query(`SELECT 1 FROM ${table} WHERE id=$1`, [id]);
    if (!hit.rowCount) return id;
  }
  throw new Error(`could not make a new ${prefix} id`);
}

export async function activity(db, workerId, kind, text, data = null) {
  try {
    await db.query(`INSERT INTO brain_activity (worker_id, kind, text, data) VALUES ($1,$2,$3,$4)`, [workerId, kind, String(text).slice(0, 2000), data]);
  } catch { /* activity is best effort */ }
}

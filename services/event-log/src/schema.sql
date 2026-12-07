-- AI Frontline Worker event log. Event rows are insert-only: a correction is a new row.

CREATE TABLE IF NOT EXISTS workflow_specs (
  workflow_id  text        NOT NULL,
  version      integer     NOT NULL,
  spec         jsonb       NOT NULL,
  note         text,
  created_by   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workflow_id, version)
);

-- One counter per day for EV-YYYYMMDD-NNNN ids (atomic, so simultaneous alerts get different ids).
CREATE TABLE IF NOT EXISTS event_counters (
  day  text PRIMARY KEY,
  n    integer NOT NULL
);

CREATE TABLE IF NOT EXISTS runs (
  event_id     text PRIMARY KEY,
  workflow_id  text        NOT NULL,
  version      integer     NOT NULL,
  trigger      jsonb       NOT NULL DEFAULT '{}'::jsonb,
  zone         text,
  opened_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS events (
  id           bigserial PRIMARY KEY,
  event_id     text        NOT NULL REFERENCES runs(event_id),
  workflow_id  text        NOT NULL,
  version      integer     NOT NULL,
  step_id      text        NOT NULL,
  status       text        NOT NULL CHECK (status IN ('pending','running','done','failed','skipped','waiting','blocked')),
  started_at   timestamptz,
  ended_at     timestamptz,
  actor        text,
  module       text,
  device       text,
  result       text,
  edge_taken   text,
  proof_ref    text,
  confidence   real,
  data         jsonb,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS events_event_id ON events(event_id, id);
CREATE INDEX IF NOT EXISTS runs_opened ON runs(opened_at DESC);
CREATE INDEX IF NOT EXISTS events_created ON events(created_at);

CREATE OR REPLACE FUNCTION afw_insert_only() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION 'events and runs are insert-only'; END; $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS events_insert_only ON events;
CREATE TRIGGER events_insert_only BEFORE UPDATE OR DELETE ON events FOR EACH ROW EXECUTE FUNCTION afw_insert_only();
DROP TRIGGER IF EXISTS runs_insert_only ON runs;
CREATE TRIGGER runs_insert_only BEFORE UPDATE OR DELETE ON runs FOR EACH ROW EXECUTE FUNCTION afw_insert_only();

CREATE TABLE IF NOT EXISTS follow_ups (
  followup_id  text PRIMARY KEY,
  event_id     text,
  ref          text,
  person       text        NOT NULL,
  role         text,
  reason       text        NOT NULL,
  channels     jsonb       NOT NULL DEFAULT '["whatsapp","call","email"]'::jsonb,
  language     text,
  max_tries    integer     NOT NULL DEFAULT 3,
  cadence_s    integer     NOT NULL DEFAULT 600,
  until        text,
  tell_after_max text,
  status       text        NOT NULL DEFAULT 'open' CHECK (status IN ('open','waiting','resolved','escalated','cancelled')),
  tries        integer     NOT NULL DEFAULT 0,
  next_try_at  timestamptz NOT NULL DEFAULT now(),
  extra_rules  jsonb       NOT NULL DEFAULT '[]'::jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS follow_up_log (
  id           bigserial PRIMARY KEY,
  followup_id  text        NOT NULL REFERENCES follow_ups(followup_id),
  channel      text        NOT NULL,
  language     text,
  message      text,
  outcome      text        NOT NULL,
  summary      text,
  at           timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS telemetry_readings (
  id      bigserial PRIMARY KEY,
  asset   text        NOT NULL,
  metric  text        NOT NULL,
  value   text        NOT NULL,
  ts      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS telemetry_asset_ts ON telemetry_readings(asset, metric, ts DESC);

CREATE TABLE IF NOT EXISTS telemetry_conditions (
  id         bigserial PRIMARY KEY,
  rule_id    text        NOT NULL,
  asset      text        NOT NULL,
  phase      text        NOT NULL,
  detail     jsonb,
  at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS module_checks (
  id          bigserial PRIMARY KEY,
  module      text        NOT NULL,
  ok          boolean     NOT NULL,
  status_code integer,
  ms          integer,
  error       text,
  checked_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS module_checks_module ON module_checks(module, checked_at DESC);

CREATE TABLE IF NOT EXISTS workers (
  id            text PRIMARY KEY,
  code          text        NOT NULL UNIQUE,
  name          text        NOT NULL,
  initials      text        NOT NULL,
  bot           text        NOT NULL,
  about         text        NOT NULL DEFAULT '',
  kind          text        NOT NULL DEFAULT 'watch',
  zones         jsonb       NOT NULL DEFAULT '[]'::jsonb,
  languages     jsonb       NOT NULL DEFAULT '[]'::jsonb,
  may_control   jsonb       NOT NULL DEFAULT '[]'::jsonb,
  may_not_control jsonb     NOT NULL DEFAULT '[]'::jsonb,
  reports_to    text,
  learns_from   text,
  status        text        NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused')),
  core          boolean     NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- Bot settings for the worker engine (added in v0.3)
ALTER TABLE workers ADD COLUMN IF NOT EXISTS model text;
ALTER TABLE workers ADD COLUMN IF NOT EXISTS instructions text NOT NULL DEFAULT '';
ALTER TABLE workers ADD COLUMN IF NOT EXISTS tools jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE workers ADD COLUMN IF NOT EXISTS channels jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE workers ADD COLUMN IF NOT EXISTS settings jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE workers ADD COLUMN IF NOT EXISTS policy jsonb NOT NULL DEFAULT '{}'::jsonb;

-- Telemetry rules added at runtime (by an admin or a worker); site.json rules stay fixed.
CREATE TABLE IF NOT EXISTS telemetry_rules (
  id         text PRIMARY KEY,
  rule       jsonb NOT NULL,
  created_by text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS telemetry_readings_asset_metric_ts ON telemetry_readings (asset, metric, ts DESC);

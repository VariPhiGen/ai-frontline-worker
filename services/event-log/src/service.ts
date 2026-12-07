import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "./db.js";
import type { SiteConfig } from "./config.js";
import {
  type Spec, type Step, type Status, validateSpec, entrySteps, stepById, resolveOutcome,
  nextSteps, deadSteps, notTakenReason, deviceBlocked, isStopAction, stateFromRows, runClosed, STATUSES
} from "./engine.js";

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export interface StepReport {
  event_id: string; step_id: string; status: Status;
  outcome?: string; result?: string; actor?: string; device?: string;
  confidence?: number; proof_ref?: string; data?: Record<string, unknown>;
}

export class Service {
  constructor(public db: Db, public site: SiteConfig) {}

  /**
   * Blocked devices (conveyor, crane, power isolation) are refused for every worker.
   * One exception an admin can switch on in Settings → Safety: a workflow step may STOP
   * a device listed under "AI may stop" (never start it).
   */
  private stopCache: { at: number; list: string[] } = { at: 0, list: [] };
  async allowedToStop(): Promise<string[]> {
    if (Date.now() - this.stopCache.at < 5000) return this.stopCache.list;
    let list: string[] = [];
    try {
      const r = await this.db.query(`SELECT value FROM brain_settings WHERE key='safety'`);
      const v = r.rows[0]?.value;
      list = Array.isArray(v?.allow_stop) ? v.allow_stop : ((this.site.safety as any).allow_stop ?? []);
    } catch { list = (this.site.safety as any).allow_stop ?? []; /* engine not installed yet */ }
    this.stopCache = { at: Date.now(), list };
    return list;
  }
  async blocked(device: string | undefined, step: { service?: unknown; action?: unknown } | undefined): Promise<boolean> {
    if (!deviceBlocked(device, this.site.safety.blocked_devices)) return false;
    if (isStopAction(step) && deviceBlocked(device, await this.allowedToStop())) return false;
    return true;
  }

  // ── Workflow specs ─────────────────────────────────────────
  async seedWorkflows(dir: string): Promise<number> {
    let n = 0;
    let files: string[] = [];
    try { files = readdirSync(dir).filter((f) => f.endsWith(".json")); } catch { return 0; }
    for (const f of files) {
      const spec = JSON.parse(readFileSync(join(dir, f), "utf8")) as Spec;
      const v = validateSpec(spec);
      if (!v.ok) { console.warn(`skipping ${f}: ${v.errors.join("; ")}`); continue; }
      const r = await this.db.query(
        `INSERT INTO workflow_specs (workflow_id, version, spec, note, created_by)
         VALUES ($1,$2,$3,$4,'seed') ON CONFLICT DO NOTHING`,
        [spec.workflow_id, spec.version, spec, `seeded from ${f}`]);
      n += r.rowCount ?? 0;
    }
    return n;
  }

  async listSpecs() {
    const r = await this.db.query(
      `SELECT DISTINCT ON (workflow_id) workflow_id, version, spec->>'name' AS name, created_at
       FROM workflow_specs ORDER BY workflow_id, version DESC`);
    return r.rows;
  }

  async getSpec(workflowId: string, version?: number): Promise<Spec> {
    const r = version
      ? await this.db.query(`SELECT spec FROM workflow_specs WHERE workflow_id=$1 AND version=$2`, [workflowId, version])
      : await this.db.query(`SELECT spec FROM workflow_specs WHERE workflow_id=$1 ORDER BY version DESC LIMIT 1`, [workflowId]);
    if (!r.rowCount) throw new HttpError(404, `workflow ${workflowId}${version ? " v" + version : ""} not found`);
    return r.rows[0].spec as Spec;
  }

  /** Saves a new version. The version number is always assigned here. */
  async saveSpec(spec: Spec, note?: string, by?: string) {
    const prev = await this.db.query(`SELECT max(version) AS v FROM workflow_specs WHERE workflow_id=$1`, [spec.workflow_id]);
    const version = (prev.rows[0]?.v ?? 0) + 1;
    const next = { ...spec, version };
    const v = validateSpec(next);
    if (!v.ok) throw new HttpError(422, v.errors.join("; "));
    await this.db.query(
      `INSERT INTO workflow_specs (workflow_id, version, spec, note, created_by) VALUES ($1,$2,$3,$4,$5)`,
      [next.workflow_id, version, next, note ?? null, by ?? null]);
    return { workflow_id: next.workflow_id, version, errors: [] };
  }

  async findWorkflowForTrigger(trigger: Record<string, unknown>): Promise<string | null> {
    const specs = await this.listSpecs();
    for (const row of specs) {
      const s = (await this.getSpec(row.workflow_id)).trigger ?? {};
      const keys = Object.keys(s);
      if (keys.length && keys.every((k) => s[k] === trigger[k])) return row.workflow_id;
    }
    return null;
  }

  // ── Runs ───────────────────────────────────────────────────
  /** Today's date in the site's time zone (EV-ids and "today" follow the site, not the server's UTC clock). */
  siteDay(): string {
    const tz = this.siteTz();
    try { return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()).replace(/-/g, ""); }
    catch { return new Date().toISOString().slice(0, 10).replace(/-/g, ""); }
  }

  /** Next EV-YYYYMMDD-NNNN. One atomic counter per day, so alerts arriving together never share an id. */
  private async newEventId(): Promise<string> {
    const day = this.siteDay();
    const r = await this.db.query(
      `INSERT INTO event_counters (day, n)
         VALUES ($1, COALESCE((SELECT max(NULLIF(regexp_replace(event_id, '^EV-[0-9]{8}-', ''), '')::int) FROM runs WHERE event_id LIKE $2), 0) + 1)
       ON CONFLICT (day) DO UPDATE SET n = event_counters.n + 1
       RETURNING n`, [day, `EV-${day}-%`]);
    return `EV-${day}-${String(r.rows[0].n).padStart(4, "0")}`;
  }

  async startRun(input: { workflow_id?: string; trigger: Record<string, unknown>; actor?: string }) {
    const workflowId = input.workflow_id ?? await this.findWorkflowForTrigger(input.trigger);
    if (!workflowId) throw new HttpError(404, "no workflow matches this trigger");
    const spec = await this.getSpec(workflowId);
    const entry = entrySteps(spec)[0];
    let eventId = "";
    for (let i = 0; i < 20; i++) {
      eventId = await this.newEventId();
      try {
        await this.db.query(
          `INSERT INTO runs (event_id, workflow_id, version, trigger, zone) VALUES ($1,$2,$3,$4,$5)`,
          [eventId, spec.workflow_id, spec.version, input.trigger, (input.trigger.zone as string) ?? null]);
        break;
      } catch (e: any) { if (e.code !== "23505" || i === 19) throw e; }
    }
    const now = new Date().toISOString();
    const t = input.trigger;
    const result = [t.camera && `Cam ${t.camera}`, t.zone && `Zone ${t.zone}`].filter(Boolean).join(" · ") || "Alert received";
    await this.insertRow(spec, eventId, entry, { status: "done", started_at: now, ended_at: now, actor: input.actor ?? `module:${entry.module ?? "vms"}`, result, edge_taken: "done", data: { trigger: t } });
    const follow = await this.advance(spec, eventId, entry.id, "done");
    return { event_id: eventId, workflow_id: spec.workflow_id, version: spec.version, name: spec.name, ...follow };
  }

  private async insertRow(spec: Spec, eventId: string, step: Step, r: {
    status: Status; started_at?: string | null; ended_at?: string | null; actor?: string | null;
    device?: string | null; result?: string | null; edge_taken?: string | null; proof_ref?: string | null;
    confidence?: number | null; data?: unknown;
  }) {
    await this.db.query(
      `INSERT INTO events (event_id, workflow_id, version, step_id, status, started_at, ended_at, actor, module, device, result, edge_taken, proof_ref, confidence, data)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [eventId, spec.workflow_id, spec.version, step.id, r.status, r.started_at ?? null, r.ended_at ?? null,
        r.actor ?? null, step.module ?? null, r.device ?? step.device ?? null, r.result ?? null,
        r.edge_taken ?? null, r.proof_ref ?? null, r.confidence ?? null, r.data ?? null]);
  }

  async rows(eventId: string) {
    const r = await this.db.query(`SELECT * FROM events WHERE event_id=$1 ORDER BY id`, [eventId]);
    return r.rows;
  }

  async getRunHeader(eventId: string) {
    const r = await this.db.query(`SELECT * FROM runs WHERE event_id=$1`, [eventId]);
    if (!r.rowCount) throw new HttpError(404, `run ${eventId} not found`);
    return r.rows[0];
  }

  async getRun(eventId: string) {
    const header = await this.getRunHeader(eventId);
    const spec = await this.getSpec(header.workflow_id, header.version);
    const rows = await this.rows(eventId);
    const state = stateFromRows(rows);
    return { ...header, name: spec.name, spec, rows, state, closed: runClosed(spec, state) };
  }

  /** Records what happened to one step and returns what to do next. */
  async reportStep(rep: StepReport) {
    if (!STATUSES.includes(rep.status)) throw new HttpError(422, `status must be one of ${STATUSES.join(", ")}`);
    const header = await this.getRunHeader(rep.event_id);
    const spec = await this.getSpec(header.workflow_id, header.version);
    const step = stepById(spec, rep.step_id);
    if (!step) throw new HttpError(422, `step ${rep.step_id} is not in ${spec.workflow_id} v${spec.version}`);
    const state = stateFromRows(await this.rows(rep.event_id));
    const prev = state[step.id];
    if (prev && ["done", "skipped", "blocked"].includes(prev.status)) {
      throw new HttpError(409, `step ${step.id} is already ${prev.status}; send a correction as a new step report only if it failed`);
    }
    if (await this.blocked(rep.device ?? step.device, step as any)) {
      await this.insertRow(spec, rep.event_id, step, { status: "blocked", result: this.site.safety.blocked_reason, actor: rep.actor });
      throw new HttpError(403, `${rep.device ?? step.device} is blocked for every worker: ${this.site.safety.blocked_reason}`);
    }
    let outcome: string | null;
    try { outcome = resolveOutcome(step, rep); } catch (e: any) { throw new HttpError(422, e.message); }
    const now = new Date().toISOString();
    const finished = rep.status === "done" || rep.status === "failed";
    await this.insertRow(spec, rep.event_id, step, {
      status: rep.status,
      started_at: prev?.started_at ?? now,
      ended_at: finished ? now : null,
      actor: rep.actor, device: rep.device, result: rep.result ?? defaultResult(step, rep, outcome),
      edge_taken: outcome, proof_ref: rep.proof_ref, confidence: rep.confidence, data: rep.data
    });
    if (!outcome) return { event_id: rep.event_id, recorded: rep.status, next: [], blocked: [], skipped: [], closed: false };
    return { event_id: rep.event_id, recorded: rep.status, outcome, ...(await this.advance(spec, rep.event_id, step.id, outcome)) };
  }

  /** After a step finishes: mark blocked targets, skip dead branches, return the steps to run now. */
  private async advance(spec: Spec, eventId: string, stepId: string, outcome: string) {
    const blocked: { step_id: string; reason: string }[] = [];
    const next: Step[] = [];
    let state = stateFromRows(await this.rows(eventId));
    for (const s of nextSteps(spec, stepId, outcome)) {
      if (state[s.id]) continue;
      if (await this.blocked(s.device, s as any)) {
        await this.insertRow(spec, eventId, s, { status: "blocked", result: this.site.safety.blocked_reason, actor: "rule:block" });
        blocked.push({ step_id: s.id, reason: this.site.safety.blocked_reason });
      } else {
        next.push(s);
      }
    }
    state = stateFromRows(await this.rows(eventId));
    const skipped: { step_id: string; reason: string }[] = [];
    for (const id of deadSteps(spec, state)) {
      const reason = notTakenReason(spec, state, id);
      await this.insertRow(spec, eventId, stepById(spec, id)!, { status: "skipped", result: reason, actor: "rule:spec" });
      skipped.push({ step_id: id, reason });
    }
    state = stateFromRows(await this.rows(eventId));
    return { next: next.map((s) => ({ ...s, instruction: instructionFor(s) })), blocked, skipped, closed: runClosed(spec, state) };
  }

  async listRuns(opts: { date?: string; zone?: string; workflow_id?: string; limit?: number } = {}) {
    const where: string[] = []; const args: unknown[] = [];
    if (opts.date) { args.push(opts.date); args.push(this.siteTz()); where.push(`(r.opened_at AT TIME ZONE $${args.length})::date = $${args.length - 1}::date`); }
    if (opts.zone) { args.push(opts.zone); where.push(`r.zone = $${args.length}`); }
    if (opts.workflow_id) { args.push(opts.workflow_id); where.push(`r.workflow_id = $${args.length}`); }
    args.push(Math.min(opts.limit ?? 50, opts.date ? 20000 : 500));
    const r = await this.db.query(
      `SELECT r.* FROM runs r ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY r.opened_at DESC LIMIT $${args.length}`, args);
    // Two queries for the whole page (steps of all jobs, and each workflow version once), not two per job.
    const ids = r.rows.map((h: any) => h.event_id);
    const all = ids.length ? (await this.db.query(`SELECT * FROM events WHERE event_id = ANY($1) ORDER BY id`, [ids])).rows : [];
    const byRun = new Map<string, any[]>();
    for (const row of all) { if (!byRun.has(row.event_id)) byRun.set(row.event_id, []); byRun.get(row.event_id)!.push(row); }
    const specs = new Map<string, Spec>();
    const names = await this.workerNames();
    const out = [];
    for (const h of r.rows) {
      const key = `${h.workflow_id}@${h.version}`;
      if (!specs.has(key)) specs.set(key, await this.getSpec(h.workflow_id, h.version));
      out.push(await this.summarise(h, byRun.get(h.event_id) ?? [], specs.get(key), names));
    }
    return out;
  }

  /** One History row: times to warn and close, owner, result. */
  /** Worker id → name, to show "Brain" rather than an id. */
  async workerNames(): Promise<Map<string, string>> {
    const r = await this.db.query(`SELECT id, name FROM workers`).catch(() => ({ rows: [] as any[] }));
    return new Map(r.rows.map((w: any) => [w.id, w.name]));
  }

  async summarise(h: any, preRows?: any[], preSpec?: Spec, names?: Map<string, string>) {
    const spec = preSpec ?? await this.getSpec(h.workflow_id, h.version);
    const rows = preRows ?? await this.rows(h.event_id);
    const state = stateFromRows(rows);
    const t0 = new Date(h.opened_at).getTime();
    const firstWarn = rows.filter((x: any) => x.status === "done" && ["act", "talk"].includes(stepById(spec, x.step_id)?.type ?? ""))
      .map((x: any) => new Date(x.ended_at ?? x.created_at).getTime()).sort((a: number, b: number) => a - b)[0];
    const close = spec.steps.find((s) => s.type === "close");
    const closeRow = rows.filter((x: any) => x.step_id === close?.id && x.status === "done").pop();
    const owner = rows.filter((x: any) => x.actor?.startsWith("person:")).map((x: any) => x.actor.slice(7)).pop() ?? null;
    const done = spec.steps.filter((s) => ["done", "skipped", "blocked"].includes(state[s.id]?.status ?? "")).length;
    return {
      event_id: h.event_id, workflow_id: h.workflow_id, version: h.version, name: spec.name,
      zone: h.zone, opened_at: h.opened_at, trigger: h.trigger,
      // The worker who ran the job: an "ai:" actor that is a worker, not the system that scored the alert (ai:vms, ai:training).
      worker: (() => {
        const sys = new Set(["vms", "training", "foundry", "telemetry", "eventlog", ...((this.site as any).modules ?? []).map((m: any) => m.id)]);
        const id = rows.map((x: any) => x.actor).find((a: string) => a?.startsWith("ai:") && !sys.has(a.slice(3)))?.slice(3) ?? null;
        return id ? (names?.get(id) ?? id) : null;
      })(),
      owner,
      warn_s: firstWarn ? Math.round((firstWarn - t0) / 1000) : null,
      close_s: closeRow ? Math.round((new Date(closeRow.ended_at ?? closeRow.created_at).getTime() - t0) / 1000) : null,
      closed: !!closeRow, proof: !!closeRow?.proof_ref,
      result: closeRow ? (closeRow.proof_ref ? "Closed with proof" : "Closed") : (rows.at(-1)?.result ?? "Running"),
      progress: { done, total: spec.steps.length }
    };
  }

  siteTz(): string { return (this.site as any).site?.timezone || process.env.TZ || "Asia/Kolkata"; }

  async statsToday() {
    const d = this.siteDay();
    const runs = await this.listRuns({ date: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`, limit: 20000 });
    const med = (xs: number[]) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2); };
    const closed = runs.filter((r) => r.closed);
    return {
      jobs_today: runs.length,
      open_jobs: runs.length - closed.length,
      median_warn_s: med(runs.map((r) => r.warn_s).filter((x): x is number => x !== null)),
      median_close_s: med(closed.map((r) => r.close_s).filter((x): x is number => x !== null)),
      closed_with_proof_pct: closed.length ? Math.round(100 * closed.filter((r) => r.proof).length / closed.length) : null,
      closed: closed.length
    };
  }

  // ── Follow-ups ─────────────────────────────────────────────
  async createFollowUp(f: { event_id?: string; ref?: string; person: string; role?: string; reason: string; channels?: string[]; language?: string; max_tries?: number; cadence_s?: number; until?: string; tell_after_max?: string }) {
    const n = await this.db.query(
      `INSERT INTO event_counters (day, n)
         VALUES ('FU', COALESCE((SELECT max(NULLIF(regexp_replace(followup_id, '^FU-', ''), '')::int) FROM follow_ups WHERE followup_id ~ '^FU-[0-9]+$'), 0) + 1)
       ON CONFLICT (day) DO UPDATE SET n = event_counters.n + 1 RETURNING n`);
    const id = `FU-${String(n.rows[0].n).padStart(4, "0")}`;
    await this.db.query(
      `INSERT INTO follow_ups (followup_id, event_id, ref, person, role, reason, channels, language, max_tries, cadence_s, until, tell_after_max)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [id, f.event_id ?? null, f.ref ?? null, f.person, f.role ?? null, f.reason, JSON.stringify(f.channels ?? ["whatsapp", "call", "email"]),
        f.language ?? null, f.max_tries ?? 3, f.cadence_s ?? 600, f.until ?? null, f.tell_after_max ?? null]);
    return this.getFollowUp(id);
  }

  async getFollowUp(id: string) {
    const r = await this.db.query(`SELECT * FROM follow_ups WHERE followup_id=$1`, [id]);
    if (!r.rowCount) throw new HttpError(404, `follow-up ${id} not found`);
    const log = await this.db.query(`SELECT * FROM follow_up_log WHERE followup_id=$1 ORDER BY id`, [id]);
    return { ...r.rows[0], log: log.rows };
  }

  async listFollowUps(status?: string) {
    const r = status
      ? await this.db.query(`SELECT * FROM follow_ups WHERE status=$1 ORDER BY created_at DESC LIMIT 200`, [status])
      : await this.db.query(`SELECT * FROM follow_ups ORDER BY (status IN ('open','waiting')) DESC, created_at DESC LIMIT 200`);
    const out = [];
    for (const f of r.rows) {
      const log = await this.db.query(`SELECT * FROM follow_up_log WHERE followup_id=$1 ORDER BY id`, [f.followup_id]);
      out.push({ ...f, log: log.rows });
    }
    return out;
  }

  /** Follow-ups whose next try is due; each comes with the channel to use now. */
  async dueFollowUps() {
    const r = await this.db.query(`SELECT * FROM follow_ups WHERE status IN ('open','waiting') AND next_try_at <= now() ORDER BY next_try_at`);
    return r.rows.map((f: any) => {
      const channels: string[] = f.channels;
      const exhausted = f.tries >= f.max_tries;
      return { ...f, channel_now: exhausted ? null : channels[Math.min(f.tries, channels.length - 1)], action: exhausted ? `tell ${f.tell_after_max ?? "the supervisor"} and mark escalated` : "contact" };
    });
  }

  /** Logs one try (WhatsApp sent, call answered, ERP check) and schedules the next. */
  async logFollowUp(id: string, l: { channel: string; outcome: string; language?: string; message?: string; summary?: string; resolved?: boolean; next_in_s?: number; result_only?: boolean }) {
    const f = await this.getFollowUp(id);
    await this.db.query(
      `INSERT INTO follow_up_log (followup_id, channel, language, message, outcome, summary) VALUES ($1,$2,$3,$4,$5,$6)`,
      [id, l.channel, l.language ?? f.language, l.message ?? null, l.outcome, l.summary ?? null]);
    // A result arriving for a try already logged (e.g. the Sumi call outcome) does not count as a new try.
    const counts = !["erp_check", "note"].includes(l.channel) && !l.result_only;
    const tries = f.tries + (counts ? 1 : 0);
    let status = l.resolved ? "resolved" : "waiting";
    if (!l.resolved && tries >= f.max_tries && counts) status = "open";
    const nextIn = l.next_in_s ?? f.cadence_s;
    if (l.result_only && !l.resolved) {
      await this.db.query(`UPDATE follow_ups SET updated_at=now() WHERE followup_id=$1`, [id]);
      return this.getFollowUp(id);
    }
    await this.db.query(
      `UPDATE follow_ups SET tries=$2, status=$3, next_try_at=now() + make_interval(secs => $4), updated_at=now() WHERE followup_id=$1`,
      [id, tries, status, nextIn]);
    return this.getFollowUp(id);
  }

  async updateFollowUp(id: string, u: { status?: string; add_rule?: string; next_try_at?: string }) {
    await this.getFollowUp(id);
    if (u.status) await this.db.query(`UPDATE follow_ups SET status=$2, updated_at=now() WHERE followup_id=$1`, [id, u.status]);
    if (u.add_rule) await this.db.query(`UPDATE follow_ups SET extra_rules = extra_rules || $2::jsonb, updated_at=now() WHERE followup_id=$1`, [id, JSON.stringify([u.add_rule])]);
    if (u.next_try_at) await this.db.query(`UPDATE follow_ups SET next_try_at=$2, updated_at=now() WHERE followup_id=$1`, [id, u.next_try_at]);
    return this.getFollowUp(id);
  }

  async followUpStats() {
    const r = await this.db.query(`SELECT
      count(*) FILTER (WHERE status IN ('open','waiting'))::int AS open,
      count(*) FILTER (WHERE status='resolved' AND updated_at::date = now()::date)::int AS resolved_today,
      count(*) FILTER (WHERE status='escalated')::int AS escalated
      FROM follow_ups`);
    const reply = await this.db.query(`SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (l.at - f.created_at))) AS s
      FROM follow_up_log l JOIN follow_ups f USING (followup_id) WHERE l.outcome IN ('answered','replied','confirmed')`);
    return { ...r.rows[0], median_reply_s: reply.rows[0].s ? Math.round(reply.rows[0].s) : null };
  }

  // ── Modules ────────────────────────────────────────────────
  async modulesStatus() {
    const out = [];
    for (const m of this.site.modules) {
      if (!process.env[m.base_url_env]) {
        out.push({ id: m.id, name: m.name, connection: m.connection, role: m.role, configured: false, ok: null, checked_at: null, last_ok_at: null, ms: null, last_error: null });
        continue;
      }
      const last = await this.db.query(`SELECT * FROM module_checks WHERE module=$1 ORDER BY checked_at DESC LIMIT 1`, [m.id]);
      const lastOk = await this.db.query(`SELECT checked_at, ms FROM module_checks WHERE module=$1 AND ok ORDER BY checked_at DESC LIMIT 1`, [m.id]);
      const lastErr = await this.db.query(`SELECT checked_at, error FROM module_checks WHERE module=$1 AND NOT ok ORDER BY checked_at DESC LIMIT 1`, [m.id]);
      const l = last.rows[0];
      out.push({
        id: m.id, name: m.name, connection: m.connection, role: m.role,
        configured: !!process.env[m.base_url_env],
        ok: l ? l.ok : null, checked_at: l?.checked_at ?? null,
        last_ok_at: lastOk.rows[0]?.checked_at ?? null, ms: lastOk.rows[0]?.ms ?? null,
        last_error: lastErr.rows[0] ? { at: lastErr.rows[0].checked_at, error: lastErr.rows[0].error } : null
      });
    }
    return out;
  }
}

function defaultResult(step: Step, rep: StepReport, outcome: string | null): string | null {
  if (rep.status === "running") return step.type === "wait_human" ? `Waiting · ${step.timeout_s ?? 30} s` : "Running";
  if (rep.status === "waiting") return step.type === "ask" ? `Waiting for ${String(step.to ?? "a person").replace(/_/g, " ")}` : "Waiting";
  if (step.type === "ask") return outcome === "timeout" ? "No answer in time" : outcome === "failed" ? "Failed" : `Answer: ${String(outcome ?? "").replace(/_/g, " ")}`;
  if (step.type === "ai_check" && typeof rep.confidence === "number") return `Verified ${Math.round(rep.confidence * 100)} %`;
  if (step.type === "wait_human") return outcome === "acknowledged" ? "Acknowledged" : `No answer in ${step.timeout_s ?? 30} s`;
  if (step.type === "human_review") return outcome === "confirmed" ? "Confirmed by a person" : outcome === "rejected" ? "False alarm · sent to training" : "No review in time";
  return outcome === "failed" ? "Failed" : null;
}

/** One line telling the worker what this step expects, so the model never guesses. */
export function instructionFor(s: Step): string {
  const d = s.device ? ` (${s.device})` : "";
  switch (s.type) {
    case "ai_check": return `Check the alert with ${s.module ?? "the VMS"}; report status done with confidence (0-1). Pass needs ≥ ${s.min_confidence ?? 0.85}.`;
    case "act": return `Call ${s.module} to switch ${s.device}${s.duration_s ? ` for ${s.duration_s} s` : ""}${s.text ? `; say: "${s.text}" in ${s.language ?? "the zone language"}` : ""}. Report done or failed.`;
    case "talk": return `Use Sumi to ${s.channel ?? "message"} the ${String(s.to ?? "person").replace(/_/g, " ")}${s.language ? ` in ${s.language}` : ""}. Report done with a one-line result.`;
    case "follow_up": return `Create a follow-up for the ${String(s.to ?? "owner").replace(/_/g, " ")} (channels ${(s.channels as string[] | undefined)?.join(" → ") ?? "whatsapp → call"}), hand it to the Follow-up Agent, then report done.`;
    case "assign": return `Assign the job in People to the ${String(s.to ?? "owner").replace(/_/g, " ")}. Report done with the person as actor person:<name>.`;
    case "record": return `Create the ${String(s.action ?? "record").replace(/_/g, " ")} in ERP. Report done with its number in result.`;
    case "wait_human": return `Report status running now, then done with outcome acknowledged, or timeout after ${s.timeout_s ?? 30} s.`;
    case "ask": return `Ask the ${String(s.to ?? "person").replace(/_/g, " ")}: "${s.question ?? s.name}". Report status waiting, then done with outcome one of ${[...((s.answers as string[] | undefined) ?? ["approve", "decline"]), "timeout"].join(", ")} when they answer.`;
    case "decide": return `Answer: ${s.question ?? s.name}. Report done with outcome one of ${(s.options ?? ["yes", "no"]).join(", ")}.`;
    case "learn": return `Send the clip to model training for review. Report done.`;
    case "close": return `Close the job${s.proof ? ` with proof (${s.proof}); put its id in proof_ref` : ""}. Report done.`;
    default: return `Do ${s.name ?? s.id}${d} and report.`;
  }
}

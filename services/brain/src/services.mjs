// Approvals, routines (schedules), workflow-change proposals.
import { activity, nextId } from "./db.mjs";
import { checkTool } from "./guard.mjs";
import { shapeResult } from "./tools.mjs";

const err = (status, message) => Object.assign(new Error(message), { status });

// ── Approvals ─────────────────────────────────────────────
export class Approvals {
  constructor(ctx) { this.ctx = ctx; }

  async request({ worker, tool, input, reason, threadId, askedBy }) {
    const id = await nextId(this.ctx.db, "brain_approvals", "APR");
    await this.ctx.db.query(
      `INSERT INTO brain_approvals (id, worker_id, thread_id, tool, input, reason, asked_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, worker.id, threadId ?? null, tool.name, JSON.stringify(input ?? {}), reason, askedBy ?? null]);
    await activity(this.ctx.db, worker.id, "approval", `${worker.name} asks to ${tool.title} (${id})`, { id, input });
    this.ctx.live?.push({ kind: "approval", worker: worker.id, status: "pending", title: tool.title, reason });
    return { id, worker_id: worker.id, worker: worker.name, tool: tool.name, title: tool.title, input, reason, status: "pending" };
  }

  async list(status) {
    const r = status
      ? await this.ctx.db.query(`SELECT * FROM brain_approvals WHERE status=$1 ORDER BY requested_at DESC LIMIT 100`, [status])
      : await this.ctx.db.query(`SELECT * FROM brain_approvals ORDER BY (status='pending') DESC, requested_at DESC LIMIT 100`);
    return r.rows.map((a) => ({ ...a, title: this.ctx.tools.get(a.tool)?.title ?? a.tool }));
  }

  async decide(id, decision, by) {
    const { db } = this.ctx;
    const r = await db.query(`SELECT * FROM brain_approvals WHERE id=$1`, [id]);
    const a = r.rows[0];
    if (!a) throw err(404, `approval ${id} not found`);
    if (a.status !== "pending") throw err(409, `${id} is already ${a.status}`);
    const tool = this.ctx.tools.get(a.tool);
    const worker = await this.ctx.agent.worker(a.worker_id);
    let status = decision === "approve" ? "approved" : "declined";
    let result = null, note;
    if (status === "approved") {
      const site = await this.ctx.effectiveSite();
      const v = tool ? checkTool({ worker, tool, input: a.input, site, caller: { channel: "app" } }) : { allow: false, reason: "tool no longer exists" };
      if (v.allow === false) { status = "failed"; result = { error: v.reason }; }
      else {
        try { result = shapeResult(await tool.run(a.input, { worker, threadId: a.thread_id, author: by, channel: "approval", depth: 0, emit: () => {} })).content; }
        catch (e) { status = "failed"; result = { error: e.message }; }
      }
    }
    await db.query(`UPDATE brain_approvals SET status=$2, result=$3, decided_by=$4, decided_at=now() WHERE id=$1`, [id, status, JSON.stringify(result), by]);
    // Decided in the app first: the same question on WhatsApp / a call is no longer open.
    for (const w of (await db.query(`SELECT id FROM desk_waits WHERE approval_id=$1 AND status='open'`, [id]).catch(() => ({ rows: [] }))).rows) await this.ctx.desk?.cancelWait(w.id, `decided in the app by ${by}`);
    const title = tool?.title ?? a.tool;
    note = status === "approved" ? `${title} — approved by ${by} and done.`
      : status === "declined" ? `${title} — declined by ${by}. I did not do it.`
      : `${title} — approved by ${by} but it failed: ${result?.error ?? "unknown error"}`;
    await activity(db, a.worker_id, "approval", `${id}: ${note}`, { id, status });
    this.ctx.live?.push({ kind: "approval", worker: a.worker_id, status, title: title, by });
    if (a.thread_id) {
      await this.ctx.agent.save(a.thread_id, "assistant", [{ type: "text", text: note }], a.worker_id).catch(() => {});
      const th = (await db.query(`SELECT channel, external_id FROM brain_threads WHERE id=$1`, [a.thread_id])).rows[0];
      if (th && ["telegram", "whatsapp"].includes(th.channel) && th.external_id) await this.ctx.channels.send({ channel: th.channel, to: th.external_id, text: note }).catch(() => {});
    }
    return { id, status, result, note };
  }
}

// ── Routines ──────────────────────────────────────────────
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

function tzParts(date, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, wd: DAYS.indexOf(p.weekday.toLowerCase().slice(0, 3)), h: +p.hour, min: +p.minute };
}
function offsetMs(date, tz) {
  const p = tzParts(date, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.min) - Math.floor(date.getTime() / 60000) * 60000;
}

/** Next time a schedule fires after `from`. Schedules: every 30m | every 2h | hourly | daily 08:45 | weekdays 09:00 | mon 10:00 | mon,thu 10:00 */
export function nextRun(schedule, from = new Date(), tz = "Asia/Kolkata") {
  const s = String(schedule).trim().toLowerCase().replace(/\s+at\s+/, " ");
  let m;
  if ((m = s.match(/^every\s+(\d+)\s*(m|min|mins|minutes?|h|hr|hrs|hours?)$/))) {
    const mins = /^h/.test(m[2]) ? +m[1] * 60 : +m[1];
    if (mins < 5) throw err(422, "shortest schedule is every 5 minutes");
    return new Date(from.getTime() + mins * 60000);
  }
  if (s === "hourly") return new Date(from.getTime() + 3600000);
  if ((m = s.match(/^(daily|every day|weekdays|weekends|(?:(?:sun|mon|tue|wed|thu|fri|sat)[a-z]*,?\s*)+)\s+(\d{1,2}):(\d{2})$/))) {
    const [, when, hh, mm] = m;
    const days = when === "daily" || when === "every day" ? [0, 1, 2, 3, 4, 5, 6]
      : when === "weekdays" ? [1, 2, 3, 4, 5] : when === "weekends" ? [0, 6]
      : when.split(/[,\s]+/).filter(Boolean).map((d) => DAYS.indexOf(d.slice(0, 3)));
    if (+hh > 23 || +mm > 59) throw err(422, "time must be HH:MM, 00:00–23:59");
    for (let i = 0; i < 9; i++) {
      const day = new Date(from.getTime() + i * 86400000);
      const p = tzParts(day, tz);
      const local = Date.UTC(p.y, p.m - 1, p.d, +hh, +mm);
      const at = new Date(local - offsetMs(day, tz));
      if (at > from && days.includes(p.wd)) return at;
    }
  }
  throw err(422, `I don't understand the schedule "${schedule}". Use: every 30m, every 2h, hourly, daily 08:45, weekdays 09:00, mon 10:00.`);
}

export class Routines {
  constructor(ctx) { this.ctx = ctx; this.busy = new Set(); }
  tz() { return this.ctx.site.site?.timezone ?? "Asia/Kolkata"; }

  async create({ worker_id, name, schedule, prompt, deliver = ["app"], enabled = true, created_by }) {
    if (!name || !schedule || !prompt) throw err(422, "name, schedule and prompt are needed");
    const next = nextRun(schedule, new Date(), this.tz());
    const id = await nextId(this.ctx.db, "brain_routines", "RT");
    await this.ctx.db.query(
      `INSERT INTO brain_routines (id, worker_id, name, schedule, prompt, deliver, enabled, next_run_at, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [id, worker_id, name, schedule, prompt, JSON.stringify(deliver), enabled, next, created_by ?? null]);
    await activity(this.ctx.db, worker_id, "routine", `Routine “${name}” set: ${schedule}`, { id });
    return this.get(id);
  }
  async get(id) {
    const r = await this.ctx.db.query(`SELECT * FROM brain_routines WHERE id=$1`, [id]);
    if (!r.rowCount) throw err(404, `routine ${id} not found`);
    return r.rows[0];
  }
  async list(workerId) {
    const r = workerId
      ? await this.ctx.db.query(`SELECT * FROM brain_routines WHERE worker_id=$1 ORDER BY created_at`, [workerId])
      : await this.ctx.db.query(`SELECT * FROM brain_routines ORDER BY worker_id, created_at`);
    return r.rows;
  }
  async update(id, u) {
    const cur = await this.get(id);
    const schedule = u.schedule ?? cur.schedule;
    const next = u.schedule || (u.enabled === true && !cur.enabled) ? nextRun(schedule, new Date(), this.tz()) : cur.next_run_at;
    await this.ctx.db.query(
      `UPDATE brain_routines SET name=$2, schedule=$3, prompt=$4, deliver=$5, enabled=$6, next_run_at=$7 WHERE id=$1`,
      [id, u.name ?? cur.name, schedule, u.prompt ?? cur.prompt, JSON.stringify(u.deliver ?? cur.deliver), u.enabled ?? cur.enabled, next]);
    return this.get(id);
  }
  async remove(id, workerId) {
    const r = await this.get(id);
    if (workerId && r.worker_id !== workerId) throw err(403, "that routine belongs to another worker");
    await this.ctx.db.query(`DELETE FROM brain_routines WHERE id=$1`, [id]);
    return { deleted: id };
  }

  async runNow(id) {
    const r = await this.get(id);
    if (this.busy.has(id)) return { id, skipped: "already running" };
    this.busy.add(id);
    try {
      const out = await this.ctx.agent.run({ workerId: r.worker_id, text: `[Routine “${r.name}”] ${r.prompt}\n\nGet every fact with your tools first (jobs, follow-ups, cases, people). Never invent ids, names or numbers; if a tool returns nothing, say "none".`, threadId: `routine-${r.id}`, channel: "routine", author: "routine", title: r.name });
      for (const target of r.deliver ?? []) {
        const [channel, to] = String(target).split(":");
        if (["telegram", "whatsapp"].includes(channel) && to) await this.ctx.channels.send({ channel, to, text: `${r.name}\n\n${out.text}` }).catch((e) => activity(this.ctx.db, r.worker_id, "error", `Routine ${r.name}: could not send to ${target}: ${e.message}`));
      }
      await this.ctx.db.query(`UPDATE brain_routines SET last_run_at=now(), last_result=$2 WHERE id=$1`, [id, out.text.slice(0, 4000)]);
      await activity(this.ctx.db, r.worker_id, "routine", `Routine “${r.name}” ran`, { id, thread_id: out.thread_id });
      return { id, thread_id: out.thread_id, text: out.text };
    } finally { this.busy.delete(id); }
  }

  async tick() {
    const due = await this.ctx.db.query(`SELECT * FROM brain_routines WHERE enabled AND next_run_at <= now()`);
    for (const r of due.rows) {
      let next;
      try { next = nextRun(r.schedule, new Date(), this.tz()); } catch { next = null; }
      await this.ctx.db.query(`UPDATE brain_routines SET next_run_at=$2, enabled=$3 WHERE id=$1`, [r.id, next, !!next]);
      this.runNow(r.id).catch((e) => activity(this.ctx.db, r.worker_id, "error", `Routine ${r.name} failed: ${e.message}`));
    }
    return due.rowCount;
  }

  /** A morning briefing for the Brain on first start. */
  async seed() {
    const n = (await this.ctx.db.query(`SELECT count(*)::int n FROM brain_routines`)).rows[0].n;
    if (n) return;
    await this.create({ worker_id: "brain", name: "Shift briefing", schedule: "daily 08:45", prompt: "Give the shift briefing: yesterday's and today's jobs, anything still open, follow-ups being chased, modules that are down, and what the next shift should watch. Five short lines.", deliver: ["app"], created_by: "setup" }).catch(() => {});
  }
}

// ── Proposals (learning, with a person in charge) ─────────
export class Proposals {
  constructor(ctx) { this.ctx = ctx; }
  async create({ worker_id, workflow_id, event_id, title, detail, spec, by }) {
    let warnings = [];
    if (spec) {
      // Check the new version (structure, safety, roles) before anyone is asked to approve it.
      const c = await this.ctx.kit.check(spec);
      if (!c.ok) throw err(422, `This workflow would not run yet: ${c.errors.join("; ")}`);
      spec = c.spec; warnings = c.warnings; workflow_id = spec.workflow_id;
      // Channels its steps need that nothing carries yet: made on approval through the integration (e.g. a SUMI agent).
      const need = await this.ctx.router?.needs(spec).catch(() => []) ?? [];
      for (const n of need) warnings.push(n.can_make ? `on approval, a ${n.by} agent for ${n.channel}${n.language ? ` (${n.language})` : ""} will be made, as none exists yet` : `nothing can carry ${n.channel} yet: connect an integration for it`);
      if (warnings.length) detail = [detail, "Note: " + warnings.join("; ")].filter(Boolean).join("\n");
    }
    const id = await nextId(this.ctx.db, "brain_proposals", "PR");
    await this.ctx.db.query(
      `INSERT INTO brain_proposals (id, worker_id, workflow_id, event_id, title, detail, spec) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, worker_id, workflow_id ?? null, event_id ?? null, title, detail, spec ? JSON.stringify(spec) : null]);
    await activity(this.ctx.db, worker_id, "proposal", `${by ? by + " proposed" : "Proposed"}: ${title} (${id})`, { id, workflow_id });
    return { id, status: "open", version: spec?.version, warnings, note: spec ? `Change ${id} is waiting for a person to approve it in the chat. Mention ${id} in your reply.` : `Idea ${id} saved for a person to review.` };
  }
  async get(id) {
    const p = (await this.ctx.db.query(`SELECT * FROM brain_proposals WHERE id=$1`, [id])).rows[0];
    if (!p) throw err(404, `proposal ${id} not found`);
    return p;
  }
  async list(status) {
    const r = status
      ? await this.ctx.db.query(`SELECT * FROM brain_proposals WHERE status=$1 ORDER BY created_at DESC LIMIT 100`, [status])
      : await this.ctx.db.query(`SELECT * FROM brain_proposals ORDER BY (status='open') DESC, created_at DESC LIMIT 100`);
    return r.rows;
  }
  async decide(id, decision, by) {
    const r = await this.ctx.db.query(`SELECT * FROM brain_proposals WHERE id=$1`, [id]);
    const p = r.rows[0];
    if (!p) throw err(404, `proposal ${id} not found`);
    if (p.status !== "open") throw err(409, `${id} is already ${p.status}`);
    let status = decision === "accept" ? "accepted" : "rejected", saved = null;
    let channels = [];
    if (status === "accepted" && p.spec) {
      const { el } = await import("./clients.mjs");
      // Make whatever the new steps need to reach people (an agent per channel), and put it on the steps.
      const spec = typeof p.spec === "string" ? JSON.parse(p.spec) : p.spec;
      for (const n of (await this.ctx.router?.needs(spec).catch(() => [])) ?? []) {
        const r = await this.ctx.router.ensure({ channel: n.channel, language: n.language, by }).catch((e) => ({ endpoint: null, note: e.message }));
        channels.push({ channel: n.channel, language: n.language, ...r });
        if (r.endpoint) for (const s of spec.steps) if (s.type === "talk" && (s.channel || "whatsapp") === n.channel && !s.endpoint) s.endpoint = r.endpoint;
        await activity(this.ctx.db, p.worker_id, "channels", r.endpoint ? `${p.id}: ${n.channel}${n.language ? ` (${n.language})` : ""} goes through ${r.name ?? r.endpoint}${r.created ? " (made now)" : ""}` : `${p.id}: ${n.channel}: ${r.note}`);
      }
      saved = await el("/api/workflows", "POST", { spec, note: `${p.id}: ${p.title}`, by });
      status = "applied";
    }
    await this.ctx.db.query(`UPDATE brain_proposals SET status=$2, decided_by=$3, decided_at=now() WHERE id=$1`, [id, status, by]);
    if (status !== "rejected") await this.ctx.db.query(`INSERT INTO brain_memories (worker_id, kind, text, source, created_by) VALUES ('*','lesson',$1,'proposal',$2)`, [`${p.title}: ${p.detail}`.slice(0, 2000), by]);
    await activity(this.ctx.db, p.worker_id, "proposal", `${id} ${status} by ${by}`, { id });
    return { id, status, saved, channels };
  }
}

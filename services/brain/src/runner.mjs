// Runs workflows step by step when an alert comes in, and chases follow-ups.
// Fixed steps run directly in code (fast, no model on the siren path). The model is used only to
// answer "decide" questions and to write the after-action review.
import { runCode } from "./sandbox.mjs";
import { allows } from "./people.mjs";
import { el, mod, moduleConnected } from "./clients.mjs";
import { activity } from "./db.mjs";
import { anyMatch, isStop } from "./guard.mjs";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** Default system each step type talks to (the step's own "module" wins). */
const STEP_SYSTEM = { read: "telemetry", human_review: "people", ai_check: "vms", act: "home_assistant", talk: "sumi", assign: "people", record: "erp", wait_human: "people", decide: "erp", follow_up: "sumi", learn: "training", close: "eventlog" };

const words = (x) => String(x ?? "").replace(/_/g, " ");
/** Only the channels this person can be reached on (no email → no email step). Keeps the list if nothing is known. */
const reachable = (p, chs) => {
  if (!p || p.missing) return chs;
  const ok = chs.filter((c) => (c === "email" ? !!p.email : c === "telegram" ? !!p.telegram : !!(p.phone || p.whatsapp)));
  return ok.length ? ok : chs;
};
/** Same alert = same kind, zone and camera. */
export const alertKey = (t) => ["alert", t.module ?? "vms", t.alert ?? t.rule ?? "", t.zone ?? t.asset ?? "", t.camera ?? ""].join("|");

/** a.b.c from an object (also a.0.b for lists). */
const pick = (o, path) => String(path ?? "").split(".").filter(Boolean).reduce((x, k) => (x == null ? undefined : x[k]), o);

export class Runner {
  constructor(ctx) {
    // Every job is saved after each step (desk_runs), so a restart or a wait of days loses nothing.
    this.ctx = ctx; this.active = new Map();
  }

  /** Alert or telemetry webhook. Starts the matching workflow, or hands the alert to the Brain. */
  async handleAlert(payload) {
    const db = this.ctx.db;
    if (payload.type === "telemetry" && payload.phase === "clear") {
      await activity(db, "brain", "telemetry", `${payload.asset}: ${payload.rule} cleared`, payload);
      return { handled: "cleared" };
    }
    // A fire or gas alarm can start a muster by itself (Settings → Field and plant → Safety).
    await this.ctx.safety?.onAlert(payload).catch(() => {});
    const trigger = payload.trigger ?? { module: payload.module ?? "vms", alert: payload.alert, zone: payload.zone, camera: payload.camera, confidence: payload.confidence, snapshot_id: payload.snapshot_id };
    if (payload.text) trigger.text = payload.text;
    if (payload.vms_alert_id) trigger.vms_alert_id = payload.vms_alert_id;
    if (payload.viot_alarm_id) trigger.viot_alarm_id = payload.viot_alarm_id;
    if (payload.sample) trigger.sample = true;
    if (payload.asset && !trigger.asset) trigger.asset = payload.asset;
    if (payload.severity && !trigger.severity) trigger.severity = payload.severity;
    this.ctx.live?.push({ kind: "alert", from: payload.source ? `in:${payload.source}` : (trigger.module === "chat" ? "people" : trigger.module ?? "vms"), worker: "brain", text: payload.text ?? payload.alert ?? payload.rule ?? "Alert", zone: trigger.zone ?? payload.asset ?? null });
    const s = await this.ctx.settings.get();
    if (!s.runner.auto_run) {
      await activity(db, "brain", "alert", `Alert held (auto-run is off): ${payload.text ?? payload.alert ?? payload.rule}`, payload);
      return { handled: "held" };
    }
    // The same alert again (same kind, zone, camera) while its case is open: added to that case, not a new job.
    const key = alertKey(trigger);
    const d = s.desk ?? {};
    const open = d.enabled === false ? null : await this.ctx.desk?.findOpen(key, Number(d.merge_minutes ?? 30)).catch(() => null);
    if (open) {
      await this.ctx.desk.log(open.id, `module:${trigger.module ?? "vms"}`, "repeat", `Same alert again: ${payload.text ?? trigger.alert ?? "alert"}${trigger.confidence != null ? ` (${Math.round(Number(trigger.confidence) * 100)} %)` : ""}`, { trigger });
      await activity(db, "brain", "alert", `Repeat of ${trigger.alert ?? "alert"} added to ${open.id}`, payload);
      return { handled: "merged", case_id: open.id, event_id: open.event_id ?? null };
    }
    try {
      return await this.start({ workflow_id: payload.workflow_id ?? undefined, trigger });
    } catch (err) {
      if (err.status !== 404) throw err;
      return this.toBrain(payload, trigger);
    }
  }

  /** No workflow for this alert: it becomes a case on the Brain's desk. The work loop handles it, a few at a time. */
  async toBrain(payload, trigger) {
    const sev = String(payload.severity ?? trigger.severity ?? "").toLowerCase();
    const priority = /crit|emerg|high|fire|smoke|fall|injur/.test(`${sev} ${trigger.alert ?? ""}`) ? "urgent" : /warn|medium/.test(sev) ? "high" : "normal";
    const c = await this.ctx.desk.open({
      title: `${trigger.text ?? words(trigger.alert ?? payload.rule ?? "Alert")}${trigger.zone ? ` · ${trigger.zone}` : ""}${trigger.camera ? ` · camera ${trigger.camera}` : ""}`.slice(0, 200),
      worker: "brain", priority, source: `alert:${trigger.module ?? "vms"}`, key: alertKey(trigger),
      text: `No workflow for this alert. ${JSON.stringify({ ...payload, last_readings: undefined }).slice(0, 1200)}`
    });
    await activity(this.ctx.db, "brain", "alert", `No workflow for ${trigger.alert ?? payload.rule ?? "alert"}: case ${c.id} on the Brain's desk`, payload);
    return { handled: "case", case_id: c.id };
  }

  async start({ workflow_id, trigger }) {
    const start = await el("/api/runs", "POST", { workflow_id, trigger, actor: `module:${trigger.module ?? "vms"}` });
    await activity(this.ctx.db, "brain", "job", `${start.event_id} started · ${start.name}`, { event_id: start.event_id });
    this.ctx.live?.push({ kind: "job", worker: "brain", event_id: start.event_id, status: "started", text: start.name });
    // The job is a case on the Brain's desk; the workflow is its playbook.
    const c = await this.ctx.desk?.open({
      title: `${start.name}: ${trigger.text ?? words(trigger.alert ?? "alert")}${trigger.zone ? ` · ${trigger.zone}` : ""}`.slice(0, 200),
      worker: "brain", priority: "urgent", source: `alert:${trigger.module ?? "vms"}`, key: alertKey(trigger), event_id: start.event_id, playbook: true, status: "working",
      text: `${start.event_id} started (${start.workflow_id} v${start.version})`
    }).catch(() => null);
    await this.save(start.event_id, { case_id: c?.id ?? null, trigger, memo: { trigger, people: {}, steps: {} }, queue: start.next, status: "running" });
    this.go(start.event_id);
    return { event_id: start.event_id, workflow_id: start.workflow_id, version: start.version, name: start.name, case_id: c?.id ?? null };
  }

  /** Which outside systems the steps can reach right now (People and the app are built in). */
  async connected() {
    const site = this.ctx.site, m = (id) => moduleConnected(site, id);
    const ch = await this.ctx.channels.status().catch(() => ({}));
    const sumi = !!ch.sumi?.configured || m("sumi");
    const [vision, viot, foundry] = await Promise.all([this.ctx.vms?.ready(), this.ctx.viot?.ready(), this.ctx.foundry?.ready()].map((p) => Promise.resolve(p).catch(() => false)));
    return {
      vms: !!vision || m("vms"), home_assistant: m("home_assistant"), telemetry: !!viot || m("telemetry"), erp: m("erp"),
      training: m("training"), foundry: !!foundry, sumi, whatsapp: !!ch.whatsapp?.configured || sumi, call: sumi,
      telegram: !!ch.telegram?.configured, email: m("sumi"), people: true, app: true
    };
  }

  /** Six sample jobs for the dashboards: real workflow runs, marked as samples, that never reach people or devices. */
  async samples(by = "admin") {
    const list = [
      { zone: "zone-1", camera: "1", confidence: 0.95, text: "Sample: person in danger zone, conveyor 1", answer: "cleared", after: 4 },
      { zone: "zone-2", camera: "4", confidence: 0.91, text: "Sample: person near the press, zone 2", answer: "need_help", after: 7 },
      { zone: "zone-3", camera: "7", confidence: 0.55, text: "Sample: low-confidence alert, yard" },
      { zone: "zone-4", camera: "9", confidence: 0.93, text: "Sample: person in danger zone, crusher", answer: "timeout", after: 10 },
      { zone: "zone-5", camera: "12", confidence: 0.97, text: "Sample: person on the stockpile, zone 5", answer: "cleared", after: 13 },
      { zone: "zone-6", camera: "15", confidence: 0.89, text: "Sample: person in danger zone, loading bay" }
    ];
    const out = [];
    for (const x of list) {
      const r = await this.handleAlert({ type: "vms_alert", module: "vms", alert: "person_in_zone", zone: x.zone, camera: x.camera, confidence: x.confidence, text: x.text, sample: true });
      out.push({ ...r, zone: x.zone });
      if (r.event_id && x.answer) setTimeout(() => this.sampleAnswer(r.event_id, x.answer, by).catch(() => {}), x.after * 1000);
    }
    await activity(this.ctx.db, "brain", "job", `${by} added ${out.length} sample jobs`, {});
    return { added: out.length, jobs: out };
  }
  async sampleAnswer(eventId, answer, by) {
    for (let i = 0; i < 20; i++) {
      const w = (await this.ctx.db.query(`SELECT * FROM desk_waits WHERE event_id=$1 AND status='open' LIMIT 1`, [eventId])).rows[0];
      if (w) {
        if (answer === "timeout") { await this.ctx.db.query(`UPDATE desk_waits SET deadline=now() WHERE id=$1`, [w.id]); return; }
        await this.ctx.desk.answer(w.id, { answer, said: answer === "cleared" ? "All clear, the person has left the zone" : "Need help, someone is still near the belt", actor: { type: "user", name: "Sample shift in-charge", role: "admin", channel: "app" } });
        return;
      }
      await wait(1500);
    }
  }

  // ── Saved jobs ──
  async save(id, x) {
    await this.ctx.db.query(`INSERT INTO desk_runs (event_id, case_id, trigger, memo, queue, waiting_step, status, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,now())
      ON CONFLICT (event_id) DO UPDATE SET case_id=COALESCE(EXCLUDED.case_id, desk_runs.case_id), trigger=COALESCE(EXCLUDED.trigger, desk_runs.trigger), memo=EXCLUDED.memo, queue=EXCLUDED.queue,
      waiting_step=EXCLUDED.waiting_step, status=EXCLUDED.status, updated_at=now()`,
      [id, x.case_id ?? null, x.trigger ? JSON.stringify(x.trigger) : null, JSON.stringify(x.memo ?? {}), JSON.stringify(x.queue ?? []), x.waiting_step ?? null, x.status ?? "running"]);
  }
  async load(id) { return (await this.ctx.db.query(`SELECT * FROM desk_runs WHERE event_id=$1`, [id])).rows[0] ?? null; }

  go(id) {
    if (this.active.has(id)) return this.active.get(id);
    const job = this.loop(id).catch((e) => activity(this.ctx.db, "brain", "error", `${id}: ${e.message}`)).finally(() => this.active.delete(id));
    this.active.set(id, job);
    return job;
  }

  /** After a restart: jobs that were mid-step carry on (the step in flight runs again); waiting jobs wait for their answer. */
  async recover() {
    const rows = (await this.ctx.db.query(`SELECT event_id FROM desk_runs WHERE status='running' ORDER BY updated_at LIMIT 200`)).rows;
    for (const r of rows) { await activity(this.ctx.db, "brain", "job", `${r.event_id}: carrying on after a restart`, { event_id: r.event_id }); this.go(r.event_id); }
    return rows.length;
  }

  /** People acknowledge from the app (or an API): settles the job's open acknowledgement question. */
  async ack(eventId, by) {
    const w = (await this.ctx.db.query(`SELECT * FROM desk_waits WHERE event_id=$1 AND status='open' AND kind='ack' ORDER BY created_at DESC LIMIT 1`, [eventId])).rows[0];
    if (!w) return { event_id: eventId, note: "Nothing is waiting for an acknowledgement in this job." };
    const r = await this.ctx.desk.answer(w.id, { answer: "acknowledged", actor: { type: "user", name: by ?? "person", role: "admin", channel: "app" } });
    return { event_id: eventId, acknowledged_by: by ?? "person", note: r.note };
  }

  /** An answer (or a timeout) for a step that was waiting: report it and carry on with the job. */
  async resume(id, stepId, outcome, info = {}) {
    const st = await this.load(id);
    if (!st || st.status !== "waiting" || st.waiting_step !== stepId) return { ignored: true };
    await this.save(id, { ...st, status: "running", waiting_step: null });
    const result = outcome === "timeout" ? "No answer in time" : `${words(outcome)}${info.by ? ` · ${info.by}` : ""}${info.said ? ` · "${String(info.said).slice(0, 80)}"` : ""}`;
    const r = await el(`/api/runs/${id}/steps`, "POST", { step_id: stepId, status: "done", outcome, result: result.slice(0, 200), actor: info.by && outcome !== "timeout" ? `person:${info.by}` : "ai:brain" });
    const memo = st.memo ?? {}; memo.steps ??= {};
    memo.steps[stepId] = { value: outcome, outcome, result };
    const queue = st.queue ?? [];
    for (const n of r.next ?? []) if (!queue.some((q) => q.id === n.id)) queue.push(n);
    this.ctx.live?.push({ kind: "step", worker: "brain", system: "people", event_id: id, step: stepId, title: stepId, status: "done", result });
    if (st.case_id) await this.ctx.desk.set(st.case_id, { status: "working" }).catch(() => {});
    await this.save(id, { ...st, memo, queue: r.closed ? [] : queue, status: "running", waiting_step: null });
    this.go(id);
    return { resumed: true, next: (r.next ?? []).map((n) => n.id) };
  }

  async loop(id) {
    const st = await this.load(id);
    if (!st || st.status === "done" || st.status === "waiting") return;
    const queue = st.queue ?? [];
    const memo = st.memo ?? {}; memo.trigger ??= st.trigger; memo.people ??= {}; memo.steps ??= {};
    const report = (b) => el(`/api/runs/${id}/steps`, "POST", b);
    const keep = (extra = {}) => this.save(id, { case_id: st.case_id, memo, queue, status: "running", ...extra });
    let closed = false;
    while (queue.length) {
      const s = queue[0];
      await wait(this.ctx.limits.stepPauseMs);
      let r;
      const live = this.ctx.live;
      const sys = STEP_SYSTEM[s.type] ? (s.module ?? STEP_SYSTEM[s.type]) : null;
      const who = s.type === "follow_up" ? "followup" : "brain";
      memo.worker = who;
      live?.setWorker(who, "acting", s.name ?? s.id);
      if (sys) live?.push({ kind: "step", worker: who, system: sys, event_id: id, step: s.id, title: s.name ?? s.id, status: "running", device: s.device ?? null });
      try {
        const out = await this.step(s, id, memo, report, st);
        if (out.waiting) {
          // Waiting on a person: saved, and the job stops here until the answer (or the deadline) comes.
          await report({ step_id: s.id, status: "waiting", result: out.result, actor: "ai:brain" }).catch(() => {});
          queue.shift();
          await keep({ status: "waiting", waiting_step: s.id });
          if (st.case_id) await this.ctx.desk.set(st.case_id, { status: "waiting" }).catch(() => {});
          live?.push({ kind: "step", worker: who, system: sys, event_id: id, step: s.id, title: s.name ?? s.id, status: "waiting", result: out.result });
          live?.setWorker(who, "done");
          return;
        }
        // What this step produced, for later read / code steps (steps.<id>.value / .outcome / .result).
        memo.steps[s.id] = { value: out.value ?? out.confidence ?? null, outcome: out.outcome ?? "done", result: out.result ?? null };
        const { value: _v, ...sent } = out;
        r = await report({ step_id: s.id, status: "done", ...sent });
        if (sys) live?.push({ kind: "step", worker: who, system: sys, event_id: id, step: s.id, title: s.name ?? s.id, status: "done", result: out.result ?? out.outcome ?? null });
        if (st.case_id && out.result) await this.ctx.desk.log(st.case_id, out.actor ?? "ai:brain", "step", `${s.name ?? s.id}: ${out.result}`).catch(() => {});
      } catch (err) {
        if (err.status === 403) live?.push({ kind: "step", worker: who, system: sys, event_id: id, step: s.id, title: s.name ?? s.id, status: "refused", reason: "A person must do this" });
        if (err.status === 403 || err.status === 409) { queue.shift(); await keep(); continue; } // blocked by the event log, or already reported
        if (err.status === 503 && /not connected/.test(err.message)) {
          // A system this site has not connected: note it and carry on, so the rest of the workflow still runs.
          const note = `Skipped: ${err.message.replace(/ \(set [A-Z_]+\)$/, "")}`;
          live?.push({ kind: "step", worker: who, system: sys, event_id: id, step: s.id, title: s.name ?? s.id, status: "done", result: note });
          r = await report({ step_id: s.id, status: "done", result: note, actor: "ai:brain" }).catch(() => null);
          if (st.case_id) await this.ctx.desk.log(st.case_id, "ai:brain", "step", `${s.name ?? s.id}: ${note}`).catch(() => {});
          live?.setWorker(who, "done");
          queue.shift();
          if (r) { for (const n of r.next ?? []) if (!queue.some((q) => q.id === n.id)) queue.push(n); if (r.closed) { closed = true; break; } }
          await keep();
          continue;
        }
        live?.push({ kind: "step", worker: who, system: sys, event_id: id, step: s.id, title: s.name ?? s.id, status: "failed", reason: err.message.slice(0, 120) });
        r = await report({ step_id: s.id, status: "failed", outcome: "failed", result: err.message.slice(0, 200), actor: "ai:brain" }).catch(() => null);
        await activity(this.ctx.db, "brain", "error", `${id} · ${s.name ?? s.id} failed: ${err.message}`, { event_id: id, step: s.id });
        if (st.case_id) await this.ctx.desk.log(st.case_id, "ai:brain", "failed", `${s.name ?? s.id} failed: ${err.message.slice(0, 200)}`).catch(() => {});
      }
      live?.setWorker(who, "done");
      queue.shift();
      if (r) {
        for (const b of r.blocked ?? []) live?.push({ kind: "step", worker: "brain", system: "home_assistant", event_id: id, step: b.step_id, title: b.step_id, status: "refused", reason: b.reason });
        for (const n of r.next ?? []) if (!queue.some((q) => q.id === n.id)) queue.push(n);
        if (r.closed) { closed = true; queue.length = 0; }
      }
      await keep();
      if (closed) break;
    }
    await this.save(id, { case_id: st.case_id, memo, queue: [], status: "done" });
    await activity(this.ctx.db, "brain", "job", `${id} finished`, { event_id: id });
    this.ctx.live?.push({ kind: "job", worker: "brain", event_id: id, status: "closed" });
    if (st.case_id) {
      const done = Object.entries(memo.steps ?? {}).map(([k, v]) => `${k}: ${v.result ?? v.outcome}`).slice(-6).join("; ");
      await this.ctx.desk.close(st.case_id, { summary: `${id} finished. ${done}`.slice(0, 500), by: "ai:brain" }).catch(() => {});
    }
    const s = await this.ctx.settings.get();
    if (s.runner.after_action_review) this.review(id).catch(() => {});
  }

  async person(role, zone, memo) {
    if (role === "pl" + "ant_head") role = "ops_head"; // older workflows
    const worker = memo.worker ?? "brain";
    const key = `${role}|${zone}|${worker}`;
    if (memo.people[key]) return memo.people[key];
    // The person on duty now for the role (People is built in), else anyone with the role.
    const mine = (await this.ctx.desk?.person(role, { zone, worker }).catch(() => null)) ?? (await this.ctx.people?.find(role, zone, worker).catch(() => null));
    if (mine) { memo.people[key] = mine; return mine; }
    const q = new URLSearchParams({ ...(role ? { role } : {}), ...(zone ? { zone } : {}) });
    let list = await mod(this.ctx.site, "people", `/shift?${q}`).catch(() => []);
    if (!list.length && zone) list = await mod(this.ctx.site, "people", `/shift?role=${encodeURIComponent(role)}`).catch(() => []);
    // Someone in the directory whom this worker may not reach is skipped.
    const ok = [];
    for (const x of list) { const d = await this.ctx.people?.get(x.id ?? x.name).catch(() => null); if (!d || allows(d, worker)) ok.push(x); }
    list = ok;
    const p = list[0] ?? { id: role, name: String(role ?? "supervisor").replace(/_/g, " "), role, language: "hi", missing: true };
    memo.people[key] = p;
    return p;
  }

  async step(s, id, memo, report, st = {}) {
    const { site } = this.ctx;
    const t = memo.trigger;
    const zone = t.zone;
    // A sample job (Control panel → Add sample jobs) records every step but never reaches people or devices.
    if (t.sample && ["act", "talk", "assign", "record", "learn"].includes(s.type)) {
      const what = { act: `${s.device ?? "device"} not switched`, talk: `message to ${words(s.to ?? "person")} not sent`, assign: `job for ${words(s.to ?? "supervisor")} not sent`, record: "no work order made", learn: "no clip sent" }[s.type];
      return { actor: s.type === "assign" ? "person:Sample owner" : "ai:brain", result: `Sample · ${what}`, ...(s.type === "record" ? { } : {}) };
    }
    switch (s.type) {
      case "ai_check": {
        const min = s.min_confidence ?? 0.8;
        let score = t.confidence, by = "vms";
        // Second opinion from the model-training module (the deployed model scores the alert).
        // Site default (Settings → Integrations → Second opinion): the Foundry model for this alert type, no LLM.
        const so = (await this.ctx.settings.get()).second_opinion ?? {};
        const soModel = so.engine === "foundry" && !s.check && !s.module ? (so.models?.[t.alert] ?? so.foundry_model ?? "") : "";
        const fModel = s.model ?? soModel;
        if ((s.check === "foundry" || s.module === "foundry" || soModel) && fModel && t.camera && (await this.ctx.foundry?.ready()) && (await this.ctx.vms?.ready())) {
          // Second opinion from a site model in VariPhi Foundry, on a live still of the alert's camera.
          try {
            const img = await this.ctx.vms.snapshot(t.camera);
            const r = await this.ctx.foundry.detect(fModel, { ...img, name: `camera-${t.camera}.jpg` }, { cls: s.class ?? so.classes?.[t.alert] ?? t.alert, confidence: 0.1 });
            if (typeof r.score === "number") { score = r.score; by = "foundry"; }
          } catch (e) { await activity(this.ctx.db, memo.worker ?? "brain", "job", `${id}: Foundry second opinion failed (${e.message}); used the camera's score`, { event_id: id }).catch(() => {}); }
        } else if (s.module === "training" || s.check === "training") {
          const r = await mod(site, "training", "/check", "POST", { event_id: id, model: s.model ?? t.alert, camera: t.camera, snapshot_id: t.snapshot_id, alert: t.alert });
          score = Number(r.score); by = "training";
        }
        if (typeof score !== "number" || Number.isNaN(score)) return { outcome: "pass", actor: "ai:brain", result: "No score from the module · treated as real" };
        if (s.adaptive) {
          const model = s.model ?? `${t.module ?? "vms"}:${t.alert ?? "alert"}`;
          const { route, threshold } = await this.ctx.models.route(model, score, min, s.spot_check_pct ?? 0);
          await this.ctx.models.logRun(model, id, score, threshold, route);
          memo.check = { model, score, threshold, route };
          return {
            outcome: route === "auto" ? "pass" : "low_confidence", confidence: score, actor: `ai:${by}`,
            result: route === "auto" ? `Score ${score.toFixed(2)} ≥ ${threshold} · automatic` : route === "spot_check" ? `Score ${score.toFixed(2)} ≥ ${threshold} · spot check by a person` : `Score ${score.toFixed(2)} < ${threshold} · a person will check`
          };
        }
        return { confidence: score, actor: `ai:${by}`, result: `Score ${score.toFixed(2)} (needs ${min})` };
      }
      case "human_review": {
        const c = memo.check ?? { model: s.model ?? `${t.module ?? "vms"}:${t.alert ?? "alert"}`, score: t.confidence ?? null, threshold: s.min_confidence ?? null, route: "review" };
        await report({ step_id: s.id, status: "running", actor: "ai:brain" }).catch(() => {});
        const rid = await this.ctx.models.createReview({
          event_id: id, step_id: s.id, model: c.model, alert: t.alert, zone: t.zone, camera: t.camera, snapshot_id: t.snapshot_id,
          score: c.score, threshold: c.threshold, question: s.question ?? `Is this alert real? ${t.text ?? ""}`.trim(),
          reason: c.route === "spot_check" ? "Spot check of an automatic decision" : "The model was not sure enough"
        });
        if (s.notify) {
          const p = await this.person(s.notify, zone, memo);
          const link = this.ctx.appUrl ? ` ${this.ctx.appUrl}/?review=${rid}` : "";
          this.ctx.channels.send({ channel: "whatsapp", to: p.name, text: `Please check alert ${id} (${rid}): ${s.question ?? "is it real?"}${link}`, language: p.language, event_id: id, as: memo.worker }).catch(() => {});
        }
        const v = await this.ctx.models.wait(rid, s.timeout_s ?? 600);
        if (!v) { await this.ctx.models.expire(rid); return { outcome: "timeout", actor: "ai:brain", result: `${rid}: no review in time · treated as real` }; }
        return { outcome: v.verdict === "confirmed" ? "confirmed" : "rejected", actor: `person:${v.by}`, result: `${rid}: ${v.verdict === "confirmed" ? "confirmed" : "false alarm"} by ${v.by}${v.note ? " · " + v.note : ""}` };
      }
      case "act": {
        const device = s.device ?? "";
        const safety = (await this.ctx.effectiveSite()).safety;
        if (anyMatch(safety.blocked_devices, device) && !(isStop(s) && anyMatch(safety.allow_stop, device))) { const e = new Error("blocked"); e.status = 403; throw e; }
        const kind = device.split(".")[0];
        // Spoken announcement through the platform's voice (Settings → Voice → PA), when no VMS PA is connected.
        if (s.module === "voice" || (kind === "pa" && !moduleConnected(site, "vms"))) {
          const r = await this.ctx.voice.announce({ text: s.text ?? "Please move to a safe area", language: s.language, zone, worker: memo.worker });
          return { device: device || "voice.pa", actor: "system:voice", result: `PA “${s.text ?? ""}” · ${r.played ? "played" : r.note}` };
        }
        if (s.module === "vms" || ["pa", "gate"].includes(kind)) {
          if (kind === "pa") await mod(site, "vms", "/pa/announce", "POST", { device, text: s.text ?? "Please move to a safe area", language: s.language ?? "hi" });
          else if (kind === "gate") await mod(site, "vms", "/gate", "POST", { device, action: s.action ?? "close" });
          else await mod(site, "vms", "/siren", "POST", { device, duration_s: s.duration_s ?? 60 });
          return { device, actor: "ai:brain", result: kind === "pa" ? `${device} · “${s.text ?? ""}”` : `${device} ${s.action ?? "on"}` };
        }
        const service = s.service ?? (s.action === "stop" ? "turn_off" : "turn_on");
        await mod(site, "home_assistant", `/api/services/${encodeURIComponent(s.domain ?? kind)}/${service}`, "POST", { entity_id: device, ...(s.duration_s ? { duration_s: s.duration_s } : {}) });
        return { device, actor: "ai:brain", result: `${device} ${service.replace("turn_", "")}${s.duration_s ? ` · ${s.duration_s} s` : ""}` };
      }
      case "talk": {
        const p = await this.person(s.to, zone, memo);
        const channel = s.channel ?? "whatsapp";
        // Nobody with this role yet: say so plainly and let the workflow carry on.
        if (p.missing) return { actor: "ai:brain", result: `Nobody is set as ${p.name} in People yet · add them so workers can reach them` };
        const text = `${s.text ?? memo.trigger.text ?? "Safety alert"} (${id})`;
        const sent = await this.ctx.channels.send({ channel, to: p.name, text, language: s.language ?? p.language, event_id: id, as: memo.worker, agent: s.sumi_agent, endpoint: s.endpoint, purpose: s.purpose, zone });
        return { actor: "ai:brain", result: `${channel === "call" ? "Called" : "Sent to"} ${p.name} · ${String(p.role ?? s.to).replace(/_/g, " ")} · ${channel}${sent?.endpoint ? ` via ${sent.endpoint}` : ""}` };
      }
      case "assign": {
        const p = await this.person(s.to ?? "supervisor", zone, memo);
        if (!moduleConnected(site, "people")) {
          // People is built in: the job is given to the person on duty for the role and they are told on their channel.
          if (p.missing) return { actor: "ai:brain", result: `Nobody is set as ${p.name} in People yet · add them so jobs can be assigned` };
          const task = `${s.task ?? s.name ?? "Please handle this job"}: ${t.text ?? words(t.alert ?? "")}${zone ? ` in ${zone}` : ""} (${id})`;
          let via = null;
          for (const ch of (p.channels ?? ["whatsapp", "call"]).filter((c) => c !== "call")) {
            try { await this.ctx.channels.send({ channel: ch, to: p.name, text: `Job for you: ${task}`, event_id: id, as: memo.worker }); via = ch; break; } catch { /* next channel */ }
          }
          if (st.case_id) await this.ctx.desk.log(st.case_id, "ai:brain", "assigned", `${p.name} (${words(p.role)}): ${task}${via ? ` · told on ${via}` : " · could not message them"}`).catch(() => {});
          memo.job = `${id}:${p.id}`;
          return { actor: `person:${p.name}`, result: `${p.name} · ${words(p.role)}${via ? ` · told on ${via}` : ""}` };
        }
        const job = await mod(site, "people", "/assign", "POST", { event_id: id, to: p.name, task: s.task ?? s.name, zone });
        memo.job = job.id;
        return { actor: `person:${p.id}`, result: `${p.name} · ${String(p.role).replace(/_/g, " ")} · ${job.id}` };
      }
      case "record": {
        const owner = memo.job ? undefined : (await this.person("supervisor", zone, memo)).name;
        const title = `${s.title ?? s.name} · ${zone ?? ""}`.replace(/ · $/, "").trim();
        // The ERP module when it is connected; otherwise a platform work order (sent on to Maximo, UpKeep or SAP PM when one is set up).
        if (moduleConnected(site, "erp")) {
          const wo = await mod(site, "erp", "/work-orders", "POST", { event_id: id, title, zone, owner, kind: s.kind ?? "safety" });
          memo.work_order = wo.id;
          return { actor: "ai:brain", result: wo.id };
        }
        const wo = await this.ctx.maintenance.create({ title, details: memo.trigger?.text, zone, owner, kind: s.kind ?? "safety", priority: /crit|high/.test(String(memo.trigger?.severity ?? "")) ? "high" : "normal", case_id: st.case_id ?? undefined, event_id: id, asset: memo.trigger?.asset, by: "ai:brain" });
        memo.work_order = wo.id;
        return { actor: "ai:brain", result: `${wo.id}${wo.ext_ref ? ` (${wo.system} ${wo.ext_ref})` : ""}` };
      }
      case "wait_human":
      case "ask": {
        // Asks and waits as long as it takes: saved, so an answer days later (or after a restart) carries the job on.
        const ack = s.type === "wait_human";
        const to = s.to ?? (ack ? null : "shift_in_charge");
        const w = await this.ctx.desk.ask({
          case_id: st.case_id, event_id: id, step_id: s.id, worker: memo.worker ?? "brain", kind: ack ? "ack" : (s.kind ?? "answer"),
          question: s.question ?? `${t.text ?? words(t.alert ?? "Alert")}${zone ? ` in ${zone}` : ""} (${id}). ${ack ? "Please acknowledge." : ""}`.trim(),
          answers: ack ? ["acknowledged"] : s.answers, to: to ?? undefined, zone, language: s.language,
          // An acknowledgement with nobody named waits in the app (the message went out in an earlier step).
          ladder: t.sample ? [{ channel: "app", wait_s: 60 }] : (s.ladder ?? (ack && !s.to ? [{ channel: "app", wait_s: s.timeout_s ?? 60 }] : undefined)), agent: s.sumi_agent,
          deadline_s: s.deadline_s ?? s.timeout_s ?? (ack ? 60 : undefined), answer_by: s.answer_by
        });
        return { waiting: true, result: `Waiting for ${words(to ?? "acknowledgement")} · ${w.code}` };
      }
      case "decide": return this.decide(s, id, memo);
      case "read": {
        // A value for later steps: a machine reading, a field of the alert, or a module API.
        let value, from;
        if (s.source === "trigger" || (!s.asset && !s.path && s.field)) { value = pick(t, s.field); from = `alert.${s.field}`; }
        else if (s.path) {
          const data = await mod(site, s.module ?? "erp", s.path.replace(/\{(\w+)\}/g, (_, k) => encodeURIComponent(t[k] ?? "")));
          value = s.field ? pick(data, s.field) : data; from = `${s.module}${s.path}`;
        } else if ((s.source === "viot" || !s.source || s.source === "telemetry") && (await this.ctx.viot?.ready())) {
          // A live reading from VIOT (latest value of the device or asset).
          const asset = s.asset ?? t.asset ?? t.zone;
          const r = await this.ctx.viot.latest(asset, s.metric);
          const k = s.metric ?? Object.keys(r.readings)[0];
          if (!r.readings[k]) throw new Error(`VIOT has no ${s.metric ?? "reading"} for ${asset}`);
          value = r.readings[k].value; from = `VIOT ${r.entity}.${k}`;
        } else {
          const asset = s.asset ?? t.asset ?? t.zone;
          const rows = await el(`/api/telemetry/${encodeURIComponent(asset)}?${new URLSearchParams({ ...(s.metric ? { metric: s.metric } : {}), limit: "1" })}`);
          if (!rows.length) throw new Error(`no ${s.metric ?? "reading"} for ${asset} yet`);
          value = rows[0].value; from = `${asset}.${rows[0].metric}`;
        }
        if (value == null) throw new Error(`${from} has no value`);
        const num = typeof value === "string" && value.trim() !== "" && !Number.isNaN(Number(value)) ? Number(value) : value;
        return { outcome: "done", actor: "system:read", value: num, result: `${from} = ${typeof num === "object" ? JSON.stringify(num).slice(0, 60) : num}${s.unit ? " " + s.unit : ""}` };
      }
      case "custom": {
        // A reusable step from the Step library (Settings → Custom steps): code or an API call.
        const def = await this.ctx.steps.get(s.step);
        if (!def) throw new Error(`custom step "${s.step}" is not in the step library`);
        // Inputs can use earlier results: "{{steps.t1.value}}", "{{trigger.zone}}" (a whole value keeps its type).
        const scope = { steps: memo.steps, trigger: t };
        const resolve = (v) => {
          if (typeof v !== "string") return v;
          const whole = v.match(/^\{\{\s*([\w.-]+)\s*\}\}$/);
          if (whole) return pick(scope, whole[1]);
          return v.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, k) => { const x = pick(scope, k); return x == null ? "" : String(x); });
        };
        const vars = Object.fromEntries(Object.entries(s.with ?? {}).map(([k, v]) => [k, resolve(v)]));
        const r = await this.ctx.steps.run(def, { vars, steps: memo.steps, trigger: t, session: id });
        const outs = Array.isArray(s.outcomes) && s.outcomes.length ? s.outcomes : (def.outcomes?.length ? def.outcomes : ["done"]);
        let outcome = "done", value = r.value, text = null;
        const v = r.value;
        if (typeof v === "string" && outs.includes(v)) outcome = v;
        else if (v && typeof v === "object" && !Array.isArray(v) && ("outcome" in v || "value" in v || "result" in v)) { outcome = v.outcome ?? "done"; value = v.value ?? null; text = v.result ?? null; }
        if (!outs.includes(outcome)) throw new Error(`${def.name} returned "${outcome}", not one of its paths (${outs.join(", ")})`);
        const shown = text ?? `${def.name}: ${outcome}${value != null && value !== outcome ? " · " + (typeof value === "object" ? JSON.stringify(value).slice(0, 80) : value) : ""}`;
        return { outcome, actor: `system:${def.kind}`, value, result: shown.slice(0, 200) };
      }
      case "code": {
        // Python in the platform sandbox (this site's server, no internet): sees steps, trigger, vars; sets result.
        const r = await runCode(s.code, { steps: memo.steps, trigger: t, vars: s.vars ?? {} }, { session: id, timeoutS: Number(s.timeout_s ?? 20) });
        if (!r.ok) throw new Error(`code: ${r.error}`);
        const v = r.value;
        const outs = Array.isArray(s.outcomes) && s.outcomes.length ? s.outcomes : ["done"];
        let outcome = "done", value = v, text = null;
        if (typeof v === "string" && outs.includes(v)) outcome = v;
        else if (v && typeof v === "object" && !Array.isArray(v) && ("outcome" in v || "value" in v || "result" in v)) { outcome = v.outcome ?? "done"; value = v.value ?? null; text = v.result ?? null; }
        else if (typeof v === "boolean" && outs.length === 2 && !outs.includes("done")) outcome = v ? outs[0] : outs[1];
        if (!outs.includes(outcome) && outcome !== "failed") throw new Error(`code returned "${outcome}", which is not one of its paths (${outs.join(", ")})`);
        const shown = text ?? `${outcome}${value != null && value !== outcome ? " · " + (typeof value === "object" ? JSON.stringify(value).slice(0, 80) : value) : ""}`;
        return { outcome, actor: "system:code", value, result: shown.slice(0, 200) };
      }
      case "follow_up": {
        const p = await this.person(s.to ?? "supervisor", zone, memo);
        const f = await el("/api/followups", "POST", {
          event_id: id, person: p.name, role: p.role, reason: `${t.sample && !/^Sample:/.test(memo.trigger.text ?? "") ? "Sample: " : ""}${memo.trigger.text ?? s.name}: please confirm you are handling ${id}`,
          channels: reachable(p, s.channels ?? [s.channel ?? "whatsapp", "call"]), language: s.language ?? p.language ?? "hi",
          max_tries: s.max_tries ?? 3, cadence_s: s.cadence_s ?? 600, until: s.until, tell_after_max: s.tell_after_max
        });
        await activity(this.ctx.db, "followup", "followup", `${f.followup_id}: chasing ${p.name} for ${id}`, { followup_id: f.followup_id });
        return { actor: "ai:followup", result: `${f.followup_id} · chasing ${p.name}` };
      }
      case "learn": {
        const clip = await mod(site, "training", "/clips", "POST", { event_id: id, camera: memo.trigger.camera, reason: s.reason ?? s.name }).catch(() => null);
        return { actor: "ai:brain", result: clip ? `Clip ${clip.id} sent for review` : "Noted" };
      }
      case "close":
        return { actor: "ai:brain", proof_ref: memo.trigger.snapshot_id ?? memo.work_order ?? id, result: memo.work_order ? `Closed · ${memo.work_order}` : "Closed with proof" };
      default:
        return { actor: "ai:brain", result: s.name ?? s.type };
    }
  }

  /** A yes/no style question in a workflow. The model answers with the facts; without a model, safe rules. */
  async decide(s, id, memo) {
    const options = s.options ?? ["yes", "no"];
    const { site } = this.ctx;
    // Facts first.
    // Rule: the same alert in the same zone at least N times in the last D days → options[0] ("repeat"), else options[1].
    if (s.rule === "repeat") {
      const days = Number(s.days ?? 7), atLeast = Number(s.at_least ?? 3), t = memo.trigger;
      const runs = await el(`/api/runs?${new URLSearchParams({ ...(t.zone ? { zone: t.zone } : {}), limit: "500" })}`).catch(() => []);
      const since = Date.now() - days * 86400000;
      const n = (Array.isArray(runs) ? runs : []).filter((r) => (r.trigger?.alert ?? r.alert ?? r.workflow_id) && (r.trigger?.alert === t.alert || r.alert === t.alert || (s.workflow_id && r.workflow_id === s.workflow_id)) && new Date(r.opened_at).getTime() >= since).length;
      return { outcome: n >= atLeast ? options[0] : options[1], actor: "system:rule", result: `${n} in ${days} days${t.zone ? ` in ${t.zone}` : ""} (repeat at ${atLeast})` };
    }
    // Rule: a reading against a limit → options[0] when above, options[1] otherwise.
    if (s.rule === "above" && s.from) {
      const v = Number(memo.steps?.[s.from]?.value ?? memo.trigger?.value);
      if (Number.isFinite(v)) return { outcome: v > Number(s.limit) ? options[0] : options[1], actor: "system:rule", result: `${v} ${v > Number(s.limit) ? ">" : "≤"} ${s.limit}` };
    }
    if (s.module === "erp" && options.includes("valid")) {
      const permits = await mod(site, "erp", `/permits?zone=${encodeURIComponent(memo.trigger.zone ?? "")}`).catch(() => []);
      const now = Date.now();
      const ok = permits.find((p) => p.status === "active" && (!p.valid_to || new Date(p.valid_to).getTime() > now));
      return { outcome: ok ? "valid" : options.find((o) => o !== "valid"), actor: "ai:brain", result: ok ? `${ok.id} valid` : permits[0] ? `${permits[0].id} ${permits[0].status ?? "not valid"}` : "No permit found" };
    }
    const model = await this.ctx.settings.modelFor(await this.ctx.agent.worker("brain"));
    if (model.provider !== "offline") {
      const out = await this.ctx.agent.run({
        workerId: "brain", channel: "runner", author: "workflow", threadId: `job-${id}`,
        text: `Job ${id}, step "${s.name}": ${s.question ?? s.name}\nFacts: ${JSON.stringify(memo.trigger)}\nCheck with your tools if needed, then answer with exactly one word from: ${options.join(", ")}.`
      });
      const pick = options.find((o) => new RegExp(`\\b${o}\\b`, "i").test(out.text));
      if (pick) return { outcome: pick, actor: "ai:brain", result: out.text.slice(0, 160) };
    }
    // Without a model, take the cautious answer (the last option is the "not OK" branch in our workflows).
    return { outcome: options[options.length - 1], actor: "ai:brain", result: "No clear answer · took the safe branch" };
  }

  async review(eventId) {
    const model = await this.ctx.settings.modelFor(await this.ctx.agent.worker("brain"));
    if (model.provider === "offline") {
      const run = await el(`/api/runs/${eventId}`).catch(() => null);
      if (run) await this.ctx.db.query(`INSERT INTO brain_memories (worker_id, kind, text, source) VALUES ('*','lesson',$1,'runner')`, [`${eventId} ${run.name ?? run.workflow_id} in ${run.zone ?? "?"}: ${run.status ?? "closed"}`]);
      return;
    }
    await this.ctx.agent.run({
      workerId: "brain", channel: "runner", author: "review", threadId: `review-${eventId}`,
      text: `Job ${eventId} has finished. Read it with job_get. Write a 3-line after-action review (what happened, how fast, what slowed us). Save one lesson with memory_save (shared). If the workflow should change, call workflow_propose_change with clear evidence. Do not change anything yourself.`
    });
  }

  // ── Follow-ups: chase people until the job is done ──────
  async followupTick() {
    const due = await el("/api/followups/due").catch(() => []);
    for (const f of due) {
      try {
        if (f.until === "work_order_closed" && f.event_id) {
          const wos = await mod(this.ctx.site, "erp", `/work-orders`).catch(() => []);
          const wo = wos.find((w) => w.event_id === f.event_id);
          if (wo && wo.status === "closed") {
            await el(`/api/followups/${f.followup_id}/log`, "POST", { channel: "erp_check", outcome: "closed", summary: `${wo.id} closed`, resolved: true });
            await activity(this.ctx.db, "followup", "followup", `${f.followup_id} resolved: ${wo.id} closed`, { followup_id: f.followup_id });
            continue;
          }
        }
        if (/^Sample:/.test(f.reason ?? "")) {
          // Sample chase: tries are recorded, nothing is sent, and it ends resolved instead of escalating.
          if (!f.channel_now || f.tries >= 1) { await el(`/api/followups/${f.followup_id}/log`, "POST", { channel: "note", outcome: "resolved", summary: "Sample · confirmed (nothing was sent)", resolved: true }); continue; }
          await el(`/api/followups/${f.followup_id}/log`, "POST", { channel: f.channel_now, outcome: "sent", summary: `Sample · ${f.channel_now} not sent`, next_in_s: 60 });
          continue;
        }
        if (!f.channel_now) {
          const boss = f.tell_after_max ?? "ops_head";
          const p = await this.person(boss, null, { people: {}, worker: "followup" });
          await this.ctx.channels.send({ channel: "whatsapp", to: p.name, text: `${f.person} has not answered after ${f.tries} tries about: ${f.reason}`, language: p.language, event_id: f.event_id, as: "followup" }).catch(() => {});
          await el(`/api/followups/${f.followup_id}/log`, "POST", { channel: "note", outcome: "escalated", summary: `Told ${p.name}` });
          await el(`/api/followups/${f.followup_id}`, "PATCH", { status: "escalated" });
          this.ctx.live?.push({ kind: "tool", worker: "followup", system: "sumi", title: `Escalated to ${p.name}`, status: "done", write: true });
          await activity(this.ctx.db, "followup", "followup", `${f.followup_id} escalated to ${p.name}`, { followup_id: f.followup_id });
          continue;
        }
        const text = `Follow-up ${f.followup_id}${f.event_id ? ` on ${f.event_id}` : ""}: ${f.reason}`;
        this.ctx.live?.push({ kind: "tool", worker: "followup", system: f.channel_now === "whatsapp" && (await this.ctx.settings.get()).channels?.whatsapp?.token ? "whatsapp" : "sumi", title: `${f.channel_now === "call" ? "Call" : f.channel_now === "email" ? "Email" : "WhatsApp"} to ${f.person} (try ${f.tries + 1}/${f.max_tries})`, status: "done", write: true });
        const sent = await this.ctx.channels.send({ channel: f.channel_now, to: f.person, text, language: f.language, event_id: f.event_id, followup_id: f.followup_id, as: "followup" });
        await el(`/api/followups/${f.followup_id}/log`, "POST", { channel: f.channel_now, outcome: "sent", language: f.language, message: text, summary: `Sent via ${sent.via}` });
        await activity(this.ctx.db, "followup", "followup", `${f.followup_id}: ${f.channel_now} to ${f.person} (try ${f.tries + 1}/${f.max_tries})`, { followup_id: f.followup_id });
      } catch (err) {
        if (err.status === 429) {
          // The per-person message limit: wait, without counting it as a try.
          await el(`/api/followups/${f.followup_id}/log`, "POST", { channel: "note", outcome: "held", summary: err.message.slice(0, 200), next_in_s: 900 }).catch(() => {});
        } else {
          // This channel can't reach them (no email, no number, not set up) or failed: it counts as this try,
          // and the next channel is tried shortly, so a chase never loops on one channel.
          const cant = /has no|no .*number|not set up|needs|not in People|not reachable|unknown channel/i.test(err.message);
          await el(`/api/followups/${f.followup_id}/log`, "POST", { channel: f.channel_now, outcome: cant ? "skipped" : "failed",
            summary: `${cant ? "Can't use" : "Failed on"} ${f.channel_now}: ${err.message.slice(0, 160)}`, next_in_s: cant ? 15 : 120 }).catch(() => {});
          await activity(this.ctx.db, "followup", "followup", `${f.followup_id}: ${f.channel_now} to ${f.person} ${cant ? "not possible" : "failed"}: ${err.message.slice(0, 120)}`, { followup_id: f.followup_id });
        }
      }
    }
    return due.length;
  }

  /** A Sumi call/WhatsApp result came back. With a model, the Follow-up Agent reads it and decides. */
  async followupResult(b) {
    this.ctx.live?.push({ kind: "message", worker: "followup", from: "sumi", channel: b.channel, text: `${b.channel} ${b.outcome}${b.summary ? ": " + b.summary : ""}`.slice(0, 160) });
    await activity(this.ctx.db, "followup", "followup", `${b.followup_id ?? b.conversation_id}: ${b.channel} ${b.outcome}${b.summary ? ` — ${b.summary}` : ""}`, b);
    if (!b.followup_id) return;
    // The Follow-up Agent if there is one, otherwise the Brain reads the reply.
    const w = (await this.ctx.agent.worker("followup").catch(() => null)) ?? (await this.ctx.agent.worker("brain").catch(() => null));
    if (!w) return;
    const model = await this.ctx.settings.modelFor(w);
    if (model.provider === "offline") return;
    await this.ctx.agent.run({
      workerId: w.id, channel: "runner", author: "sumi", threadId: `followup-${b.followup_id}`,
      text: `Result for follow-up ${b.followup_id}: ${b.channel} → ${b.outcome}. What they said: ${b.summary ?? "(nothing)"}. If the job is clearly done or handed over, close it with followup_close; otherwise do nothing (I will keep chasing on schedule).`
    });
  }
}

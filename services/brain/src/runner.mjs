// Runs workflows step by step when an alert comes in, and chases follow-ups.
// Fixed steps run directly in code (fast, no model on the siren path). The model is used only to
// answer "decide" questions and to write the after-action review.
import { runCode } from "./sandbox.mjs";
import { allows } from "./people.mjs";
import { el, mod } from "./clients.mjs";
import { activity } from "./db.mjs";
import { anyMatch, isStop } from "./guard.mjs";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** Default system each step type talks to (the step's own "module" wins). */
const STEP_SYSTEM = { read: "telemetry", human_review: "people", ai_check: "vms", act: "home_assistant", talk: "sumi", assign: "people", record: "erp", wait_human: "people", decide: "erp", follow_up: "sumi", learn: "training", close: "eventlog" };

/** a.b.c from an object (also a.0.b for lists). */
const pick = (o, path) => String(path ?? "").split(".").filter(Boolean).reduce((x, k) => (x == null ? undefined : x[k]), o);

export class Runner {
  constructor(ctx) {
    this.ctx = ctx; this.acks = new Map(); this.active = new Map();
    // Alerts with no workflow go to the Brain, one model run at a time; repeats are dropped and a burst
    // is handed over as one list, so a camera storm cannot start hundreds of paid model calls.
    this.unknown = { pending: [], running: false, seen: new Map() };
  }

  /** Alert or telemetry webhook. Starts the matching workflow, or hands the alert to the Brain. */
  async handleAlert(payload) {
    const db = this.ctx.db;
    if (payload.type === "telemetry" && payload.phase === "clear") {
      await activity(db, "brain", "telemetry", `${payload.asset}: ${payload.rule} cleared`, payload);
      return { handled: "cleared" };
    }
    const trigger = payload.trigger ?? { module: payload.module ?? "vms", alert: payload.alert, zone: payload.zone, camera: payload.camera, confidence: payload.confidence, snapshot_id: payload.snapshot_id };
    if (payload.text) trigger.text = payload.text;
    if (payload.vms_alert_id) trigger.vms_alert_id = payload.vms_alert_id;
    this.ctx.live?.push({ kind: "alert", from: payload.source ? `in:${payload.source}` : (trigger.module === "chat" ? "people" : trigger.module ?? "vms"), worker: "brain", text: payload.text ?? payload.alert ?? payload.rule ?? "Alert", zone: trigger.zone ?? payload.asset ?? null });
    const s = await this.ctx.settings.get();
    if (!s.runner.auto_run) {
      await activity(db, "brain", "alert", `Alert held (auto-run is off): ${payload.text ?? payload.alert ?? payload.rule}`, payload);
      return { handled: "held" };
    }
    try {
      return await this.start({ workflow_id: payload.workflow_id ?? undefined, trigger });
    } catch (err) {
      if (err.status !== 404) throw err;
      // No workflow for this alert: the Brain decides.
      return this.toBrain(payload, trigger);
    }
  }

  async toBrain(payload, trigger) {
    const db = this.ctx.db, u = this.unknown, now = Date.now();
    const key = [trigger.alert ?? payload.rule, trigger.zone ?? payload.asset, trigger.camera].join("|");
    for (const [k, t] of u.seen) if (now - t > 60000) u.seen.delete(k);
    if (u.seen.has(key)) {
      await activity(db, "brain", "alert", `Repeat of ${trigger.alert ?? payload.rule ?? "alert"} within a minute — not handled again`, payload);
      return { handled: "duplicate" };
    }
    u.seen.set(key, now);
    if (u.pending.length >= 200) return { handled: "dropped", reason: "too many alerts waiting for the Brain" };
    u.pending.push({ ...payload, last_readings: undefined });
    await activity(db, "brain", "alert", `No workflow for ${trigger.alert ?? payload.rule ?? "alert"} — Brain is handling it`, payload);
    if (!u.running) this.drainUnknown();
    return { handled: "brain", queued: u.pending.length };
  }

  async drainUnknown() {
    const u = this.unknown;
    u.running = true;
    try {
      while (u.pending.length) {
        const batch = u.pending.splice(0, 25);
        const list = batch.map((p) => JSON.stringify(p).slice(0, batch.length > 1 ? 400 : 1500)).join("\n");
        const text = batch.length === 1
          ? `New alert with no workflow: ${list}. Decide what to do. Use only your allowed devices; tell the right person; remember anything useful.`
          : `${batch.length} alerts with no workflow arrived together:\n${list}\nDecide what to do about them as a group (they may be one incident). Use only your allowed devices; tell the right person once; remember anything useful.`;
        await this.ctx.agent.run({ workerId: "brain", text, channel: "runner", author: "alert", threadId: "alerts" })
          .catch((e) => activity(this.ctx.db, "brain", "error", `Brain could not handle alert: ${e.message}`));
      }
    } finally { u.running = false; }
  }

  async start({ workflow_id, trigger }) {
    const start = await el("/api/runs", "POST", { workflow_id, trigger, actor: `module:${trigger.module ?? "vms"}` });
    await activity(this.ctx.db, "brain", "job", `${start.event_id} started · ${start.name}`, { event_id: start.event_id });
    this.ctx.live?.push({ kind: "job", worker: "brain", event_id: start.event_id, status: "started", text: start.name });
    const job = this.run(start, trigger).catch((e) => activity(this.ctx.db, "brain", "error", `${start.event_id}: ${e.message}`)).finally(() => this.active.delete(start.event_id));
    this.active.set(start.event_id, job);
    return { event_id: start.event_id, workflow_id: start.workflow_id, version: start.version, name: start.name };
  }

  ack(eventId, by) { this.acks.set(eventId, by ?? "person"); return { event_id: eventId, acknowledged_by: by ?? "person" }; }

  async run(start, trigger) {
    const id = start.event_id;
    const queue = [...start.next];
    const memo = { trigger, people: {}, steps: {} };
    const report = (b) => el(`/api/runs/${id}/steps`, "POST", b);
    while (queue.length) {
      const s = queue.shift();
      await wait(this.ctx.limits.stepPauseMs);
      let r;
      const live = this.ctx.live;
      const sys = STEP_SYSTEM[s.type] ? (s.module ?? STEP_SYSTEM[s.type]) : null;
      const who = s.type === "follow_up" ? "followup" : "brain";
      memo.worker = who;
      live?.setWorker(who, "acting", s.name ?? s.id);
      if (sys) live?.push({ kind: "step", worker: who, system: sys, event_id: id, step: s.id, title: s.name ?? s.id, status: "running", device: s.device ?? null });
      try {
        const out = await this.step(s, id, memo, report);
        // What this step produced, for later read / code steps (steps.<id>.value / .outcome / .result).
        memo.steps[s.id] = { value: out.value ?? out.confidence ?? null, outcome: out.outcome ?? "done", result: out.result ?? null };
        const { value: _v, ...sent } = out;
        r = await report({ step_id: s.id, status: "done", ...sent });
        if (sys) live?.push({ kind: "step", worker: who, system: sys, event_id: id, step: s.id, title: s.name ?? s.id, status: "done", result: out.result ?? out.outcome ?? null });
      } catch (err) {
        if (err.status === 403) live?.push({ kind: "step", worker: who, system: sys, event_id: id, step: s.id, title: s.name ?? s.id, status: "refused", reason: "A person must do this" });
        if (err.status === 403 || err.status === 409) continue; // blocked by the event log, or already reported
        if (err.status === 503 && /not connected/.test(err.message)) {
          // A system this site has not connected: note it and carry on, so the rest of the workflow still runs.
          const note = `Skipped: ${err.message.replace(/ \(set [A-Z_]+\)$/, "")}`;
          live?.push({ kind: "step", worker: who, system: sys, event_id: id, step: s.id, title: s.name ?? s.id, status: "done", result: note });
          r = await report({ step_id: s.id, status: "done", result: note, actor: "ai:brain" }).catch(() => null);
          live?.setWorker(who, "done");
          if (r) { for (const n of r.next ?? []) if (!queue.some((q) => q.id === n.id)) queue.push(n); if (r.closed) break; }
          continue;
        }
        live?.push({ kind: "step", worker: who, system: sys, event_id: id, step: s.id, title: s.name ?? s.id, status: "failed", reason: err.message.slice(0, 120) });
        r = await report({ step_id: s.id, status: "failed", outcome: "failed", result: err.message.slice(0, 200), actor: "ai:brain" }).catch(() => null);
        await activity(this.ctx.db, "brain", "error", `${id} · ${s.name ?? s.id} failed: ${err.message}`, { event_id: id, step: s.id });
      }
      live?.setWorker(who, "done");
      if (!r) continue;
      for (const b of r.blocked ?? []) live?.push({ kind: "step", worker: "brain", system: "home_assistant", event_id: id, step: b.step_id, title: b.step_id, status: "refused", reason: b.reason });
      for (const n of r.next ?? []) if (!queue.some((q) => q.id === n.id)) queue.push(n);
      if (r.closed) break;
    }
    await activity(this.ctx.db, "brain", "job", `${id} finished`, { event_id: id });
    this.ctx.live?.push({ kind: "job", worker: "brain", event_id: id, status: "closed" });
    const s = await this.ctx.settings.get();
    if (s.runner.after_action_review) this.review(id).catch(() => {});
  }

  async person(role, zone, memo) {
    if (role === "pl" + "ant_head") role = "ops_head"; // older workflows
    const worker = memo.worker ?? "brain";
    const key = `${role}|${zone}|${worker}`;
    if (memo.people[key]) return memo.people[key];
    const mine = await this.ctx.people?.find(role, zone, worker).catch(() => null);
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

  async step(s, id, memo, report) {
    const { site } = this.ctx;
    const t = memo.trigger;
    const zone = t.zone;
    switch (s.type) {
      case "ai_check": {
        const min = s.min_confidence ?? 0.8;
        let score = t.confidence, by = "vms";
        // Second opinion from the model-training module (the deployed model scores the alert).
        if (s.module === "training" || s.check === "training") {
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
        await this.ctx.channels.send({ channel, to: p.name, text, language: s.language ?? p.language, event_id: id, as: memo.worker });
        return { actor: "ai:brain", result: `${channel === "call" ? "Called" : "Sent to"} ${p.name} · ${String(p.role ?? s.to).replace(/_/g, " ")} · ${channel}` };
      }
      case "assign": {
        const p = await this.person(s.to ?? "supervisor", zone, memo);
        const job = await mod(site, "people", "/assign", "POST", { event_id: id, to: p.name, task: s.task ?? s.name, zone });
        memo.job = job.id;
        return { actor: `person:${p.id}`, result: `${p.name} · ${String(p.role).replace(/_/g, " ")} · ${job.id}` };
      }
      case "record": {
        const owner = memo.job ? undefined : (await this.person("supervisor", zone, memo)).name;
        const wo = await mod(site, "erp", "/work-orders", "POST", { event_id: id, title: `${s.title ?? s.name} · ${zone ?? ""}`.trim(), zone, owner, kind: s.kind ?? "safety" });
        memo.work_order = wo.id;
        return { actor: "ai:brain", result: wo.id };
      }
      case "wait_human": {
        await report({ step_id: s.id, status: "running", actor: "ai:brain" }).catch(() => {});
        const until = Date.now() + (s.timeout_s ?? 60) * 1000;
        while (Date.now() < until) {
          if (this.acks.has(id)) { const by = this.acks.get(id); this.acks.delete(id); return { outcome: "acknowledged", actor: `person:${by}`, result: `Acknowledged by ${by}` }; }
          const jobs = await mod(site, "people", `/jobs?event_id=${encodeURIComponent(id)}`).catch(() => []);
          const done = jobs.find((j) => j.status === "acknowledged");
          if (done) return { outcome: "acknowledged", actor: `person:${done.acknowledged_by ?? done.to}`, result: `Acknowledged by ${done.acknowledged_by ?? done.to}` };
          await wait(2000);
        }
        return { outcome: "timeout", actor: "ai:brain", result: `No answer in ${s.timeout_s ?? 60} s` };
      }
      case "decide": return this.decide(s, id, memo);
      case "read": {
        // A value for later steps: a machine reading, a field of the alert, or a module API.
        let value, from;
        if (s.source === "trigger" || (!s.asset && !s.path && s.field)) { value = pick(t, s.field); from = `alert.${s.field}`; }
        else if (s.path) {
          const data = await mod(site, s.module ?? "erp", s.path.replace(/\{(\w+)\}/g, (_, k) => encodeURIComponent(t[k] ?? "")));
          value = s.field ? pick(data, s.field) : data; from = `${s.module}${s.path}`;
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
          event_id: id, person: p.name, role: p.role, reason: `${memo.trigger.text ?? s.name}: please confirm you are handling ${id}`,
          channels: s.channels ?? [s.channel ?? "whatsapp", "call"], language: s.language ?? p.language ?? "hi",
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
        await el(`/api/followups/${f.followup_id}/log`, "POST", { channel: "note", outcome: "error", summary: err.message.slice(0, 200), next_in_s: 120 }).catch(() => {});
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

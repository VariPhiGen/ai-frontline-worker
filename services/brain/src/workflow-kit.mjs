// What a worker needs to design a workflow by chat: a reference of step types and this site's
// modules, roles and devices; deeper checks than the event log's; and automatic versioning.
import { el } from "./clients.mjs";
import { globMatch } from "./guard.mjs";
import { codeProblems } from "./sandbox.mjs";
import { isLocalUrl } from "./settings.mjs";
import { env } from "./config.mjs";

export const STEPS = {
  trigger: { does: "Where the job starts: the alert. Exactly one, with no edges into it.", fields: { module: "module the alert comes from (vms, telemetry, chat…)", name: "short label" }, outcomes: ["done", "failed"] },
  ai_check: { does: "Checks the alert with a model score.", fields: { min_confidence: "pass at score ≥ (0.5–0.99)", adaptive: "true = learn the threshold from people's reviews (module: training)", spot_check_pct: "% of automatic passes still sent to a person", check: "foundry = score a live still of the alert's camera with a site model in VariPhi Foundry; training = the model-training module", model: "model id (for foundry: the model's name in Foundry)", class: "class to look for, e.g. person (foundry)" }, outcomes: ["pass", "low_confidence", "failed"] },
  human_review: { does: "A person says if the alert is real; the answer trains the model.", fields: { question: "what to ask", notify: "role to ask", timeout_s: "seconds to wait" }, outcomes: ["confirmed", "rejected", "timeout"] },
  act: { does: "Switches a device through Home Assistant or the VMS: siren, beacon, light, PA, relay.", fields: { device: "device id, e.g. siren.conveyor_2, beacon.yard, pa.zone_2", service: "turn_on | turn_off | stop | announce", duration_s: "seconds", text: "PA text", language: "hi, en…" }, outcomes: ["done", "failed"] },
  talk: { does: "Messages or calls a person (Sumi calls/WhatsApp in their language, bots, email).", fields: { to: "role or name from People", channel: "whatsapp | call | telegram | email", language: "language code, or 'worker' for the person's own", text: "what to say" }, outcomes: ["done", "failed"] },
  assign: { does: "Gives the job to a person.", fields: { to: "role", task: "what they must do" }, outcomes: ["done", "failed"] },
  wait_human: { does: "Waits for someone to acknowledge (saved; a restart does not lose it). Answers come from the app, WhatsApp, Telegram or a SUMI call.", fields: { to: "role or name to ask (default shift_in_charge)", timeout_s: "seconds" }, outcomes: ["acknowledged", "timeout"] },
  ask: { does: "Asks a person (or a colleague worker, for facts only) and waits as long as it takes: minutes or days, across restarts. Sends the question on WhatsApp/Telegram with answer buttons or by a SUMI call, moves up the ladder if nobody answers, and each answer is a path. Approvals always need a person.", fields: { to: "role or name from People", question: "what to ask", answers: "list, e.g. [\"approve\",\"decline\"] (default)", ladder: "[{\"channel\":\"whatsapp\",\"wait_s\":120},{\"channel\":\"call\",\"wait_s\":180},{\"to\":\"ops_head\",\"channel\":\"call\",\"wait_s\":300}]", deadline_s: "give up after (seconds), then path timeout", kind: "approval | answer", answer_by: "[\"person\"] or [\"person\",\"worker\"]" }, outcomes: ["<each answer>", "timeout", "failed"] },
  decide: { does: "The worker answers a question with tools; each answer is a path.", fields: { question: "question", options: "list of answers, e.g. [\"yes\",\"no\"]" }, outcomes: ["<each option>", "failed"] },
  follow_up: { does: "Keeps chasing a person until the work is done, then escalates.", fields: { to: "role", channels: "[\"whatsapp\",\"call\",\"email\"]", max_tries: "number", cadence_s: "seconds between tries", until: "work_order_closed | acknowledged", tell_after_max: "role to tell if nobody answers (e.g. ops_head)" }, outcomes: ["done", "failed"] },
  record: { does: "Opens a work order, incident or log entry in the ERP.", fields: { title: "title", kind: "safety | maintenance…", action: "work_order | incident | log" }, outcomes: ["done", "failed"] },
  learn: { does: "Sends the clip and outcome to model training.", fields: { reason: "why" }, outcomes: ["done", "failed"] },
  read: { does: "Reads a value for later steps: a machine reading (telemetry), a field of the alert, or a module API. Its value is steps.<id>.value.", fields: { source: "telemetry (default) | trigger | module", asset: "asset id, e.g. conveyor_2 (telemetry)", metric: "metric, e.g. motor_temp_c", field: "alert field (source trigger) or dot path in the API reply", module: "module id (source module)", path: "API path, e.g. /assets/{zone} — {x} is filled from the alert", unit: "unit for display, e.g. °C" }, outcomes: ["done", "failed"] },
  code: { does: "Runs Python on the platform's own sandbox (this site's server, no internet) to calculate, transform or decide. It sees steps (steps['t1']['value']), value('t1') (a number), trigger, vars; helpers avg(), total(). Set result to one of its outcomes (e.g. 'above'), or to a dict { 'outcome', 'value', 'result' }; one line can be just an expression. Works with any model, also offline.", fields: { code: "Python, e.g. 'above' if value('t1') + value('t2') > vars['limit'] else 'below'", outcomes: "its paths, e.g. [\"above\", \"below\"] (failed is added)", vars: "constants, e.g. { \"limit\": 80 }" }, outcomes: ["<each of its outcomes>", "failed"] },
  custom: { does: "Runs a reusable step from this site's step library (custom_step_list): code or an API call. Its value is steps.<id>.value and its paths are the library step's outcomes.", fields: { step: "library step id", with: "its inputs, e.g. { \"a\": \"{{steps.t1.value}}\", \"b\": \"{{steps.t2.value}}\", \"limit\": 150 }; {{steps.<id>.value}} and {{trigger.<field>}} are filled in when it runs" }, outcomes: ["<the library step's outcomes>", "failed"] },
  close: { does: "Closes the job with proof. At least one.", fields: { proof: "snapshot | work_order | none" }, outcomes: [] }
};
const NEEDS = { custom: ["step"], code: ["code"], act: ["device"], talk: ["to"], assign: ["to"], follow_up: ["to"], human_review: ["question"], decide: ["question"], ask: ["question"] };
const STOP = /^(stop|turn_off|off|emergency_stop|halt)$/;

export class WorkflowKit {
  constructor(ctx) { this.ctx = ctx; }

  async reference() {
    const site = this.ctx.site;
    const s = await this.ctx.settings.get().catch(() => ({}));
    const roles = [...new Set((await this.ctx.people?.list({}).catch(() => []) ?? []).map((p) => p.role).filter(Boolean))];
    const list = await el("/api/workflows").catch(() => []);
    return {
      rules: [
        "workflow_id: kebab-case, new and unique for a new workflow; keep the same id to change one.",
        "Exactly one trigger step (no edges into it) and at least one close step. Every step reachable.",
        "Edges: { from, to, on } where on is one of the from-step's outcomes. Cover failed/timeout/low_confidence paths too.",
        "Every step: id (short, kebab), type, module (one of the modules below), name (2–4 words).",
        "trigger at the top level: { module, alert, zone? } — the alert type that starts it.",
        "Calculations and thresholds: read the values with read steps, then a code step (Python, runs on the platform sandbox): 'above' if value('t1') + value('t2') > vars['limit'] else 'below' with outcomes [\"above\",\"below\"]. Test the code first with python_run.",
        "Version and new_in are set for you. Check with workflow_check, then send with workflow_propose_change; a person approves it in the chat."
      ],
      steps: STEPS,
      modules: (site.lanes ?? []).map((l) => l.id),
      roles,
      blocked_devices: [...(site.safety?.blocked_devices ?? []), ...(s.safety?.extra_blocked_devices ?? [])],
      stop_allowed_on: s.safety?.allow_stop ?? site.safety?.allow_stop ?? [],
      existing: list.map((w) => ({ id: w.workflow_id, name: w.name, version: w.version })),
      custom_steps: (await this.ctx.steps?.list().catch(() => []) ?? []).map((x) => ({ id: x.id, name: x.name, description: x.description, kind: x.kind, inputs: (x.inputs ?? []).map((i) => i.name), outcomes: x.outcomes })),
      example: {
        workflow_id: "gate-tailgating", name: "Tailgating at main gate", trigger: { module: "vms", alert: "tailgating", zone: "main-gate" },
        steps: [
          { id: "alert", type: "trigger", module: "vms", name: "Tailgating" },
          { id: "verify", type: "ai_check", module: "vms", name: "AI check", min_confidence: 0.85 },
          { id: "tell-guard", type: "talk", module: "sumi", name: "Call guard", to: "security", channel: "call", text: "Someone followed a vehicle in at the main gate. Please check." },
          { id: "ack", type: "wait_human", module: "people", name: "Guard confirms", timeout_s: 300 },
          { id: "escalate", type: "follow_up", module: "sumi", name: "Chase", to: "supervisor", channels: ["whatsapp", "call"], max_tries: 3, cadence_s: 300, until: "acknowledged", tell_after_max: "ops_head" },
          { id: "learn", type: "learn", module: "training", name: "Send clip" },
          { id: "close", type: "close", module: "vms", name: "Close", proof: "snapshot" }
        ],
        edges: [
          { from: "alert", to: "verify", on: "done" }, { from: "verify", to: "tell-guard", on: "pass" }, { from: "verify", to: "learn", on: "low_confidence" },
          { from: "verify", to: "close", on: "failed" }, { from: "tell-guard", to: "ack", on: "done" }, { from: "tell-guard", to: "escalate", on: "failed" },
          { from: "ack", to: "close", on: "acknowledged" }, { from: "ack", to: "escalate", on: "timeout" }, { from: "escalate", to: "close", on: "done" },
          { from: "escalate", to: "close", on: "failed" }, { from: "learn", to: "close", on: "done" }, { from: "learn", to: "close", on: "failed" }
        ]
      }
    };
  }

  /** Sets version (next one for a change, 1 for new) and marks new steps with new_in. */
  async prepare(spec) {
    const out = JSON.parse(JSON.stringify(spec ?? {}));
    let current = null;
    if (out.workflow_id) current = await el(`/api/workflows/${encodeURIComponent(out.workflow_id)}`).catch(() => null);
    out.version = current ? current.version + 1 : 1;
    if (current) {
      const had = new Set((current.steps ?? []).map((s) => s.id));
      for (const s of out.steps ?? []) { if (!had.has(s.id)) s.new_in = out.version; else if (s.new_in && s.new_in >= out.version) delete s.new_in; }
    }
    delete out.created_at; delete out.note; delete out.by;
    // Custom steps carry their paths so the event log can check the edges.
    for (const st of out.steps ?? []) if (st.type === "custom" && st.step) {
      const def = await this.ctx.steps?.get(st.step).catch(() => null);
      if (def) st.outcomes = def.outcomes?.length ? def.outcomes : ["done"];
      // Code nodes run locally on the platform; only API nodes to outside hosts need the internet.
      if (def) { if (needsInternet(def)) st.needs_internet = true; else delete st.needs_internet; }
    }
    return { spec: out, current };
  }

  /** Event-log validation plus safety, roles and modules. errors block; warnings are told to the person. */
  async check(input) {
    const { spec, current } = await this.prepare(input);
    const v = await el("/api/workflows/validate", "POST", spec).catch((e) => ({ ok: false, errors: [e.message] }));
    const errors = [...(v.errors ?? [])], warnings = [];
    const site = this.ctx.site;
    const s = await this.ctx.settings.get().catch(() => ({}));
    const blocked = [...(site.safety?.blocked_devices ?? []), ...(s.safety?.extra_blocked_devices ?? [])];
    const stopOk = s.safety?.allow_stop ?? site.safety?.allow_stop ?? [];
    const modules = new Set((site.lanes ?? []).map((l) => l.id));
    const roles = new Set((await this.ctx.people?.list({}).catch(() => []) ?? []).map((p) => p.role).filter(Boolean));
    if (!spec.trigger?.alert && !spec.trigger?.rule) errors.push("trigger needs an alert type: { module, alert, zone? }");
    for (const st of spec.steps ?? []) {
      for (const f of NEEDS[st.type] ?? []) if (st[f] == null || st[f] === "") errors.push(`step "${st.id}" (${st.type}) needs ${f}`);
      if (st.type === "code" && st.code) for (const p of codeProblems(st.code, (spec.steps ?? []).map((x) => x.id))) errors.push(`step "${st.id}": ${p}`);
      if (st.type === "custom" && st.step) {
        const def = await this.ctx.steps?.get(st.step).catch(() => null);
        if (!def) errors.push(`step "${st.id}": there is no custom step "${st.step}" in the step library (custom_step_list)`);
        else if (needsInternet(def)) (env.offlineOnly ? errors : warnings).push(`step "${st.id}" (${def.name}) calls ${hostOf(def.http?.url)} and needs the internet${env.offlineOnly ? ", which this on-prem site does not have. Use a code step or an API on the site network." : ". It fails while the internet is down; consider an on-site API or a code step."}`);
      }
      if (st.type === "read" && !st.asset && !st.field && !st.path) errors.push(`step "${st.id}" (read) needs asset+metric, field, or module+path`);
      if (st.module && modules.size && !modules.has(st.module)) warnings.push(`step "${st.id}": module "${st.module}" is not set up on this site (${[...modules].join(", ")})`);
      if (st.type === "act" && st.device && blocked.some((p) => globMatch(p, st.device))) {
        const isStop = STOP.test(String(st.service ?? st.action ?? ""));
        if (!(isStop && stopOk.some((p) => globMatch(p, st.device)))) errors.push(`step "${st.id}": ${st.device} is a device only a person may switch${stopOk.length ? " (workers may only stop " + stopOk.join(", ") + ")" : ""}. Use talk or assign to ask a person instead.`);
      }
      for (const f of ["to", "notify", "tell_after_max"]) {
        const r = st[f];
        if (r && roles.size && !roles.has(r) && !/^(worker|nearest_colleague)$/.test(r) && !(await this.ctx.people?.get(r).catch(() => null))) warnings.push(`step "${st.id}": nobody in People has role "${r}"`);
      }
    }
    const list = await Promise.all((await el("/api/workflows").catch(() => [])).map((w) => el(`/api/workflows/${encodeURIComponent(w.workflow_id)}`).catch(() => w)));
    const clash = list.find((w) => w.workflow_id !== spec.workflow_id && w.trigger && spec.trigger && w.trigger.module === spec.trigger.module && w.trigger.alert === spec.trigger.alert && (w.trigger.zone ?? "") === (spec.trigger.zone ?? ""));
    if (clash) warnings.push(`"${clash.name}" already starts on the same alert; only one will run`);
    return { ok: errors.length === 0, errors, warnings, version: spec.version, new_workflow: !current, spec };
  }
}

const hostOf = (u) => { try { return new URL(String(u).replace(/\{\{[^}]*\}\}/g, "x")).host; } catch { return String(u ?? "an outside API"); } };
/** A custom step needs the internet only when it calls an API outside the site network. */
export function needsInternet(def) {
  if (def?.kind !== "http") return false;
  const u = String(def.http?.url ?? "").replace(/\{\{[^}]*\}\}/g, "x");
  return !!u && !isLocalUrl(u);
}

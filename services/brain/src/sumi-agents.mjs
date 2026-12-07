// Each worker's own SUMI agents. SUMI is connected once (Settings → Integrations → SUMI); every worker
// can then have its own call agent in SUMI, made by the platform from the worker's role, or a linked
// agent built in SUMI. Workers without their own use the shared agent. Every call fills the same set of
// {{placeholders}}, so one agent says something different on each call without being changed.
import { activity } from "./db.mjs";

/** The placeholders every agent made by the platform takes on each call. */
export const STD_VARS = [
  ["person_name", "Name of the person being called"],
  ["worker_name", "Name of the AI worker who is calling"],
  ["site_name", "Plant or site name"],
  ["purpose", "tell, ask, chase or approval"],
  ["message", "What to tell the person"],
  ["question", "The question to ask (empty when there is none)"],
  ["answers", "The answers that count, e.g. cleared / need help"],
  ["language", "Language to speak, e.g. Hindi"],
  ["event_id", "Job reference"],
  ["wait_code", "Short code of the question"]
];

/**
 * The kinds of agent a worker can have in SUMI, one per channel (and per language if wanted).
 * needs: what has to exist in the SUMI workspace first, shown in the app.
 */
export const CHANNELS = {
  call: { type: "voice_agent", label: "Phone calls", noun: "call", needs: "A voice channel with a calling number in the SUMI workspace (Settings → Channels in SUMI). Pick a voice in the worker's language." },
  whatsapp: { type: "whatsapp_agent", label: "WhatsApp", noun: "WhatsApp chat", needs: "A WhatsApp Business number connected in SUMI. Messages outside 24 hours of the person's last reply need an approved template in SUMI." },
  sms: { type: "sms_agent", label: "SMS", noun: "SMS conversation", needs: "An SMS sender in SUMI (in India: a DLT-registered sender ID and templates)." },
  email: { type: "email_agent", label: "Email", noun: "email thread", needs: "A sending email address or domain verified in SUMI." },
  rcs: { type: "rcs_agent", label: "RCS", noun: "RCS chat", needs: "An RCS business messaging brand approved in SUMI." }
};
const MESSAGE_GREETING = { whatsapp: "Namaste {{person_name}}, {{worker_name}} here from {{site_name}}.", sms: "{{worker_name}} ({{site_name}}): ", email: "Dear {{person_name}},", rcs: "Namaste {{person_name}}, {{worker_name}} here from {{site_name}}." };

const LANG = { hi: "Hindi", en: "English", gu: "Gujarati", mr: "Marathi", ta: "Tamil", te: "Telugu", bn: "Bengali", kn: "Kannada", ml: "Malayalam", pa: "Punjabi", or: "Odia", ur: "Urdu" };
export const langName = (l) => LANG[String(l ?? "").toLowerCase()] ?? (l ? String(l) : "Hindi");
const words = (x) => String(x ?? "").replace(/_/g, " ");

/** The agent's standing instructions. The worker's role is fixed in it; what to say comes per call. */
export function agentPrompt(worker, site, language, { channel = "call", persona, purpose, instructions } = {}) {
  const lang = language && language !== "*" ? langName(language) : null;
  const call = channel === "call";
  const how = call ? "You phone plant people" : `You message plant people on ${CHANNELS[channel]?.label ?? channel}`;
  return [
    `You are ${persona || worker.name}, an AI frontline worker at ${site?.site?.name ?? "the plant"}${site?.company ? ` (${site.company})` : ""}. ${purpose || worker.about || ""}`.trim(),
    `${how} (shift in-charges, supervisors, operators, managers) about safety and operations work. Be brief, calm and polite, like a colleague on the shop floor.${call ? "" : " Keep each message short; one question per message."}`,
    lang ? `Speak ${lang}. If the person answers in another language, switch to it.` : `Speak {{language}}. If the person answers in another language, switch to it.`,
    `You are calling {{person_name}}. You are calling for: {{purpose}}.`,
    `Tell them: {{message}}`,
    `If there is a question — {{question}} — ask it and get one clear answer. The answers that count are: {{answers}}. Repeat their answer back to confirm it. If they say something else, ask once more; if still unclear, note exactly what they said.`,
    `Reference for this call: {{event_id}} {{wait_code}}. Mention it only if they ask.`,
    `Never promise anything you were not told. Never ask for passwords, OTPs or bank details. If someone is hurt or in danger, tell them to stop the machine and call the shift in-charge right away.`,
    call ? `At the end, say thank you and end the call. In your notes, write: answer (one of the answers that count, or "unclear"), what they said in their words, and whether they need help.`
      : `When you have the answer, thank them and close the conversation. In your notes, write: answer (one of the answers that count, or "unclear"), what they wrote in their words, and whether they need help.`,
    instructions ? `Also: ${instructions}` : ""
  ].filter(Boolean).join("\n");
}

/** Values for one call: the standard set for agents made here, or the mapping chosen for a linked agent. */
export function callValues(x) {
  const lang = langName(x.language);
  return {
    person_name: x.name ?? "", worker_name: x.worker_name ?? "AI Frontline Worker", site_name: x.site_name ?? "",
    purpose: x.purpose ?? (x.question ? "ask" : x.followup_id ? "chase" : "tell"),
    message: x.message ?? "", question: x.question ?? "", answers: (x.answers ?? []).map(words).join(" / "),
    language: lang, event_id: x.event_id ?? "", wait_code: x.code ?? ""
  };
}

/** Fill {{placeholders}} in a script with the call's values (for the preview). */
export const render = (text, v) => String(text ?? "").replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => (v[k] ?? `{{${k}}}`) || "—");

export class SumiAgents {
  constructor(ctx) { this.ctx = ctx; }
  get db() { return this.ctx.db; }

  async rows(workerId) {
    return (await this.db.query(`SELECT * FROM sumi_agents WHERE ($1::text IS NULL OR worker_id=$1) ORDER BY worker_id, kind, language`, [workerId ?? null])).rows;
  }
  async any() { return (await this.db.query(`SELECT 1 FROM sumi_agents WHERE status IN ('published','linked') LIMIT 1`)).rowCount > 0; }

  /**
   * Which SUMI agent a worker's call or message goes through.
   * choice: "own" (default: the worker's own, else shared), "shared", or a SUMI agent id from the workflow step.
   */
  async resolve(workerId, kind = "call", language = null, choice = "own", { fallback: useFallback = true } = {}) {
    const c = await this.ctx.sumi.cfg();
    const fallback = !useFallback ? null : kind === "call" ? c.agent_id : kind === "omni" ? c.omni_agent_id : null;
    if (choice && !["own", "shared", "auto"].includes(choice)) {
      const r = (await this.db.query(`SELECT * FROM sumi_agents WHERE agent_id=$1 LIMIT 1`, [choice])).rows[0];
      return r ?? { agent_id: choice, managed: false, worker_id: null, source: "step" };
    }
    const lang = String(language ?? "").toLowerCase() || null;
    const who = choice === "shared" || !workerId ? ["*"] : [workerId, "*"];
    const rows = (await this.db.query(`SELECT * FROM sumi_agents WHERE kind=$1 AND worker_id = ANY($2) AND status IN ('published','linked')`, [kind, who])).rows;
    const pick = (w) => rows.find((r) => r.worker_id === w && r.language === lang) ?? rows.find((r) => r.worker_id === w && r.language === "*");
    for (const w of who) { const r = pick(w); if (r) return { ...r, source: w === "*" ? "shared" : "own" }; }
    return fallback ? { agent_id: fallback, managed: false, worker_id: null, source: "settings" } : null;
  }

  /** Lists the agents in the SUMI workspace (to link one) with their placeholders. */
  async list() {
    const r = await this.ctx.sumi.api("/agents?page=1&page_size=100");
    const items = Array.isArray(r) ? r : r.items ?? r.agents ?? [];
    const mine = new Map((await this.rows()).map((x) => [x.agent_id, x]));
    return items.map((a) => ({ id: a.id, name: a.display_name ?? a.name ?? a.id, type: a.type ?? null, status: a.status ?? null, language: a.language ?? null,
      published: a.live_version != null, variables: (a.variables ?? a.config?.expected_variables ?? []).map((v) => v.name ?? v.key ?? v).filter(Boolean), used_by: mine.get(a.id)?.worker_id ?? null }));
  }

  /** SUMI language codes: hi → hi-IN. */
  static locale(l) { const k = String(l ?? "").toLowerCase().trim(); const m = { hindi: "hi", english: "en", gujarati: "gu", marathi: "mr", tamil: "ta", telugu: "te", bengali: "bn", kannada: "kn", malayalam: "ml", punjabi: "pa", odia: "or", urdu: "ur" }[k] ?? k.slice(0, 2); return m ? `${m}-IN` : "hi-IN"; }

  /**
   * The agent as SUMI's Partner API takes it (POST /agents, PATCH /agents/{id}): a voice agent with the
   * worker's name as persona, its languages, the standard {{variables}}, an opening line and the system prompt.
   */
  createBody({ name, persona, prompt, languages, voice_id, channel = "call", greeting, inbound }) {
    const langs = [...new Set(languages.map(SumiAgents.locale))];
    return {
      display_name: name, type: CHANNELS[channel]?.type ?? "voice_agent", use_case: "general", persona_name: persona,
      language: langs[0], languages: langs,
      greeting_template: greeting || (channel === "call" ? "Namaste {{person_name}}, main {{worker_name}} bol raha hoon, {{site_name}} se." : MESSAGE_GREETING[channel] ?? ""),
      variables: STD_VARS.map(([key, description]) => ({ key, description })),
      ...(voice_id && channel === "call" ? { voice_id } : {}),
      ...(inbound != null ? { inbound_enabled: !!inbound } : {}),
      prompt
    };
  }

  /** Makes (or remakes) a worker's own call agent in SUMI and publishes it. workerId "*" is the shared agent. */
  async create(workerId, { channel = "call", language = "*", by = "admin", voice_id, persona, gender, greeting, purpose, instructions, inbound } = {}) {
    if (!CHANNELS[channel]) throw Object.assign(new Error(`channel must be one of ${Object.keys(CHANNELS).join(", ")}`), { status: 400 });
    const ch = CHANNELS[channel];
    const site = await this.ctx.effectiveSite?.() ?? this.ctx.site;
    const worker = workerId === "*" ? { id: "*", name: site.brand?.name ? `${site.brand.name} Frontline` : "VariPhi Frontline", about: "You work for every AI worker on this site.", languages: ["hi", "en"] }
      : await this.ctx.agent.worker(workerId);
    const lang = String(language || "*").toLowerCase();
    const languages = lang !== "*" ? [lang] : (worker.languages?.length ? worker.languages : ["hi", "en"]);
    const name = `${worker.name} · ${ch.label}${lang !== "*" ? ` · ${langName(lang)}` : ""} · ${site.site?.name ?? "AFW"}`.slice(0, 80);
    const options = { persona: persona || undefined, gender: gender || undefined, greeting: greeting || undefined, purpose: purpose || undefined, instructions: instructions || undefined, inbound: inbound ?? undefined, voice_id: voice_id || undefined };
    // A shared agent speaks as whichever worker sends: its name is filled on every call or message.
    const prompt = agentPrompt(worker, site, lang, { channel, persona: persona || (worker.id === "*" ? "{{worker_name}}" : undefined), purpose, instructions });
    const b = this.createBody({ name, persona: persona || worker.name, prompt, languages, voice_id, channel, greeting, inbound });
    if (gender) b.config = { ...(b.config ?? {}), persona_gender: gender };
    const old = (await this.db.query(`SELECT * FROM sumi_agents WHERE worker_id=$1 AND kind=$2 AND language=$3`, [worker.id, channel, lang])).rows[0];
    let agentId = old?.managed ? old.agent_id : null, status = "draft", note = null;
    const { prompt: _p, ...fields } = b;
    if (agentId) {
      // Already made: update the draft (name, languages, opening line, prompt), then publish again.
      const { variables, type, config, ...upd } = fields;
      await this.ctx.sumi.api(`/agents/${encodeURIComponent(agentId)}`, { method: "PATCH", body: { ...upd, prompt_overlay: prompt, config: { ...(config ?? {}), expected_variables: variables } } })
        .catch((e) => { if (e.status === 404) agentId = null; else throw e; });
    }
    if (!agentId) {
      // Prompt-first create: SUMI fills a voice, speech and model for the agent; then our exact prompt is set,
      // so the {{placeholders}} are word for word what the platform fills on each call.
      const a = await this.ctx.sumi.api("/agents", { method: "POST", body: { ...fields, auto_configure: true,
        user_prompt: `Outbound ${channel === "call" ? "phone" : ch.label} agent for an industrial plant. ${persona || worker.name}: ${purpose || worker.about || "AI frontline worker"}. ${channel === "call" ? "Calls" : "Messages"} plant staff to tell them something or ask one question and record the answer. Uses the variables ${STD_VARS.map(([k]) => `{{${k}}}`).join(", ")}.` } });
      agentId = a.id ?? a.agent?.id ?? a.agent_id;
      if (!agentId) throw Object.assign(new Error("SUMI made no agent id"), { status: 502 });
      await this.ctx.sumi.api(`/agents/${encodeURIComponent(agentId)}`, { method: "PATCH", body: { prompt_overlay: prompt, greeting_template: fields.greeting_template } }).catch(() => {});
    }
    await this.save({ worker_id: worker.id, kind: channel, language: lang, agent_id: agentId, agent_name: name, managed: true, status: "draft", prompt, options, by });
    // Fill what SUMI needs before it will publish (a voice, speech to text, a model), then publish when it can;
    // otherwise keep the draft and say what blocks it.
    if (channel === "call") await this.ensureLine(agentId).catch(() => null);
    const r = await this.ready(agentId, { languages, voice_id, gender: gender || worker.gender, channel });
    if (r.can_publish !== false && !(r.blockers ?? []).length) {
      try { await this.ctx.sumi.api(`/agents/${encodeURIComponent(agentId)}/publish`, { method: "POST", body: { message: `Published by AI Frontline Worker for ${worker.name}` } }); status = "published"; }
      catch (e) { note = e.message; }
    } else note = (r.blockers ?? []).map((x) => `${x.message ?? x.code}${x.fix ? ` (${x.fix})` : ""}`).join("; ") || "SUMI says it is not ready to publish";
    this.ctx.sumi.agentVars.delete(agentId);
    await this.db.query(`UPDATE sumi_agents SET status=$4, note=$5, updated_at=now() WHERE worker_id=$1 AND kind=$6 AND language=$2 AND agent_id=$3`, [worker.id, lang, agentId, status, note, channel]);
    if (status === "published") await this.ctx.router?.workerAgent({ worker: worker.id, kind: channel, language: lang, agent_id: agentId, name }).catch(() => {});
    await activity(this.db, worker.id === "*" ? null : worker.id, "sumi", `${status === "published" ? "SUMI agent ready" : "SUMI agent saved as a draft"}: ${name}${note ? ` (${note})` : ""}`, { agent_id: agentId });
    return { worker_id: worker.id, channel, agent_id: agentId, name, language: lang, status, note, needs: status === "published" ? null : ch.needs };
  }

  /**
   * Publish-readiness, after filling the gaps SUMI reports: no voice → one in the agent's language;
   * no speech to text or model → the same pipeline as a published agent in this workspace (the shared agent first).
   */
  async ready(agentId, { languages = ["hi"], voice_id, gender, channel = "call" } = {}) {
    const id = encodeURIComponent(agentId);
    const check = () => this.ctx.sumi.api(`/agents/${id}/publish-readiness`).catch((e) => ({ can_publish: false, blockers: [{ message: e.message }] }));
    let r = await check();
    const codes = new Set((r.blockers ?? []).map((b) => b.code));
    if (r.can_publish !== false && !codes.size) return r;
    const patch = {};
    if (channel === "call" && ["tts_missing", "voice_missing", "voice_incompatible"].some((c) => codes.has(c))) {
      const vs = await this.voices();
      const lang = String(languages[0] ?? "hi").slice(0, 2);
      const fit = vs.filter((v) => String(v.language ?? "").toLowerCase().startsWith(lang));
      const pick = vs.find((v) => v.id === voice_id) ?? fit.find((v) => !gender || v.gender === gender) ?? fit[0] ?? vs.find((v) => /^en/i.test(v.language ?? "")) ?? vs[0];
      if (pick) patch.voice_id = pick.id;
    }
    if (["stt_missing", "llm_missing", "pipeline_unavailable"].some((c) => codes.has(c))) {
      const tpl = await this.template(agentId);
      const pipe = {};
      if (channel === "call" && tpl?.stt && (codes.has("stt_missing") || codes.has("pipeline_unavailable"))) pipe.stt = pick3(tpl.stt);
      if (tpl?.llm && (codes.has("llm_missing") || codes.has("pipeline_unavailable"))) pipe.llm = pick3(tpl.llm);
      if (Object.keys(pipe).length) patch.config = { pipeline: pipe };
    }
    if (!Object.keys(patch).length) return r;
    await this.ctx.sumi.api(`/agents/${id}`, { method: "PATCH", body: patch }).catch(() => {});
    r = await check();
    if (r.can_publish === false && (r.blockers ?? []).some((b) => b.code === "stt_missing")) {
      r.blockers = r.blockers.map((b) => b.code === "stt_missing" ? { ...b, fix: "Publish one voice agent in the SUMI console (or set the workspace speech-to-text default there); the platform then copies its speech settings to every worker's agent." } : b);
    }
    return r;
  }

  /** Speech and model settings of a published voice agent in this workspace, to copy to new agents. */
  async template(exceptId) {
    const cfg = (await this.ctx.settings.get()).sumi ?? {};
    const list = await this.ctx.sumi.api("/agents").catch(() => []);
    const all = (Array.isArray(list) ? list : list.items ?? list.agents ?? []).filter((a) => a.id !== exceptId && (a.type ?? "voice_agent") === "voice_agent");
    const order = [cfg.agent_id, ...all.filter((a) => a.live_version != null || a.status === "published").map((a) => a.id), ...all.map((a) => a.id)].filter((x, i, a) => x && a.indexOf(x) === i);
    for (const aid of order.slice(0, 8)) {
      const a = await this.ctx.sumi.api(`/agents/${encodeURIComponent(aid)}`).catch(() => null);
      const p = a?.config?.pipeline;
      if (p?.stt?.provider || p?.stt?.item_id) return p;
    }
    return null;
  }

  /**
   * The calling line of a working agent (its channel and caller ID). An agent made through the API can be put on the
   * workspace's default channel with no caller ID; the carrier then refuses every call (SIP 484/404/486).
   */
  async line(exceptId) {
    const cfg = (await this.ctx.settings.get()).sumi ?? {};
    const list = await this.ctx.sumi.api("/agents").catch(() => []);
    const all = (Array.isArray(list) ? list : list.items ?? list.agents ?? []).filter((a) => a.id !== exceptId && (a.type ?? "voice_agent") === "voice_agent");
    const order = [cfg.agent_id, ...all.map((a) => a.id)].filter((x, i, a) => x && a.indexOf(x) === i);
    for (const aid of order.slice(0, 12)) {
      const a = await this.ctx.sumi.api(`/agents/${encodeURIComponent(aid)}`).catch(() => null);
      const t = a?.config?.telephony, ch = a?.config?.channel;
      if (t?.caller_id && ch?.id) return { channel_id: ch.id, caller_id: t.caller_id, concurrency: t.concurrency || 5, from: a.display_name ?? aid };
    }
    return null;
  }

  /** Puts a call agent on a working calling line (once per agent), and publishes the change. Returns what it did. */
  async ensureLine(agentId) {
    this.lineChecked ??= new Set();
    if (this.lineChecked.has(agentId)) return null;
    const a = await this.ctx.sumi.api(`/agents/${encodeURIComponent(agentId)}`).catch(() => null);
    if (!a || (a.type ?? "voice_agent") !== "voice_agent") return null;
    const t = a.config?.telephony ?? {}, ch = a.config?.channel ?? {};
    if (t.caller_id && ch.id && ch.source !== "workspace_default" && t.concurrency !== 0) { this.lineChecked.add(agentId); return null; }
    const ln = await this.line(agentId);
    if (!ln) return { agent_id: agentId, fixed: false, note: "No SUMI agent has a caller ID to copy. Set the calling number of this agent in the SUMI console." };
    await this.ctx.sumi.api(`/agents/${encodeURIComponent(agentId)}`, { method: "PATCH",
      body: { config: { channel: { id: ln.channel_id }, telephony: { ...t, caller_id: ln.caller_id, concurrency: t.concurrency || ln.concurrency, recording: t.recording ?? true, transcription: t.transcription ?? true } } } });
    await this.ctx.sumi.api(`/agents/${encodeURIComponent(agentId)}/publish`, { method: "POST", body: {} }).catch(() => {});
    const after = await this.ctx.sumi.api(`/agents/${encodeURIComponent(agentId)}`).catch(() => null);
    const ok = after?.config?.telephony?.caller_id === ln.caller_id;
    if (ok) this.lineChecked.add(agentId);
    await activity(this.ctx.db, null, "sumi", ok ? `${a.display_name ?? agentId}: calling line set to ${ln.caller_id} (as ${ln.from})` : `${a.display_name ?? agentId}: could not set its calling line; set it in the SUMI console`);
    return { agent_id: agentId, fixed: ok, caller_id: ln.caller_id, copied_from: ln.from };
  }

  /** Voices in SUMI, to pick one for a worker's agent. */
  async voices() {
    const r = await this.ctx.sumi.api("/voices").catch(() => []);
    return (Array.isArray(r) ? r : r.items ?? r.voices ?? []).map((v) => ({ id: v.id ?? v.voice_id, name: v.name ?? v.display_name ?? v.id, language: v.language ?? v.languages?.[0] ?? null, gender: v.gender ?? null }));
  }

  /** Uses an agent built in SUMI (call agent, or a WhatsApp / email omni agent) for a worker. */
  async link(workerId, { kind = "call", language = "*", agent_id, agent_name, mapping = null, by = "admin" }) {
    if (!agent_id) throw Object.assign(new Error("Pick a SUMI agent"), { status: 400 });
    if (!["omni", ...Object.keys(CHANNELS)].includes(kind)) throw Object.assign(new Error(`kind is one of omni, ${Object.keys(CHANNELS).join(", ")}`), { status: 400 });
    if (workerId !== "*") await this.ctx.agent.worker(workerId);
    await this.save({ worker_id: workerId, kind, language: String(language || "*").toLowerCase(), agent_id, agent_name: agent_name ?? agent_id, managed: false, status: "linked", mapping, by });
    if (workerId !== "*") await this.ctx.router?.workerAgent({ worker: workerId, kind, language: String(language || "*").toLowerCase(), agent_id, name: agent_name }).catch(() => {});
    await activity(this.db, workerId === "*" ? null : workerId, "sumi", `SUMI ${CHANNELS[kind]?.label ?? "WhatsApp/email (omni)"} agent linked: ${agent_name ?? agent_id}`, { agent_id });
    return { ok: true };
  }

  async unlink(workerId, kind, language) {
    await this.db.query(`DELETE FROM sumi_agents WHERE worker_id=$1 AND kind=$2 AND language=$3`, [workerId, kind, String(language || "*").toLowerCase()]);
    await this.ctx.router?.workerAgent({ worker: workerId, kind, language: String(language || "*").toLowerCase(), agent_id: null }).catch(() => {});
    return { ok: true };
  }

  async save(r) {
    await this.db.query(`INSERT INTO sumi_agents (worker_id, kind, language, agent_id, agent_name, managed, status, prompt, mapping, created_by, options)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
      ON CONFLICT (worker_id, kind, language) DO UPDATE SET agent_id=EXCLUDED.agent_id, agent_name=EXCLUDED.agent_name, managed=EXCLUDED.managed,
        status=EXCLUDED.status, prompt=COALESCE(EXCLUDED.prompt, sumi_agents.prompt), mapping=EXCLUDED.mapping, options=COALESCE(EXCLUDED.options, sumi_agents.options), note=NULL, updated_at=now()`,
      [r.worker_id, r.kind, r.language, r.agent_id, r.agent_name, !!r.managed, r.status, r.prompt ?? null, r.mapping ? JSON.stringify(r.mapping) : null, r.by ?? null, r.options ? JSON.stringify(r.options) : null]);
  }

  /** The variables for one call through this agent. */
  async variables(agent, x) {
    const v = callValues(x);
    if (agent.managed) return v;
    const names = await this.ctx.sumi.variablesOf(agent.agent_id);
    const out = {};
    const map = agent.mapping ?? {};
    for (const n of names) {
      if (map[n]) out[n] = map[n] in v ? v[map[n]] : String(map[n]); // a standard value, or fixed text
    }
    const { fillVariables } = await import("./sumi.mjs");
    const guess = fillVariables(names.filter((n) => !(n in out)), { ...x, message: x.question ? `${x.message ?? ""} ${x.question} Answers: ${v.answers}`.trim() : x.message });
    return { ...guess, ...out };
  }

  /** What the agent will say for a sample call: the script with this call's values filled in. */
  async preview(workerId, x = {}) {
    const site = await this.ctx.effectiveSite?.() ?? this.ctx.site;
    const worker = workerId === "*" ? { name: "Shared agent" } : await this.ctx.agent.worker(workerId);
    const agent = await this.resolve(workerId, "call", x.language);
    const sample = { name: x.name ?? "Ramesh", worker_name: worker.name, site_name: site.site?.name ?? "", message: x.message ?? "There is a person in the conveyor 1 danger zone. The siren is on.",
      question: x.question ?? "Is the area clear?", answers: x.answers ?? ["cleared", "need_help"], language: x.language ?? (worker.languages ?? [])[0] ?? "hi", event_id: x.event_id ?? "EV-…", code: "AB12" };
    if (!agent) return { agent: null, note: "No SUMI agent yet: make one for this worker or set the shared agent." };
    const values = await this.variables(agent, sample).catch(() => callValues(sample));
    return { agent: { id: agent.agent_id, name: agent.agent_name ?? agent.agent_id, source: agent.source, managed: !!agent.managed }, values,
      script: agent.managed ? render(agent.prompt ?? agentPrompt(worker, site, agent.language), values) : null };
  }

  /** Status for the app: per worker, which agent it uses and whether it is ready. */
  async overview() {
    const rows = await this.rows();
    const c = await this.ctx.sumi.cfg();
    return { rows, shared: rows.filter((r) => r.worker_id === "*"), fallback: { call: c.agent_id || null, omni: c.omni_agent_id || null } };
  }
}

/** Only the fields SUMI accepts when setting a pipeline part. */
function pick3(x) { const o = {}; for (const k of ["item_id", "provider", "model"]) if (x?.[k]) o[k] = x[k]; return o; }

// SUMI, VariPhi's voice and messaging agent (Convophi PartnerAPI), built in.
// Workers use it to talk to people: a phone call by a SUMI agent in the person's language, or a
// WhatsApp / email case through an omni agent. Results come back by webhook (signed) or, when this
// platform has no public https address, by checking open conversations every 20 seconds.
//
// API: https://api.platform.convophi.com/api/external/v1 · X-Api-Key · envelope { data, meta, error }
import { randomUUID, createHmac, timingSafeEqual } from "node:crypto";
import { activity } from "./db.mjs";

export const SUMI_API = "https://api.platform.convophi.com/api/external/v1";
const DONE = /^(completed|ended|finished|failed|no[_-]?answer|busy|cancel+ed|canceled|rejected|voicemail|error|expired|closed|resolved)$/i;

/** E.164 for a phone number as people type it (Indian 10-digit numbers get +91). */
export function e164(raw, cc = "91") {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  if (s.startsWith("+")) { const d = s.replace(/[^\d]/g, ""); return d.length >= 8 ? `+${d}` : null; }
  let d = s.replace(/[^\d]/g, "");
  if (d.startsWith("00")) return `+${d.slice(2)}`;
  if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
  if (d.length === 10) return `+${cc}${d}`;
  return d.length >= 11 ? `+${d}` : null;
}

/** Which agent variable gets which value: names like {{customer_name}}, {{message}}, {{language}}. */
export function fillVariables(names, v) {
  const out = {};
  for (const n of names ?? []) {
    const k = String(n).toLowerCase();
    if (/name|person|customer|employee|worker_name|recipient/.test(k)) out[n] = v.name ?? "";
    else if (/message|task|reason|purpose|context|brief|instruction|detail|text|topic|issue|alert|summary/.test(k)) out[n] = v.message ?? "";
    else if (/lang/.test(k)) out[n] = v.language ?? "";
    else if (/event|job|incident|ticket|ref|order|case/.test(k)) out[n] = v.event_id ?? "";
    else if (/from|sender|company|org/.test(k)) out[n] = v.from ?? "";
    else if (/phone|mobile|number/.test(k)) out[n] = v.phone ?? "";
  }
  return out;
}

export class Sumi {
  constructor(ctx) { this.ctx = ctx; this.agentVars = new Map(); }
  async cfg() { return (await this.ctx.settings.get()).sumi ?? {}; }
  async ready() {
    const c = await this.cfg();
    if (!(c.enabled !== false && c.api_key)) return false;
    return !!c.agent_id || !!(await this.ctx.sumiAgents?.any().catch(() => false));
  }
  /** Name of the worker and site, for the call's placeholders. */
  async who(workerId) {
    const site = (await this.ctx.effectiveSite?.().catch(() => null)) ?? this.ctx.site;
    const w = workerId ? await this.ctx.agent?.worker(workerId).catch(() => null) : null;
    // The worker's identity (Edit worker → Identity) is what people see or hear, on every channel.
    const id = workerId ? (await this.ctx.db.query(`SELECT * FROM worker_identity WHERE worker_id=$1`, [workerId]).catch(() => ({ rows: [] }))).rows[0] : null;
    return { worker_name: id?.persona || w?.name || "AI Frontline Worker", site_name: site?.site?.name ?? "" };
  }

  async api(path, { method = "GET", body, idem, cfg } = {}) {
    const c = cfg ?? (await this.cfg());
    if (!c.api_key) throw Object.assign(new Error("SUMI is not set up: add the API key in Settings → Integrations → SUMI"), { status: 422 });
    const base = String(c.base_url || SUMI_API).replace(/\/+$/, "");
    const headers = { "x-api-key": String(c.api_key).trim(), accept: "application/json",
      ...(body ? { "content-type": "application/json" } : {}),
      ...(method !== "GET" ? { "idempotency-key": idem ?? randomUUID() } : {}),
      ...(c.workspace_id ? { "x-workspace-id": c.workspace_id } : {}) };
    for (let attempt = 0; ; attempt++) {
      const r = await fetch(`${base}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000) });
      const text = await r.text();
      let j; try { j = JSON.parse(text); } catch { j = { error: { detail: text.slice(0, 200) } }; }
      // 409 (same action still running), 429 (rate) and 503 (busy) are worth one more try; the
      // Idempotency-Key makes the retry safe: it never places a second call.
      if ([409, 429, 503].includes(r.status) && attempt < 2 && j.error?.code !== "channel_concurrency_limit" && j.error?.code !== "window_limit") {
        await new Promise((res) => setTimeout(res, Math.min(5, Number(r.headers.get("retry-after") ?? 1)) * 1000));
        continue;
      }
      if (!r.ok || j.error) {
        const e = j.error ?? {};
        const why = { 401: "the API key was not accepted", 403: "the API key lacks the permission for this", 404: "not found in this workspace" }[r.status];
        throw Object.assign(new Error(`SUMI: ${e.code === "channel_concurrency_limit" ? "all call lines are busy, try again when a call ends"
          : e.code === "window_limit" ? "today's call allowance is used up" : why ?? e.detail ?? e.title ?? `HTTP ${r.status}`}`), { status: r.status >= 500 ? 502 : r.status, code: e.code });
      }
      return j.data ?? j;
    }
  }

  // ── Setup ──
  /** Checks a key (saved or typed) and lists the agents it can use. */
  async test(c) {
    const me = await this.api("/me", { cfg: c });
    const agents = await this.api("/agents?page=1&page_size=100", { cfg: c }).catch(() => []);
    return { ok: true, organisation: me.organization?.name ?? me.organisation?.name ?? me.org?.name ?? me.organization_name ?? null,
      workspace: me.workspace?.name ?? null, workspace_id: me.workspace_id ?? null, permissions: me.permissions ?? me.scopes ?? [],
      agents: (Array.isArray(agents) ? agents : agents.items ?? [])
        .filter((a) => !a.status || a.status === "active")
        .map((a) => ({ id: a.id, name: a.display_name ?? a.name ?? a.persona_name ?? a.id, kind: a.type ?? a.kind ?? a.config?.channel?.source ?? null, language: a.language ?? null,
          variables: (a.variables ?? []).map((v) => v.name ?? v).filter(Boolean) }))
        .sort((x, y) => String(x.name).localeCompare(String(y.name))) };
  }

  /** Registers this platform's webhook at SUMI (needs a public https address). */
  async registerWebhook(publicUrl) {
    if (!/^https:\/\//.test(publicUrl ?? "")) throw Object.assign(new Error("SUMI can only send results to a public https address (set BRAIN_PUBLIC_URL). Without one, the platform checks open calls every 20 seconds instead."), { status: 422 });
    const c = await this.cfg();
    const url = `${String(publicUrl).replace(/\/+$/, "")}/channels/sumi`;
    if (c.webhook_id) await this.api(`/webhook-endpoints/${c.webhook_id}`, { method: "DELETE" }).catch(() => {});
    const w = await this.api("/webhook-endpoints", { method: "POST", body: { url, events: ["conversation.*"] } });
    await this.ctx.settings.save("sumi", { ...c, webhook_id: w.id, secret: w.secret, webhook_url: url }, "sumi");
    return { ok: true, url };
  }

  /** Signed webhook check: HMAC-SHA256 over "{timestamp}.{raw body}", at most 5 minutes old. */
  async verify(raw, headers) {
    const { secret } = await this.cfg();
    if (!secret) return false;
    const ts = String(headers["x-webhook-timestamp"] ?? "");
    if (!ts || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
    const sig = String(headers["x-webhook-signature-v2"] ?? headers["x-webhook-signature"] ?? "");
    const expected = "sha256=" + createHmac("sha256", secret).update(`${ts}.${raw ?? ""}`).digest("hex");
    const a = Buffer.from(expected), b = Buffer.from(sig);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  // ── Talking to people ──
  async variablesOf(agentId) {
    if (this.agentVars.has(agentId)) return this.agentVars.get(agentId);
    const a = await this.api(`/agents/${encodeURIComponent(agentId)}`).catch(() => ({}));
    const names = (a.variables ?? a.config?.expected_variables ?? a.config?.variables ?? []).map((v) => v.name ?? v.key ?? v).filter(Boolean);
    this.agentVars.set(agentId, names);
    return names;
  }

  /** Phones a person through the SUMI call agent. Returns the conversation id. */
  async call({ phone, name, message, language, event_id, followup_id, worker, from, wait_id, question, answers, code, purpose, agent: choice, thread_id }) {
    const c = await this.cfg();
    const number = e164(phone, c.country_code || "91");
    if (!number) throw Object.assign(new Error(`SUMI needs a phone number for ${name ?? "this person"} (+91…)`), { status: 422 });
    // The worker's own SUMI agent (in the person's language if it has one), else the shared agent.
    const ag = (await this.ctx.sumiAgents?.resolve(worker, "call", language, choice)) ?? (c.agent_id ? { agent_id: c.agent_id, managed: false } : null);
    if (!ag) throw Object.assign(new Error("No SUMI call agent: make one for this worker (Edit worker → SUMI) or pick the shared agent in Settings → Integrations → SUMI"), { status: 422 });
    // An agent made by the platform is checked once for a working calling line before its first call.
    if (ag.managed !== false && ag.agent_id !== c.agent_id) await this.ctx.sumiAgents?.ensureLine(ag.agent_id).catch(() => null);
    const x = { name, message, language, event_id, followup_id, from, phone: number, question, answers, code, purpose, ...(await this.who(worker)) };
    const variables = this.ctx.sumiAgents ? await this.ctx.sumiAgents.variables(ag, x) : fillVariables(await this.variablesOf(ag.agent_id), x);
    const conv = await this.api("/conversations", { method: "POST", body: { agent_id: ag.agent_id, phone_number: number, ...(Object.keys(variables).length ? { variables } : {}) } });
    await this.track(conv.id, { channel: "call", person: name ?? number, followup_id, event_id, worker, message: question ? `${message ?? ""} ${question}`.trim() : message, wait_id, agent_id: ag.agent_id, thread_id });
    return { id: conv.id, status: conv.status ?? "dispatched" };
  }

  /**
   * WhatsApp, SMS, email or RCS through the endpoint the router chose: one of SUMI's channel agents
   * (a conversation started by that agent) or its omni agent (a case; SUMI picks the channel).
   */
  async message({ channel, phone, email, name, message, language, event_id, followup_id, worker, wait_id, via, thread_id }) {
    const c = await this.cfg();
    if (!via?.agent_id) throw Object.assign(new Error("SUMI message needs an endpoint (Settings → Channels and routing)"), { status: 422 });
    const to = channel === "email" ? email : e164(phone, c.country_code || "91");
    if (!to) throw Object.assign(new Error(`${name ?? "This person"} has no ${channel === "email" ? "email" : "phone number"} for SUMI`), { status: 422 });
    const x = { name, message, language, event_id, followup_id, phone: to, ...(await this.who(worker)) };
    if (via.kind === "agent") {
      const row = (await this.ctx.db.query(`SELECT * FROM sumi_agents WHERE agent_id=$1 LIMIT 1`, [via.agent_id]).catch(() => ({ rows: [] }))).rows[0];
      const variables = await this.ctx.sumiAgents.variables(row ?? { agent_id: via.agent_id, managed: true }, x);
      const conv = await this.api("/conversations", { method: "POST", body: { agent_id: via.agent_id, phone_number: to, ...(channel === "email" ? { email: to } : {}), ...(Object.keys(variables).length ? { variables } : {}) } });
      await this.track(conv.id, { channel, person: name ?? to, followup_id, event_id, worker, message, wait_id, agent_id: via.agent_id, thread_id });
      return { id: conv.id, status: conv.status ?? "dispatched" };
    }
    const customer = channel === "email" ? { email: to } : { phone: to };
    const r = await this.api(`/omni-agents/${encodeURIComponent(via.agent_id)}/cases`, { method: "POST",
      body: { customer, variables: { name: name ?? "", message, language: language ?? "", ...(await this.who(worker)) }, payload: { channel, message, event_id, followup_id }, ...(followup_id ? { case_key: `${followup_id}-${Date.now()}` } : {}) } });
    const id = r.id ?? r.case_id;
    await this.track(id, { channel, person: name ?? to, followup_id, event_id, worker, message, omni: true, wait_id, thread_id });
    return { id, status: r.status ?? "open" };
  }

  async track(id, x) {
    if (!id) return;
    await this.ctx.db.query(`INSERT INTO sumi_conversations (id, channel, person, followup_id, event_id, worker_id, message, omni, wait_id, agent_id, thread_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (id) DO NOTHING`, [id, x.channel, x.person, x.followup_id ?? null, x.event_id ?? null, x.worker ?? null, x.message ?? null, !!x.omni, x.wait_id ?? null, x.agent_id ?? null, x.thread_id ?? null]);
    await activity(this.ctx.db, x.worker ?? null, "sumi", `SUMI ${x.channel} to ${x.person}`, { conversation_id: id, followup_id: x.followup_id ?? null });
  }

  /** Status, transcript and the fields SUMI pulled out of the call. */
  async conversation(id) {
    const conv = await this.api(`/conversations/${encodeURIComponent(id)}`);
    const transcript = await this.api(`/conversations/${encodeURIComponent(id)}/transcript`).catch(() => null);
    const extraction = await this.api(`/conversations/${encodeURIComponent(id)}/extraction`).catch(() => null);
    const lines = (Array.isArray(transcript) ? transcript : transcript?.segments ?? []).map((s) => `${s.speaker ?? s.role ?? "?"}: ${s.text ?? s.content ?? ""}`);
    return { id, status: conv.status, outcome: conv.outcome ?? null, duration_s: conv.duration_seconds ?? conv.duration ?? null,
      summary: conv.summary ?? extraction?.summary ?? null, extracted: extraction?.fields ?? extraction?.data ?? extraction ?? null, transcript: lines.slice(-40).join("\n") };
  }

  /** A call or case ended: write it down and hand the result to the follow-up that started it. */
  async finished(id, ev = {}) {
    const row = (await this.ctx.db.query(`UPDATE sumi_conversations SET status=$2, done_at=now() WHERE id=$1 AND done_at IS NULL RETURNING *`, [id, ev.status ?? "ended"])).rows[0];
    if (!row) return null; // unknown, or already handled (webhooks can repeat)
    let info = { status: ev.status, outcome: ev.outcome };
    if (!row.omni) info = await this.conversation(id).catch(() => info);
    // SUMI writes its notes (the fields it pulls out) shortly after a call ends. For an answered call, look
    // again on the next check, for up to 10 minutes, so a person's answer is not missed.
    const failedCall = /fail|no[_-]?answer|busy|reject|error|cancel/i.test(`${info.status} ${info.outcome ?? ""}`);
    if (!row.omni && !failedCall && /pending|processing|running/i.test(String(info.extracted?.status ?? "")) && Date.now() - new Date(row.created_at).getTime() < 10 * 60000) {
      await this.ctx.db.query(`UPDATE sumi_conversations SET status='notes pending', done_at=NULL WHERE id=$1`, [id]);
      return { id, waiting: "notes" };
    }
    const said = info.summary ?? (info.extracted && typeof info.extracted === "object" ? JSON.stringify(info.extracted).slice(0, 400) : null) ?? info.transcript?.slice(-400) ?? null;
    await this.ctx.db.query(`UPDATE sumi_conversations SET result=$2 WHERE id=$1`, [id, JSON.stringify(info)]);
    const outcome = /fail|no[_-]?answer|busy|reject|error|cancel/i.test(`${info.status} ${info.outcome ?? ""}`) ? (info.outcome ?? info.status ?? "failed") : (info.outcome ?? "answered");
    // A call that asked a worker's question: the answer settles that question (and carries its job on).
    if (row.wait_id) { await this.ctx.desk?.fromSumi(row.wait_id, info, row); return { id, outcome, wait: row.wait_id }; }
    await this.ctx.runner.followupResult({ followup_id: row.followup_id, conversation_id: id, channel: row.channel, outcome, summary: said, person: row.person, event_id: row.event_id });
    if (row.thread_id) await this.reportToChat(row, info, outcome, said).catch((e) => activity(this.ctx.db, row.worker_id, "sumi", `Call result could not be put in the chat: ${e.message}`));
    return { id, outcome };
  }

  /** A call or message asked for in a chat: its result goes back to that chat by itself; the worker says what came of it. */
  async reportToChat(row, info, outcome, said) {
    const t = (await this.ctx.db.query(`SELECT * FROM brain_threads WHERE id=$1`, [row.thread_id])).rows[0];
    if (!t) return;
    const lines = String(info.transcript ?? "").split("\n").filter(Boolean).slice(-8).join("\n");
    const failed = /fail|no[_-]?answer|busy|reject|error|cancel/i.test(`${info.status} ${outcome}`);
    const text = `(result) The ${row.channel === "call" ? "call" : row.channel} to ${row.person} (${row.id}) ${failed ? `did not go through: ${outcome}` : `ended (${outcome})`}.` +
      `${said ? ` Summary: ${said}` : ""}${info.extracted && typeof info.extracted === "object" ? ` Noted: ${JSON.stringify(info.extracted).slice(0, 400)}` : ""}${lines ? `\nLast lines:\n${lines}` : ""}\n` +
      (failed && /\b(484|404|486|403|503)\b|sip|carrier/i.test(`${outcome} ${said ?? ""} ${info.status ?? ""}`)
        ? `This is SUMI's calling line refusing the call, not a wrong number: the platform sent the number in full international form. Do not change the person's number or call again the same way. Offer WhatsApp or SMS now, and say an admin should check the calling number (phone line) of the SUMI agent in the SUMI console.\n`
        : "") +
      `Tell the user in one or two short sentences what ${row.person} said (or that the call did not go through, and offer to try again or message them). Do not invent anything that is not above.`;
    const model = await this.ctx.settings.modelFor(await this.ctx.agent.worker(t.worker_id)).catch(() => null);
    if (!model || model.provider === "offline") {
      await this.ctx.agent.save(t.id, "assistant", [{ type: "text", text: `${row.person}: ${failed ? `the ${row.channel} did not go through (${outcome})` : `${outcome}${said ? `. ${said}` : ""}`}` }], "platform");
    } else {
      const out = await this.ctx.agent.run({ workerId: t.worker_id, text, threadId: t.id, channel: t.channel === "app" ? "app" : t.channel, externalId: t.external_id ?? undefined, author: "sumi" });
      // A chat on WhatsApp or Telegram gets the answer there too.
      if (["whatsapp", "telegram"].includes(t.channel) && t.external_id && out?.text) await this.ctx.channels.send({ channel: t.channel, to: t.external_id, text: out.text }).catch(() => {});
    }
    this.ctx.live?.push({ kind: "thread", worker: t.worker_id, thread_id: t.id });
  }

  /** One SUMI webhook event (already verified). */
  async onEvent(e) {
    const c = e.data?.conversation ?? {};
    const id = c.id ?? e.data?.case?.id;
    if (!id) return { ignored: true };
    if (e.type === "conversation.ended" || e.type === "conversation.failed") return (await this.finished(id, { status: c.status ?? (e.type.endsWith("failed") ? "failed" : "completed"), outcome: c.outcome })) ?? { duplicate: true };
    await this.ctx.db.query(`UPDATE sumi_conversations SET status=$2 WHERE id=$1 AND done_at IS NULL`, [id, e.type.split(".").pop()]);
    return { ok: true };
  }

  /** Without a webhook: look at open calls (younger than 3 hours) and pick up the finished ones. */
  async tick() {
    if (!(await this.ready()) || (await this.cfg()).webhook_id) return 0;
    const open = (await this.ctx.db.query(`SELECT id FROM sumi_conversations WHERE done_at IS NULL AND NOT omni AND created_at > now() - interval '3 hours' ORDER BY created_at LIMIT 20`)).rows;
    let n = 0;
    for (const { id } of open) {
      const conv = await this.api(`/conversations/${encodeURIComponent(id)}`).catch(() => null);
      if (conv && (DONE.test(String(conv.status ?? "")) || conv.ended_at)) { await this.finished(id, { status: conv.status, outcome: conv.outcome }); n++; }
    }
    return n;
  }

  /** What the Integrations card shows. */
  async status() {
    const c = await this.cfg();
    const counts = (await this.ctx.db.query(`SELECT count(*) FILTER (WHERE created_at > now() - interval '24 hours')::int today, count(*) FILTER (WHERE done_at IS NULL AND created_at > now() - interval '3 hours')::int open FROM sumi_conversations`)).rows[0];
    return { configured: !!c.api_key, ready: await this.ready(), agent_id: c.agent_id ?? null, agent_name: c.agent_name ?? null, omni_agent_id: c.omni_agent_id ?? null,
      results: c.webhook_id ? "webhook" : "polling", webhook_url: c.webhook_url ?? null, last_24h: counts.today, open: counts.open };
  }
}

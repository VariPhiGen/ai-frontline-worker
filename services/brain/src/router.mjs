// Channels and routing: integrations are connected once; each brings endpoints (a SUMI agent, a WhatsApp
// number, a Telegram bot, the platform's PA voice). One routing table says which endpoints carry each
// channel, language, purpose, zone or worker, in order, with fallbacks. Workers and workflow steps ask for
// a channel; the router picks the endpoint and passes the worker's identity along as data.
//
// A new integration = a connector here: a manifest (what it is, its channels, capabilities) and an adapter
// (endpoints(), send()). Nothing in workers, workflows or the Edit worker screen changes.
import { activity } from "./db.mjs";
import nodemailer from "nodemailer";

const digits = (x) => String(x ?? "").replace(/[^\d]/g, "");
/** The number with the site's country code, digits only (Gupshup and SMS gateways take 91XXXXXXXXXX). */
const intl = (x, cc = "91") => { const d = digits(x); return d.length === 10 ? cc + d : d; };

/** Built-in connectors. `endpoints()` lists what each can deliver through; `send()` delivers one message or call. */
export function connectors(ctx) {
  const ch = () => ctx.channels;
  return {
    whatsapp_cloud: {
      name: "WhatsApp Cloud (Meta)", channels: ["whatsapp"], capabilities: ["send", "ask_buttons", "receive"],
      async ready() { const c = (await ctx.settings.get()).channels.whatsapp; return !!(c.token && c.phone_id); },
      async endpoints() { return (await this.ready()) ? [{ id: "whatsapp_cloud:main", vendor_id: "main", name: "WhatsApp business number", channels: ["whatsapp"], kind: "number" }] : []; },
      async send({ person, to, text }) {
        const number = String(person?.whatsapp || person?.phone || to || "").replace(/[^\d]/g, "");
        if (number.length < 8) throw Object.assign(new Error(`${person?.name ?? to} has no WhatsApp number`), { skip: true });
        const ids = [];
        for (let i = 0; i < text.length || i === 0; i += 4000) ids.push(await ch().whatsapp(number, text.slice(i, i + 4000)));
        return { sent: true, via: "whatsapp", to: number, message_ids: ids };
      }
    },
    telegram: {
      name: "Telegram bot", channels: ["telegram"], capabilities: ["send", "ask_buttons", "receive"],
      async ready() { return !!(await ctx.settings.get()).channels.telegram.token; },
      async endpoints() { return (await this.ready()) ? [{ id: "telegram:bot", vendor_id: "bot", name: "Telegram bot", channels: ["telegram"], kind: "bot" }] : []; },
      async send({ person, to, text }) {
        const chatId = person?.telegram ?? await ch().resolve("telegram", to).catch(() => null);
        if (!chatId) throw Object.assign(new Error(`${person?.name ?? to} has no Telegram chat`), { skip: true });
        for (let i = 0; i < text.length || i === 0; i += 3900) await ch().telegram("sendMessage", { chat_id: chatId, text: text.slice(i, i + 3900) });
        return { sent: true, via: "telegram", to: chatId };
      }
    },
    sumi: {
      name: "SUMI", channels: ["call", "whatsapp", "sms", "email", "rcs"], capabilities: ["send", "call", "receive", "transcript", "provision_agent", "list_endpoints"],
      async ready() { return !!(await ctx.sumi?.ready().catch(() => false)); },
      async endpoints() {
        if (!(await this.ready())) return [];
        const c = await ctx.sumi.cfg();
        const out = [];
        const TYPES = { voice_agent: ["call"], whatsapp_agent: ["whatsapp"], sms_agent: ["sms"], email_agent: ["email"], rcs_agent: ["rcs"], whatsapp_bot: ["whatsapp"], sms_bot: ["sms"], rcs_bot: ["rcs"] };
        const list = await ctx.sumi.api("/agents?page=1&page_size=100").catch(() => []);
        for (const a of Array.isArray(list) ? list : list.items ?? list.agents ?? []) {
          const chans = TYPES[a.type ?? "voice_agent"]; if (!chans) continue;
          out.push({ id: `sumi:${a.id}`, vendor_id: a.id, name: a.display_name ?? a.name ?? a.id, channels: chans, kind: "agent",
            languages: (a.languages ?? (a.language ? [a.language] : [])).map((l) => String(l).slice(0, 2)), status: a.live_version != null || a.status === "published" ? "live" : "draft" });
        }
        if (c.agent_id && !out.some((e) => e.vendor_id === c.agent_id)) out.push({ id: `sumi:${c.agent_id}`, vendor_id: c.agent_id, name: c.agent_name || "SUMI call agent", channels: ["call"], kind: "agent", status: "live" });
        if (c.omni_agent_id) out.push({ id: `sumi-omni:${c.omni_agent_id}`, vendor_id: c.omni_agent_id, name: "SUMI omni agent", channels: ["whatsapp", "email", "sms"], kind: "omni", status: "live" });
        return out;
      },
      async send({ endpoint, channel, person, to, text, language, event_id, followup_id, worker, from, wait_id, question, answers, code, purpose, thread_id }) {
        const phone = channel === "whatsapp" ? (person?.whatsapp || person?.phone) : (person?.phone || person?.whatsapp);
        const x = { name: person?.name ?? (/^[-+\d\s]+$/.test(String(to)) ? undefined : String(to)), phone: phone ?? (/^[-+\d\s]+$/.test(String(to)) ? String(to) : undefined),
          email: person?.email ?? (channel === "email" ? String(to) : undefined), message: text, language: language ?? person?.language ?? "hi",
          event_id, followup_id, worker, from: from?.name, wait_id, question, answers, code, purpose, thread_id };
        if (channel === "email" ? !x.email : !x.phone) throw Object.assign(new Error(`${person?.name ?? to} has no ${channel === "email" ? "email" : "phone number"}`), { skip: true });
        const r = channel === "call" ? await ctx.sumi.call({ ...x, agent: endpoint.vendor_id })
          : await ctx.sumi.message({ ...x, channel, via: { kind: endpoint.kind === "omni" ? "omni" : "agent", agent_id: endpoint.vendor_id } });
        return { sent: true, via: `sumi:${channel}`, to: person?.name ?? to, conversation_id: r.id };
      },
      /** Makes a shared agent in SUMI from the platform's template (one per channel and language serves every worker). */
      async provision({ channel = "call", language = "*", persona, gender, by }) {
        return ctx.sumiAgents.create("*", { channel, language, persona, gender, by });
      }
    },
    // ── Connectors added by settings alone: each lists its fields; the app draws the form from them ──
    slack: {
      name: "Slack", channels: ["slack"], capabilities: ["send"],
      fields: [{ key: "token", label: "Bot token (xoxb-…)", secret: true, required: true }, { key: "default_channel", label: "Default channel, e.g. #plant-ops" }],
      help: "Create a Slack app, add the chat:write and users:read.email scopes, install it, and paste its bot token. People are reached by their email in People, or a channel like #ops.",
      cfg: async () => (await ctx.settings.get()).channels.slack ?? {},
      async ready() { return !!(await this.cfg()).token; },
      async endpoints() { return (await this.ready()) ? [{ id: "slack:bot", vendor_id: "bot", name: "Slack bot", channels: ["slack"], kind: "bot" }] : []; },
      async api(method, body) {
        const c = await this.cfg();
        const r = await fetch(`${process.env.SLACK_API_BASE || "https://slack.com/api"}/${method}`, { method: "POST", headers: { authorization: `Bearer ${c.token}`, "content-type": "application/json; charset=utf-8" }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
        const d = await r.json().catch(() => ({}));
        if (!d.ok) throw new Error(`Slack ${method}: ${d.error ?? r.status}`);
        return d;
      },
      async send({ person, to, text }) {
        const c = await this.cfg();
        let target = person?.slack || (/^[#@CUG]/.test(String(to ?? "")) ? String(to) : null);
        if (!target && person?.email) target = (await this.api("users.lookupByEmail", { email: person.email }).catch(() => null))?.user?.id;
        target ||= c.default_channel;
        if (!target) throw Object.assign(new Error(`${person?.name ?? to} has no Slack account (add their email in People)`), { skip: true });
        const d = await this.api("chat.postMessage", { channel: target, text: person && target === c.default_channel ? `${person.name}: ${text}` : text });
        return { sent: true, via: "slack", to: target, message_ids: [d.ts] };
      }
    },
    teams: {
      name: "Microsoft Teams", channels: ["teams"], capabilities: ["send"],
      fields: [{ key: "webhooks", label: "Channel webhooks, one per line: name = URL", type: "lines", secret: true, required: true }],
      help: "In a Teams channel, add a Workflows (or Incoming Webhook) connection that posts to the channel, and paste its URL. Messages for a person are posted in the channel with their name.",
      cfg: async () => (await ctx.settings.get()).channels.teams ?? {},
      hooks: async function () { return String((await this.cfg()).webhooks ?? "").split("\n").map((l) => l.split("=")).filter((p) => p.length >= 2 && p[0].trim()).map(([n, ...u]) => ({ name: n.trim(), url: u.join("=").trim() })).filter((h) => /^https:\/\//.test(h.url) || /^http:\/\/(127\.0\.0\.1|localhost)/.test(h.url)); },
      async ready() { return (await this.hooks()).length > 0; },
      async endpoints() { return (await this.hooks()).map((h) => ({ id: `teams:${h.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`, vendor_id: h.name, name: `Teams · ${h.name}`, channels: ["teams"], kind: "channel" })); },
      async send({ endpoint, person, to, text }) {
        const h = (await this.hooks()).find((x) => x.name === endpoint.vendor_id);
        if (!h) throw new Error(`Teams channel ${endpoint.vendor_id} is not set up`);
        const body = { type: "message", attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", content: { type: "AdaptiveCard", $schema: "http://adaptivecards.io/schemas/adaptive-card.json", version: "1.4",
          body: [...(person || to ? [{ type: "TextBlock", text: `For ${person?.name ?? to}`, weight: "Bolder", wrap: true }] : []), { type: "TextBlock", text, wrap: true }] } }] };
        const r = await fetch(h.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
        if (!r.ok) throw new Error(`Teams ${r.status}: ${(await r.text()).slice(0, 200)}`);
        return { sent: true, via: "teams", to: h.name };
      }
    },
    smtp: {
      name: "Email (SMTP)", channels: ["email"], capabilities: ["send"],
      fields: [{ key: "host", label: "SMTP server", required: true }, { key: "port", label: "Port (587 or 465)" }, { key: "user", label: "User" }, { key: "password", label: "Password", secret: true },
        { key: "from", label: "From address, e.g. AI Worker <ops@company.com>", required: true }],
      help: "Any mail server: Microsoft 365 (smtp.office365.com, 587), Google Workspace (smtp.gmail.com, 465, app password), Zoho, or the site's own.",
      cfg: async () => (await ctx.settings.get()).channels.smtp ?? {},
      async ready() { const c = await this.cfg(); return !!(c.host && c.from); },
      async endpoints() { const c = await this.cfg(); return (await this.ready()) ? [{ id: "smtp:main", vendor_id: "main", name: `Email from ${c.from}`, channels: ["email"], kind: "mailbox" }] : []; },
      async send({ person, to, text, worker, from, event_id }) {
        const c = await this.cfg();
        const addr = person?.email ?? (/@/.test(String(to)) ? String(to) : null);
        if (!addr) throw Object.assign(new Error(`${person?.name ?? to} has no email in People`), { skip: true });
        const port = Number(c.port || 587);
        const mail = nodemailer.createTransport({ host: c.host, port, secure: port === 465, auth: c.user ? { user: c.user, pass: c.password } : undefined, connectionTimeout: 15000 });
        const subject = `${from?.name ?? worker ?? "AI Frontline Worker"}${event_id ? ` · ${event_id}` : ""}: ${text.split(/[.\n]/)[0].slice(0, 70)}`;
        const r = await mail.sendMail({ from: c.from, to: addr, subject, text });
        return { sent: true, via: "email", to: addr, message_ids: [r.messageId] };
      }
    },
    gupshup: {
      name: "Gupshup (WhatsApp and SMS)", channels: ["whatsapp", "sms"], capabilities: ["send"],
      fields: [{ key: "api_key", label: "WhatsApp: API key", secret: true }, { key: "source", label: "WhatsApp: business number (91…)" }, { key: "app_name", label: "WhatsApp: app name" },
        { key: "secret", label: "Replies: webhook key (set the callback URL in Gupshup to https://<domain>/channels/gupshup?key=…)", secret: true },
        { key: "sms_userid", label: "SMS: Enterprise user ID" }, { key: "password", label: "SMS: password", secret: true }, { key: "sms_entity_id", label: "SMS: DLT entity ID (optional)" }],
      help: "WhatsApp through your Gupshup app (messages outside 24 hours of the person's last reply need an approved template), SMS through Gupshup Enterprise with DLT templates.",
      cfg: async () => (await ctx.settings.get()).channels.gupshup ?? {},
      async ready() { const c = await this.cfg(); return !!((c.api_key && c.source) || (c.sms_userid && c.password)); },
      async endpoints() {
        const c = await this.cfg(), out = [];
        if (c.api_key && c.source) out.push({ id: "gupshup:whatsapp", vendor_id: "whatsapp", name: `Gupshup WhatsApp ${c.source}`, channels: ["whatsapp"], kind: "number" });
        if (c.sms_userid && c.password) out.push({ id: "gupshup:sms", vendor_id: "sms", name: "Gupshup SMS", channels: ["sms"], kind: "sender" });
        return out;
      },
      async send({ endpoint, person, to, text }) {
        const c = await this.cfg();
        const cc = (await ctx.sumi?.cfg().catch(() => ({})))?.country_code || "91";
        const number = intl(endpoint.vendor_id === "whatsapp" ? (person?.whatsapp || person?.phone || to) : (person?.phone || person?.whatsapp || to), cc);
        if (number.length < 10) throw Object.assign(new Error(`${person?.name ?? to} has no mobile number`), { skip: true });
        if (endpoint.vendor_id === "whatsapp") {
          const form = new URLSearchParams({ channel: "whatsapp", source: digits(c.source), destination: number, "src.name": c.app_name ?? "", message: JSON.stringify({ type: "text", text }) });
          const r = await fetch(`${process.env.GUPSHUP_API_BASE || "https://api.gupshup.io"}/wa/api/v1/msg`, { method: "POST", headers: { apikey: c.api_key, "content-type": "application/x-www-form-urlencoded" }, body: form, signal: AbortSignal.timeout(15000) });
          const d = await r.json().catch(() => ({}));
          if (!r.ok || d.status === "error") throw new Error(`Gupshup WhatsApp ${r.status}: ${d.message ?? JSON.stringify(d).slice(0, 160)}`);
          return { sent: true, via: "gupshup:whatsapp", to: number, message_ids: [d.messageId] };
        }
        const q = new URLSearchParams({ method: "SendMessage", send_to: number, msg: text.slice(0, 900), msg_type: "TEXT", userid: c.sms_userid, auth_scheme: "plain", password: c.password, v: "1.1", format: "text", ...(c.sms_entity_id ? { principalEntityId: c.sms_entity_id } : {}) });
        const r = await fetch(`${process.env.GUPSHUP_SMS_BASE || "https://enterprise.smsgupshup.com"}/GatewayAPI/rest?${q}`, { signal: AbortSignal.timeout(15000) });
        const t = (await r.text()).trim();
        if (!r.ok || !/^success/i.test(t)) throw new Error(`Gupshup SMS: ${t.slice(0, 160)}`);
        return { sent: true, via: "gupshup:sms", to: number, message_ids: [t.split("|")[2]?.trim()] };
      }
    },
    voice: {
      name: "Platform voice", channels: ["pa"], capabilities: ["send"],
      async ready() { return ((await ctx.settings.get()).voice ?? {}).enabled !== false; },
      async endpoints() { return (await this.ready()) ? [{ id: "voice:pa", vendor_id: "pa", name: "PA announcements (platform voice)", channels: ["pa"], kind: "speaker" }] : []; },
      async send({ text, language, zone, worker }) {
        const r = await ctx.voice.announce({ text, language, zone, worker });
        return { sent: r.played || !!r.audio_url, via: "voice:pa", note: r.note, audio_url: r.audio_url };
      }
    }
  };
}

export const CHANNEL_LABELS = { call: "Phone call", whatsapp: "WhatsApp", telegram: "Telegram", sms: "SMS", email: "Email", rcs: "RCS", slack: "Slack", teams: "Microsoft Teams", pa: "PA announcement" };

export class Router {
  constructor(ctx) { this.ctx = ctx; this.connectors = connectors(ctx); }
  get db() { return this.ctx.db; }

  /** Saves a connector's own settings (the fields it lists), then refreshes endpoints and default routes. */
  async connect(id, values, by) {
    const c = this.connectors[id];
    if (!c?.fields) throw Object.assign(new Error("This integration is set up in Settings → Integrations"), { status: 422 });
    const keep = Object.fromEntries(c.fields.map((f) => [f.key, values?.[f.key] ?? ""]));
    const cur = (await this.ctx.settings.get()).channels;
    await this.ctx.settings.save("channels", { ...cur, [id]: keep }, by);
    await activity(this.db, null, "channels", `${c.name} ${(await c.ready().catch(() => false)) ? "connected" : "settings saved"}${by ? ` by ${by}` : ""}`);
    await this.sync();
    return this.overview();
  }

  // ── Endpoints ──
  /** Refreshes the endpoint list from every connected integration. Endpoints that disappear are marked gone. */
  async sync() {
    const seen = [];
    for (const [cid, c] of Object.entries(this.connectors)) {
      let eps = [];
      try { eps = await c.endpoints(); } catch (e) { await activity(this.db, null, "channels", `${c.name}: could not list endpoints (${e.message})`); continue; }
      for (const e of eps) {
        seen.push(e.id);
        await this.db.query(`INSERT INTO channel_endpoints (id, connector, vendor_id, name, channels, languages, kind, status, synced_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now())
          ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name, channels=EXCLUDED.channels, languages=EXCLUDED.languages, kind=EXCLUDED.kind, status=EXCLUDED.status, synced_at=now()`,
          [e.id, cid, e.vendor_id, e.name, e.channels, e.languages ?? [], e.kind ?? null, e.status ?? "live"]);
      }
    }
    await this.db.query(`UPDATE channel_endpoints SET status='gone' WHERE NOT (id = ANY($1)) AND status <> 'gone' AND synced_at IS NOT NULL`, [seen]);
    const eps = await this.endpoints();
    if (!this.seeding) { this.seeding = true; await this.defaults(eps).catch(() => {}).finally(() => { this.seeding = false; }); }
    return eps;
  }
  async endpoints() { return (await this.db.query(`SELECT * FROM channel_endpoints ORDER BY connector, name`)).rows; }

  // ── Routes ──
  async routes() { return (await this.db.query(`SELECT * FROM channel_routes ORDER BY channel, priority DESC, id`)).rows; }

  async setRoute(r, by) {
    if (!r.channel || !CHANNEL_LABELS[r.channel]) throw Object.assign(new Error(`channel must be one of ${Object.keys(CHANNEL_LABELS).join(", ")}`), { status: 422 });
    const eps = (r.endpoints ?? []).filter(Boolean);
    if (!eps.length) throw Object.assign(new Error("give at least one endpoint (Settings → Channels and routing lists them)"), { status: 422 });
    const known = new Set((await this.endpoints()).map((e) => e.id));
    const bad = eps.filter((e) => !known.has(e));
    if (bad.length) throw Object.assign(new Error(`unknown endpoint ${bad.join(", ")}: sync the integrations first`), { status: 422 });
    const v = [r.channel, r.language || null, r.purpose || null, r.zone || null, r.worker || null, eps, r.enabled !== false, by ?? null, r.note ?? null];
    const row = r.id
      ? (await this.db.query(`UPDATE channel_routes SET channel=$2, language=$3, purpose=$4, zone=$5, worker=$6, endpoints=$7, enabled=$8, updated_by=$9, note=$10, updated_at=now() WHERE id=$1 RETURNING *`, [r.id, ...v])).rows[0]
      : (await this.db.query(`INSERT INTO channel_routes (channel, language, purpose, zone, worker, endpoints, enabled, updated_by, note)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
          ON CONFLICT (channel, (coalesce(language,'')), (coalesce(purpose,'')), (coalesce(zone,'')), (coalesce(worker,''))) DO UPDATE SET endpoints=EXCLUDED.endpoints, enabled=EXCLUDED.enabled, updated_by=EXCLUDED.updated_by, note=EXCLUDED.note, updated_at=now()
          RETURNING *`, v)).rows[0];
    if (!row) throw Object.assign(new Error("no such route"), { status: 404 });
    await activity(this.db, null, "channels", `Route ${describe(row)} → ${eps.join(" → ")}${by ? ` (by ${by})` : ""}`);
    return row;
  }
  async deleteRoute(id) { await this.db.query(`DELETE FROM channel_routes WHERE id=$1`, [id]); return { deleted: Number(id) }; }

  /**
   * A default rule for every channel something can carry and no rule covers yet: run after every sync, so a
   * newly connected integration is ready to use with no set-up. Rules people changed are never touched.
   */
  async defaults(eps) {
    const c = await this.ctx.sumi?.cfg().catch(() => ({})) ?? {};
    // A SUMI workspace holds many agents for other jobs (sales, support, collections). Only the agents chosen in
    // Settings → Integrations → SUMI and the ones the platform made or linked for workers carry the plant's calls and messages.
    const ours = new Set([c.agent_id, c.omni_agent_id, ...(await this.db.query(`SELECT agent_id FROM sumi_agents WHERE agent_id IS NOT NULL`).catch(() => ({ rows: [] }))).rows.map((r) => r.agent_id)].filter(Boolean));
    const usable = (e) => e.connector !== "sumi" || ours.has(e.vendor_id);
    const live = (pred) => eps.filter((e) => e.status !== "gone" && usable(e) && pred(e)).map((e) => e.id);
    const want = {
      whatsapp: [...live((e) => e.connector === "whatsapp_cloud"), ...live((e) => e.connector === "gupshup" && e.channels.includes("whatsapp")), ...live((e) => e.kind === "omni"), ...live((e) => e.connector === "sumi" && e.kind === "agent" && e.channels.includes("whatsapp"))],
      slack: live((e) => e.connector === "slack"), teams: live((e) => e.connector === "teams").slice(0, 1),
      telegram: live((e) => e.connector === "telegram"),
      call: [...live((e) => e.connector === "sumi" && e.vendor_id === c.agent_id), ...live((e) => e.connector === "sumi" && e.kind === "agent" && e.channels.includes("call") && e.vendor_id !== c.agent_id)],
      email: [...live((e) => e.connector === "smtp"), ...live((e) => e.kind === "omni"), ...live((e) => e.kind === "agent" && e.channels.includes("email"))],
      sms: [...live((e) => e.connector === "gupshup" && e.channels.includes("sms")), ...live((e) => e.kind === "omni"), ...live((e) => e.kind === "agent" && e.channels.includes("sms"))],
      rcs: live((e) => e.kind === "agent" && e.channels.includes("rcs")),
      pa: live((e) => e.connector === "voice")
    };
    const general = (await this.routes()).filter((r) => !r.language && !r.purpose && !r.zone && !r.worker);
    const have = new Set(general.map((r) => r.channel));
    const gone = new Set(eps.filter((e) => e.status === "gone").map((e) => e.id));
    let n = 0;
    for (const [channel, endpoints] of Object.entries(want)) if (endpoints.length && !have.has(channel)) { await this.setRoute({ channel, endpoints: [...new Set(endpoints)], note: "set up automatically" }, "platform"); n++; }
    // Rules the platform made itself follow what is connected: gone integrations drop out, newly connected ones join at the end.
    // Rules a person made or changed are left as they are.
    const byId = new Map(eps.map((e) => [e.id, e]));
    for (const r of general) {
      if (r.note !== "set up automatically" || !want[r.channel]) continue;
      const keep = r.endpoints.filter((id) => !gone.has(id) && (!byId.get(id) || usable(byId.get(id))));
      const next = [...new Set([...keep, ...want[r.channel]])];
      if (!next.length) { await this.deleteRoute(r.id).catch(() => {}); n++; continue; }
      if (JSON.stringify(next) !== JSON.stringify(r.endpoints)) { await this.setRoute({ ...r, endpoints: next }, "platform"); n++; }
    }
    // Endpoints a person never chose cannot fill an automatic rule; rules with none left go (the channel shows Set up).
    for (const r of general) {
      if (r.note === "set up automatically" && !want[r.channel]?.length && r.endpoints.every((id) => byId.get(id) && !usable(byId.get(id)))) { await this.deleteRoute(r.id).catch(() => {}); n++; }
    }
    return n;
  }

  /** At start: endpoints from what is connected, default rules, and each worker's own SUMI agents as its rules. */
  async seed() {
    let n = await this.defaults(await this.sync());
    const own = (await this.db.query(`SELECT * FROM sumi_agents WHERE worker_id <> '*' AND status IN ('published','linked')`).catch(() => ({ rows: [] }))).rows;
    for (const a of own) {
      const has = (await this.routes()).some((r) => r.worker === a.worker_id && r.channel === (a.kind === "omni" ? "whatsapp" : a.kind));
      if (!has) { await this.workerAgent({ worker: a.worker_id, kind: a.kind, language: a.language, agent_id: a.agent_id, name: a.agent_name }).catch(() => {}); n++; }
    }
    return n;
  }

  /** A worker's own agent (made or linked for it) becomes its route for that channel; null removes it. */
  async workerAgent({ worker, kind, language, agent_id, name }) {
    const channels = kind === "omni" ? ["whatsapp", "email"] : [kind];
    const lang = !language || language === "*" ? null : language;
    const who = worker === "*" ? null : worker; // "*" = the site's shared agent: the default rule for the channel
    for (const channel of channels) {
      const cur = (await this.routes()).find((r) => r.channel === channel && (r.worker ?? null) === who && (r.language ?? null) === lang && !r.purpose && !r.zone);
      if (!agent_id) { if (cur) await this.deleteRoute(cur.id); continue; }
      const id = `${kind === "omni" ? "sumi-omni" : "sumi"}:${agent_id}`;
      await this.db.query(`INSERT INTO channel_endpoints (id, connector, vendor_id, name, channels, kind, status, synced_at) VALUES ($1,'sumi',$2,$3,$4,$5,'live',now())
        ON CONFLICT (id) DO UPDATE SET status='live', name=EXCLUDED.name`, [id, agent_id, name ?? agent_id, channels, kind === "omni" ? "omni" : "agent"]);
      const fallback = (who ? (await this.plan({ channel, language: lang, shared: true })).endpoints.map((e) => e.id) : cur?.endpoints ?? []).filter((x) => x !== id);
      await this.setRoute({ id: cur?.id, channel, worker: who, language: lang, endpoints: [id, ...fallback], note: who ? "worker's own agent" : "shared agent" }, "platform");
    }
  }

  // ── Picking ──
  /** The routes that apply, most specific first, and the endpoints to try in order. */
  async plan({ channel, language, purpose, zone, worker, endpoint, shared = false }) {
    if (shared) worker = undefined; // "use the shared agent": the worker's own rules are skipped
    const lang = language ? String(language).slice(0, 2).toLowerCase() : null;
    const rows = (await this.routes()).filter((r) => r.enabled && r.channel === channel
      && (!r.language || r.language === lang) && (!r.purpose || r.purpose === purpose) && (!r.zone || r.zone === zone) && (!r.worker || r.worker === worker));
    const score = (r) => (r.worker ? 8 : 0) + (r.zone ? 4 : 0) + (r.purpose ? 2 : 0) + (r.language ? 1 : 0);
    rows.sort((a, b) => score(b) - score(a) || b.priority - a.priority);
    const all = new Map((await this.endpoints()).map((e) => [e.id, e]));
    const order = [];
    if (endpoint) order.push(endpoint);
    for (const r of rows) for (const e of r.endpoints) if (!order.includes(e)) order.push(e);
    const eps = order.map((id) => all.get(id)).filter((e) => e && e.status !== "gone");
    // Endpoints that look down go last.
    eps.sort((a, b) => (a.health === "down") - (b.health === "down"));
    return { channel, route: rows[0] ?? null, endpoints: eps };
  }

  /**
   * Delivers one message or call through the route for its channel, trying its endpoints in order.
   * Returns null only when nothing is connected that can carry the channel. Guardrails are applied by the caller.
   */
  async deliver(x) {
    const p = await this.plan({ channel: x.channel, language: x.language ?? x.person?.language, purpose: x.purpose, zone: x.zone ?? x.person?.zone, worker: x.worker, endpoint: x.endpoint, shared: x.shared });
    if (!p.endpoints.length) return null;
    const tried = [];
    for (const e of p.endpoints) {
      const c = this.connectors[e.connector];
      if (!c) continue;
      try {
        const r = await c.send({ ...x, endpoint: e });
        await this.record(x, e, "sent", r.conversation_id ?? r.message_ids?.[0] ?? null, null);
        if (tried.length) await activity(this.db, x.worker ?? null, "channels", `${CHANNEL_LABELS[x.channel] ?? x.channel} to ${x.person?.name ?? x.to}: ${tried.map((t) => `${t.name} refused (${t.why})`).join("; ")}; sent through ${e.name}`);
        return { ...r, endpoint: e.id };
      } catch (err) {
        tried.push({ name: e.name, why: err.message });
        await this.record(x, e, err.skip ? "skipped" : "failed", null, err.message);
        if (!err.skip) await this.db.query(`UPDATE channel_endpoints SET health='down', health_at=now(), health_note=$2 WHERE id=$1`, [e.id, err.message.slice(0, 300)]).catch(() => {});
        if (err.status === 429) throw err; // the guardrail limit: no point trying another endpoint
      }
    }
    throw Object.assign(new Error(`${CHANNEL_LABELS[x.channel] ?? x.channel} to ${x.person?.name ?? x.to} failed on every endpoint: ${tried.map((t) => `${t.name}: ${t.why}`).join("; ")}`), { status: 502 });
  }

  async record(x, e, status, vendorRef, reason) {
    await this.db.query(`INSERT INTO channel_deliveries (channel, endpoint, worker, person, event_id, status, vendor_ref, reason) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [x.channel, e.id, x.worker ?? null, x.person?.name ?? String(x.to ?? ""), x.event_id ?? null, status, vendorRef, reason]).catch(() => {});
    if (status === "sent") await this.db.query(`UPDATE channel_endpoints SET health='up', health_at=now(), health_note=NULL WHERE id=$1 AND health IS DISTINCT FROM 'up'`, [e.id]).catch(() => {});
  }

  // ── Automatic set-up: nobody fills routes by hand ──
  /** Can this channel be delivered now (a route with endpoints, or a built-in path such as the WhatsApp number)? */
  async covered(channel, language) { return (await this.plan({ channel, language })).endpoints.length > 0; }

  /** The channels (and languages) a workflow's steps need that nothing carries yet, and whether an integration can make an agent for them. */
  async needs(spec) {
    const want = [];
    for (const s of spec?.steps ?? []) {
      const lang = s.language ? String(s.language).slice(0, 2) : null;
      if (s.type === "talk") want.push({ channel: s.channel || "whatsapp", language: lang, step: s.id });
      if (s.type === "ask") for (const r of s.ladder ?? []) if (!["app", "colleague"].includes(r.channel)) want.push({ channel: r.channel, language: lang, step: s.id });
      if (s.type === "follow_up") for (const c of s.channels ?? [s.channel || "whatsapp"]) want.push({ channel: c, language: lang, step: s.id });
    }
    const out = [], seen = new Set();
    for (const w of want) {
      const k = `${w.channel}:${w.language ?? ""}`;
      if (seen.has(k) || !CHANNEL_LABELS[w.channel]) continue; seen.add(k);
      if (await this.covered(w.channel, w.language)) continue;
      const maker = await this.maker(w.channel);
      out.push({ ...w, can_make: !!maker, by: maker ? this.connectors[maker].name : null });
    }
    return out;
  }

  /** A connected integration that can make an agent for this channel. */
  async maker(channel) {
    for (const [id, c] of Object.entries(this.connectors)) if (c.provision && c.channels.includes(channel) && (await c.ready().catch(() => false))) return id;
    return null;
  }

  /**
   * Makes sure something carries this channel: an endpoint that already serves it, else a new agent made
   * through the integration (SUMI: one shared agent per channel and language, speaking as the sending worker).
   * Adds the route itself. Returns { endpoint, created, note }.
   */
  async ensure({ channel, language, by }) {
    const lang = language && language !== "*" ? String(language).slice(0, 2) : null;
    const p = await this.plan({ channel, language: lang });
    if (p.endpoints.length) return { endpoint: p.endpoints[0].id, name: p.endpoints[0].name, created: false };
    const eps = (await this.sync()).filter((e) => e.status === "live" && e.channels.includes(channel) && (!lang || !e.languages?.length || e.languages.includes(lang)));
    let ep = eps.find((e) => e.kind !== "omni") ?? eps[0], made = null;
    if (!ep) {
      const maker = await this.maker(channel);
      if (!maker) {
        return { endpoint: null, created: false, note: `No connected integration can carry ${CHANNEL_LABELS[channel] ?? channel}. Connect one in Settings → Integrations.` };
      }
      made = await this.connectors[maker].provision({ channel, language: lang ?? "*", by });
      await this.sync();
      ep = (await this.endpoints()).find((e) => e.vendor_id === made.agent_id) ?? { id: `sumi:${made.agent_id}`, name: made.name };
      if (made.status !== "published") return { endpoint: ep.id, name: ep.name, created: true, published: false, note: `Made ${made.name} in ${this.connectors[maker].name}, but it is not live yet: ${made.note ?? ""}`.trim() };
    }
    // The route: this endpoint first, for the language if one was asked, else for everyone.
    const cur = (await this.routes()).find((r) => r.channel === channel && (r.language ?? null) === lang && !r.purpose && !r.zone && !r.worker);
    await this.setRoute({ id: cur?.id, channel, language: lang, endpoints: [ep.id, ...(cur?.endpoints ?? []).filter((x) => x !== ep.id)], note: "set up automatically" }, by ?? "platform");
    return { endpoint: ep.id, name: ep.name, created: !!made, published: made ? made.status === "published" : undefined };
  }

  /** Which endpoint a message would use, and why: for the app, chat and tests. Sends nothing. */
  async explain(q) {
    const p = await this.plan(q);
    return { channel: q.channel, route: p.route ? describe(p.route) : null, endpoints: p.endpoints.map((e) => ({ id: e.id, name: e.name, connector: e.connector, health: e.health ?? "unknown" })),
      note: p.endpoints.length ? null : `Nothing carries ${CHANNEL_LABELS[q.channel] ?? q.channel} yet. Ask a worker to set it up, or use Set up in Settings → Channels and routing.` };
  }

  async overview() {
    const out = [];
    const pub = (await this.ctx.settings.publicView()).channels ?? {};
    for (const [id, c] of Object.entries(this.connectors)) out.push({ id, name: c.name, channels: c.channels, capabilities: c.capabilities, ready: await c.ready().catch(() => false),
      fields: c.fields ?? null, help: c.help ?? null, values: c.fields ? pub[id] ?? {} : undefined });
    const today = (await this.db.query(`SELECT endpoint, status, count(*)::int n FROM channel_deliveries WHERE at > date_trunc('day', now()) GROUP BY endpoint, status`).catch(() => ({ rows: [] }))).rows;
    const status = [];
    for (const channel of Object.keys(CHANNEL_LABELS)) {
      // Any rule for the channel counts (a Hindi-only agent still makes WhatsApp ready, for Hindi).
      const all = new Map((await this.endpoints()).map((e) => [e.id, e]));
      const rules = (await this.routes()).filter((r) => r.enabled && r.channel === channel);
      const via = [...new Set(rules.flatMap((r) => r.endpoints))].map((id) => all.get(id)).filter((e) => e && e.status !== "gone")
        .map((e) => { const langs = rules.filter((r) => r.endpoints.includes(e.id)).map((r) => r.language).filter(Boolean); return e.name + (langs.length ? ` (${langs.join(", ")})` : ""); });
      status.push({ channel, label: CHANNEL_LABELS[channel], via, can_make: !via.length ? !!(await this.maker(channel)) : false });
    }
    return { connectors: out, endpoints: await this.endpoints(), routes: await this.routes(), today, channels: CHANNEL_LABELS, status };
  }
}

export function describe(r) {
  return [CHANNEL_LABELS[r.channel] ?? r.channel, r.language, r.purpose, r.zone && `zone ${r.zone}`, r.worker && `worker ${r.worker}`].filter(Boolean).join(" · ");
}

// Channels and routing: integrations are connected once; each brings endpoints (a SUMI agent, a WhatsApp
// number, a Telegram bot, the platform's PA voice). One routing table says which endpoints carry each
// channel, language, purpose, zone or worker, in order, with fallbacks. Workers and workflow steps ask for
// a channel; the router picks the endpoint and passes the worker's identity along as data.
//
// A new integration = a connector here: a manifest (what it is, its channels, capabilities) and an adapter
// (endpoints(), send()). Nothing in workers, workflows or the Edit worker screen changes.
import { activity } from "./db.mjs";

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
      async send({ endpoint, channel, person, to, text, language, event_id, followup_id, worker, from, wait_id, question, answers, code, purpose }) {
        const phone = channel === "whatsapp" ? (person?.whatsapp || person?.phone) : (person?.phone || person?.whatsapp);
        const x = { name: person?.name ?? (/^[-+\d\s]+$/.test(String(to)) ? undefined : String(to)), phone: phone ?? (/^[-+\d\s]+$/.test(String(to)) ? String(to) : undefined),
          email: person?.email ?? (channel === "email" ? String(to) : undefined), message: text, language: language ?? person?.language ?? "hi",
          event_id, followup_id, worker, from: from?.name, wait_id, question, answers, code, purpose };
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

export const CHANNEL_LABELS = { call: "Phone call", whatsapp: "WhatsApp", telegram: "Telegram", sms: "SMS", email: "Email", rcs: "RCS", pa: "PA announcement" };

export class Router {
  constructor(ctx) { this.ctx = ctx; this.connectors = connectors(ctx); }
  get db() { return this.ctx.db; }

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
    const live = (pred) => eps.filter((e) => e.status !== "gone" && pred(e)).map((e) => e.id);
    const want = {
      whatsapp: [...live((e) => e.connector === "whatsapp_cloud"), ...live((e) => e.kind === "omni"), ...live((e) => e.connector === "sumi" && e.kind === "agent" && e.channels.includes("whatsapp"))],
      telegram: live((e) => e.connector === "telegram"),
      call: [...live((e) => e.connector === "sumi" && e.vendor_id === c.agent_id), ...live((e) => e.connector === "sumi" && e.kind === "agent" && e.channels.includes("call") && e.vendor_id !== c.agent_id)].slice(0, 2),
      email: [...live((e) => e.kind === "omni"), ...live((e) => e.kind === "agent" && e.channels.includes("email"))],
      sms: [...live((e) => e.kind === "omni"), ...live((e) => e.kind === "agent" && e.channels.includes("sms"))],
      rcs: live((e) => e.kind === "agent" && e.channels.includes("rcs")),
      pa: live((e) => e.connector === "voice")
    };
    const have = new Set((await this.routes()).filter((r) => !r.language && !r.purpose && !r.zone && !r.worker).map((r) => r.channel));
    let n = 0;
    for (const [channel, endpoints] of Object.entries(want)) if (endpoints.length && !have.has(channel)) { await this.setRoute({ channel, endpoints: [...new Set(endpoints)], note: "set up automatically" }, "platform"); n++; }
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
    for (const [id, c] of Object.entries(this.connectors)) out.push({ id, name: c.name, channels: c.channels, capabilities: c.capabilities, ready: await c.ready().catch(() => false) });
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

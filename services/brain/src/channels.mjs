// Outside channels: WhatsApp (Meta Cloud API), Telegram, and Sumi for calls / local-language voice / email.
import { maskIds, scrubTerms, hideModels } from "./extras.mjs";
import { allows } from "./people.mjs";
import { createHmac, timingSafeEqual } from "node:crypto";
import { mod } from "./clients.mjs";
import { activity } from "./db.mjs";

const chunks = (t, n) => { const out = []; for (let i = 0; i < t.length; i += n) out.push(t.slice(i, i + n)); return out.length ? out : [""]; };
const WA = (c) => (c.api_base || process.env.WHATSAPP_API_BASE || "https://graph.facebook.com").replace(/\/+$/, "");
const TG = () => (process.env.TELEGRAM_API_BASE || "https://api.telegram.org").replace(/\/+$/, "");
const plain = (t) => String(t).replace(/\*\*(.+?)\*\*/g, "$1").replace(/`{3}[\s\S]*?`{3}/g, (m) => m.replace(/`/g, "")).replace(/`/g, "");

export class Channels {
  constructor(ctx) { this.ctx = ctx; }
  async cfg() { return (await this.ctx.settings.get()).channels; }

  async status() {
    const c = await this.cfg();
    return {
      telegram: { configured: !!c.telegram.token, default_worker: c.telegram.default_worker },
      whatsapp: { configured: !!(c.whatsapp.token && c.whatsapp.phone_id), default_worker: c.whatsapp.default_worker },
      sumi: { configured: !!process.env.SUMI_URL || (await this.ctx.sumi?.ready()) },
      open: !!c.open
    };
  }

  // ── Sending ─────────────────────────────────────────────
  async send({ channel, to, text, language, event_id, followup_id, from, as, wait_id, agent }) {
    const c = await this.cfg();
    text = plain(text);
    // A name from the People directory: use that person's own number, chat id or email.
    const person = to && !/^[-+\d\s]+$/.test(String(to)) ? await this.ctx.people?.get(to).catch(() => null) : null;
    const worker = as ?? from?.id;
    // Guardrails: blocked words, ID numbers, and no more than N messages to one person per hour.
    const g = (await this.ctx.settings.get()).guardrails ?? {};
    const sc = scrubTerms(text, g.blocked_terms ?? []);
    if (sc.hit) { text = sc.text; await activity(this.ctx.db, worker ?? null, "guardrail", `Blocked term "${sc.hit}" removed from a ${channel} message`); }
    if (g.mask_ids !== false) text = maskIds(text);
    if (g.hide_model_names !== false) { const hm = hideModels(text, from?.name ?? "your AI worker"); if (hm.hit) { text = hm.text; await activity(this.ctx.db, worker ?? null, "guardrail", `A model name was taken out of a ${channel} message`); } }
    const who = String(person?.name ?? to ?? "").toLowerCase();
    const limit = Number(g.max_messages_per_person_hour ?? 10);
    if (limit > 0 && who) {
      const n = (await this.ctx.db.query(`SELECT count(*)::int n FROM brain_activity WHERE kind='sent' AND lower(data->>'to')=$1 AND at > now() - interval '1 hour'`, [who])).rows[0].n;
      if (n >= limit) {
        await activity(this.ctx.db, worker ?? null, "guardrail", `Message to ${person?.name ?? to} held: ${limit} messages in the last hour`);
        throw Object.assign(new Error(`${person?.name ?? to} already got ${limit} messages in the last hour (Settings → Agent → Guardrails). Not sent.`), { status: 429 });
      }
      await activity(this.ctx.db, worker ?? null, "sent", `${channel} to ${person?.name ?? to}`, { to: person?.name ?? String(to), channel });
    }
    if (person && !allows(person, worker)) throw Object.assign(new Error(`${person.name} is not reachable by this worker. Change it in People → Who can reach them.`), { status: 403 });
    if (person) {
      language ??= person.language ?? undefined;
      if (channel === "telegram" && person.telegram) to = person.telegram;
      else if (channel === "whatsapp" && c.whatsapp.token && c.whatsapp.phone_id && (person.whatsapp || person.phone)) to = person.whatsapp || person.phone;
      else if (["whatsapp", "call", "email"].includes(channel) && (await this.ctx.sumi?.ready())) {
        // SUMI built in: a call by the SUMI agent, or WhatsApp / email through its omni agent.
        const x = { name: person.name, phone: channel === "whatsapp" ? (person.whatsapp || person.phone) : (person.phone || person.whatsapp), email: person.email,
          message: text, language: language ?? "hi", event_id, followup_id, worker, from: from?.name, wait_id, agent };
        const r = channel === "call" ? await this.ctx.sumi.call(x) : await this.ctx.sumi.message({ ...x, channel });
        return { sent: true, via: `sumi:${channel}`, to: person.name, conversation_id: r.id };
      }
      else if (["whatsapp", "call", "email"].includes(channel)) {
        const path = channel === "email" ? "/email" : `/${channel}`;
        if (channel === "email" && !person.email) throw new Error(`${person.name} has no email in People`);
        const body = channel === "email" ? { to: person.email, subject: `From ${from?.name ?? "AI Frontline Worker"}`, message: text, followup_id }
          : { to: person.name, phone: channel === "whatsapp" ? (person.whatsapp || person.phone) : (person.phone || person.whatsapp), language: language ?? "hi", message: text, event_id, followup_id, worker };
        const r = await mod(this.ctx.site, "sumi", path, "POST", body);
        return { sent: true, via: `sumi:${channel}`, to: person.name, conversation_id: r.conversation_id ?? r.id };
      }
    }
    if (channel === "telegram") {
      if (!c.telegram.token) throw new Error("Telegram is not set up (Settings → Integrations)");
      const chatId = await this.resolve("telegram", to);
      for (const part of chunks(text, 3900)) await this.telegram("sendMessage", { chat_id: chatId, text: part });
      return { sent: true, via: "telegram", to: chatId };
    }
    if (channel === "whatsapp" && c.whatsapp.token && c.whatsapp.phone_id) {
      const number = await this.resolve("whatsapp", to).catch(() => null);
      if (number && /^\+?\d{8,15}$/.test(number.replace(/[\s-]/g, ""))) {
        const ids = [];
        for (const part of chunks(text, 4000)) ids.push(await this.whatsapp(number.replace(/[^\d]/g, ""), part));
        return { sent: true, via: "whatsapp", to: number, message_ids: ids };
      }
    }
    if (["whatsapp", "call", "email"].includes(channel) && (await this.ctx.sumi?.ready())) {
      const email = channel === "email" ? String(to) : undefined;
      const x = { name: /^[-+\d\s]+$/.test(String(to)) ? undefined : String(to), phone: /^[-+\d\s]+$/.test(String(to)) ? String(to) : undefined, email,
        message: text, language: language ?? "hi", event_id, followup_id, worker, from: from?.name };
      if (!x.phone && !x.email) throw Object.assign(new Error(`${to} is not in People and is not a phone number. Add them in People, or give a number (+91…).`), { status: 422 });
      const r = channel === "call" ? await this.ctx.sumi.call(x) : await this.ctx.sumi.message({ ...x, channel });
      return { sent: true, via: `sumi:${channel}`, to, conversation_id: r.id };
    }
    if (["whatsapp", "call", "email"].includes(channel)) {
      const path = channel === "email" ? "/email" : `/${channel}`;
      const body = channel === "email" ? { to, subject: `From ${from?.name ?? "AI Frontline Worker"}`, message: text } : { to, language: language ?? "hi", message: text, event_id, followup_id, worker };
      const r = await mod(this.ctx.site, "sumi", path, "POST", body);
      return { sent: true, via: `sumi:${channel}`, to, conversation_id: r.conversation_id ?? r.id };
    }
    throw new Error(`unknown channel ${channel}`);
  }

  /** A question with answer buttons (WhatsApp reply buttons, Telegram inline buttons). Each button carries the question's code. */
  async ask({ channel, to, text, code, answers }) {
    const label = (a) => { const w = String(a).replace(/_/g, " "); return (w[0].toUpperCase() + w.slice(1)).slice(0, 20); };
    const body = `${plain(text)}\n\n(${code})`;
    if (channel === "telegram") {
      const chatId = await this.resolve("telegram", to);
      return this.telegram("sendMessage", { chat_id: chatId, text: body, reply_markup: { inline_keyboard: [answers.slice(0, 6).map((a) => ({ text: label(a), callback_data: `w:${code}:${a}` }))] } });
    }
    const number = String(to).replace(/[^\d]/g, "");
    const c = (await this.cfg()).whatsapp;
    if (answers.length > 3) return this.whatsapp(number, `${body}\nReply: ${answers.map(label).join(" / ")}`);
    const res = await fetch(`${WA(c)}/${c.graph_version || "v23.0"}/${c.phone_id}/messages`, {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${c.token}` }, signal: AbortSignal.timeout(15000),
      body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to: number, type: "interactive",
        interactive: { type: "button", body: { text: body.slice(0, 1024) }, action: { buttons: answers.map((a) => ({ type: "reply", reply: { id: `w:${code}:${a}`, title: label(a) } })) } } })
    });
    const d = await res.json().catch(() => ({}));
    // Outside WhatsApp's 24-hour window only approved templates go out; plain text with the code is the fallback.
    if (!res.ok) return this.whatsapp(number, `${body}\nReply: ${answers.map(label).join(" / ")}`);
    return d.messages?.[0]?.id;
  }

  async resolve(channel, to) {
    const s = String(to ?? "").trim();
    if (!s) throw new Error("who to send to?");
    if (/^-?\d+$/.test(s) || /^\+?\d[\d\s-]{7,}$/.test(s)) return s;
    const r = await this.ctx.db.query(`SELECT external_id FROM brain_contacts WHERE channel=$1 AND lower(name)=lower($2) LIMIT 1`, [channel, s]);
    if (r.rowCount) return r.rows[0].external_id;
    throw new Error(`no ${channel} contact called ${s}. They need to message the bot once first.`);
  }

  async telegram(method, body) {
    const c = await this.cfg();
    const res = await fetch(`${TG()}/bot${c.telegram.token}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
    const d = await res.json().catch(() => ({}));
    if (!d.ok) throw new Error(`Telegram ${method}: ${d.description ?? res.status}`);
    return d.result;
  }

  async whatsapp(number, text) {
    const c = (await this.cfg()).whatsapp;
    const res = await fetch(`${WA(c)}/${c.graph_version || "v23.0"}/${c.phone_id}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${c.token}` },
      body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to: number, type: "text", text: { preview_url: false, body: text } }),
      signal: AbortSignal.timeout(15000)
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`WhatsApp: ${d.error?.message ?? res.status}`);
    return d.messages?.[0]?.id;
  }

  async setupTelegram(publicUrl) {
    const c = await this.cfg();
    if (!c.telegram.token) throw Object.assign(new Error("add the Telegram bot token first"), { status: 422 });
    if (!/^https:\/\//.test(publicUrl ?? "")) throw Object.assign(new Error("Telegram needs a public https address for this server (set BRAIN_PUBLIC_URL or your domain)"), { status: 422 });
    const url = `${publicUrl}/channels/telegram`;
    await this.telegram("setWebhook", { url, secret_token: c.telegram.secret || undefined, allowed_updates: ["message", "callback_query"] });
    const me = await this.telegram("getMe", {});
    return { ok: true, webhook: url, bot: me.username };
  }

  // ── Receiving ───────────────────────────────────────────
  async contact(channel, externalId, name, defaultWorker) {
    const r = await this.ctx.db.query(
      `INSERT INTO brain_contacts (channel, external_id, name, worker_id) VALUES ($1,$2,$3,$4)
       ON CONFLICT (channel, external_id) DO UPDATE SET last_seen=now(), name=COALESCE(brain_contacts.name, EXCLUDED.name)
       RETURNING *`, [channel, String(externalId), name ?? null, defaultWorker]);
    return r.rows[0];
  }

  /** One message from outside. Returns the reply text (already sent back). */
  async inbound({ channel, externalId, name, text, reply, payload }) {
    // An answer to a question a worker asked (button, code, or a plain "ok" from the person asked) settles it first.
    const answered = await this.ctx.desk?.reply({ channel, externalId, name, text, payload }).catch(() => null);
    if (answered) { await reply(answered); return answered; }
    const c = await this.cfg();
    const def = channel === "telegram" ? c.telegram.default_worker : c.whatsapp.default_worker;
    const who = await this.contact(channel, externalId, name, def || "brain");
    if (!who.allowed && !c.open) {
      await activity(this.ctx.db, null, "contact", `${name ?? externalId} on ${channel} wants to talk to a worker. Allow them in Settings → Integrations.`, { channel, external_id: String(externalId) });
      await reply(`Hello ${name ?? ""}. Your ${channel} ID ${externalId} is not on the allowed list yet. Ask your admin to allow it.`);
      return null;
    }
    const t = String(text ?? "").trim();
    let m;
    if (/^\/start\b/.test(t)) { await reply(`Hello ${name ?? ""}. You are talking to the ${who.worker_id} worker. Ask anything, e.g. "open jobs today". Use /use <worker> to switch.`); return null; }
    if ((m = t.match(/^\/use\s+(\S+)/))) {
      await this.ctx.agent.worker(m[1]).then(async (w) => {
        await this.ctx.db.query(`UPDATE brain_contacts SET worker_id=$3 WHERE channel=$1 AND external_id=$2`, [channel, String(externalId), w.id]);
        await reply(`Now talking to ${w.name}.`);
      }).catch(() => reply(`No worker called ${m[1]}.`));
      return null;
    }
    const out = await this.ctx.agent.run({
      workerId: who.worker_id || def || "brain", text: t, channel, externalId: String(externalId), author: name ?? String(externalId),
      threadId: `${channel}-${externalId}-${who.worker_id || def || "brain"}`.replace(/[^\w-]/g, "_")
    });
    const cards = out.cards.filter((x) => x.type === "details").map((x) => `${x.title}: ${this.ctx.detailsUrl(x)}`);
    const text2 = [out.text, ...cards].filter(Boolean).join("\n\n");
    await reply(text2);
    return text2;
  }

  verifyWhatsApp(rawBody, header, appSecret) {
    if (!appSecret) return false;
    const expected = "sha256=" + createHmac("sha256", appSecret).update(rawBody ?? "").digest("hex");
    const a = Buffer.from(expected), b = Buffer.from(String(header ?? ""));
    return a.length === b.length && timingSafeEqual(a, b);
  }

  /** Pulls text messages out of a WhatsApp webhook body. */
  static whatsappMessages(body) {
    const out = [];
    for (const entry of body?.entry ?? []) {
      for (const ch of entry.changes ?? []) {
        const v = ch.value ?? {};
        const names = Object.fromEntries((v.contacts ?? []).map((c) => [c.wa_id, c.profile?.name]));
        for (const m of v.messages ?? []) {
          out.push({ from: m.from, name: names[m.from], type: m.type, text: m.type === "text" ? m.text?.body : m.type === "button" ? m.button?.text : m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? null, id: m.id,
            payload: m.interactive?.button_reply?.id ?? m.interactive?.list_reply?.id ?? m.button?.payload ?? null });
        }
      }
    }
    return out;
  }
}

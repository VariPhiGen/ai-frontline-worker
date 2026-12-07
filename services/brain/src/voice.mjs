// Voice: speech to text, spoken replies, and simple spoken commands that need no AI.
//
//   Speech to text: the platform's own voice service (Whisper, or IndicConformer for Indian languages),
//   or Sarvam (cloud, Indian languages). A cloud engine that fails falls back to the local one.
//   Spoken replies: local Piper voice, or Sarvam Bulbul.
//   Commands ("status of conveyor 2", "acknowledge EV-0012", "who is on shift", "read my alerts") are
//   matched by fixed rules before any AI; actions are read back and wait for "yes" because speech can be misheard.
import { randomBytes } from "node:crypto";
import { el } from "./clients.mjs";
import { activity } from "./db.mjs";
import { clock } from "./desk.mjs";

const VOICE_URL = () => (process.env.VOICE_URL || "http://voice:8110").replace(/\/+$/, "");
const SARVAM = () => (process.env.SARVAM_API_BASE || "https://api.sarvam.ai").replace(/\/+$/, "");
// Sarvam list prices (INR): speech to text ₹30 / hour; Bulbul v3 ₹30 and v4 Flash ₹20 per 10,000 characters.
export const SARVAM_INR = { stt_per_s: 30 / 3600, tts: { "bulbul:v3": 30 / 10000, "bulbul:v4-flash": 20 / 10000 }, translit_per_char: 20 / 10000 };
const LANGS = { en: "en-IN", hi: "hi-IN", bn: "bn-IN", ta: "ta-IN", te: "te-IN", mr: "mr-IN", gu: "gu-IN", kn: "kn-IN", ml: "ml-IN", pa: "pa-IN", or: "od-IN", od: "od-IN" };
const bcp = (l) => (!l || l === "auto" ? "unknown" : String(l).includes("-") ? l : LANGS[l] ?? `${l}-IN`);

// ── Text clean-up for matching ─────────────────────────────
const NUM = { zero: 0, one: 1, two: 2, too: 2, to: 2, three: 3, four: 4, for: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  ek: 1, do: 2, teen: 3, char: 4, paanch: 5, panch: 5, chhe: 6, saat: 7, aath: 8, nau: 9, das: 10,
  "एक": 1, "दो": 2, "तीन": 3, "चार": 4, "पांच": 5, "पाँच": 5, "छह": 6, "सात": 7, "आठ": 8, "नौ": 9, "दस": 10 };
const DEVA = "०१२३४५६७८९";
const ASSETS = "conveyor|belt|crane|line|gate|zone|camera|pump|motor|kiln|furnace|boiler|dock|bay|area|कन्वेयर|क्रेन|लाइन|गेट|ज़ोन|जोन|कैमरा";

export function normalize(text) {
  let t = String(text ?? "").toLowerCase().replace(/[०-९]/g, (d) => String(DEVA.indexOf(d)))
    .replace(/[.!?।,;:"“”']+/g, " ").replace(/\s+/g, " ").trim();
  // Spelled-out ids: "e v zero zero one two" → "ev 0012"
  t = t.replace(/\be\s*v\b/g, "ev").replace(/\bev((?:\s+(?:zero|oh|one|two|three|four|five|six|seven|eight|nine|\d))+)/g, (_, d) =>
    "ev " + d.trim().split(/\s+/).map((w) => (/^\d$/.test(w) ? w : w === "oh" ? "0" : String(NUM[w]))).join(""));
  // A number word right after an asset word: "conveyor two", "conveyor too", "कन्वेयर दो"
  t = t.replace(new RegExp(`(${ASSETS})\\s+(\\S+)`, "g"), (m, a, n) => (NUM[n] !== undefined ? `${a} ${NUM[n]}` : m));
  return t;
}
const YES = /^(yes|yeah|yep|haan|han|ha|haa|ji haan|ji|confirm|confirmed|ok|okay|theek hai|thik hai|kar do|karo|हाँ|हां|जी|ठीक है|कर दो)$/;
const NO = /^(no|nope|nahi|nahin|na|cancel|stop|mat karo|नहीं|ना|रहने दो)$/;

/** Fixed spoken commands. Returns { intent, args } or null (then the worker handles it). */
export function match(text) {
  const t = normalize(text);
  if (!t) return null;
  if (YES.test(t)) return { intent: "yes" };
  if (NO.test(t)) return { intent: "no" };
  let m;
  const id = (s) => s.replace(/\s+/g, "-").replace(/^ev-?/, "EV-").toUpperCase();
  if ((m = t.match(/^(?:please )?(?:acknowledge|ack|accept)(?: (?:job|alert|the alert))? (ev[\s-]?[\w-]+)(?: please)?$/)) ||
      (m = t.match(/^(ev[\s-]?[\w-]+) (?:acknowledge|ack|accept)(?: (?:karo|kar do|kijiye|करो|कर दो))?$/)) ||
      (m = t.match(/^(ev[\s-]?[\w-]+) (?:को )?(?:एक्नॉलेज|स्वीकार) (?:करो|कर दो)$/))) return { intent: "ack", args: { event: id(m[1]) } };
  if ((m = t.match(/^(?:what(?: is|s)? (?:the )?)?status(?: of| for)? (?:the )?(.+?)(?: now)?$/)) ||
      (m = t.match(/^how is (?:the )?(.+?)(?: doing)?$/)) ||
      (m = t.match(/^(.+?) (?:ka|ki|का|की) (?:status|haal|हाल|स्टेटस)(?: (?:batao|kya hai|बताओ|क्या है))?$/))) {
    const what = m[1].trim();
    if (what && what.split(" ").length <= 4 && !/\b(why|kyun|क्यों)\b/.test(what)) return { intent: "status", args: { what } };
  }
  if (/^(?:who(?: is|s| was| are)? on (?:shift|duty)(?: now| today)?|(?:abhi )?(?:shift|duty) (?:pe|par|mein) kaun hai|(?:अभी )?(?:शिफ्ट|ड्यूटी) (?:पर|पे|में) कौन है)$/.test(t)) return { intent: "shift" };
  if (/^(?:(?:read|show|tell me|what are)(?: me)? )?(?:my |the )?(?:open )?(?:alerts|alarms)(?: now| today)?$|^(?:mere |sab )?(?:alerts|alarms) (?:batao|sunao|padho|dikhao)$|^(?:मेरे )?(?:अलर्ट|अलर्ट्स) (?:बताओ|सुनाओ|दिखाओ)$/.test(t)) return { intent: "alerts" };
  return null;
}

const ago = (ts) => { const m = Math.round((Date.now() - new Date(ts).getTime()) / 60000); return !Number.isFinite(m) ? "" : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };
const words = (s) => String(s ?? "").replace(/[_-]+/g, " ").trim();
const OPENISH = (r) => !/^(closed|done|resolved|cancelled|canceled|failed)$/i.test(r.status ?? "");

export class Voice {
  constructor(ctx) { this.ctx = ctx; this.pending = new Map(); }

  async cfg() {
    const s = await this.ctx.settings.get();
    return s.voice ?? {};
  }
  async sarvamKey() { return (await this.cfg()).sarvam?.api_key || process.env.SARVAM_API_KEY || ""; }

  async service(path, { method = "GET", body, headers = {}, timeout = 60000, raw = false } = {}) {
    const r = await fetch(VOICE_URL() + path, { method, body, signal: AbortSignal.timeout(timeout),
      headers: { ...headers, ...(process.env.VOICE_TOKEN ? { authorization: `Bearer ${process.env.VOICE_TOKEN}` } : {}) } });
    if (raw && r.ok) return { buf: Buffer.from(await r.arrayBuffer()), type: r.headers.get("content-type"), voice: r.headers.get("x-voice") };
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(d.error ?? `voice service ${r.status}`), { status: r.status });
    return d;
  }

  async status() {
    const c = await this.cfg();
    const info = await this.service("/info", { timeout: 4000 }).catch((e) => ({ error: e.message }));
    return { enabled: c.enabled !== false, service: info.error ? { ok: false, error: "The voice service is not answering (docker compose up -d voice)." } : { ok: true, ...info },
      sarvam: !!(await this.sarvamKey()), stt: c.stt, tts: c.tts, usage_today: await this.usageToday() };
  }

  // ── Metering (cloud engines only; local is free) ──
  async meter(engine, kind, units, inr) {
    await this.ctx.db.query(`INSERT INTO voice_usage (engine, kind, units, inr) VALUES ($1,$2,$3,$4)`, [engine, kind, units, inr]).catch(() => {});
  }
  async usageToday() {
    const r = await this.ctx.db.query(`SELECT engine, kind, count(*)::int n, coalesce(sum(units),0)::float units, coalesce(sum(inr),0)::float inr
      FROM voice_usage WHERE at > date_trunc('day', now()) GROUP BY engine, kind ORDER BY engine, kind`).catch(() => ({ rows: [] }));
    return { rows: r.rows, inr: Math.round(r.rows.reduce((a, x) => a + x.inr, 0) * 100) / 100, uses: r.rows.reduce((a, x) => a + x.n, 0) };
  }
  async cloudAllowed() {
    const c = await this.cfg();
    const limit = Number(c.daily_inr_limit ?? 100);
    if (!(limit > 0)) return true;
    return (await this.usageToday()).inr < limit;
  }

  /** Audio → { text, language, engine, seconds }. language: "auto" or a code like "hi". */
  async transcribe(audio, { language, engine, mime } = {}) {
    const c = await this.cfg();
    if (c.enabled === false) throw Object.assign(new Error("Voice is switched off (Settings → Voice)"), { status: 409 });
    engine ??= c.stt?.engine ?? "whisper";
    language ??= c.stt?.language ?? "auto";
    const local = async (eng) => {
      const q = new URLSearchParams({ engine: eng, language: language || "auto", ...(c.stt?.model ? { model: c.stt.model } : {}) });
      const d = await this.service(`/stt?${q}`, { method: "POST", body: audio, headers: { "content-type": mime || "application/octet-stream" }, timeout: 120000 });
      return { text: d.text ?? "", language: d.language, engine: d.engine, seconds: d.seconds };
    };
    if (engine === "sarvam") {
      const key = await this.sarvamKey();
      if (key && (await this.cloudAllowed())) {
        try {
          const fd = new FormData();
          fd.append("file", new Blob([audio], { type: mime || "audio/ogg" }), `voice.${/wav/.test(mime) ? "wav" : /webm/.test(mime) ? "webm" : /mpeg|mp3/.test(mime) ? "mp3" : "ogg"}`);
          fd.append("model", c.stt?.sarvam_model || "saaras:v3");
          fd.append("language_code", bcp(language));
          const r = await fetch(`${SARVAM()}/speech-to-text`, { method: "POST", headers: { "api-subscription-key": key }, body: fd, signal: AbortSignal.timeout(60000) });
          const d = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(d.error?.message ?? d.message ?? `Sarvam ${r.status}`);
          const seconds = audioSeconds(audio, mime);
          await this.meter("sarvam", "stt", seconds, seconds * SARVAM_INR.stt_per_s);
          return { text: d.transcript ?? "", language: String(d.language_code ?? language).split("-")[0], engine: "sarvam", seconds };
        } catch (e) {
          await activity(this.ctx.db, null, "voice", `Sarvam speech to text failed (${e.message}); used the local engine`);
        }
      }
      return local(c.stt?.fallback === "indic" ? "indic" : "whisper").catch(() => local("whisper"));
    }
    if (engine === "indic") return local("indic").catch(async (e) => {
      await activity(this.ctx.db, null, "voice", `IndicConformer unavailable (${e.message}); used Whisper`);
      return local("whisper");
    });
    return local("whisper");
  }

  /** Text → audio. format "wav" (app) or "ogg" (WhatsApp/Telegram voice notes). purpose "reply" | "pa". */
  async speak(text, { language = "en", format = "wav", purpose = "reply" } = {}) {
    const c = await this.cfg();
    const t = c[purpose === "pa" ? "pa" : "tts"] ?? {};
    const engine = t.engine ?? "local";
    text = String(text ?? "").replace(/[*_`#>]+/g, "").replace(/\s+/g, " ").trim().slice(0, 1500);
    if (!text) throw Object.assign(new Error("nothing to say"), { status: 422 });
    const lang = String(language || "en").split("-")[0];
    if (engine === "sarvam") {
      const key = await this.sarvamKey();
      if (key && (await this.cloudAllowed())) {
        try {
          let say = text;
          // Bulbul reads Indian languages from their own script: "aapka order" → "आपका order".
          if (lang !== "en" && /[a-z]{3,}/i.test(say) && !/[ऀ-෿]/.test(say) && t.transliterate !== false) {
            const r = await fetch(`${SARVAM()}/transliterate`, { method: "POST", headers: { "api-subscription-key": key, "content-type": "application/json" },
              body: JSON.stringify({ input: say.slice(0, 1000), source_language_code: "en-IN", target_language_code: bcp(lang) }), signal: AbortSignal.timeout(20000) });
            const d = await r.json().catch(() => ({}));
            if (r.ok && d.transliterated_text) { say = d.transliterated_text; await this.meter("sarvam", "translit", say.length, say.length * SARVAM_INR.translit_per_char); }
          }
          const model = t.sarvam_model || "bulbul:v4-flash";
          const r = await fetch(`${SARVAM()}/text-to-speech`, { method: "POST", headers: { "api-subscription-key": key, "content-type": "application/json" }, signal: AbortSignal.timeout(30000),
            body: JSON.stringify({ text: say, language_code: bcp(lang === "auto" ? "hi" : lang), model, ...(t.speaker ? { speaker: t.speaker } : {}), speech_sample_rate: 24000 }) });
          const d = await r.json().catch(() => ({}));
          if (!r.ok || !d.audios?.length) throw new Error(d.error?.message ?? d.message ?? `Sarvam ${r.status}`);
          let buf = Buffer.concat(d.audios.map((a) => Buffer.from(a, "base64")));
          await this.meter("sarvam", "tts", say.length, say.length * (SARVAM_INR.tts[model] ?? SARVAM_INR.tts["bulbul:v3"]));
          let type = "audio/wav";
          if (format === "ogg") { const o = await this.service("/convert?format=ogg", { method: "POST", body: buf, headers: { "content-type": "audio/wav" }, raw: true }); buf = o.buf; type = o.type; }
          return { audio: buf, type, engine: "sarvam", voice: t.speaker || model };
        } catch (e) {
          await activity(this.ctx.db, null, "voice", `Sarvam speech failed (${e.message}); used the local voice`);
        }
      }
    }
    const o = await this.service("/tts", { method: "POST", raw: true, headers: { "content-type": "application/json" },
      body: JSON.stringify({ text, language: lang === "auto" ? "en" : lang, voice: t.voice || undefined, format }) });
    return { audio: o.buf, type: o.type, engine: "local", voice: o.voice };
  }

  // ── Commands, no AI ──
  /**
   * A spoken (or typed) line. key = who is talking (for read-back). Returns { handled, reply, confirm } —
   * handled=false means the worker should answer it.
   */
  async command(text, { key, by = "person", worker } = {}) {
    const m = match(text);
    const p = this.pending.get(key);
    if (p && p.until < Date.now()) this.pending.delete(key);
    if (!m) return { handled: false };
    if (m.intent === "yes" || m.intent === "no") {
      const todo = this.pending.get(key);
      if (!todo) return { handled: false }; // a plain "yes" with nothing to confirm goes to the worker (it may be answering it)
      this.pending.delete(key);
      if (m.intent === "no") return { handled: true, reply: "Cancelled. Nothing was changed." };
      return { handled: true, reply: await this.run(todo, { by }) };
    }
    if (m.intent === "ack") {
      const ev = await this.findJob(m.args.event);
      if (!ev) return { handled: true, reply: `I could not find an open job ${m.args.event}. Say "read my alerts" to hear the open ones.` };
      const c = await this.cfg();
      const todo = { intent: "ack", event_id: ev.event_id, until: Date.now() + 120000 };
      if (c.readback === false) return { handled: true, reply: await this.run(todo, { by }) };
      this.pending.set(key, todo);
      return { handled: true, confirm: true, reply: `Acknowledge ${ev.event_id}${ev.name ? `, ${words(ev.name)}` : ""}${ev.zone ? ` in ${words(ev.zone)}` : ""}? Say yes to confirm.` };
    }
    return { handled: true, reply: await this.run({ ...m.args, intent: m.intent }, { by, worker }) };
  }

  async run(todo, { by }) {
    const { ctx } = this;
    if (todo.intent === "ack") {
      const r = await ctx.runner.ack(todo.event_id, by);
      await activity(ctx.db, null, "voice", `${by} acknowledged ${todo.event_id} by voice`, { event_id: todo.event_id });
      return r.acknowledged_by ? `Done. ${todo.event_id} is acknowledged.` : `${todo.event_id}: ${r.note}`;
    }
    if (todo.intent === "alerts") {
      const runs = (await this.runs()).filter(OPENISH);
      if (!runs.length) return "No open alerts right now.";
      const top = runs.slice(0, 5).map((r) => `${r.event_id}, ${words(r.name ?? r.workflow_id)}${r.zone ? ` in ${words(r.zone)}` : ""}, ${ago(r.opened_at)}`);
      return `${runs.length} open alert${runs.length > 1 ? "s" : ""}. ${top.join(". ")}.${runs.length > 5 ? ` And ${runs.length - 5} more.` : ""}`;
    }
    if (todo.intent === "status") {
      const q = todo.what.replace(/\s+/g, " ").toLowerCase();
      const key = q.replace(/[^a-z0-9ऀ-ॿ]+/g, "");
      const hit = (r) => [r.zone, r.name, r.workflow_id, r.camera].some((v) => v && String(v).toLowerCase().replace(/[^a-z0-9ऀ-ॿ]+/g, "").includes(key));
      const runs = (await this.runs()).filter(hit);
      const open = runs.filter(OPENISH);
      if (!runs.length) return `${todo.what}: no alerts today.`;
      if (!open.length) return `${todo.what}: ${runs.length} alert${runs.length > 1 ? "s" : ""} today, all closed. Last one ${ago(runs[0].opened_at)}.`;
      return `${todo.what}: ${open.length} open alert${open.length > 1 ? "s" : ""}. ${open.slice(0, 3).map((r) => `${r.event_id}, ${words(r.name ?? r.workflow_id)}, ${words(r.status)}, ${ago(r.opened_at)}`).join(". ")}.`;
    }
    if (todo.intent === "shift") {
      const d = (await ctx.settings.get()).desk ?? {};
      const now = clock(d.timezone || "Asia/Kolkata").hhmm;
      const sh = (d.shifts ?? []).find((s) => (s.start <= s.end ? now >= s.start && now < s.end : now >= s.start || now < s.end));
      const all = await ctx.people.list({}).catch(() => []);
      const on = [];
      for (const p of all) if (p.shift && (await ctx.desk.onDuty(p))) on.push(p);
      if (!on.length) return `${sh ? `Shift ${sh.name}. ` : ""}Nobody in People has a shift set for now.`;
      return `${sh ? `Shift ${sh.name}. ` : ""}On duty: ${on.slice(0, 8).map((p) => `${p.name}${p.role ? `, ${words(p.role)}` : ""}${p.zone ? `, ${words(p.zone)}` : ""}`).join("; ")}.`;
    }
    return "Sorry, I did not get that.";
  }

  async runs() {
    const r = await el(`/api/runs?limit=100`).catch(() => []);
    return Array.isArray(r) ? r : r.runs ?? [];
  }
  async findJob(spoken) {
    const runs = await this.runs();
    const s = spoken.toUpperCase();
    const exact = runs.find((r) => r.event_id?.toUpperCase() === s);
    if (exact) return exact;
    // "EV-0012" for EV-20261207-0012: the spoken digits match the end of exactly one open job.
    const d = s.replace(/\D/g, "");
    if (!d) return null;
    const hits = runs.filter(OPENISH).filter((r) => (r.event_id ?? "").replace(/\D/g, "").endsWith(d));
    return hits.length === 1 ? hits[0] : null;
  }

  // ── Clips for PA announcements (a speaker system fetches them by URL) ──
  async saveClip(audio, type, text) {
    const id = randomBytes(12).toString("hex");
    await this.ctx.db.query(`INSERT INTO voice_clips (id, type, audio, text) VALUES ($1,$2,$3,$4)`, [id, type, audio, text]);
    await this.ctx.db.query(`DELETE FROM voice_clips WHERE created_at < now() - interval '7 days'`).catch(() => {});
    return id;
  }
  async clip(id) { return (await this.ctx.db.query(`SELECT * FROM voice_clips WHERE id=$1`, [String(id)])).rows[0] ?? null; }

  /** A PA announcement in the site's language: speech file + optional push to the site's PA system. */
  async announce({ text, language, zone, worker }) {
    const c = await this.cfg();
    const lang = language || c.pa?.language || "hi";
    const out = await this.speak(text, { language: lang, format: "wav", purpose: "pa" });
    const id = await this.saveClip(out.audio, out.type, text);
    const url = `${process.env.BRAIN_PUBLIC_URL || "http://localhost:8070"}/voice/clips/${id}`;
    let played = false, note = "Saved; no PA system is set (Settings → Voice → PA announcements).";
    if (c.pa?.url) {
      const r = await fetch(c.pa.url, { method: "POST", headers: { "content-type": "application/json", ...(c.pa.token ? { authorization: `Bearer ${c.pa.token}` } : {}) },
        body: JSON.stringify({ zone, text, language: lang, audio_url: url }), signal: AbortSignal.timeout(15000) }).catch((e) => ({ ok: false, statusText: e.message }));
      played = r.ok; note = r.ok ? `Sent to the PA system${zone ? ` for ${zone}` : ""}.` : `The PA system did not accept it (${r.status ?? ""} ${r.statusText ?? ""}).`;
    }
    await activity(this.ctx.db, worker ?? null, "voice", `PA announcement${zone ? ` in ${zone}` : ""}: ${text.slice(0, 120)}`, { clip: id, played });
    return { played, audio_url: url, engine: out.engine, language: lang, note };
  }
}

/** Roughly how long the audio is, for metering. WAV from its header; compressed voice notes at ~32 kbit/s. */
export function audioSeconds(buf, mime) {
  if (buf?.length > 44 && buf.toString("ascii", 0, 4) === "RIFF") {
    const rate = buf.readUInt32LE(28); // bytes per second
    return rate > 0 ? Math.max(0, (buf.length - 44) / rate) : 0;
  }
  return (buf?.length ?? 0) / 4000;
}

/** Who said it, for read-back confirmations. */
export const speaker = (channel, id) => `${channel}:${id}`;

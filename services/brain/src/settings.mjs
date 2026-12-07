// Settings edited from the app (Settings page). Secrets are stored encrypted and only ever shown masked.
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { env, loadSite } from "./config.mjs";
import { PRESETS } from "./llm.mjs";
import { setModuleOverrides } from "./clients.mjs";

const SECRET_FIELDS = new Set(["api_key", "token", "password", "webhooks", "app_secret", "secret", "verify_token", "client_secret", "access_token", "refresh_token", "id_token"]);
const KEY = createHash("sha256").update(process.env.SETTINGS_KEY || process.env.EVENT_LOG_TOKEN || "afw-dev-only-key").digest();

export function encrypt(text) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", KEY, iv);
  const enc = Buffer.concat([c.update(String(text), "utf8"), c.final()]);
  return "enc:" + Buffer.concat([iv, c.getAuthTag(), enc]).toString("base64");
}
export function decrypt(value) {
  if (typeof value !== "string" || !value.startsWith("enc:")) return value;
  try {
    const b = Buffer.from(value.slice(4), "base64");
    const d = createDecipheriv("aes-256-gcm", KEY, b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8");
  } catch { return ""; }
}
const mask = (v) => (v ? "••••" + String(v).slice(-4) : "");

function walk(obj, fn, key = "") {
  if (Array.isArray(obj)) return obj.map((v) => walk(v, fn));
  if (obj && typeof obj === "object") return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, walk(v, fn, k)]));
  return fn(key, obj);
}

function siteAllowStop() {
  try { return loadSite().safety?.allow_stop ?? []; } catch { return []; }
}

/** Defaults come from environment variables so an .env-only setup keeps working. */
export function defaults() {
  const preset = env.provider === "anthropic" ? "claude" : env.provider === "openai" ? (/11434/.test(env.openaiBaseUrl) ? "ollama" : "custom") : "offline";
  return {
    model: {
      default_profile: "main",
      profiles: [{
        id: "main", preset, provider: env.provider,
        base_url: env.provider === "anthropic" ? env.anthropicBaseUrl : env.openaiBaseUrl,
        api_key: env.provider === "anthropic" ? env.anthropicKey : env.openaiKey,
        model: env.model
      }],
      max_tokens: env.maxTokens,
      max_steps: env.maxSteps,
      // Routine work nobody waits on: "auto" = Claude Haiku when workers run on Claude; or "<profile>:<model>".
      background: { enabled: true, model: "auto", escalate: true }
    },
    channels: {
      open: env.openChannels,
      telegram: { token: env.telegramToken, secret: env.telegramSecret, default_worker: env.telegramWorker },
      whatsapp: { token: env.waToken, phone_id: env.waPhoneId, app_secret: env.waAppSecret, verify_token: env.waVerifyToken, graph_version: env.waGraphVersion, default_worker: env.waWorker }
    },
    safety: { extra_blocked_devices: [], approvals: { tools: null, devices: null }, allow_stop: siteAllowStop(), policy: {} },
    runner: { auto_run: env.autoRun, after_action_review: env.reviewAfterClose },
    // The desk: cases, waits on people, the work loop, shifts, handovers and stand-ups.
    desk: {
      enabled: true, timezone: "Asia/Kolkata", max_in_progress: 5, merge_minutes: 30, deadline_s: 3600,
      ladder: [{ channel: "whatsapp", wait_s: 120 }, { channel: "call", wait_s: 180 }],
      role_above: { shift_in_charge: "supervisor", supervisor: "ops_head" },
      manager: "ops_head", managers: {}, tell_manager: true,
      shifts: [{ name: "A", start: "06:00", end: "14:00" }, { name: "B", start: "14:00", end: "22:00" }, { name: "C", start: "22:00", end: "06:00" }],
      handover_to: "shift_in_charge", standup_at: "21:30", standup_to: ["ops_head"], weekly_day: "Mon",
      hours: {}, authority: { "*": { alone: [], tell: ["vms_device_command", "vms_alert_ack", "vms_alert_resolve"], ask: ["vms_ptz_goto", "vms_evidence", "foundry_train", "foundry_training_stop"], never: [] } }
    },
    live: { token: null },
    modules: {},
    connectors: [],
    oauth: {},
    // VariPhi Vision VMS (cameras, AI events, alerts, smart search, PTZ, devices).
    vision_vms: { enabled: true, url: env.visionVmsUrl ?? "", auth: "login", username: "", password: "", token: env.visionVmsToken ?? "", alerts_to_jobs: true },
    // VariPhi Foundry (model platform: datasets, trainings, detection models, OCR, exports).
    foundry: { enabled: true, url: env.foundryUrl ?? "", auth: "login", username: env.foundryUser ?? "", password: env.foundryPassword ?? "", token: "", notify_trainings: true },
    // VIOT asset telemetry (Virtuoso NetSoft, powered by VariPhi).
    viot: { enabled: true, url: env.viotUrl ?? "", auth: "login", username: env.viotUser ?? "", password: env.viotPassword ?? "", token: "", alarms_to_jobs: true },
    // SUMI (VariPhi voice and messaging agent, Convophi PartnerAPI).
    sumi: { enabled: true, base_url: "https://api.platform.convophi.com/api/external/v1", api_key: env.sumiApiKey ?? "", workspace_id: "", agent_id: "", agent_name: "", omni_agent_id: "", country_code: "91", webhook_id: "", webhook_url: "", secret: "" },
    // Voice: speech to text and spoken replies on the platform's own voice service (free, local).
    voice: {
      enabled: true,
      stt: { engine: "whisper", language: "auto", model: "" },
      tts: { voice: "" },
      readback: true, voice_replies: false, commands_in_text: false,
      pa: { language: "hi", voice: "", url: "", token: "" }
    },
    // Knowledge (SOPs, manuals): searched only when a worker needs a procedure.
    knowledge: { enabled: true, max_results: 4, sync_minutes: 60 },
    // Second opinions on camera alerts from Foundry site models instead of a general vision model.
    second_opinion: { engine: "off", foundry_model: "", min_confidence: 0.5, models: {} },
    inboxes: [],
    // Live plant data: MQTT topics and Modbus TCP points read into the telemetry stream (read-only).
    plant: { min_interval_s: 10, mqtt: { enabled: true, url: "", username: "", password: "", topics: "" }, modbus: { enabled: true, points: "", every_s: 10 },
      opcua: { enabled: true, points: "", username: "", password: "", security_mode: "None", security_policy: "None" }, bacnet: { enabled: true, points: "", local_port: 47808 } },
    // Field work: checklist links, and site weather with heat-stress, storm and wind alerts.
    field: { link_hours: 24, weather: { enabled: false, place: "", lat: "", lon: "", every_min: 30, heat_alert_from: "danger", storm_alerts: true, wind_gust_kmh: 45 } },
    // People systems: attendance from any HRMS (webhook or report link) and shared iCal calendars.
    workforce: { attendance: { secret: "", feed_url: "", token: "", every_min: 15, no_show_alerts: false, grace_min: 20 }, calendars: "" },
    // Maintenance system for work orders (off = kept on the platform only).
    maintenance: { system: "off", url: "", api_key: "", site: "", username: "", password: "", notification_type: "M1" },
    // Who is where and emergency mustering (badge readers, location tags, safety devices).
    safety_site: { secret: "", gate_zones: "", assembly_zones: "", presence_hours: 14, auto_muster: false, muster_on: "fire, smoke, evacuat, gas_leak, toxic, explosion", muster_scope: "site", muster_minutes: 30 },
    // Plant history: the site historian (AVEVA PI Web API or InfluxDB), else the platform's own readings.
    historian: { system: "platform", url: "", server: "", username: "", password: "", token: "", org: "", bucket: "" },
    // Safety incident reports: forward to the EHS system, tell people for serious ones.
    incidents: { forward_url: "", token: "", notify: "" },
    // Claude-side capabilities. Switch off for sites that must not send data outside (on-prem).
    capabilities: { cloud: env.offlineOnly ? false : true, allowed_domains: [], blocked_domains: [], max_searches: 5, max_fetches: 5 },
    // Built-in guardrails, enforced in code for every worker.
    guardrails: { shield_untrusted: true, max_messages_per_person_hour: 10, blocked_terms: [], mask_ids: true, hide_model_names: true, daily_token_budget: 0, daily_usd_limit: 5, max_usd_per_message: 0.5, http_allowed_hosts: [] },
    // Instructions every worker follows, on top of its own.
    instructions: { text: "" },
    // Skills workers can load when a task needs them (name, description, instructions).
    skills: [],
    // Custom workflow steps (code or HTTP), reusable in any workflow.
    steps: []
  };
}

function merge(a, b) {
  if (Array.isArray(b)) return b;
  if (b && typeof b === "object" && a && typeof a === "object" && !Array.isArray(a)) {
    const out = { ...a };
    for (const [k, v] of Object.entries(b)) out[k] = merge(a[k], v);
    return out;
  }
  return b === undefined ? a : b;
}

/** The automatic background model when workers run on Claude. */
export const BG_CLAUDE = "claude-haiku-5-5";

export class Settings {
  constructor(db) { this.db = db; this.cache = null; }

  async load() {
    const r = await this.db.query(`SELECT key, value FROM brain_settings`);
    let s = defaults();
    for (const row of r.rows) s = { ...s, [row.key]: merge(s[row.key], row.value) };
    this.cache = walk(s, (k, v) => (SECRET_FIELDS.has(k) ? decrypt(v) : v));
    setModuleOverrides(this.cache.modules);
    return this.cache;
  }
  async get() { return this.cache ?? this.load(); }

  /** Safe to send to the browser. */
  async publicView() {
    const s = await this.get();
    return { ...walk(s, (k, v) => (SECRET_FIELDS.has(k) ? mask(v) : v)), presets: PRESETS };
  }

  /** Saves one section. Masked or empty secrets keep their stored value. */
  async save(section, value, by) {
    if (!["model", "channels", "safety", "runner", "live", "modules", "connectors", "inboxes", "capabilities", "guardrails", "instructions", "skills", "steps", "oauth", "sumi", "vision_vms", "viot", "foundry", "desk", "voice", "knowledge", "second_opinion", "plant", "field", "workforce", "maintenance", "safety_site", "historian", "incidents"].includes(section)) throw Object.assign(new Error(`unknown settings section ${section}`), { status: 400 });
    const cur = (await this.get())[section];
    // Channels holds one block per integration; saving one form must not drop the others.
    const next = mergeSecrets(section === "channels" && value && typeof value === "object" && !Array.isArray(value) ? { ...cur, ...value } : value, cur);
    if (section === "model") for (const pr of next.profiles ?? []) for (const k of Object.keys(pr)) if (k.startsWith("_")) delete pr[k]; // screen-only fields
    // Pasted keys often carry a space or line break; those make the provider reject them.
    const stored = walk(next, (k, v) => (SECRET_FIELDS.has(k) && v ? encrypt(String(v).trim()) : v));
    await this.db.query(
      `INSERT INTO brain_settings (key, value, updated_by) VALUES ($1,$2,$3)
       ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_by=EXCLUDED.updated_by, updated_at=now()`,
      [section, JSON.stringify(stored), by ?? null]);
    this.cache = null;
    return this.publicView();
  }

  /** Model settings for one worker. worker.model may be "" | "<model>" | "<profile>:<model>" | "<profile>:". */
  /**
   * Model settings for one worker. worker.model may be "" | "<model>" | "<profile>:<model>" | "<profile>:".
   * { background: true } = routine work nobody is waiting on (Desk sessions, routines, follow-up results,
   * job reviews): it runs on the background model (Settings → Model → Background work) when one is set.
   */
  async modelFor(worker, { background = false } = {}) {
    const s = await this.get();
    const profiles = s.model.profiles ?? [];
    let profile = profiles.find((p) => p.id === s.model.default_profile) ?? profiles[0];
    let model = profile?.model;
    let w = (worker?.model ?? "").trim();
    const bg = s.model.background ?? {};
    let tier = "chat";
    if (background && bg.enabled !== false) {
      // A worker's own background model (Settings → Model → Background work → Per worker), else the platform's.
      const pick = String(bg.workers?.[worker?.id] || bg.model || "").trim();
      if (pick && pick !== "auto") { w = pick; tier = "background"; }
      else {
        // Automatic: Claude Haiku on the same Claude profile as the worker; other providers keep the worker's model.
        const i = w.indexOf(":");
        const own = (i > 0 ? profiles.find((p) => p.id === w.slice(0, i)) : null) ?? profile;
        if (own?.provider === "anthropic") { w = `${own.id}:${BG_CLAUDE}`; tier = "background"; }
      }
    }
    if (w) {
      const i = w.indexOf(":");
      const maybe = i > 0 ? profiles.find((p) => p.id === w.slice(0, i)) : null;
      if (maybe) { profile = maybe; model = w.slice(i + 1) || maybe.model; }
      else model = w;
    }
    if (!profile) return { provider: "offline", model: "", label: "Offline" };
    // Small local models get a shorter prompt, fewer tools at a time and a lower temperature.
    const small = profile.small ?? (profile.provider === "openai" && isLocalUrl(profile.base_url));
    return { provider: profile.provider, baseUrl: profile.base_url, apiKey: profile.api_key, model, profile: profile.id, tier, escalate: bg.escalate !== false, maxTokens: s.model.max_tokens, maxSteps: s.model.max_steps,
      small, temperature: profile.temperature ?? null, maxTools: Number(profile.max_tools ?? s.model.max_tools ?? 14) };
  }
}

/** A model server on this site's own network (on-prem). */
export function isLocalUrl(u) {
  try {
    const h = new URL(u).hostname;
    return /^(llm|ollama|vllm|localhost|host\.docker\.internal|model-runner\.docker\.internal)$/.test(h) || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h) || !h.includes(".");
  } catch { return false; }
}

/** Where the browser sent a masked or blank secret, keep what is stored. */
function mergeSecrets(next, cur) {
  if (Array.isArray(next)) {
    return next.map((item) => {
      const match = Array.isArray(cur) ? cur.find((c) => c && item && c.id !== undefined && c.id === item.id) : undefined;
      return mergeSecrets(item, match);
    });
  }
  if (next && typeof next === "object") {
    const out = {};
    for (const [k, v] of Object.entries(next)) {
      if (SECRET_FIELDS.has(k) && (v === "" || v == null || String(v).startsWith("••••"))) out[k] = cur?.[k] ?? "";
      else out[k] = mergeSecrets(v, cur?.[k]);
    }
    return out;
  }
  return next;
}

// ── Users for the app login ───────────────────────────────
export function hashPassword(pw) {
  const salt = randomBytes(16);
  return `scrypt:${salt.toString("base64")}:${scryptSync(pw, salt, 32).toString("base64")}`;
}
export function checkPassword(pw, stored) {
  const [, salt, hash] = String(stored).split(":");
  if (!salt || !hash) return false;
  const a = scryptSync(pw, Buffer.from(salt, "base64"), 32);
  const b = Buffer.from(hash, "base64");
  return a.length === b.length && timingSafeEqual(a, b);
}

export class Users {
  constructor(db) { this.db = db; }
  async count() { return (await this.db.query(`SELECT count(*)::int n FROM brain_users`)).rows[0].n; }
  async list() { return (await this.db.query(`SELECT username, name, role, created_at, last_login FROM brain_users ORDER BY username`)).rows; }
  async upsert({ username, name, role = "operator", password }, { create = false } = {}) {
    if (!/^[a-z0-9._-]{2,40}$/i.test(username ?? "")) throw Object.assign(new Error("username: 2-40 letters, digits, . _ -"), { status: 422 });
    if (!["admin", "operator"].includes(role)) throw Object.assign(new Error("role must be admin or operator"), { status: 422 });
    const exists = (await this.db.query(`SELECT 1 FROM brain_users WHERE username=$1`, [username])).rowCount;
    if (!exists) {
      if (!password || password.length < 8) throw Object.assign(new Error("password must be at least 8 characters"), { status: 422 });
      await this.db.query(`INSERT INTO brain_users (username, name, role, password_hash) VALUES ($1,$2,$3,$4)`, [username, name ?? username, role, hashPassword(password)]);
    } else {
      if (create) throw Object.assign(new Error(`${username} already exists`), { status: 409 });
      if (password && password.length < 8) throw Object.assign(new Error("password must be at least 8 characters"), { status: 422 });
      await this.db.query(`UPDATE brain_users SET name=COALESCE($2,name), role=$3 ${password ? ", password_hash=$4" : ""} WHERE username=$1`,
        password ? [username, name ?? null, role, hashPassword(password)] : [username, name ?? null, role]);
    }
    return (await this.list()).find((u) => u.username === username);
  }
  async remove(username) {
    const admins = (await this.db.query(`SELECT username FROM brain_users WHERE role='admin'`)).rows.map((r) => r.username);
    if (admins.length === 1 && admins[0] === username) throw Object.assign(new Error("keep at least one admin"), { status: 409 });
    await this.db.query(`DELETE FROM brain_users WHERE username=$1`, [username]);
    return { deleted: username };
  }
  async login(username, password) {
    const r = await this.db.query(`SELECT * FROM brain_users WHERE username=$1`, [username]);
    const u = r.rows[0];
    if (!u || !checkPassword(password ?? "", u.password_hash)) return null;
    await this.db.query(`UPDATE brain_users SET last_login=now() WHERE username=$1`, [username]);
    return { username: u.username, name: u.name, role: u.role };
  }
  /** First start: create the admin from ADMIN_USERNAME / ADMIN_PASSWORD if set. */
  async seed() {
    if ((await this.count()) > 0) return;
    const u = process.env.ADMIN_USERNAME, p = process.env.ADMIN_PASSWORD;
    if (u && p) await this.upsert({ username: u, name: "Admin", role: "admin", password: p });
  }
}

// VIOT, asset telemetry by Virtuoso NetSoft, built in (powered by VariPhi). Devices and assets, live and past
// readings, attributes and alarms. Active VIOT alarms become jobs: the platform checks every 30 seconds, so no
// public address is needed. Sign in with a VIOT user (renewed automatically) or paste a token.
import { activity } from "./db.mjs";

export const VIOT_URL = "https://viot.virtuosonetsoft.com";
const slug = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
const idOf = (x) => (typeof x?.id === "object" ? x.id?.id : x?.id) ?? null;

/** One VIOT alarm in the shape a workflow trigger expects. */
export function alarmToTrigger(a) {
  const sev = String(a.severity ?? "").toLowerCase();
  return {
    module: "telemetry", source: "viot",
    alert: slug(a.type ?? a.name) || "viot_alarm",
    asset: a.originatorName ?? a.originatorLabel ?? undefined,
    zone: a.details?.zone ?? a.originatorLabel ?? undefined,
    severity: sev || undefined,
    viot_alarm_id: idOf(a),
    text: `${a.type ?? a.name ?? "Alarm"}${a.originatorName ? ` on ${a.originatorName}` : ""}${sev ? ` (${sev})` : ""}`
  };
}

export class Viot {
  constructor(ctx) { this.ctx = ctx; this.session = null; this.firstPoll = true; }
  async cfg() { return (await this.ctx.settings.get()).viot ?? {}; }
  async ready() { const c = await this.cfg(); return !!(c.enabled !== false && (c.token || (c.username && c.password))); }
  base(c) { return String(c.url || VIOT_URL).replace(/\/+$/, ""); }

  async signIn(c, force = false) {
    if (c.auth === "token" && c.token) return String(c.token).trim().replace(/^Bearer\s+/i, "");
    const key = `${this.base(c)}|${c.username}`;
    const s = this.session;
    if (!force && s?.key === key && s.until - Date.now() > 60000) return s.token;
    const post = (path, body) => fetch(`${this.base(c)}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
    let r = s?.key === key && s.refresh && !force ? await post("/api/auth/token", { refreshToken: s.refresh }) : null;
    if (!r || !r.ok) r = await post("/api/auth/login", { username: c.username, password: c.password });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.token) throw Object.assign(new Error(`VIOT sign-in failed: ${j.message ?? `HTTP ${r.status}`}. Check the user name and password.`), { status: 401 });
    let until = Date.now() + 2 * 3600e3;
    try { until = JSON.parse(Buffer.from(j.token.split(".")[1], "base64url").toString()).exp * 1000; } catch { /* keep default */ }
    this.session = { key, token: j.token, refresh: j.refreshToken, until };
    return j.token;
  }

  async api(path, { method = "GET", body, cfg } = {}) {
    const c = cfg ?? (await this.cfg());
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await this.signIn(c, attempt > 0);
      const r = await fetch(`${this.base(c)}${path}`, { method, signal: AbortSignal.timeout(30000),
        headers: { accept: "application/json", "x-authorization": `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined });
      if (r.status === 401 && attempt === 0 && c.auth !== "token") continue;
      if (!r.ok) {
        const t = await r.text();
        let m; try { m = JSON.parse(t).message; } catch { m = t.slice(0, 200); }
        const why = { 401: "the sign-in was not accepted", 403: "this VIOT user may not do that", 404: "not found in VIOT" }[r.status];
        throw Object.assign(new Error(`VIOT: ${why ?? m} (${r.status})`), { status: r.status >= 500 ? 502 : r.status });
      }
      const text = await r.text();
      try { return text ? JSON.parse(text) : null; } catch { return text; }
    }
  }

  async test(c) {
    try {
      const usage = await this.api("/api/usage", { cfg: c }).catch(() => null);
      const dev = await this.api("/api/tenant/deviceInfos?pageSize=1&page=0", { cfg: c });
      const user = this.session?.token ? (() => { try { return JSON.parse(Buffer.from(this.session.token.split(".")[1], "base64url").toString()); } catch { return {}; } })() : {};
      return { ok: true, user: user.sub ?? c.username ?? null, devices: usage?.devices ?? dev?.totalElements ?? null, assets: usage?.assets ?? null, dashboards: usage?.dashboards ?? null };
    } catch (e) { return { ok: false, error: /fetch failed|ENOTFOUND|ECONNREFUSED/.test(e.message) ? `No VIOT answers at ${this.base(c)}. Check the address.` : e.message }; }
  }

  async status() {
    const c = await this.cfg();
    const seen = (await this.ctx.db.query(`SELECT count(*) FILTER (WHERE fired AND seen_at > now() - interval '24 hours')::int today FROM viot_alarms_seen`)).rows[0];
    return { configured: !!(c.username || c.token), ready: await this.ready(), url: this.base(c), user: c.username ?? null, alarms_to_jobs: c.alarms_to_jobs !== false, alarms_24h: seen.today };
  }

  // ── Finding things ──
  /** A device or asset by name (or id). */
  async entity(nameOrId, type) {
    const s = String(nameOrId ?? "").trim();
    if (!s) throw Object.assign(new Error("which device or asset?"), { status: 422 });
    if (/^[0-9a-f-]{36}$/i.test(s)) return { type: type ?? "DEVICE", id: s, name: s };
    const kinds = type ? [type] : ["DEVICE", "ASSET"];
    for (const k of kinds) {
      const path = k === "DEVICE" ? "/api/tenant/deviceInfos" : "/api/tenant/assetInfos";
      const r = await this.api(`${path}?pageSize=10&page=0&textSearch=${encodeURIComponent(s)}`).catch(() => null);
      const list = r?.data ?? [];
      const hit = list.find((x) => String(x.name).toLowerCase() === s.toLowerCase()) ?? list[0];
      if (hit) return { type: k, id: idOf(hit), name: hit.name, label: hit.label ?? null, profile: hit.deviceProfileName ?? hit.assetProfileName ?? null };
    }
    throw Object.assign(new Error(`No device or asset called "${s}" in VIOT`), { status: 404 });
  }

  async latest(nameOrId, keys) {
    const e = await this.entity(nameOrId);
    const k = (Array.isArray(keys) ? keys : String(keys ?? "").split(",")).map((x) => x.trim()).filter(Boolean);
    const q = k.length ? `?keys=${encodeURIComponent(k.join(","))}` : "";
    const v = await this.api(`/api/plugins/telemetry/${e.type}/${e.id}/values/timeseries${q}`);
    const out = {};
    for (const [key, arr] of Object.entries(v ?? {})) { const x = arr?.[0]; if (x) out[key] = { value: isNaN(Number(x.value)) ? x.value : Number(x.value), at: new Date(x.ts).toISOString() }; }
    return { entity: e.name, type: e.type.toLowerCase(), readings: out };
  }

  // ── Alarms → jobs ──
  async tick() {
    if (!(await this.ready())) return 0;
    const c = await this.cfg();
    if (c.alarms_to_jobs === false) return 0;
    const res = await this.api("/api/v2/alarms?pageSize=50&page=0&sortProperty=createdTime&sortOrder=DESC&statusList=ACTIVE");
    const list = res?.data ?? [];
    const quiet = this.firstPoll && !(await this.ctx.db.query(`SELECT 1 FROM viot_alarms_seen LIMIT 1`)).rowCount;
    this.firstPoll = false;
    let n = 0;
    for (const a of list.slice().reverse()) {
      const id = idOf(a);
      if (!id) continue;
      const ins = await this.ctx.db.query(`INSERT INTO viot_alarms_seen (id, fired) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING id`, [id, !quiet]);
      if (!ins.rowCount || quiet) continue;
      const t = alarmToTrigger(a);
      await activity(this.ctx.db, "brain", "alert", `VIOT alarm: ${t.text}`, { viot_alarm_id: id });
      await this.ctx.runner.handleAlert({ type: "telemetry", source: "viot", ...t }).catch((e) => activity(this.ctx.db, "brain", "error", `VIOT alarm ${id}: ${e.message}`, {}));
      n++;
    }
    return n;
  }
}

// VariPhi Vision VMS, built in. Cameras, live stills, AI events and alerts, smart search
// (people, vehicles, plates, natural language), PTZ presets, devices (peripherals) and evidence.
// New VMS alerts become jobs here: the platform checks the VMS every 15 seconds, so no public
// address is needed. Sign in with a VMS user (the VMS's own Keycloak) or paste a token.
import { activity } from "./db.mjs";

const slug = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
const pick = (o, ...keys) => { for (const k of keys) { const v = k.split(".").reduce((a, p) => (a == null ? a : a[p]), o); if (v != null && v !== "") return v; } return null; };

/** One VMS alert in the shape a workflow trigger expects. */
export function alertToTrigger(a) {
  const kind = pick(a, "activity_type", "activity", "event_type", "type", "kind", "rule.activity_type", "rule_type") ?? pick(a, "rule_name", "rule.name") ?? "vms_alert";
  const conf = Number(pick(a, "confidence", "score", "event.confidence", "max_confidence"));
  return {
    module: "vms", source: "variphi_vms",
    alert: slug(kind) || "vms_alert",
    zone: pick(a, "zone", "zone_name", "zone_id", "event.zone", "rule.zone") ?? undefined,
    camera: String(pick(a, "camera", "camera_slug", "camera_id", "camera.slug", "camera.id", "event.camera") ?? ""),
    confidence: Number.isFinite(conf) ? (conf > 1 ? conf / 100 : conf) : undefined,
    vms_alert_id: String(pick(a, "id", "alert_id")),
    text: pick(a, "message", "description", "title", "rule_name", "rule.name") ?? `VMS alert: ${kind}`,
    severity: pick(a, "severity", "level", "priority") ?? undefined
  };
}

export class VisionVms {
  constructor(ctx) { this.ctx = ctx; this.session = null; this.firstPoll = true; }
  async cfg() { return (await this.ctx.settings.get()).vision_vms ?? {}; }
  async ready() { const c = await this.cfg(); return !!(c.enabled !== false && c.url && (c.token || (c.username && c.password) || c.auth === "none")); }
  base(c) { return String(c.url ?? "").replace(/\/+$/, ""); }

  /** The VMS signs people in with Keycloak; /api/auth/config says where. */
  async signIn(c, force = false) {
    if (c.auth === "none") return null;
    if (c.auth !== "login" && c.token) return String(c.token).trim();
    const key = `${c.url}|${c.username}`;
    const s = this.session;
    if (!force && s?.key === key && s.until - Date.now() > 30000) return s.access;
    const ac = await (await fetch(`${this.base(c)}/api/auth/config`, { signal: AbortSignal.timeout(15000) })).json().catch(() => ({}));
    const kc = pick(ac, "url", "keycloak_url", "keycloakUrl", "oidc.url", "authority", "issuer");
    if (!kc && (ac.bypass || ac.dev_bypass || ac.mode === "dev")) return null; // the VMS runs without sign-in
    const realm = pick(ac, "realm", "oidc.realm") ?? "vms";
    const client = pick(ac, "client_id", "clientId", "oidc.client_id", "oidc.clientId") ?? "vms";
    const tokenUrl = /\/realms\//.test(kc ?? "") ? `${String(kc).replace(/\/+$/, "")}/protocol/openid-connect/token` : `${String(kc ?? this.base(c)).replace(/\/+$/, "")}/realms/${realm}/protocol/openid-connect/token`;
    const form = s?.key === key && s.refresh && !force
      ? { grant_type: "refresh_token", refresh_token: s.refresh, client_id: client }
      : { grant_type: "password", username: c.username, password: c.password, client_id: client, scope: "openid" };
    let r = await fetch(tokenUrl, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form), signal: AbortSignal.timeout(20000) });
    if (!r.ok && form.grant_type === "refresh_token") return this.signIn(c, true);
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) throw Object.assign(new Error(`VariPhi Vision VMS sign-in failed: ${j.error_description ?? j.error ?? `HTTP ${r.status}`}. Check the user name and password, or use a token.`), { status: 401 });
    this.session = { key, access: j.access_token, refresh: j.refresh_token, until: Date.now() + Number(j.expires_in ?? 300) * 1000 };
    return j.access_token;
  }

  async api(path, { method = "GET", body, raw = false, cfg } = {}) {
    const c = cfg ?? (await this.cfg());
    if (!c.url) throw Object.assign(new Error("VariPhi Vision VMS is not set up: Settings → Integrations → VariPhi Vision VMS"), { status: 422 });
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await this.signIn(c, attempt > 0);
      const r = await fetch(`${this.base(c)}${path}`, { method, signal: AbortSignal.timeout(30000),
        headers: { accept: raw ? "*/*" : "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined });
      if (r.status === 401 && attempt === 0 && c.auth === "login") continue;
      if (!r.ok) {
        const t = await r.text();
        let d; try { d = JSON.parse(t).detail; } catch { d = t.slice(0, 200); }
        const why = { 401: "the VMS did not accept the sign-in", 403: "this VMS user may not do that (ask the VMS admin for the right role)", 404: "not found on the VMS" }[r.status];
        throw Object.assign(new Error(`VariPhi Vision VMS: ${why ?? (typeof d === "string" ? d : JSON.stringify(d))} (${r.status})`), { status: r.status >= 500 ? 502 : r.status });
      }
      if (raw) return { bytes: Buffer.from(await r.arrayBuffer()), type: (r.headers.get("content-type") ?? "").split(";")[0] };
      const text = await r.text();
      try { return JSON.parse(text); } catch { return text; }
    }
  }

  // ── Setup ──
  async test(c) {
    const health = await fetch(`${this.base(c)}/health`, { signal: AbortSignal.timeout(15000) }).then((r) => r.ok).catch(() => false);
    if (!health) return { ok: false, error: `No VMS answers at ${this.base(c)}. Check the address (e.g. https://vms.yoursite.local).` };
    try {
      const me = await this.api("/api/me", { cfg: c });
      const version = await this.api("/api/version", { cfg: c }).catch(() => null);
      const cams = await this.api("/api/cameras?limit=1000", { cfg: c }).catch(() => []);
      const list = Array.isArray(cams) ? cams : cams.items ?? [];
      return { ok: true, user: pick(me, "name", "preferred_username", "username", "email") ?? null, role: pick(me, "role", "roles.0") ?? null,
        version: pick(version, "version", "build", "git_sha") ?? null, cameras: list.length, online: list.filter((x) => /online|ok|up|true/i.test(String(pick(x, "status", "online", "health") ?? ""))).length };
    } catch (e) { return { ok: false, error: e.message }; }
  }

  async status() {
    const c = await this.cfg();
    const seen = (await this.ctx.db.query(`SELECT count(*) FILTER (WHERE seen_at > now() - interval '24 hours')::int today, max(seen_at) last_at FROM vms_alerts_seen WHERE fired`)).rows[0];
    return { configured: !!c.url, ready: await this.ready(), url: c.url ?? null, auth: c.auth ?? "login", user: c.username ?? null,
      alerts_to_jobs: c.alerts_to_jobs !== false, alerts_24h: seen.today, last_alert: seen.last_at };
  }

  // ── Alerts → jobs ──
  /** Checks the VMS for new alerts and starts a job for each. The first check only notes what is there. */
  async tick() {
    if (!(await this.ready())) return 0;
    const c = await this.cfg();
    if (c.alerts_to_jobs === false) return 0;
    const res = await this.api("/api/alerts?limit=50");
    const list = Array.isArray(res) ? res : res.items ?? res.alerts ?? res.data ?? [];
    const quiet = this.firstPoll && !(await this.ctx.db.query(`SELECT 1 FROM vms_alerts_seen LIMIT 1`)).rowCount;
    this.firstPoll = false;
    let n = 0;
    for (const a of list.slice().reverse()) {
      const id = String(pick(a, "id", "alert_id") ?? "");
      if (!id) continue;
      if (/resolved|closed|acknowledged/i.test(String(pick(a, "status", "state") ?? "")) && !quiet) { await this.ctx.db.query(`INSERT INTO vms_alerts_seen (id, fired) VALUES ($1,false) ON CONFLICT DO NOTHING`, [id]); continue; }
      const ins = await this.ctx.db.query(`INSERT INTO vms_alerts_seen (id, fired) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING id`, [id, !quiet]);
      if (!ins.rowCount || quiet) continue;
      const t = alertToTrigger(a);
      await activity(this.ctx.db, "brain", "alert", `VariPhi Vision VMS alert ${id}: ${t.text}`, { vms_alert_id: id, camera: t.camera });
      await this.ctx.runner.handleAlert({ type: "vms_alert", source: "variphi_vms", ...t }).catch((e) => activity(this.ctx.db, "brain", "error", `VMS alert ${id}: ${e.message}`, {}));
      n++;
    }
    return n;
  }

  // ── What workers use ──
  async snapshot(camera) {
    const img = await this.api(`/api/cameras/${encodeURIComponent(camera)}/snapshot`, { raw: true });
    if (!/^image\//.test(img.type)) throw new Error(`camera ${camera} sent ${img.type || "no picture"}`);
    return img;
  }
}

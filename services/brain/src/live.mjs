// Live feed for the Live view: who is doing what, with which system, right now.
import { EventEmitter } from "node:events";
import { el } from "./clients.mjs";

/** Which system a tool call touches, for drawing the line on the Live view. */
export function systemOf(tool, input = {}) {
  const g = tool?.group ?? "";
  if (g.startsWith("connector:")) return g.slice(10);
  if (g === "vision") return "vms";
  if (g === "channels") return ["whatsapp", "telegram"].includes(input.channel) ? input.channel : "sumi";
  if (["enterprise", "workflows", "followups", "telemetry", "workers"].includes(g)) return "eventlog";
  if (["memory", "routines"].includes(g)) return "memory";
  if (g === "team") return null;
  return g || null;
}

export class Live extends EventEmitter {
  constructor(ctx) {
    super();
    this.setMaxListeners(200);
    this.ctx = ctx;
    this.buffer = [];
    this.workers = new Map(); // id → { status, doing, since }
    this.seq = 0;
  }

  push(ev) {
    const e = { id: ++this.seq, at: new Date().toISOString(), ...ev };
    this.buffer.push(e);
    if (this.buffer.length > 120) this.buffer.shift();
    this.emit("event", e);
    return e;
  }

  /** status: thinking | acting | waiting | idle */
  setWorker(id, status, doing = null) {
    if (!id) return;
    const prev = this.workers.get(id);
    clearTimeout(prev?.timer);
    const w = { status, doing, since: new Date().toISOString() };
    if (status === "done") {
      w.status = "idle";
      w.timer = setTimeout(() => { this.workers.set(id, { status: "idle", doing: null, since: new Date().toISOString() }); this.emit("event", { id: ++this.seq, at: new Date().toISOString(), kind: "worker", worker: id, status: "idle" }); }, 4000);
      w.status = prev?.status === "idle" ? "idle" : "finishing";
    }
    this.workers.set(id, w);
    this.push({ kind: "worker", worker: id, status: w.status, doing });
  }

  async systems() {
    const site = await this.ctx.effectiveSite();
    const s = await this.ctx.settings.get();
    const modules = (site.modules ?? []).map((m) => ({ id: m.id, name: m.name, kind: "module", role: m.role }));
    const health = await el("/api/modules").catch(() => []);
    const ok = Object.fromEntries((health.modules ?? health ?? []).map?.((m) => [m.id, m.ok]) ?? []);
    const list = [
      ...modules.map((m) => ({ ...m, ok: ok[m.id] ?? null })),
      { id: "eventlog", name: "Event log", kind: "core", role: "Jobs, proof, dashboards", ok: true },
      { id: "memory", name: "Memory", kind: "core", role: "What workers know", ok: true }
    ];
    if (s.channels?.whatsapp?.token) list.push({ id: "whatsapp", name: "WhatsApp", kind: "channel", role: "Meta Cloud API", ok: true });
    if (s.channels?.telegram?.token) list.push({ id: "telegram", name: "Telegram", kind: "channel", role: "Bot", ok: true });
    for (const c of this.ctx.tools.connectors.summary()) list.push({ id: c.id, name: c.name, kind: "connector", role: c.type === "mcp" ? "MCP" : c.type === "openapi" ? "OpenAPI" : c.type, ok: c.ok });
    for (const h of (s.inboxes ?? []).filter((x) => x.enabled !== false)) list.push({ id: `in:${h.id}`, name: h.name, kind: "inbox", role: "Alert webhook", ok: true });
    return list;
  }

  async state() {
    const [workers, runs, stats, fus, appr, models, reviews] = await Promise.all([
      el("/api/workers").catch(() => this.ctx.site.workers ?? []),
      el("/api/runs?limit=12").catch(() => []),
      el("/api/stats/today").catch(() => null),
      el("/api/followups").catch(() => []),
      this.ctx.approvals.list("pending").catch(() => []),
      this.ctx.models?.summary().catch(() => []) ?? [],
      this.ctx.models?.list("pending").catch(() => []) ?? []
    ]);
    const open = runs.filter((r) => !r.closed).slice(0, 3);
    const jobs = [];
    for (const r of (open.length ? open : runs.slice(0, 1))) {
      const full = await el(`/api/runs/${r.event_id}`).catch(() => null);
      if (full) jobs.push({ event_id: r.event_id, name: full.name, zone: full.zone, closed: full.closed, opened_at: full.opened_at, steps: full.spec.steps.map((s) => ({ id: s.id, name: s.name ?? s.id, module: s.module, status: full.state[s.id]?.status ?? "pending", result: full.state[s.id]?.result ?? null })) });
    }
    return {
      brand: this.ctx.site.brand ? { name: this.ctx.site.brand.name, tagline: this.ctx.site.brand.tagline } : null,
      site: this.ctx.site.site,
      workers: workers.map((w) => ({ id: w.id, name: w.name, initials: w.initials, kind: w.kind, about: w.about, paused: w.status === "paused", ...(this.workers.get(w.id) ?? { status: "idle", doing: null }), timer: undefined })),
      systems: await this.systems(),
      jobs,
      kpis: { ...(stats ?? {}), being_chased: fus.filter((f) => ["open", "waiting"].includes(f.status)).length, approvals: appr.length + reviews.length },
      models: models.map((m) => ({ model: m.model, threshold: m.threshold, start_threshold: m.start_threshold, automation_pct: m.automation_pct, precision_pct: m.precision_pct, alerts: m.alerts, reviewed: m.reviewed, history: (m.history ?? []).slice(-12) })),
      reviews: reviews.slice(0, 4).map((r) => ({ id: r.id, question: r.question, score: r.score, threshold: r.threshold, event_id: r.event_id })),
      approvals: appr.slice(0, 4).map((a) => ({ id: a.id, worker: a.worker_id, title: a.title, reason: a.reason })),
      recent: this.buffer.slice(-40)
    };
  }
}

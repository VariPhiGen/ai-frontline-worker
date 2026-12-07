// Maintenance work orders. Always kept on the platform; when a maintenance system is connected
// (IBM Maximo, UpKeep, SAP PM notifications, or any REST API) each one is also raised there and its status read back.
import { activity } from "./db.mjs";

const PRI = { urgent: 1, high: 2, normal: 3, low: 4 };
const OPEN = ["open", "in_progress", "waiting"];

async function http(url, { method = "GET", headers = {}, body, timeout = 20000 } = {}) {
  const r = await fetch(url, { method, headers: { accept: "application/json", ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeout) });
  const text = await r.text();
  let d; try { d = text ? JSON.parse(text) : {}; } catch { d = { text }; }
  if (!r.ok) throw Object.assign(new Error(`${new URL(url).host} ${r.status}: ${d?.Error?.message ?? d?.error?.message?.value ?? d?.error?.message ?? d?.message ?? d?.error ?? text.slice(0, 160)}`), { status: 502 });
  return { data: d, headers: r.headers };
}

/** One adapter per system: create, status and a test. Field names follow each vendor's public API. */
export const SYSTEMS = {
  maximo: {
    name: "IBM Maximo", fields: ["url", "api_key", "site"],
    help: "Maximo Manage REST API (OSLC). An API key from Administration → API Keys, the Maximo address (https://host) and the site ID.",
    base: (c) => `${String(c.url).replace(/\/$/, "")}/maximo/oslc/os/mxwo`,
    hdr: (c) => ({ apikey: c.api_key }),
    async create(c, wo) {
      const { data } = await http(`${this.base(c)}?lean=1`, { method: "POST", headers: { ...this.hdr(c), properties: "wonum,status,href" },
        body: { siteid: c.site || undefined, description: wo.title.slice(0, 100), description_longdescription: wo.details || undefined, assetnum: wo.asset || undefined, location: wo.location || undefined, wopriority: PRI[wo.priority] ?? 3, worktype: wo.kind === "breakdown" ? "EM" : wo.kind === "preventive" ? "PM" : "CM" } });
      return { ref: data.wonum, status: data.status, link: data.href };
    },
    async status(c, ref) {
      const { data } = await http(`${this.base(c)}?lean=1&oslc.select=wonum,status,description&oslc.where=${encodeURIComponent(`wonum="${ref}"`)}`, { headers: this.hdr(c) });
      const m = data.member?.[0];
      return m ? { status: m.status, done: /^(COMP|CLOSE|CAN)/.test(m.status ?? "") } : null;
    },
    async test(c) { await http(`${this.base(c)}?lean=1&oslc.pageSize=1&oslc.select=wonum`, { headers: this.hdr(c) }); return "Maximo answered"; }
  },
  upkeep: {
    name: "UpKeep", fields: ["api_key"],
    help: "UpKeep API: the session token of an UpKeep user (POST /api/v2/auth with email and password gives one).",
    base: () => `${process.env.UPKEEP_API_BASE || "https://api.onupkeep.com"}/api/v2`,
    async create(c, wo) {
      const { data } = await http(`${this.base()}/work-orders/`, { method: "POST", headers: { "Session-Token": c.api_key },
        body: { title: wo.title.slice(0, 120), description: wo.details || undefined, priority: { urgent: 3, high: 2, normal: 1, low: 0 }[wo.priority] ?? 1, category: wo.kind === "safety" ? "Safety" : wo.kind === "preventive" ? "Preventive" : "Damage" } });
      const r = data.result ?? data;
      return { ref: r.id, status: r.status ?? "open" };
    },
    async status(c, ref) {
      const { data } = await http(`${this.base()}/work-orders/${encodeURIComponent(ref)}`, { headers: { "Session-Token": c.api_key } });
      const r = data.result ?? data;
      return { status: r.status, done: /complete/i.test(r.status ?? "") };
    },
    async test(c) { await http(`${this.base()}/work-orders/?limit=1`, { headers: { "Session-Token": c.api_key } }); return "UpKeep answered"; }
  },
  sap_pm: {
    name: "SAP PM (maintenance notifications)", fields: ["url", "username", "password", "notification_type"],
    help: "SAP S/4HANA API_MAINTNOTIFICATION (OData). The system address (https://host:port), a technical user, and the notification type (M1 malfunction, M2 activity).",
    base: (c) => `${String(c.url).replace(/\/$/, "")}/sap/opu/odata/sap/API_MAINTNOTIFICATION`,
    auth: (c) => ({ authorization: `Basic ${Buffer.from(`${c.username}:${c.password}`).toString("base64")}` }),
    async create(c, wo) {
      // OData writes need a CSRF token and its session cookie first.
      const pre = await fetch(`${this.base(c)}/`, { headers: { ...this.auth(c), "x-csrf-token": "Fetch", accept: "application/json" }, signal: AbortSignal.timeout(20000) });
      const csrf = pre.headers.get("x-csrf-token"), cookie = (pre.headers.getSetCookie?.() ?? []).map((x) => x.split(";")[0]).join("; ");
      const { data } = await http(`${this.base(c)}/MaintenanceNotification`, { method: "POST", headers: { ...this.auth(c), ...(csrf ? { "x-csrf-token": csrf } : {}), ...(cookie ? { cookie } : {}) },
        body: { NotificationText: wo.title.slice(0, 40), MaintNotifLongTextForEdit: [wo.title, wo.details].filter(Boolean).join("\n"), NotificationType: c.notification_type || "M1", MaintPriority: String(PRI[wo.priority] ?? 3),
          ...(wo.asset ? { TechnicalObject: wo.asset, TechObjIsEquipOrFuncnlLoc: "EAMS_EQUI" } : {}) } });
      const d = data.d ?? data;
      return { ref: d.MaintenanceNotification, status: d.NotifProcessingPhase ?? "open" };
    },
    async status(c, ref) {
      const { data } = await http(`${this.base(c)}/MaintenanceNotification('${encodeURIComponent(ref)}')`, { headers: this.auth(c) });
      const d = data.d ?? data;
      return { status: d.NotifProcessingPhaseDesc ?? d.NotifProcessingPhase, done: ["4", "5"].includes(String(d.NotifProcessingPhase)) };
    },
    async test(c) { await http(`${this.base(c)}/MaintenanceNotification?$top=1`, { headers: this.auth(c) }); return "SAP answered"; }
  },
  rest: {
    name: "Any maintenance system (REST)", fields: ["url", "api_key"],
    help: "Work orders are POSTed as JSON {title, details, priority, asset, location, kind, zone, case_id} to the address; the reply's id (or ref) is kept. GET address/<id> is read for status.",
    async create(c, wo) {
      const { data } = await http(c.url, { method: "POST", headers: c.api_key ? { authorization: /^(bearer|basic) /i.test(c.api_key) ? c.api_key : `Bearer ${c.api_key}` } : {}, body: wo });
      return { ref: data.id ?? data.ref ?? data.number ?? null, status: data.status ?? "open", link: data.url ?? data.link };
    },
    async status(c, ref) {
      const { data } = await http(`${String(c.url).replace(/\/$/, "")}/${encodeURIComponent(ref)}`, { headers: c.api_key ? { authorization: /^(bearer|basic) /i.test(c.api_key) ? c.api_key : `Bearer ${c.api_key}` } : {} });
      return { status: data.status, done: /^(done|closed|complete|completed|resolved)$/i.test(data.status ?? "") };
    },
    async test(c) { if (!/^https?:\/\//.test(c.url ?? "")) throw new Error("address is missing"); return "Address set; the first work order will show if it works"; }
  }
};

export class Maintenance {
  constructor(ctx) { this.ctx = ctx; }
  async cfg() { return (await this.ctx.settings.get()).maintenance ?? {}; }
  async system() { const c = await this.cfg(); return c.system && c.system !== "off" && SYSTEMS[c.system] ? { c, sys: SYSTEMS[c.system] } : null; }

  async nextId() {
    const r = await this.ctx.db.query(`SELECT count(*)::int n FROM maintenance_orders`);
    return `WO-${String(r.rows[0].n + 1).padStart(5, "0")}`;
  }

  /** Raises a work order: on the platform always, and in the connected maintenance system. */
  async create({ title, details, priority = "normal", asset, location, zone, kind = "corrective", case_id, event_id, owner, by }) {
    if (!title) throw Object.assign(new Error("a work order needs a title"), { status: 422 });
    const wo = { title: String(title).slice(0, 200), details: details ? String(details).slice(0, 2000) : null, priority: PRI[priority] ? priority : "normal", asset: asset ?? null, location: location ?? zone ?? null, zone: zone ?? null, kind, case_id: case_id ?? null, event_id: event_id ?? null };
    let ext = null, error = null;
    const s = await this.system();
    if (s) {
      try { ext = await s.sys.create(s.c, wo); }
      catch (e) { error = e.message; await activity(this.ctx.db, null, "maintenance", `${s.sys.name} did not take the work order "${wo.title}": ${e.message}. It is kept on the platform; it will be sent again.`); }
    }
    let id;
    for (let i = 0; i < 3; i++) {
      id = await this.nextId();
      const r = await this.ctx.db.query(`INSERT INTO maintenance_orders (id, title, details, priority, asset, location, zone, kind, case_id, event_id, owner, status, system, ext_ref, ext_status, ext_link, ext_error, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'open',$12,$13,$14,$15,$16,$17) ON CONFLICT (id) DO NOTHING`,
        [id, wo.title, wo.details, wo.priority, wo.asset, wo.location, wo.zone, wo.kind, wo.case_id, wo.event_id, owner ?? null, s ? s.c.system : null, ext?.ref ? String(ext.ref) : null, ext?.status ?? null, ext?.link ?? null, error, by ?? null]);
      if (r.rowCount) break;
    }
    if (wo.case_id) await this.ctx.desk?.log(wo.case_id, by ?? "ai:brain", "work_order", `Work order ${id}${ext?.ref ? ` (${s.sys.name} ${ext.ref})` : ""}: ${wo.title}`).catch(() => {});
    return this.get(id);
  }

  async get(id) {
    const r = (await this.ctx.db.query(`SELECT * FROM maintenance_orders WHERE id=$1 OR ext_ref=$1 LIMIT 1`, [String(id)])).rows[0];
    if (!r) throw Object.assign(new Error(`No work order ${id}`), { status: 404 });
    return r;
  }
  async list({ status, asset, open, limit = 30 } = {}) {
    const args = [], w = [];
    if (open === true || open === "true" || status === "open") w.push(`status = ANY('{open,in_progress,waiting}')`);
    else if (status) { args.push(status); w.push(`status=$${args.length}`); }
    if (asset) { args.push(`%${asset}%`); w.push(`(asset ILIKE $${args.length} OR title ILIKE $${args.length} OR location ILIKE $${args.length})`); }
    args.push(Math.min(Number(limit) || 30, 200));
    return (await this.ctx.db.query(`SELECT id, title, priority, asset, location, status, owner, system, ext_ref, ext_status, ext_error, case_id, created_at, updated_at FROM maintenance_orders ${w.length ? `WHERE ${w.join(" AND ")}` : ""} ORDER BY created_at DESC LIMIT $${args.length}`, args)).rows;
  }

  /** Status change or note from a person or worker (status here; the maintenance system keeps its own). */
  async update(id, { status, note, owner }, by) {
    const wo = await this.get(id);
    if (status && ![...OPEN, "done", "cancelled"].includes(status)) throw Object.assign(new Error("status is open, in_progress, waiting, done or cancelled"), { status: 422 });
    const notes = [...(wo.notes ?? []), ...(note ? [{ at: new Date().toISOString(), by: by ?? null, text: String(note).slice(0, 1000) }] : [])];
    await this.ctx.db.query(`UPDATE maintenance_orders SET status=COALESCE($2,status), owner=COALESCE($3,owner), notes=$4, updated_at=now(), done_at=CASE WHEN $2 IN ('done','cancelled') THEN now() ELSE done_at END WHERE id=$1`,
      [wo.id, status ?? null, owner ?? null, JSON.stringify(notes)]);
    if (wo.case_id && (status || note)) await this.ctx.desk?.log(wo.case_id, by ?? "ai:brain", "work_order", `${wo.id}${status ? ` → ${status}` : ""}${note ? `: ${note}` : ""}`).catch(() => {});
    return this.get(wo.id);
  }

  async test(c) { const sys = SYSTEMS[c?.system]; if (!sys) throw Object.assign(new Error("pick a maintenance system"), { status: 422 }); return { ok: true, note: await sys.test(c) }; }

  /** Every few minutes: send any that failed, and read back the status of open ones from the maintenance system. */
  async tick() {
    const s = await this.system();
    if (!s) return;
    const retry = (await this.ctx.db.query(`SELECT * FROM maintenance_orders WHERE ext_ref IS NULL AND status = ANY('{open,in_progress,waiting}') AND created_at > now() - interval '3 days' LIMIT 10`)).rows;
    for (const wo of retry) {
      try {
        const ext = await s.sys.create(s.c, wo);
        await this.ctx.db.query(`UPDATE maintenance_orders SET system=$2, ext_ref=$3, ext_status=$4, ext_link=$5, ext_error=NULL WHERE id=$1`, [wo.id, s.c.system, ext.ref ? String(ext.ref) : null, ext.status ?? null, ext.link ?? null]);
      } catch (e) { await this.ctx.db.query(`UPDATE maintenance_orders SET ext_error=$2 WHERE id=$1`, [wo.id, e.message]); }
    }
    const open = (await this.ctx.db.query(`SELECT * FROM maintenance_orders WHERE ext_ref IS NOT NULL AND system=$1 AND status = ANY('{open,in_progress,waiting}') ORDER BY updated_at LIMIT 20`, [s.c.system])).rows;
    for (const wo of open) {
      const st = await s.sys.status(s.c, wo.ext_ref).catch(() => null);
      if (!st) continue;
      if (st.status !== wo.ext_status || st.done) {
        await this.ctx.db.query(`UPDATE maintenance_orders SET ext_status=$2, status=CASE WHEN $3 THEN 'done' ELSE status END, done_at=CASE WHEN $3 THEN now() ELSE done_at END, updated_at=now() WHERE id=$1`, [wo.id, st.status ?? null, !!st.done]);
        if (st.done && wo.case_id) await this.ctx.desk?.log(wo.case_id, `module:${s.c.system}`, "work_order", `${wo.id} done in ${s.sys.name} (${st.status})`).catch(() => {});
      }
    }
  }
}

// Who is where, safety devices, and emergency mustering.
// Badge readers (Matrix COSEC, ZKTeco, HID, Honeywell…), location tags (UWB/BLE RTLS) and safety devices
// (gas detectors, lone-worker wearables, SOS buttons) push events to webhooks. A fire or gas alarm can start a muster:
// everyone on site (or in the zone) is asked "Are you safe?" with a ladder (WhatsApp, then a call), the PA announces it,
// people who badge at an assembly point are marked safe, and the roll call shows who is still missing.
import { timingSafeEqual } from "node:crypto";
import { activity } from "./db.mjs";
import { el } from "./clients.mjs";

const digits = (x) => String(x ?? "").replace(/\D/g, "");
const norm = (x) => String(x ?? "").trim().toLowerCase();
const pick = (o, keys) => { for (const k of keys) { const hit = Object.keys(o ?? {}).find((x) => x.toLowerCase().replace(/[^a-z]/g, "") === k); if (hit && o[hit] !== "" && o[hit] != null) return o[hit]; } return undefined; };
const list = (s) => String(s ?? "").split(/[,\n]/).map(norm).filter(Boolean);
const when = (v) => { if (v == null || v === "") return new Date(); const d = typeof v === "number" ? new Date(v < 1e12 ? v * 1000 : v) : new Date(String(v).replace(" ", "T")); return isNaN(d) ? new Date() : d; };

/** One access, location or device event in any common shape → { badge, employee_id, name, phone, zone, kind, at }. */
export function presenceEvent(row) {
  const kind = norm(pick(row, ["direction", "inout", "kind", "type", "event", "eventtype", "status"]) ?? "seen");
  return {
    badge: pick(row, ["badge", "card", "cardno", "cardnumber", "tag", "tagid", "uid"])?.toString() ?? null,
    employee_id: pick(row, ["employeeid", "empid", "empcode", "employeecode", "userid", "personid"])?.toString() ?? null,
    name: pick(row, ["name", "employeename", "username", "person"])?.toString() ?? null,
    phone: pick(row, ["mobile", "phone"])?.toString() ?? null,
    zone: pick(row, ["zone", "area", "location", "door", "reader", "readername", "doorname", "anchor", "site"])?.toString() ?? null,
    kind: /out|exit|leave|left/.test(kind) ? "out" : /in|entry|enter|granted/.test(kind) ? "in" : "seen",
    denied: /denied|invalid|reject/.test(kind),
    at: when(pick(row, ["time", "timestamp", "datetime", "at", "eventtime", "punchtime"]))
  };
}

/** A safety-device event (gas detector, wearable, SOS) in any common shape. */
export function deviceEvent(row) {
  const t = norm(pick(row, ["alarm", "alert", "type", "event", "eventtype", "alarmtype"]) ?? "");
  const type = /man.?down|no.?motion|fall/.test(t) ? "man_down" : /sos|panic|emergency/.test(t) ? "sos" : /gas|h2s|co\b|lel|o2|ch4|so2|nh3|cl2/.test(t) || pick(row, ["gas", "sensor", "gastype"]) ? "gas" : /battery/.test(t) ? "low_battery" : /offline|lost|no.?signal/.test(t) ? "device_offline" : t || "alarm";
  const level = norm(pick(row, ["level", "severity", "alarmlevel"]) ?? "");
  return {
    device: String(pick(row, ["device", "deviceid", "serial", "sn", "detector", "unit"]) ?? "device"),
    type, gas: pick(row, ["gas", "gastype", "sensor"])?.toString().toUpperCase() ?? null,
    value: pick(row, ["value", "reading", "ppm", "concentration"]) != null ? Number(pick(row, ["value", "reading", "ppm", "concentration"])) : null,
    unit: pick(row, ["unit", "units"]) ?? null, level: /high|alarm2|a2|crit/.test(level) ? "high" : /low|alarm1|a1|warn/.test(level) ? "low" : level || null,
    ...presenceEvent(row), at: when(pick(row, ["time", "timestamp", "datetime", "at", "eventtime"]))
  };
}

export class Safety {
  constructor(ctx) { this.ctx = ctx; }
  async cfg() { return (await this.ctx.settings.get()).safety_site ?? {}; }

  async verify(given) {
    const want = String((await this.cfg()).secret ?? "");
    const a = Buffer.from(String(given ?? "")), b = Buffer.from(want);
    return want.length >= 12 && a.length === b.length && timingSafeEqual(a, b);
  }

  /** People in People matched by badge, employee ID, mobile, then name. */
  async match(e, people) {
    people ??= await this.ctx.people.list({ all: true }).catch(() => []);
    const d = digits(e.phone);
    return people.find((p) => e.badge && [p.badge, p.employee_id].some((x) => x && String(x) === e.badge))
      ?? people.find((p) => e.employee_id && [p.employee_id, p.badge].some((x) => x && String(x) === e.employee_id))
      ?? (d.length >= 10 ? people.find((p) => [p.phone, p.whatsapp].some((x) => x && digits(x).endsWith(d.slice(-10)))) : null)
      ?? (e.name ? people.find((p) => norm(p.name) === norm(e.name)) : null) ?? null;
  }

  /** Badge and location events (webhook). Assembly-point readers mark people safe in a running muster. */
  async ingest(rows, source = "access") {
    const arr = Array.isArray(rows) ? rows : Array.isArray(rows?.data) ? rows.data : Array.isArray(rows?.events) ? rows.events : [rows];
    const c = await this.cfg();
    const people = await this.ctx.people.list({ all: true }).catch(() => []);
    const assembly = list(c.assembly_zones);
    let stored = 0, unmatched = 0, safe = 0;
    for (const row of arr.slice(0, 5000)) {
      if (!row || typeof row !== "object") continue;
      const e = presenceEvent(row);
      if (e.denied) { await activity(this.ctx.db, null, "access", `Access denied: ${e.name ?? e.badge ?? "unknown badge"} at ${e.zone ?? "a reader"}`, { event: e }); continue; }
      const p = await this.match(e, people);
      if (!p) unmatched++;
      await this.ctx.db.query(`INSERT INTO presence_events (person_id, name, badge, zone, kind, at, source) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [p?.id ?? null, p?.name ?? e.name ?? e.badge, e.badge ?? e.employee_id, e.zone, e.kind, e.at, source]);
      stored++;
      if (p && e.zone && assembly.includes(norm(e.zone))) safe += await this.markSafe(p.name, `badged at ${e.zone}`);
    }
    return { stored, unmatched, ...(safe ? { marked_safe: safe } : {}) };
  }

  /** Who is on site and where: the last event per person in the last hours. An "out" at a gate reader means they left. */
  async onSite({ zone, hours } = {}) {
    const c = await this.cfg();
    const gates = list(c.gate_zones);
    const h = Number(hours ?? c.presence_hours ?? 14);
    const rows = (await this.ctx.db.query(`SELECT DISTINCT ON (coalesce(person_id, badge)) person_id, name, badge, zone, kind, at, source FROM presence_events
      WHERE at > now() - ($1 || ' hours')::interval ORDER BY coalesce(person_id, badge), at DESC, id DESC`, [String(h)])).rows;
    let here = rows.filter((r) => !(r.kind === "out" && (gates.includes(norm(r.zone)) || !gates.length)) && norm(r.zone) !== "outside");
    let basis = "access";
    if (!here.length) {
      // No badge or tag data: attendance tells who came in today.
      const t = await this.ctx.workforce?.today({}).catch(() => null);
      if (t?.present?.length) { here = t.present.map((p) => ({ name: p.name, zone: p.zone ?? null, kind: "in", at: null, source: "attendance" })); basis = "attendance"; }
    }
    const people = await this.ctx.people.list({ all: true }).catch(() => []);
    const out = here.map((r) => {
      const p = r.person_id ? people.find((x) => x.id === r.person_id) : people.find((x) => norm(x.name) === norm(r.name));
      return { name: p?.name ?? r.name, person_id: p?.id ?? null, role: p?.role ?? null, zone: r.zone, since: r.at, source: r.source, phone: p?.phone ?? null, known: !!p };
    }).filter((r) => !zone || norm(r.zone).includes(norm(zone)) || (gates.includes(norm(r.zone)) && false));
    return { count: out.length, basis, people: out };
  }

  // ── Mustering ──
  async active() { return (await this.ctx.db.query(`SELECT * FROM musters WHERE status='open' ORDER BY started_at DESC LIMIT 1`)).rows[0] ?? null; }

  /** Starts a roll call. Everyone on site (or in the zone) is asked if they are safe; the PA announces it. */
  async start({ reason, zone, by = "system", announce = true } = {}) {
    const open = await this.active();
    if (open) return this.status(open.id);
    const c = await this.cfg();
    const who = await this.onSite({ zone });
    const people = who.people.filter((p) => p.known);
    const id = `MU-${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "")}-${Math.random().toString(36).slice(2, 5)}`;
    const q = `EMERGENCY${zone ? ` in ${zone}` : ""}: ${reason || "evacuate"}. Go to your assembly point${c.assembly_zones ? ` (${list(c.assembly_zones).join(", ")})` : ""}. Are you safe?`;
    const caseRow = await this.ctx.desk.open({ title: `Muster: ${reason || "emergency"}${zone ? ` · ${zone}` : ""}`, worker: "brain", priority: "urgent", source: "muster", text: `${people.length} people to account for (${who.basis}).`, status: "working", by }).catch(() => null);
    await this.ctx.db.query(`INSERT INTO musters (id, reason, zone, case_id, started_by, expected) VALUES ($1,$2,$3,$4,$5,$6)`,
      [id, reason ?? null, zone ?? null, caseRow?.id ?? null, by, JSON.stringify(people.map((p) => ({ name: p.name, zone: p.zone, role: p.role })))]);
    if (announce) this.ctx.voice?.announce({ text: `Emergency${zone ? ` in ${zone}` : ""}. ${reason || ""}. Everyone go to the assembly point now.`, zone: zone ?? "all", worker: "brain" }).catch(() => {});
    const ladder = c.muster_ladder?.length ? c.muster_ladder : [{ channel: "whatsapp", wait_s: 90 }, { channel: "call", wait_s: 120 }];
    for (const p of people) {
      // No case on each question: answers are counted by rule, without starting the AI for every reply.
      const w = await this.ctx.desk.ask({ worker: "brain", kind: "answer", question: q, answers: ["safe", "need_help"], to: p.name, ladder, deadline_s: Number(c.muster_minutes ?? 30) * 60, by }).catch((e) => ({ error: e.message }));
      await this.ctx.db.query(`INSERT INTO muster_people (muster_id, name, wait_id, status, note) VALUES ($1,$2,$3,$4,$5)`, [id, p.name, w?.id ?? null, w?.error ? "unreachable" : "asked", w?.error ?? null]);
    }
    await activity(this.ctx.db, "brain", "muster", `Muster ${id} started: ${reason ?? "emergency"}${zone ? ` in ${zone}` : ""}, ${people.length} people asked`, { muster: id });
    this.ctx.live?.push?.({ kind: "alert", from: "safety", worker: "brain", text: `Muster: ${people.length} people to account for`, zone: zone ?? null });
    return this.status(id);
  }

  async markSafe(name, note) {
    const m = await this.active();
    if (!m) return 0;
    const r = await this.ctx.db.query(`UPDATE muster_people SET status='safe', note=$3, at=now() WHERE muster_id=$1 AND lower(name)=lower($2) AND status <> 'safe' RETURNING wait_id`, [m.id, name, note ?? null]);
    for (const x of r.rows) if (x.wait_id) await this.ctx.desk.cancelWait(x.wait_id, `marked safe: ${note ?? ""}`).catch(() => {});
    return r.rowCount;
  }

  /** Roll call: answers come from the questions' waits; badges at assembly points and manual marks count too. */
  async status(id) {
    const m = id ? (await this.ctx.db.query(`SELECT * FROM musters WHERE id=$1`, [id])).rows[0] : await this.active() ?? (await this.ctx.db.query(`SELECT * FROM musters ORDER BY started_at DESC LIMIT 1`)).rows[0];
    if (!m) throw Object.assign(new Error("No muster has run."), { status: 404 });
    const rows = (await this.ctx.db.query(`SELECT mp.*, w.status AS wait_status, w.answer, w.rung, w.said FROM muster_people mp LEFT JOIN desk_waits w ON w.id = mp.wait_id WHERE mp.muster_id=$1 ORDER BY mp.name`, [m.id])).rows;
    for (const r of rows) {
      if (r.status === "asked" && r.wait_status === "answered") {
        const st = r.answer === "safe" ? "safe" : "needs_help";
        await this.ctx.db.query(`UPDATE muster_people SET status=$3, note=$4, at=now() WHERE muster_id=$1 AND name=$2`, [m.id, r.name, st, r.said ?? null]);
        r.status = st;
        if (st === "needs_help" && m.case_id) await this.ctx.desk.log(m.case_id, r.name, "note", `${r.name} NEEDS HELP${r.said ? `: ${r.said}` : ""}`).catch(() => {});
      }
    }
    const by = (s) => rows.filter((r) => r.status === s).map((r) => r.name);
    const missing = rows.filter((r) => ["asked", "unreachable"].includes(r.status)).map((r) => r.name);
    return { id: m.id, status: m.status, reason: m.reason, zone: m.zone, started_at: m.started_at, case_id: m.case_id, total: rows.length,
      safe: by("safe"), need_help: by("needs_help"), missing, unreachable: by("unreachable"), all_accounted: !missing.length && !by("needs_help").length };
  }

  async end(id, { by, note } = {}) {
    const m = id ? (await this.ctx.db.query(`SELECT * FROM musters WHERE id=$1`, [id])).rows[0] : await this.active();
    if (!m) throw Object.assign(new Error("No muster is running."), { status: 404 });
    const s = await this.status(m.id);
    for (const r of (await this.ctx.db.query(`SELECT wait_id FROM muster_people WHERE muster_id=$1 AND wait_id IS NOT NULL`, [m.id])).rows) await this.ctx.desk.cancelWait(r.wait_id, "muster ended").catch(() => {});
    await this.ctx.db.query(`UPDATE musters SET status='closed', ended_at=now(), ended_by=$2 WHERE id=$1`, [m.id, by ?? null]);
    const summary = `Muster ${m.id} ended${by ? ` by ${by}` : ""}: ${s.safe.length} safe, ${s.need_help.length} needed help, ${s.missing.length} not accounted for${s.missing.length ? ` (${s.missing.join(", ")})` : ""}.${note ? ` ${note}` : ""}`;
    if (m.case_id) await this.ctx.desk.close(m.case_id, { summary, by: by ?? "system" }).catch(() => {});
    await activity(this.ctx.db, "brain", "muster", summary);
    return { ...s, status: "closed", summary };
  }

  /** Alerts that start a muster by themselves (Settings → Field and plant → Safety). */
  async onAlert(payload) {
    const c = await this.cfg();
    if (!c.auto_muster) return null;
    const words = list(c.muster_on || "fire, smoke, evacuat, gas_leak, toxic, explosion");
    const t = norm(`${payload.alert ?? ""} ${payload.trigger?.alert ?? ""} ${payload.rule ?? ""} ${payload.text ?? ""}`);
    if (!words.some((w) => t.includes(w))) return null;
    if (payload.type === "telemetry" && payload.phase === "clear") return null;
    return this.start({ reason: payload.text ?? payload.alert ?? payload.rule ?? "alarm", zone: c.muster_scope === "zone" ? payload.zone ?? payload.trigger?.zone : undefined, by: "rule" }).catch((e) => activity(this.ctx.db, "brain", "muster", `Muster could not start: ${e.message}`));
  }

  // ── Safety devices ──
  /** Gas detectors, lone-worker wearables, SOS buttons: readings become telemetry, alarms become alerts. */
  async device(rows) {
    const arr = Array.isArray(rows) ? rows : Array.isArray(rows?.events) ? rows.events : [rows];
    const out = [];
    const people = await this.ctx.people.list({ all: true }).catch(() => []);
    for (const row of arr.slice(0, 500)) {
      const e = deviceEvent(row);
      const p = await this.match(e, people);
      if (e.zone || p) await this.ctx.db.query(`INSERT INTO presence_events (person_id, name, badge, zone, kind, at, source) VALUES ($1,$2,$3,$4,'seen',$5,'device')`, [p?.id ?? null, p?.name ?? e.name ?? e.device, e.badge ?? e.device, e.zone, e.at]);
      if (e.value != null && !isNaN(e.value)) await el("/api/telemetry/ingest", "POST", [{ asset: e.device.toLowerCase().replace(/[^a-z0-9_.-]+/g, "_"), metric: (e.gas ?? e.type).toLowerCase(), value: e.value }]).catch(() => {});
      if (["low_battery", "device_offline"].includes(e.type)) { await activity(this.ctx.db, null, "device", `${e.device}: ${e.type.replace("_", " ")}${p ? ` (${p.name})` : ""}`); out.push({ device: e.device, type: e.type, alert: false }); continue; }
      if (e.type === "gas" && e.level !== "high" && e.level !== "low" && e.value == null) { out.push({ device: e.device, type: e.type, alert: false }); continue; }
      const who = p?.name ?? e.name ?? null;
      const text = e.type === "gas" ? `${e.gas ?? "Gas"} ${e.level === "high" ? "HIGH alarm" : "alarm"}${e.value != null ? ` ${e.value}${e.unit ? ` ${e.unit}` : ""}` : ""} on ${e.device}${who ? ` (${who})` : ""}${e.zone ? ` in ${e.zone}` : ""}`
        : e.type === "man_down" ? `MAN DOWN: ${who ?? e.device}${e.zone ? ` in ${e.zone}` : ""} is not moving` : e.type === "sos" ? `SOS from ${who ?? e.device}${e.zone ? ` in ${e.zone}` : ""}` : `${e.type} from ${e.device}${who ? ` (${who})` : ""}`;
      const severity = ["man_down", "sos"].includes(e.type) || e.level === "high" ? "critical" : "high";
      const alert = { module: "wearable", alert: e.type === "gas" ? "gas_alarm" : e.type, severity, text, zone: e.zone ?? p?.zone ?? undefined, source: "safety-device",
        trigger: { module: "wearable", alert: e.type === "gas" ? "gas_alarm" : e.type, severity, text, zone: e.zone ?? p?.zone ?? undefined, device: e.device, person: who, gas: e.gas, value: e.value } };
      const r = await this.ctx.runner.handleAlert(alert).catch((err) => ({ error: err.message }));
      out.push({ device: e.device, type: e.type, person: who, alert: true, handled: r?.handled ?? (r?.event_id ? "workflow" : r?.case_id ? "case" : r?.error ?? "sent") });
    }
    return { events: out };
  }
}

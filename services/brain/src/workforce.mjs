// People systems: attendance punches from any HRMS or biometric system, and shared calendars (Google, Outlook, any iCal link).
// Attendance arrives two ways: pushed to a webhook (Keka, Darwinbox, Zoho People, greytHR, eSSL/ZKTeco bridges, Zoho Flow, Power Automate)
// or pulled from a report link (JSON or CSV) on a schedule. Punches are matched to People by employee ID, then mobile, then name.
import { timingSafeEqual } from "node:crypto";
import { activity } from "./db.mjs";
import { restSignIn } from "./oauth.mjs";

const digits = (x) => String(x ?? "").replace(/\D/g, "");
const pick = (o, keys) => { for (const k of keys) { const hit = Object.keys(o).find((x) => x.toLowerCase().replace(/[^a-z]/g, "") === k); if (hit && o[hit] !== "" && o[hit] != null) return o[hit]; } return undefined; };

/** Splits a CSV line, honouring quotes. */
function csvLine(l) {
  const out = []; let cur = "", q = false;
  for (let i = 0; i < l.length; i++) {
    const c = l[i];
    if (q) { if (c === '"' && l[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
    else if (c === '"') q = true; else if (c === ",") { out.push(cur); cur = ""; } else cur += c;
  }
  out.push(cur);
  return out.map((x) => x.trim());
}
export function parseCsv(text) {
  const lines = String(text).replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return [];
  const head = csvLine(lines[0]);
  return lines.slice(1).map((l) => Object.fromEntries(csvLine(l).map((v, i) => [head[i] ?? `col${i}`, v])));
}

/** Parses a date or "dd/mm/yyyy hh:mm[:ss]" (common in Indian HRMS exports) in the site time zone offset. */
export function when(v, day, offset = "+05:30") {
  if (v == null || v === "") return null;
  if (typeof v === "number") return new Date(v < 1e12 ? v * 1000 : v);
  const s = String(v).trim();
  let m;
  if ((m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?$/i))) {
    let h = Number(m[4]); if (m[7]) h = (h % 12) + (/pm/i.test(m[7]) ? 12 : 0);
    return new Date(`${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}T${String(h).padStart(2, "0")}:${m[5]}:${m[6] ?? "00"}${offset}`);
  }
  if ((m = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?$/i)) && day) {
    let h = Number(m[1]); if (m[4]) h = (h % 12) + (/pm/i.test(m[4]) ? 12 : 0);
    return new Date(`${day}T${String(h).padStart(2, "0")}:${m[2]}:${m[3] ?? "00"}${offset}`);
  }
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(s)) return new Date(`${s.replace(" ", "T")}${s.length === 16 ? ":00" : ""}${offset}`);
  const d = new Date(s);
  return isNaN(d) ? null : d;
}

/** Any punch shape → { employee_id, name, phone, kind: in|out, at }. A row with first-in and last-out gives two punches. */
export function punches(row, offset) {
  const emp = pick(row, ["employeeid", "empid", "employeecode", "empcode", "employeenumber", "employeeno", "userid", "badge", "erecno", "id"]);
  const name = pick(row, ["employeename", "name", "fullname", "displayname", "user"]);
  const phone = pick(row, ["mobile", "phone", "mobilenumber", "phonenumber"]);
  const day = String(pick(row, ["date", "day", "attendancedate", "workdate"]) ?? "").trim();
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : (day.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/) ? day.replace(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/, (_, d, m, y) => `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`) : null);
  const base = { employee_id: emp != null ? String(emp) : null, name: name ? String(name) : null, phone: phone ? String(phone) : null };
  const firstIn = pick(row, ["firstin", "checkin", "checkintime", "intime", "punchin", "clockin", "firstcheckin"]);
  const lastOut = pick(row, ["lastout", "checkout", "checkouttime", "outtime", "punchout", "clockout", "lastcheckout"]);
  const out = [];
  if (firstIn || lastOut) {
    const a = when(firstIn, iso, offset), b = when(lastOut, iso, offset);
    if (a) out.push({ ...base, kind: "in", at: a });
    if (b) out.push({ ...base, kind: "out", at: b });
    return out;
  }
  const t = when(pick(row, ["time", "timestamp", "punchtime", "at", "datetime", "logtime"]), iso, offset);
  if (!t) return out;
  const k = String(pick(row, ["kind", "type", "direction", "status", "inout", "punchtype", "event"]) ?? "in").toLowerCase();
  out.push({ ...base, kind: /out|exit|0$|checkout|logout/.test(k) ? "out" : "in", at: t });
  return out;
}

/** Minimal iCal reader: VEVENTs with start, end, summary, location; all-day and UTC/zone times. Weekly/daily repeats are expanded for 60 days. */
export function parseIcs(text, offset = "+05:30") {
  const raw = String(text).replace(/\r?\n[ \t]/g, "").split(/\r?\n/);
  const out = []; let ev = null;
  const dt = (v, params) => {
    if (/^\d{8}$/.test(v)) return { at: new Date(`${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}T00:00:00${offset}`), allDay: true };
    const m = v.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/);
    if (!m) return null;
    return { at: new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}${m[7] ? "Z" : offset}`), allDay: false, tz: params };
  };
  for (const line of raw) {
    if (line === "BEGIN:VEVENT") { ev = {}; continue; }
    if (line === "END:VEVENT") { if (ev?.start) out.push(ev); ev = null; continue; }
    if (!ev) continue;
    const i = line.indexOf(":"); if (i < 0) continue;
    const [key, ...params] = line.slice(0, i).split(";"), val = line.slice(i + 1);
    const un = (s) => s.replace(/\\n/gi, " ").replace(/\\([,;\\])/g, "$1");
    if (key === "DTSTART") { const d = dt(val, params.join(";")); if (d) { ev.start = d.at; ev.all_day = d.allDay; } }
    else if (key === "DTEND") { const d = dt(val); if (d) ev.end = d.at; }
    else if (key === "SUMMARY") ev.title = un(val);
    else if (key === "LOCATION") ev.location = un(val);
    else if (key === "DESCRIPTION") ev.notes = un(val).slice(0, 300);
    else if (key === "RRULE") ev.rrule = val;
    else if (key === "STATUS") ev.status = val;
  }
  const horizon = Date.now() + 60 * 86400000, all = [];
  for (const e of out) {
    if (e.status === "CANCELLED") continue;
    e.end ??= new Date(e.start.getTime() + (e.all_day ? 86400000 : 3600000));
    all.push(e);
    const f = e.rrule?.match(/FREQ=(DAILY|WEEKLY)/)?.[1];
    if (!f) continue;
    const step = (f === "DAILY" ? 1 : 7) * 86400000 * Number(e.rrule.match(/INTERVAL=(\d+)/)?.[1] ?? 1);
    const until = e.rrule.match(/UNTIL=(\d{8})/) ? new Date(`${e.rrule.match(/UNTIL=(\d{8})/)[1].replace(/(\d{4})(\d{2})(\d{2})/, "$1-$2-$3")}T23:59:59${offset}`).getTime() : horizon;
    let count = Number(e.rrule.match(/COUNT=(\d+)/)?.[1] ?? 400);
    for (let t = e.start.getTime() + step; t <= Math.min(until, horizon) && --count > 0; t += step) {
      if (t + (e.end - e.start) < Date.now() - 86400000) continue;
      all.push({ ...e, start: new Date(t), end: new Date(t + (e.end - e.start)), repeat: true });
    }
  }
  return all.sort((a, b) => a.start - b.start);
}

export class Workforce {
  constructor(ctx) { this.ctx = ctx; this.ics = new Map(); }
  async cfg() { return (await this.ctx.settings.get()).workforce ?? {}; }
  async offset() {
    const tz = (await this.ctx.settings.get()).desk?.timezone || "Asia/Kolkata";
    const p = new Intl.DateTimeFormat("en", { timeZone: tz, timeZoneName: "longOffset" }).formatToParts(new Date()).find((x) => x.type === "timeZoneName")?.value ?? "GMT+05:30";
    return { tz, offset: p === "GMT" ? "+00:00" : p.replace("GMT", "") };
  }

  verify(given) {
    return this.cfg().then((c) => {
      const want = String(c.attendance?.secret ?? "");
      const a = Buffer.from(String(given ?? "")), b = Buffer.from(want);
      return want.length >= 12 && a.length === b.length && timingSafeEqual(a, b);
    });
  }

  /** Stores punches (from the webhook, a pulled report, or a worker), matched to People. */
  async ingest(rows, source = "webhook") {
    const list = Array.isArray(rows) ? rows : Array.isArray(rows?.data) ? rows.data : Array.isArray(rows?.records) ? rows.records : [rows];
    const { offset } = await this.offset();
    const people = await this.ctx.people.list({ all: true }).catch(() => []);
    let stored = 0, unmatched = 0;
    for (const row of list.slice(0, 5000)) {
      if (!row || typeof row !== "object") continue;
      for (const p of punches(row, offset)) {
        const d = digits(p.phone);
        const who = people.find((x) => p.employee_id && String(x.employee_id ?? "") === p.employee_id)
          ?? (d.length >= 10 ? people.find((x) => [x.phone, x.whatsapp].some((y) => y && digits(y).endsWith(d.slice(-10)))) : null)
          ?? (p.name ? people.find((x) => x.name.toLowerCase() === p.name.toLowerCase()) : null);
        if (!who) unmatched++;
        const r = await this.ctx.db.query(`INSERT INTO attendance (person_id, name, employee_id, kind, at, source, raw) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
          [who?.id ?? null, who?.name ?? p.name, p.employee_id ?? who?.employee_id ?? who?.id ?? p.name ?? "?", p.kind, p.at, source, row]);
        stored += r.rowCount;
      }
    }
    if (stored) this.ctx.live?.push?.({ kind: "attendance", from: "people", worker: "brain", text: `${stored} attendance punch${stored === 1 ? "" : "es"} from ${source}` });
    return { stored, unmatched };
  }

  /** Pulls the report link (JSON or CSV), if one is set. */
  async pull() {
    const a = (await this.cfg()).attendance ?? {};
    if (!a.feed_url) return { skipped: "no report link" };
    const r = await fetch(a.feed_url, { headers: a.token ? { authorization: /^(bearer|basic|zoho-oauthtoken) /i.test(a.token) ? a.token : `Bearer ${a.token}` } : {}, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`Attendance report ${r.status}`);
    const text = await r.text();
    const rows = /^\s*[[{]/.test(text) ? JSON.parse(text) : parseCsv(text);
    return this.ingest(rows, "report");
  }

  /** Who came in today, who has left, and who on the current shift has not punched in yet. */
  async today({ zone, shift } = {}) {
    const { tz } = await this.offset();
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
    const rows = (await this.ctx.db.query(`SELECT person_id, name, employee_id, kind, at FROM attendance WHERE (at AT TIME ZONE $1)::date = $2::date ORDER BY at`, [tz, day])).rows;
    const by = new Map();
    for (const r of rows) {
      const k = r.person_id ?? `?${r.employee_id}`;
      const e = by.get(k) ?? { person_id: r.person_id, name: r.name, first_in: null, last_out: null, punches: 0 };
      e.punches++;
      if (r.kind === "in") { e.first_in ??= r.at; e.last_in = r.at; } else e.last_out = r.at;
      by.set(k, e);
    }
    const people = (await this.ctx.people.list(zone ? { zone } : {}).catch(() => [])).filter((p) => !shift || String(p.shift ?? "").toLowerCase() === String(shift).toLowerCase());
    const fmt = (d) => d ? new Intl.DateTimeFormat("en-IN", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(d)) : null;
    const present = [], left = [], notIn = [];
    for (const p of people) {
      const e = by.get(p.id);
      if (e && (!e.last_out || (e.last_in && new Date(e.last_in) > new Date(e.last_out)))) present.push({ name: p.name, role: p.role, zone: p.zone, in: fmt(e.first_in) });
      else if (e) left.push({ name: p.name, in: fmt(e.first_in), out: fmt(e.last_out) });
      else if (p.shift && (await this.ctx.desk.onDuty(p))) notIn.push({ name: p.name, role: p.role, zone: p.zone, shift: p.shift, phone: p.phone });
    }
    const unknown = [...by.values()].filter((e) => !e.person_id).map((e) => ({ name: e.name, in: fmt(e.first_in) }));
    return { day, present, left, on_shift_not_in: notIn, not_in_people: unknown, punches: rows.length,
      note: rows.length ? undefined : "No attendance punches today. Connect attendance in Settings → Field and plant." };
  }

  /** At shift start plus the grace time, people due who have not punched in become one alert (once per shift per day). */
  async noShowCheck() {
    const c = (await this.cfg()).attendance ?? {};
    if (!c.no_show_alerts) return;
    const d = (await this.ctx.settings.get()).desk ?? {};
    const { tz } = await this.offset();
    const parts = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date());
    const [h, m] = parts.split(":").map(Number), now = h * 60 + m, grace = Number(c.grace_min ?? 20);
    for (const s of d.shifts ?? []) {
      const [sh, sm] = s.start.split(":").map(Number), due = (sh * 60 + sm + grace) % 1440;
      if (now < due || now > due + 30) continue;
      const day = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
      if (!(await this.ctx.desk.once(`noshow:${s.name}:${day}`))) continue;
      const t = await this.today({ shift: s.name });
      if (!t.punches || !t.on_shift_not_in.length) continue;
      const text = `Shift ${s.name}: ${t.on_shift_not_in.length} not punched in ${grace} minutes after start: ${t.on_shift_not_in.map((p) => `${p.name}${p.zone ? ` (${p.zone})` : ""}`).join(", ")}`;
      await this.ctx.runner.handleAlert({ module: "people", alert: "no_show", severity: "medium", text, source: "attendance", trigger: { module: "people", alert: "no_show", text, shift: s.name, people: t.on_shift_not_in.map((p) => p.name) } }).catch(() => {});
    }
  }

  // ── Calendars ──
  calendars(c) {
    return String(c.calendars ?? "").split("\n").map((l) => l.split("=")).filter((x) => x.length >= 2 && x[0].trim())
      .map(([n, ...u]) => ({ name: n.trim(), url: u.join("=").trim().replace(/^webcal:/, "https:") })).filter((x) => /^https?:\/\//.test(x.url));
  }
  /** Signed-in Google Calendar and Outlook Calendar integrations (Settings → Integrations). */
  async accounts() {
    const list = await this.ctx.tools?.connectors?.configured().catch(() => []) ?? [];
    return list.filter((c) => ["google-calendar", "outlook-calendar"].includes(c.template));
  }

  /** Events from a Google or Outlook account between two times. */
  async accountEvents(acc, start, end, q, offset) {
    const token = await restSignIn.accessToken(this.ctx, acc);
    const base = String(acc.base_url || (acc.template === "google-calendar" ? "https://www.googleapis.com/calendar/v3" : "https://graph.microsoft.com/v1.0")).replace(/\/$/, "");
    const get = async (url, headers = {}) => {
      const r = await fetch(url, { headers: { authorization: `Bearer ${token}`, accept: "application/json", ...headers }, signal: AbortSignal.timeout(15000) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error?.message ?? (typeof d.error === "string" ? d.error : `HTTP ${r.status}`));
      return d;
    };
    const ids = String(acc.calendars ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    const out = [];
    if (acc.template === "google-calendar") {
      for (const id of ids.length ? ids : ["primary"]) {
        const d = await get(`${base}/calendars/${encodeURIComponent(id)}/events?${new URLSearchParams({ timeMin: start.toISOString(), timeMax: end.toISOString(), singleEvents: "true", orderBy: "startTime", maxResults: "250", ...(q ? { q } : {}) })}`);
        for (const e of d.items ?? []) {
          if (e.status === "cancelled") continue;
          const s0 = e.start?.dateTime ?? (e.start?.date ? `${e.start.date}T00:00:00${offset}` : null), e0 = e.end?.dateTime ?? (e.end?.date ? `${e.end.date}T00:00:00${offset}` : null);
          if (!s0) continue;
          out.push({ calendar: ids.length > 1 || id !== "primary" ? `${acc.name ?? "Google"} · ${d.summary ?? id}` : acc.name ?? "Google Calendar", title: e.summary ?? "(no title)", start: new Date(s0), end: new Date(e0 ?? s0), all_day: !!e.start?.date, location: e.location, notes: e.description?.slice(0, 300) });
        }
      }
    } else {
      const utc = (x) => (x ? new Date(`${String(x).replace(/(\.\d{3})\d*$/, "$1")}Z`) : null);
      for (const box of (ids.length ? ids : ["me"]).map((x) => (/^me$/i.test(x) ? null : x))) {
        const d = await get(`${base}/${box ? `users/${encodeURIComponent(box)}` : "me"}/calendarView?${new URLSearchParams({ startDateTime: start.toISOString(), endDateTime: end.toISOString(), $top: "200", $orderby: "start/dateTime", $select: "subject,start,end,location,isAllDay,bodyPreview,isCancelled" })}`, { prefer: 'outlook.timezone="UTC"' });
        for (const e of d.value ?? []) {
          if (e.isCancelled) continue;
          const title = e.subject ?? "(no title)";
          if (q && !`${title} ${e.location?.displayName ?? ""} ${e.bodyPreview ?? ""}`.toLowerCase().includes(String(q).toLowerCase())) continue;
          out.push({ calendar: box ? `${acc.name ?? "Outlook"} · ${box}` : acc.name ?? "Outlook Calendar", title, start: utc(e.start?.dateTime), end: utc(e.end?.dateTime), all_day: !!e.isAllDay, location: e.location?.displayName || undefined, notes: e.bodyPreview?.slice(0, 300) || undefined });
        }
      }
    }
    return out;
  }

  async events({ calendar, from, to, q } = {}) {
    const c = await this.cfg();
    const { offset } = await this.offset();
    const want = (name) => !calendar || name.toLowerCase().includes(String(calendar).toLowerCase());
    const cals = this.calendars(c).filter((x) => want(x.name));
    const accs = (await this.accounts()).filter((a) => want(a.name ?? a.id) || want(a.template));
    const all = [...this.calendars(c).map((x) => x.name), ...(await this.accounts()).map((a) => a.name ?? a.id)];
    if (!cals.length && !accs.length) throw Object.assign(new Error(all.length ? `No calendar called ${calendar}. Calendars: ${all.join(", ")}` : "No calendars connected. Sign in to Google Calendar or Outlook Calendar in Settings → Integrations, or add iCal links in Settings → Field and plant."), { status: 404 });
    const start = from ? new Date(from) : new Date(Date.now() - 3600000), end = to ? new Date(to) : new Date(start.getTime() + 7 * 86400000);
    const out = [], errors = [];
    for (const a of accs) {
      try { for (const e of await this.accountEvents(a, start, end, q, offset)) out.push({ ...e, start: e.start.toISOString(), end: e.end.toISOString() }); }
      catch (e) { errors.push(`${a.name ?? a.id}: ${e.message}`); }
    }
    for (const cal of cals) {
      try {
        let hit = this.ics.get(cal.url);
        if (!hit || Date.now() - hit.at > 10 * 60000) {
          const r = await fetch(cal.url, { signal: AbortSignal.timeout(15000) });
          if (!r.ok) throw new Error(`${r.status}`);
          hit = { at: Date.now(), events: parseIcs(await r.text(), offset) };
          this.ics.set(cal.url, hit);
        }
        for (const e of hit.events) if (e.end > start && e.start < end && (!q || `${e.title} ${e.location ?? ""} ${e.notes ?? ""}`.toLowerCase().includes(String(q).toLowerCase())))
          out.push({ calendar: cal.name, title: e.title, start: e.start.toISOString(), end: e.end.toISOString(), all_day: e.all_day, location: e.location, notes: e.notes });
      } catch (e) { errors.push(`${cal.name}: ${e.message}`); }
    }
    return { events: out.sort((a, b) => a.start.localeCompare(b.start)).slice(0, 100), ...(errors.length ? { errors } : {}) };
  }

  async status() {
    const c = await this.cfg();
    const last = (await this.ctx.db.query(`SELECT max(at) AS last, count(*) FILTER (WHERE at > now() - interval '1 day')::int AS day FROM attendance`)).rows[0];
    return { attendance: { webhook: (c.attendance?.secret ?? "").length >= 12, report: !!c.attendance?.feed_url, last_punch: last.last, punches_24h: last.day, no_show_alerts: !!c.attendance?.no_show_alerts },
      calendars: [...(await this.accounts()).map((a) => a.name ?? a.id), ...this.calendars(c).map((x) => x.name)] };
  }

  async tick() {
    const c = (await this.cfg()).attendance ?? {};
    if (c.feed_url) {
      const every = Math.max(Number(c.every_min ?? 15), 5) * 60000;
      if (!this.lastPull || Date.now() - this.lastPull >= every) {
        this.lastPull = Date.now();
        await this.pull().catch((e) => activity(this.ctx.db, null, "people", `Attendance report could not be read: ${e.message}`));
      }
    }
    await this.noShowCheck();
  }
}

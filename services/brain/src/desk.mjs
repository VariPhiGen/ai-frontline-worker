// The desk: each worker works a list of cases the way a person at a desk does.
// A case is one piece of work from first signal to close. Waiting on a person is saved (never a timer in
// memory), so an answer minutes or days later, from WhatsApp, Telegram, a SUMI call, the app or a colleague,
// picks the work up again, also after a restart. A heartbeat picks each worker's next case, ladders chase
// people who do not answer, and shift handovers, stand-ups and lessons keep people in charge.
import { randomBytes } from "node:crypto";
import { activity, nextId } from "./db.mjs";
import { allows } from "./people.mjs";
import { anyMatch } from "./guard.mjs";
import { mod, moduleConnected } from "./clients.mjs";

export const PRIORITY = { urgent: 0, high: 1, normal: 2, low: 3 };
const PNAME = ["urgent", "high", "normal", "low"];
const OPEN = ["new", "ready", "working", "waiting", "snoozed", "blocked"];
const err = (status, message) => Object.assign(new Error(message), { status });
const words = (s) => String(s ?? "").replace(/_/g, " ");
const digits = (s) => String(s ?? "").replace(/\D/g, "").slice(-10);

// ── Time on the site's clock ──
export const clock = (tz, d = new Date()) => {
  const f = (o) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, ...o }).format(d);
  return { hhmm: f({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" }), ymd: new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(d), weekday: new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short" }).format(d) };
};
/** "06:00-14:00" contains "09:30"? Works across midnight ("22:00-06:00"). */
export function inHours(range, hhmm) {
  const m = String(range ?? "").match(/(\d{1,2}):(\d{2})\s*[-–to]+\s*(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const a = +m[1] * 60 + +m[2], b = +m[3] * 60 + +m[4], [h, mi] = hhmm.split(":").map(Number), t = h * 60 + mi;
  return a <= b ? t >= a && t < b : t >= a || t < b;
}

// ── Reading an answer out of what a person said ──
const SAY = {
  approve: ["approve", "approved", "yes", "y", "ok", "okay", "haan", "han", "ha", "ji", "ji haan", "theek hai", "thik hai", "go ahead", "allow", "allowed", "agree", "sure", "done", "👍", "✅"],
  decline: ["decline", "declined", "no", "n", "nahi", "nahin", "na", "reject", "rejected", "deny", "denied", "don't", "do not", "mat karo", "stop", "❌", "👎"],
  acknowledged: ["ack", "acknowledged", "acknowledge", "ok", "okay", "seen", "noted", "got it", "on it", "coming", "aa raha", "haan", "yes", "done", "👍"],
  cleared: ["cleared", "clear", "all clear", "area clear", "safe", "khali", "theek hai", "done", "ok", "okay", "resolved"],
  need_help: ["need help", "help", "not clear", "unsafe", "not safe", "madad", "problem", "send help", "emergency"]
};
/** The answer a reply means, or null when it is unclear. Longest matching phrase wins; a tie between answers is unclear. */
export function readAnswer(text, answers) {
  const t = ` ${String(text ?? "").toLowerCase().replace(/[.,!?;:()"']/g, " ").replace(/\s+/g, " ").trim()} `;
  if (!t.trim()) return null;
  const hits = [];
  for (const a of answers) {
    const phrases = new Set([a.toLowerCase(), words(a).toLowerCase(), ...(SAY[a] ?? [])]);
    for (const p of phrases) {
      const emoji = /^\p{Extended_Pictographic}/u.test(p);
      let from = 0, at;
      while ((at = emoji ? t.indexOf(p, from) : t.indexOf(` ${p} `, from)) >= 0) { hits.push({ a, start: emoji ? at : at + 1, end: (emoji ? at : at + 1) + p.length }); from = at + 1; }
    }
  }
  if (!hits.length) return null;
  // Longest phrase wins ("not clear" over "clear"); a different answer elsewhere in the text makes it unclear ("yes no").
  hits.sort((x, y) => (y.end - y.start) - (x.end - x.start));
  const best = hits[0];
  const covered = (h) => hits.some((b) => b.a !== h.a && b.start <= h.start && b.end >= h.end && (b.end - b.start) > (h.end - h.start));
  const others = hits.filter((h) => h.a !== best.a && !covered(h));
  return others.length ? null : best.a;
}
/** An answer from a SUMI call: a field it noted, else what was said. */
export function answerFromCall(info, answers) {
  const x = info?.extracted && typeof info.extracted === "object" ? info.extracted : {};
  for (const k of ["decision", "answer", "approved", "approval", "response", "outcome", "status"]) {
    const v = x[k] ?? x[k.toUpperCase()];
    if (v === true) return answers.includes("approve") ? "approve" : answers[0];
    if (v === false) return answers.includes("decline") ? "decline" : null;
    if (v != null && v !== "") { const a = readAnswer(String(v), answers); if (a) return a; }
  }
  return readAnswer(info?.summary, answers) ?? null;
}

const code4 = () => { const A = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; const b = randomBytes(4); return [...b].map((x) => A[x % A.length]).join(""); };

export class Desk {
  constructor(ctx) { this.ctx = ctx; this.busy = new Set(); this.beating = false; }
  async cfg() { return (await this.ctx.settings.get()).desk ?? {}; }
  get db() { return this.ctx.db; }

  // ── Cases ────────────────────────────────────────────────
  async open({ title, worker = "brain", priority = "normal", due_at, source = "app", key, event_id, playbook = false, text, people, by = "system", status = "new" }) {
    if (!title?.trim()) throw err(422, "a case needs a title");
    const id = await nextId(this.db, "desk_cases", "CS");
    const p = typeof priority === "number" ? priority : PRIORITY[priority] ?? 2;
    await this.db.query(`INSERT INTO desk_cases (id, title, worker_id, status, priority, due_at, source, key, event_id, playbook, people)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [id, title.trim().slice(0, 200), worker, status, p, due_at ?? null, source, key ?? null, event_id ?? null, !!playbook, JSON.stringify(people ?? [])]);
    await this.log(id, by, "opened", text ? `${title}: ${text}` : title, { source, event_id });
    this.ctx.live?.push({ kind: "case", worker, id, status, text: title });
    return this.get(id, { lite: true });
  }

  async get(id, { lite = false } = {}) {
    const c = (await this.db.query(`SELECT * FROM desk_cases WHERE id=$1 OR event_id=$1 ORDER BY created_at DESC LIMIT 1`, [id])).rows[0];
    if (!c) throw err(404, `case ${id} not found`);
    c.priority_name = PNAME[c.priority] ?? "normal";
    if (lite) return c;
    c.log = (await this.db.query(`SELECT at, by_who AS by, kind, text, data FROM desk_log WHERE case_id=$1 ORDER BY id`, [c.id])).rows;
    c.waits = (await this.db.query(`SELECT * FROM desk_waits WHERE case_id=$1 ORDER BY created_at`, [c.id])).rows;
    return c;
  }

  async list({ worker, status, open, since, limit = 200 } = {}) {
    const a = [], w = [];
    if (worker) { a.push(worker); w.push(`worker_id=$${a.length}`); }
    if (status) { a.push(String(status).split(",")); w.push(`status = ANY($${a.length})`); }
    if (open) w.push(`status <> 'done'`);
    if (since) { a.push(since); w.push(`(status <> 'done' OR closed_at > $${a.length})`); }
    a.push(limit);
    const rows = (await this.db.query(`SELECT c.*, (SELECT json_build_object('code', code, 'question', question, 'asked', asked, 'rung', rung, 'kind', kind, 'since', created_at) FROM desk_waits x WHERE x.case_id=c.id AND x.status='open' ORDER BY created_at DESC LIMIT 1) AS waiting_on
      FROM desk_cases c ${w.length ? "WHERE " + w.join(" AND ") : ""} ORDER BY (status='done'), priority, COALESCE(due_at, created_at) LIMIT $${a.length}`, a)).rows;
    return rows.map((c) => ({ ...c, priority_name: PNAME[c.priority] ?? "normal" }));
  }

  async log(caseId, by, kind, text, data) {
    if (!caseId) return;
    await this.db.query(`INSERT INTO desk_log (case_id, by_who, kind, text, data) VALUES ($1,$2,$3,$4,$5)`, [caseId, by ?? "system", kind, String(text ?? "").slice(0, 2000), data ? JSON.stringify(data) : null]);
    await this.db.query(`UPDATE desk_cases SET updated_at=now() WHERE id=$1`, [caseId]);
  }

  /** Changes a case. A change of status resets the "no progress" counter. */
  async set(caseId, patch, by = "system", why, { keepStuck = false } = {}) {
    const c = await this.get(caseId, { lite: true });
    const cols = { status: patch.status, priority: patch.priority != null ? (typeof patch.priority === "number" ? patch.priority : PRIORITY[patch.priority] ?? c.priority) : undefined,
      worker_id: patch.worker, next_at: patch.next_at, due_at: patch.due_at, summary: patch.summary, title: patch.title };
    const sets = [], a = [c.id];
    for (const [k, v] of Object.entries(cols)) if (v !== undefined) { a.push(v); sets.push(`${k}=$${a.length}`); }
    if (patch.status && patch.status !== c.status && !keepStuck) sets.push("stuck=0");
    if (patch.status === "done") sets.push("closed_at=now()");
    if (!sets.length) return c;
    await this.db.query(`UPDATE desk_cases SET ${sets.join(", ")}, updated_at=now() WHERE id=$1`, a);
    if (why) await this.log(c.id, by, patch.status ?? "changed", why, patch);
    if (patch.status && patch.status !== c.status) this.ctx.live?.push({ kind: "case", worker: patch.worker ?? c.worker_id, id: c.id, status: patch.status, text: c.title });
    return this.get(c.id, { lite: true });
  }

  /** Ready to be worked again now (an answer came, a person left a note, a snooze ended). */
  async wake(caseId, by, why) {
    const c = await this.get(caseId, { lite: true });
    if (c.status === "done") return c;
    if (c.playbook) { if (why) await this.log(c.id, by, "note", why); return c; } // a workflow drives it
    return this.set(c.id, { status: "ready", next_at: null }, by, why);
  }

  async close(caseId, { summary, lesson, by = "system" } = {}) {
    const c = await this.get(caseId, { lite: true });
    if (c.status === "done") return c;
    for (const w of (await this.db.query(`SELECT id FROM desk_waits WHERE case_id=$1 AND status='open'`, [c.id])).rows) await this.cancelWait(w.id, "case closed");
    const out = await this.set(c.id, { status: "done", summary: summary ?? c.summary ?? null }, by, `Closed${summary ? `: ${summary}` : ""}`);
    if (lesson) await this.proposeLesson({ worker: c.worker_id, text: lesson, case_id: c.id, by });
    return out;
  }

  async handover(caseId, toWorker, note, by) {
    const c = await this.get(caseId, { lite: true });
    const w = await this.ctx.agent.worker(toWorker).catch(() => null);
    if (!w) throw err(404, `no worker called ${toWorker}`);
    await this.set(c.id, { worker: w.id, status: "ready", next_at: null }, by, `Handed from ${c.worker_id} to ${w.id}${note ? `: ${note}` : ""}`);
    for (const x of (await this.db.query(`SELECT id FROM desk_waits WHERE case_id=$1 AND status='open'`, [c.id])).rows) await this.db.query(`UPDATE desk_waits SET worker_id=$2 WHERE id=$1`, [x.id, w.id]);
    return this.get(c.id, { lite: true });
  }

  /** An open case for the same thing (same alert, zone, camera) in the last N minutes. */
  async findOpen(key, minutes = 30) {
    if (!key) return null;
    return (await this.db.query(`SELECT * FROM desk_cases WHERE key=$1 AND status <> 'done' AND updated_at > now() - make_interval(mins => $2) ORDER BY created_at DESC LIMIT 1`, [key, minutes])).rows[0] ?? null;
  }

  // ── People: who is on duty, who is above whom ──
  async onDuty(p) {
    const d = await this.cfg();
    const now = clock(d.timezone || "Asia/Kolkata").hhmm;
    if (!p?.shift) return true;
    const direct = inHours(p.shift, now);
    if (direct != null) return direct;
    const sh = (d.shifts ?? []).find((s) => s.name?.toLowerCase() === String(p.shift).toLowerCase());
    return sh ? inHours(`${sh.start}-${sh.end}`, now) !== false : true;
  }
  async above(role) { return ((await this.cfg()).role_above ?? {})[role] ?? null; }

  /** The person for a role (on duty now, this zone) or a name. Null when nobody is set. */
  async person(to, { zone, worker } = {}) {
    if (!to) return null;
    const P = this.ctx.people;
    const byName = await P.get(to).catch(() => null);
    if (byName) return byName;
    let list = await P.list({ role: to, zone, worker }).catch(() => []);
    if (!list.length && zone) list = await P.list({ role: to, worker }).catch(() => []);
    const duty = [];
    for (const p of list) if (await this.onDuty(p)) duty.push(p);
    const pool = duty.length ? duty : list;
    return pool.find((p) => p.zone === zone) ?? pool[0] ?? null;
  }

  /** Someone who wrote to a bot: the People entry with that number or Telegram chat. */
  async whoIs(channel, externalId) {
    const all = await this.ctx.people.list({}).catch(() => []);
    if (channel === "telegram") return all.find((p) => String(p.telegram ?? "") === String(externalId)) ?? null;
    const d = digits(externalId);
    return d.length >= 8 ? all.find((p) => [p.whatsapp, p.phone].some((x) => x && digits(x) === d)) ?? null : null;
  }

  // ── Waits ────────────────────────────────────────────────
  /**
   * Asks someone and waits, as long as it takes. Saved, so restarts lose nothing.
   * kind: approval (a person must answer) | answer (a fact; a colleague may answer when answer_by allows) | ack | colleague
   */
  async ask({ case_id, event_id, step_id, worker = "brain", kind = "answer", question, answers, to, zone, ladder, deadline_s, answer_by, approval_id, colleague, language, by, agent, close_on }) {
    if (!question) throw err(422, "what is the question?");
    const d = await this.cfg();
    answers = (answers?.length ? answers : kind === "ack" ? ["acknowledged"] : ["approve", "decline"]).map((a) => String(a).trim().toLowerCase().replace(/\s+/g, "_"));
    if (!ladder?.length) {
      const up = to ? await this.above(to) : null;
      ladder = (d.ladder ?? [{ channel: "whatsapp", wait_s: 120 }, { channel: "call", wait_s: 180 }]).map((x) => ({ ...x }));
      if (up && !ladder.some((r) => r.to)) ladder.push({ to: up, channel: "call", wait_s: 300 });
    }
    if (colleague) ladder = [{ channel: "colleague", to: colleague, wait_s: Number(deadline_s ?? 1800) }];
    // Which SUMI agent the calls in this ladder use (the workflow step's choice); default: the worker's own.
    if (agent) ladder = ladder.map((r) => (r.agent ? r : { ...r, agent }));
    const id = await nextId(this.db, "desk_waits", "W");
    let code; for (let i = 0; i < 20; i++) { code = code4(); if (!(await this.db.query(`SELECT 1 FROM desk_waits WHERE code=$1 AND status='open'`, [code])).rowCount) break; }
    const deadline = new Date(Date.now() + 1000 * Number(deadline_s ?? d.deadline_s ?? 3600));
    const ab = kind === "approval" ? ["person"] : (answer_by ?? (colleague ? ["worker", "person"] : ["person"]));
    const closeOn = (close_on ?? []).map((x) => String(x).trim().toLowerCase().replace(/\s+/g, "_")).filter((x) => answers.includes(x));
    await this.db.query(`INSERT INTO desk_waits (id, code, case_id, event_id, step_id, worker_id, kind, question, answers, target, zone, ladder, deadline, answer_by, approval_id, colleague, language, close_on)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
      [id, code, case_id ?? null, event_id ?? null, step_id ?? null, worker, kind, question, JSON.stringify(answers), to ?? null, zone ?? null, JSON.stringify(ladder), deadline, JSON.stringify(ab), approval_id ?? null, colleague ?? null, language ?? null, closeOn.length ? JSON.stringify(closeOn) : null]);
    if (case_id) {
      await this.log(case_id, by ?? worker, "asked", `Asked ${words(to ?? colleague ?? "a person")}: ${question} (${answers.map(words).join(" / ")}) · code ${code}`, { wait: id });
      const c = await this.get(case_id, { lite: true });
      if (c.status !== "done") await this.set(case_id, { status: "waiting" });
    }
    await this.contact(id, 0);
    return this.wait(id);
  }

  async wait(id) { return (await this.db.query(`SELECT * FROM desk_waits WHERE id=$1 OR code=$1 ORDER BY created_at DESC LIMIT 1`, [String(id).toUpperCase()])).rows[0] ?? null; }

  async waits({ status = "open", worker, case_id } = {}) {
    const a = [status], w = ["x.status=$1"];
    if (worker) { a.push(worker); w.push(`x.worker_id=$${a.length}`); }
    if (case_id) { a.push(case_id); w.push(`x.case_id=$${a.length}`); }
    return (await this.db.query(`SELECT x.*, c.title AS case_title FROM desk_waits x LEFT JOIN desk_cases c ON c.id=x.case_id WHERE ${w.join(" AND ")} ORDER BY x.created_at DESC LIMIT 200`, a)).rows;
  }

  /** Sends the question on one rung of the ladder. A rung that cannot be done is skipped at once. */
  async contact(waitId, rung) {
    const w = await this.wait(waitId);
    if (!w || w.status !== "open") return;
    const ladder = w.ladder ?? [];
    for (let i = rung; i < ladder.length; i++) {
      const r = ladder[i];
      await this.db.query(`UPDATE desk_waits SET rung=$2, rung_at=now() WHERE id=$1`, [w.id, i]);
      const ok = await this.sendRung(w, r).catch(async (e) => {
        if (w.case_id) await this.log(w.case_id, w.worker_id, "note", `Could not reach ${words(r.to ?? w.target ?? "them")} by ${r.channel}: ${e.message}`);
        return false;
      });
      if (ok) return;
    }
    // Nothing left to try: it stays open in the app until the deadline.
    await this.db.query(`UPDATE desk_waits SET rung=$2, rung_at=now() WHERE id=$1`, [w.id, ladder.length]);
  }

  async sendRung(w, r) {
    if (r.channel === "app") return true;
    if (r.channel === "colleague") return this.askColleague(w, r.to);
    const p = await this.person(r.to ?? w.target, { zone: w.zone, worker: w.worker_id });
    if (!p) throw new Error(`nobody is set as ${words(r.to ?? w.target)} in People`);
    if (!allows(p, w.worker_id)) throw new Error(`${p.name} is not reachable by ${w.worker_id}`);
    const answers = w.answers ?? [];
    const text = `${w.question}\n\nReply ${answers.map((a) => `"${words(a)}"`).join(" or ")}. (${w.code})`;
    const chs = this.ctx.channels;
    const c = (await this.ctx.settings.get()).channels;
    const own = { whatsapp: !!(c.whatsapp?.token && c.whatsapp?.phone_id && (p.whatsapp || p.phone)), telegram: !!(c.telegram?.token && p.telegram) };
    let via;
    if (r.channel === "whatsapp" && own.whatsapp) { await chs.ask({ channel: "whatsapp", to: p.whatsapp || p.phone, text: w.question, code: w.code, answers }); via = "WhatsApp (buttons)"; }
    else if (r.channel === "telegram" && own.telegram) { await chs.ask({ channel: "telegram", to: p.telegram, text: w.question, code: w.code, answers }); via = "Telegram (buttons)"; }
    else if ((await this.ctx.router.plan({ channel: r.channel, language: w.language ?? p.language, zone: w.zone, worker: w.worker_id, endpoint: r.endpoint, shared: r.agent === "shared" })).endpoints.length) {
      // Channels and routing: the route for this channel picks the endpoint (SUMI agent, omni agent, …), with fallbacks.
      const title = r.channel === "call" && w.case_id ? (await this.db.query(`SELECT title FROM desk_cases WHERE id=$1`, [w.case_id])).rows[0]?.title ?? "" : "";
      const sent = await this.ctx.router.deliver({ channel: r.channel, person: p, to: p.name, text: r.channel === "call" ? title : text, language: w.language ?? p.language ?? "hi",
        event_id: w.event_id, worker: w.worker_id, wait_id: w.id, question: w.question, answers, code: w.code, purpose: w.kind === "approval" ? "approval" : "ask",
        zone: w.zone, shared: r.agent === "shared", endpoint: r.endpoint || (r.agent && !["own", "shared", "auto"].includes(r.agent) ? `sumi:${r.agent}` : undefined) });
      via = `${r.channel} via ${sent.endpoint}`;
    }
    else throw new Error(`nothing carries ${r.channel} to ${p.name} yet: ask a worker to set it up, or use Set up in Settings → Channels and routing`);
    await this.db.query(`UPDATE desk_waits SET asked = CASE WHEN asked ? $2 THEN asked ELSE asked || jsonb_build_array($2::text) END WHERE id=$1`, [w.id, p.name]);
    if (w.case_id) await this.log(w.case_id, w.worker_id, "contacted", `${p.name} (${words(p.role ?? r.to ?? w.target)}) by ${via}`, { wait: w.id, channel: r.channel });
    await activity(this.db, w.worker_id, "ask", `${w.code}: asked ${p.name} by ${via}`, { wait: w.id });
    await activity(this.db, w.worker_id, "sent", `${r.channel} to ${p.name}`, { to: p.name, channel: r.channel });
    return true;
  }

  /** A colleague worker gets a case of its own to find the answer; its reply answers this wait. */
  async askColleague(w, colleague) {
    const target = await this.ctx.agent.worker(colleague).catch(() => null);
    if (!target) throw new Error(`no worker called ${colleague}`);
    const from = w.case_id ? await this.get(w.case_id, { lite: true }).catch(() => null) : null;
    const c = await this.open({ title: `Request from ${w.worker_id}: ${w.question}`.slice(0, 200), worker: target.id, priority: from?.priority ?? 2, source: `colleague:${w.worker_id}`,
      text: `Answer with wait_reply code ${w.code} (${(w.answers ?? []).join(" / ")}).`, by: w.worker_id });
    await this.db.query(`UPDATE desk_waits SET asked = CASE WHEN asked ? $2 THEN asked ELSE asked || jsonb_build_array($2::text) END, colleague_case=$3 WHERE id=$1`, [w.id, target.id, c.id]);
    if (w.case_id) await this.log(w.case_id, w.worker_id, "contacted", `Asked colleague ${target.name} (${c.id})`, { wait: w.id });
    return true;
  }

  /**
   * An answer arrived. Returns { ok, wait, note } or throws. The first valid answer wins.
   * actor: { type: "person" | "user" | "worker", name, role? , channel }
   */
  async answer(idOrCode, { answer, said, actor = {} }) {
    const w = await this.wait(idOrCode);
    if (!w) throw err(404, `no question with code ${idOrCode}`);
    if (w.status !== "open") return { ok: false, wait: w, note: `${w.code} was already answered (${words(w.answer ?? w.status)} by ${w.answered_by ?? "nobody"}).` };
    const answers = w.answers ?? [];
    const a = answers.includes(answer) ? answer : readAnswer(answer ?? said, answers);
    if (!a) return { ok: false, unclear: true, wait: w, note: `Please answer ${answers.map((x) => `"${words(x)}"`).join(" or ")} for ${w.code}.` };
    // Who may answer: approvals only people; facts may come from a worker when the question allows it.
    const ab = w.answer_by ?? ["person"];
    if (actor.type === "worker") {
      if (w.kind === "approval" || !ab.includes("worker")) throw err(403, `${w.code} needs a person's answer; a worker cannot give it.`);
    } else if (actor.type === "person") {
      const asked = (w.asked ?? []).map((x) => String(x).toLowerCase());
      const ok = asked.includes(String(actor.name ?? "").toLowerCase()) || (await this.isAbove(actor.role, w.target));
      if (!ok) throw err(403, `${actor.name ?? "This person"} was not asked ${w.code}.`);
    } else if (actor.type === "user") {
      const asked = (w.asked ?? []).map((x) => String(x).toLowerCase());
      if (w.kind === "approval" && actor.role !== "admin" && !asked.includes(String(actor.name ?? "").toLowerCase())) throw err(403, `Only an admin or the person asked can approve ${w.code}.`);
    }
    const won = (await this.db.query(`UPDATE desk_waits SET status='answered', answer=$2, answered_by=$3, channel=$4, said=$5, answered_at=now() WHERE id=$1 AND status='open' RETURNING *`,
      [w.id, a, actor.name ?? actor.type ?? "someone", actor.channel ?? null, said ? String(said).slice(0, 1000) : null])).rows[0];
    if (!won) { const now = await this.wait(w.id); return { ok: false, wait: now, note: `${w.code} was already answered (${words(now.answer)} by ${now.answered_by}).` }; }
    await activity(this.db, w.worker_id, "answer", `${w.code}: ${words(a)} from ${won.answered_by}${actor.channel ? ` (${actor.channel})` : ""}`, { wait: w.id });
    if (w.case_id) await this.log(w.case_id, won.answered_by, "answered", `${words(a)}${said && said !== a ? ` — "${String(said).slice(0, 300)}"` : ""} (${actor.channel ?? actor.type})`, { wait: w.id, answer: a });
    this.ctx.live?.push({ kind: "answer", worker: w.worker_id, code: w.code, answer: a, by: won.answered_by, channel: actor.channel ?? actor.type });
    await this.settle(won, a, said);
    return { ok: true, wait: won, note: `Thank you. ${w.code}: "${words(a)}" noted${w.case_id ? ` for ${w.case_id}` : ""}.` };
  }

  async isAbove(role, target) {
    if (!role || !target) return false;
    let r = target;
    for (let i = 0; i < 6 && r; i++) { r = await this.above(r); if (r === role) return true; }
    return false;
  }

  /** What an answer (or a timeout) sets going. */
  async settle(w, outcome, said) {
    if (w.event_id && w.step_id) await this.ctx.runner.resume(w.event_id, w.step_id, outcome, { by: w.answered_by, said, code: w.code }).catch((e) => activity(this.db, w.worker_id, "error", `${w.code}: could not continue ${w.event_id}: ${e.message}`));
    if (w.approval_id) {
      const decision = outcome === "approve" ? "approve" : "decline";
      if (outcome === "timeout") await this.tell(w.worker_id, `Approval ${w.approval_id} got no answer in time: not done.`, { case_id: w.case_id });
      else await this.ctx.approvals.decide(w.approval_id, decision, w.answered_by ?? "person").catch((e) => activity(this.db, w.worker_id, "error", `${w.approval_id}: ${e.message}`));
    }
    if (w.colleague_case && outcome !== "timeout") await this.close(w.colleague_case, { summary: `Answered ${w.code}: ${words(outcome)}`, by: w.answered_by }).catch(() => {});
    // Rule, no AI: an answer the worker marked as final closes the case without another session.
    if (w.case_id && !(w.event_id && w.step_id) && (w.close_on ?? []).includes(outcome)) {
      const open = (await this.db.query(`SELECT 1 FROM desk_waits WHERE case_id=$1 AND status='open' AND id<>$2 LIMIT 1`, [w.case_id, w.id])).rowCount;
      if (!open) { await this.close(w.case_id, { summary: `${w.answered_by ?? "A person"} answered ${words(outcome)}${said ? `: ${String(said).slice(0, 160)}` : ""} (${w.code})`, by: "rule" }).catch(() => {}); return; }
    }
    if (w.case_id && !(w.event_id && w.step_id)) await this.wake(w.case_id, w.answered_by ?? "system", `${w.code} → ${words(outcome)}${said ? `: ${String(said).slice(0, 200)}` : ""}`).catch(() => {});
    if (w.kind === "approval" && outcome === "decline") await this.tell(w.worker_id, `${w.answered_by} declined: ${w.question}`, { case_id: w.case_id });
  }

  async cancelWait(id, why) {
    const w = (await this.db.query(`UPDATE desk_waits SET status='cancelled', said=$2, answered_at=now() WHERE id=$1 AND status='open' RETURNING *`, [id, why ?? null])).rows[0];
    if (w?.colleague_case) await this.close(w.colleague_case, { summary: `No longer needed: ${why ?? ""}` }).catch(() => {});
    return w;
  }

  // ── Replies from WhatsApp / Telegram ──
  /** A message to a bot: if it answers an open question, settle it and return the reply text; else null (normal chat). */
  async reply({ channel, externalId, name, text, payload }) {
    let code, answer;
    const m = String(payload ?? "").match(/^w:([A-Z0-9]{4}):(.+)$/);
    if (m) { code = m[1]; answer = m[2]; }
    const p = await this.whoIs(channel, externalId);
    if (!code) {
      const t = String(text ?? "");
      const byCode = t.toUpperCase().match(/\b([A-HJ-NP-Z2-9]{4})\b/g) ?? [];
      for (const c of byCode) { const w = await this.wait(c); if (w?.status === "open") { code = c; break; } }
      if (!code && p) {
        const mine = (await this.db.query(`SELECT * FROM desk_waits WHERE status='open' AND asked ? $1 ORDER BY created_at DESC LIMIT 5`, [p.name])).rows;
        // Plain "ok" / "haan" goes to their newest open question, but only when it clearly is an answer.
        for (const w of mine) { const a = readAnswer(t, w.answers ?? []); if (a) { code = w.code; answer = a; break; } }
        if (!code && mine.length && t.trim().split(/\s+/).length <= 3) return `Please answer ${mine[0].answers.map((x) => `"${words(x)}"`).join(" or ")} for ${mine[0].code}: ${mine[0].question}`;
      }
      if (!code) return null;
      answer ??= text;
    }
    if (!p) {
      await activity(this.db, null, "guardrail", `${name ?? externalId} on ${channel} tried to answer ${code}, but is not in People`, { channel, external_id: String(externalId) });
      return `Sorry, ${channel} ${externalId} is not in People, so I cannot take this answer.`;
    }
    try {
      const r = await this.answer(code, { answer, said: text, actor: { type: "person", name: p.name, role: p.role, channel } });
      return r.note;
    } catch (e) { return e.message; }
  }

  /** A worker's action waits for approval: ask the approver on their channels too (a person must answer). */
  async askApproval(worker, tool, input, approval, call = {}) {
    const d = await this.cfg();
    const to = d.approvers?.[worker.id] ?? d.approver ?? d.managers?.[worker.id] ?? d.manager ?? "ops_head";
    const caseId = String(call.threadId ?? "").startsWith("case-") ? call.threadId.slice(5) : null;
    const what = `${tool.title ?? tool.name}${input?.device ? ` · ${input.device}` : input?.to ? ` · to ${input.to}` : input?.camera ? ` · camera ${input.camera}` : ""}`;
    return this.ask({ case_id: caseId, worker: worker.id, kind: "approval", approval_id: approval.id, to,
      question: `${worker.name} asks to: ${what}. ${approval.reason ?? ""} (${approval.id})`.trim(), answers: ["approve", "decline"], deadline_s: d.approval_deadline_s ?? 4 * 3600 });
  }

  /** A SUMI call or message about a question ended. */
  async fromSumi(waitId, info, row) {
    const w = await this.wait(waitId);
    if (!w || w.status !== "open") return;
    const a = answerFromCall(info, w.answers ?? []);
    const said = info?.summary ?? info?.transcript?.slice(-300) ?? null;
    if (a) {
      await this.answer(w.id, { answer: a, said, actor: { type: "person", name: row?.person, channel: `sumi:${row?.channel ?? "call"}` } })
        .catch(async (e) => { if (w.case_id) await this.log(w.case_id, "sumi", "note", `SUMI answer not taken: ${e.message}`); });
      return;
    }
    if (w.case_id) await this.log(w.case_id, "sumi", "note", `SUMI ${row?.channel ?? "call"} to ${row?.person}: no clear answer${said ? ` ("${String(said).slice(0, 200)}")` : ""}. Trying the next step.`);
    await this.contact(w.id, (w.rung ?? 0) + 1);
  }

  /** Every 15 s: move ladders on, end waits past their deadline, check acknowledgements in People. */
  async tickWaits() {
    const open = (await this.db.query(`SELECT * FROM desk_waits WHERE status='open' ORDER BY created_at LIMIT 300`)).rows;
    let n = 0;
    for (const w of open) {
      if (new Date(w.deadline) <= new Date()) {
        const t = (await this.db.query(`UPDATE desk_waits SET status='timeout', answer='timeout', answered_at=now() WHERE id=$1 AND status='open' RETURNING *`, [w.id])).rows[0];
        if (t) {
          if (t.case_id) await this.log(t.case_id, "system", "timeout", `No answer to ${t.code} in time`, { wait: t.id });
          await this.settle(t, "timeout");
          if (t.kind === "approval" || t.kind === "ack") await this.tell(t.worker_id, `Nobody answered in time: ${t.question}`, { case_id: t.case_id });
          n++;
        }
        continue;
      }
      // An acknowledgement may also come through the People module (a job marked acknowledged there).
      if (w.kind === "ack" && w.event_id && moduleConnected(this.ctx.site, "people")) {
        const jobs = await mod(this.ctx.site, "people", `/jobs?event_id=${encodeURIComponent(w.event_id)}`).catch(() => []);
        const done = (Array.isArray(jobs) ? jobs : []).find((j) => j.status === "acknowledged");
        if (done) { await this.answer(w.id, { answer: "acknowledged", actor: { type: "user", name: done.acknowledged_by ?? done.to ?? "person", role: "admin", channel: "people" } }).catch(() => {}); n++; continue; }
      }
      const r = (w.ladder ?? [])[w.rung];
      if (r && r.channel !== "colleague" && Date.now() - new Date(w.rung_at).getTime() >= 1000 * Number(r.wait_s ?? 120) && w.rung + 1 < (w.ladder ?? []).length) {
        if (w.case_id) await this.log(w.case_id, "system", "escalated", `No answer to ${w.code} in ${Math.round((r.wait_s ?? 120) / 60)} min: next step`);
        await this.contact(w.id, w.rung + 1); n++;
      }
    }
    return n;
  }

  // ── Telling the manager ──
  async tell(workerId, text, { case_id } = {}) {
    await activity(this.db, workerId, "exception", text, { case_id });
    this.ctx.live?.push({ kind: "exception", worker: workerId, text });
    const d = await this.cfg();
    const who = d.managers?.[workerId] ?? d.manager ?? "ops_head";
    const p = await this.person(who, { worker: workerId }).catch(() => null);
    if (!p || d.tell_manager === false) return;
    const ch = (p.channels ?? ["whatsapp"]).find((x) => x !== "call") ?? "whatsapp";
    await this.ctx.channels.send({ channel: ch, to: p.name, text: `${case_id ? `${case_id}: ` : ""}${text}`, as: workerId }).catch(() => {});
  }

  // ── Lessons ──
  async proposeLesson({ worker, text, case_id, by }) {
    if (!text?.trim()) return null;
    const id = await nextId(this.db, "desk_lessons", "LS");
    const fromPerson = by && !/^(system|brain|ai-|followup|manager|desk)/.test(by);
    await this.db.query(`INSERT INTO desk_lessons (id, worker_id, text, case_id, proposed_by, status) VALUES ($1,$2,$3,$4,$5,'pending')`, [id, worker, text.trim().slice(0, 500), case_id ?? null, by ?? worker]);
    if (case_id) await this.log(case_id, by ?? worker, "lesson", `Lesson proposed (${id}): ${text}${fromPerson ? "" : " · waiting for a person to approve"}`);
    return id;
  }
  async lessons(status = "pending") { return (await this.db.query(`SELECT * FROM desk_lessons WHERE ($1::text IS NULL OR status=$1) ORDER BY created_at DESC LIMIT 200`, [status === "all" ? null : status])).rows; }
  async decideLesson(id, decision, by) {
    const l = (await this.db.query(`UPDATE desk_lessons SET status=$2, decided_by=$3, decided_at=now() WHERE id=$1 AND status='pending' RETURNING *`, [id, decision === "approve" ? "approved" : "rejected", by])).rows[0];
    if (!l) throw err(409, `${id} is not waiting for a decision`);
    if (l.status === "approved") await this.db.query(`INSERT INTO brain_memories (worker_id, kind, text, source, created_by) VALUES ($1,'lesson',$2,$3,$4)`, [l.worker_id, l.text, l.case_id ?? "desk", by]);
    return l;
  }

  // ── The work loop ────────────────────────────────────────
  /** Each beat: every worker picks its most urgent ready cases (up to its limit) and works each in one short session. */
  async beat() {
    if (this.beating) return 0;
    this.beating = true;
    try {
      const d = await this.cfg();
      if (d.enabled === false) return 0;
      // Over today's AI spending limit: cases wait (they are not marked stuck) until tomorrow or a higher limit.
      const g = (await this.ctx.settings.get()).guardrails ?? {};
      const lim = Number(g.daily_usd_limit ?? 5);
      if (lim > 0 && this.ctx.usage && (await this.ctx.usage.spentToday()) >= lim) return 0;
      await this.db.query(`UPDATE desk_cases SET status='ready', next_at=NULL WHERE status='snoozed' AND next_at <= now()`);
      const ready = (await this.db.query(`SELECT * FROM desk_cases WHERE status IN ('new','ready') AND NOT playbook AND (next_at IS NULL OR next_at <= now()) ORDER BY priority, COALESCE(due_at, created_at) LIMIT 100`)).rows;
      const max = Number(d.max_in_progress ?? 5);
      const tz = d.timezone || "Asia/Kolkata", now = clock(tz).hhmm;
      let n = 0;
      for (const c of ready) {
        const inProgress = [...this.busy].filter((k) => k.startsWith(`${c.worker_id}|`)).length;
        if (inProgress >= max) continue;
        const hours = d.hours?.[c.worker_id];
        if (hours && inHours(hours, now) === false && c.priority > 0) continue; // off shift: urgent only
        const w = await this.ctx.agent.worker(c.worker_id).catch(() => null);
        if (!w) continue;
        const model = await this.ctx.settings.modelFor(w).catch(() => null);
        if (!model || model.provider === "offline") continue; // no model: the case waits for a person in the Desk
        const claim = (await this.db.query(`UPDATE desk_cases SET status='working', updated_at=now() WHERE id=$1 AND status IN ('new','ready') RETURNING id`, [c.id])).rowCount;
        if (!claim) continue;
        const key = `${c.worker_id}|${c.id}`;
        this.busy.add(key); n++;
        this.session(c.id).catch((e) => activity(this.db, c.worker_id, "error", `${c.id}: ${e.message}`)).finally(() => this.busy.delete(key));
      }
      return n;
    } finally { this.beating = false; }
  }

  /** One short working session on a case. It must end by choosing the next step; if it does not, the case is snoozed, then blocked. */
  async session(caseId, { escalate = false } = {}) {
    const c = await this.get(caseId);
    const open = c.waits.filter((x) => x.status === "open");
    const lines = c.log.slice(-20).map((l) => `- ${new Date(l.at).toISOString().slice(0, 16).replace("T", " ")} ${l.by}: ${l.kind} · ${l.text}`).join("\n");
    const text = [
      `You are working case ${c.id} (${PNAME[c.priority]} priority${c.due_at ? `, due ${new Date(c.due_at).toISOString()}` : ""}): ${c.title}`,
      `Source: ${c.source ?? "?"}${c.event_id ? ` · job ${c.event_id}` : ""}`,
      `Case history:\n${lines || "- (new)"}`,
      open.length ? `Still waiting on: ${open.map((w) => `${w.code} "${w.question}" (asked ${(w.asked ?? []).join(", ") || "nobody yet"})`).join("; ")}` : "",
      "Do the next useful piece of work on this case with your tools. Then end the session with exactly one case tool:",
      "case_done (finished, with a one-line summary and, if you learned something, a lesson) · case_ask (ask a person or colleague and wait) · case_snooze (look again later) · case_handover (give it to a colleague) · case_escalate (a person must decide).",
      "Do not repeat work already in the history. Approvals must come from a person, never from you or a colleague."
    ].filter(Boolean).join("\n\n");
    const before = c.updated_at;
    // Each session starts fresh from the case history above, rather than resending earlier sessions' conversation.
    const out = await this.ctx.agent.run({ workerId: c.worker_id, text, channel: "desk", author: "desk", threadId: `case-${c.id}-${Date.now().toString(36)}`, escalate });
    const after = await this.get(c.id, { lite: true });
    // The background model did not finish the session: the worker's own model tries once before it counts as stuck.
    if (after.status === "working" && out?.tier === "background" && !escalate) {
      await this.log(c.id, "system", "note", "Session on the background model ended without a next step: trying the worker's own model");
      return this.session(caseId, { escalate: true });
    }
    if (after.status === "working") {
      const stuck = (after.stuck ?? 0) + 1;
      if (stuck >= 3) {
        await this.set(c.id, { status: "blocked" }, "system", "No progress after 3 sessions: a person needs to look", { keepStuck: true });
        await this.db.query(`UPDATE desk_cases SET stuck=$2 WHERE id=$1`, [c.id, stuck]);
        await this.tell(c.worker_id, `Case ${c.id} is blocked: ${c.title}`, { case_id: c.id });
      } else {
        await this.set(c.id, { status: "snoozed", next_at: new Date(Date.now() + 10 * 60000) }, "system", `Session ended without a next step (${stuck} of 3): looking again in 10 min`, { keepStuck: true });
        await this.db.query(`UPDATE desk_cases SET stuck=$2 WHERE id=$1`, [c.id, stuck]);
      }
    }
    return { before, after: after.status };
  }

  // ── Shifts, handover, stand-up ───────────────────────────
  async once(key) { return (await this.db.query(`INSERT INTO desk_reports (key) VALUES ($1) ON CONFLICT DO NOTHING RETURNING key`, [key])).rowCount > 0; }

  /** Every minute: handover notes at shift ends, the daily stand-up, the weekly report. */
  async tickClock() {
    const d = await this.cfg();
    if (d.enabled === false) return;
    const tz = d.timezone || "Asia/Kolkata", t = clock(tz);
    for (const sh of d.shifts ?? []) {
      if (sh.end === t.hhmm && (await this.once(`handover:${sh.name}:${t.ymd}`))) await this.handoverNote(sh).catch((e) => activity(this.db, null, "error", `handover: ${e.message}`));
    }
    if (d.standup_at && d.standup_at === t.hhmm && (await this.once(`standup:${t.ymd}`))) await this.standup().catch((e) => activity(this.db, null, "error", `stand-up: ${e.message}`));
    if (d.standup_at && d.standup_at === t.hhmm && t.weekday === (d.weekly_day ?? "Mon") && (await this.once(`weekly:${t.ymd}`))) await this.weekly().catch((e) => activity(this.db, null, "error", `weekly: ${e.message}`));
  }

  async store(kind, text, to) {
    await this.db.query(`INSERT INTO desk_notes (kind, text, sent_to) VALUES ($1,$2,$3)`, [kind, text, to ?? null]);
    await activity(this.db, null, kind, text.split("\n")[0], {});
  }
  async notes(limit = 20) { return (await this.db.query(`SELECT * FROM desk_notes ORDER BY at DESC LIMIT $1`, [limit])).rows; }

  async sendTo(roleOrNames, text) {
    const sent = [];
    for (const who of [].concat(roleOrNames ?? [])) {
      const p = await this.person(who).catch(() => null);
      if (!p) continue;
      const ch = (p.channels ?? ["whatsapp"]).find((x) => x !== "call") ?? "whatsapp";
      await this.ctx.channels.send({ channel: ch, to: p.name, text, as: "manager" }).then(() => sent.push(p.name)).catch(() => {});
    }
    return sent;
  }

  /** What is open, what each case waits on, what is due next: written without a model, so it always works. */
  async handoverNote(shift) {
    const open = await this.list({ open: true });
    const lines = open.map((c) => `• ${c.id} [${c.priority_name}] ${c.title} — ${words(c.status)}${c.waiting_on ? `, waiting on ${(c.waiting_on.asked ?? []).join(", ") || "a person"} (${c.waiting_on.code})` : ""}${c.due_at ? `, due ${new Date(c.due_at).toISOString().slice(11, 16)} UTC` : ""} · ${c.worker_id}`);
    const text = `Shift handover${shift?.name ? ` (end of shift ${shift.name})` : ""}: ${open.length} open case${open.length === 1 ? "" : "s"}.\n${lines.join("\n") || "Nothing open."}`;
    const to = (await this.cfg()).handover_to ?? "shift_in_charge";
    // The person who starts now: on duty for the role after this shift ends.
    const sent = await this.sendTo([to], text);
    await this.store("handover", text, sent.join(", "));
    return { text, sent };
  }

  async summary(hours = 24) {
    const q = (sql, a = []) => this.db.query(sql, a).then((r) => r.rows[0]);
    const s = await q(`SELECT count(*) FILTER (WHERE status='done' AND closed_at > now() - make_interval(hours => $1))::int closed,
      count(*) FILTER (WHERE status<>'done')::int open, count(*) FILTER (WHERE status='waiting')::int waiting, count(*) FILTER (WHERE status='blocked')::int blocked,
      count(*) FILTER (WHERE status<>'done' AND due_at < now())::int overdue,
      round(avg(extract(epoch FROM closed_at - created_at)/60) FILTER (WHERE status='done' AND closed_at > now() - make_interval(hours => $1)))::int mins_to_close FROM desk_cases`, [hours]);
    const w = await q(`SELECT count(*) FILTER (WHERE status='answered')::int answered, count(*) FILTER (WHERE status='timeout')::int timed_out,
      round(avg(extract(epoch FROM answered_at - created_at)/60) FILTER (WHERE status='answered'))::int mins_to_answer FROM desk_waits WHERE created_at > now() - make_interval(hours => $1)`, [hours]);
    const ch = (await this.db.query(`SELECT COALESCE(channel,'?') channel, count(*)::int n FROM desk_waits WHERE status='answered' AND created_at > now() - make_interval(hours => $1) GROUP BY 1 ORDER BY 2 DESC`, [hours])).rows;
    return { ...s, ...w, channels: ch };
  }

  async standup() {
    const s = await this.summary(24);
    const blocked = await this.list({ status: "blocked" });
    const text = [`Daily stand-up: ${s.closed} closed, ${s.open} open (${s.waiting} waiting, ${s.blocked} blocked, ${s.overdue} overdue).`,
      s.mins_to_close != null ? `Average time to close: ${s.mins_to_close} min.` : "",
      s.answered || s.timed_out ? `People answered ${s.answered} questions${s.mins_to_answer != null ? ` in ${s.mins_to_answer} min on average` : ""}; ${s.timed_out} got no answer.` : "",
      blocked.length ? `Needs you:\n${blocked.map((c) => `• ${c.id} ${c.title}`).join("\n")}` : ""].filter(Boolean).join("\n");
    const sent = await this.sendTo((await this.cfg()).standup_to ?? ["ops_head"], text);
    await this.store("standup", text, sent.join(", "));
    return { text, sent };
  }

  async weekly() {
    const s = await this.summary(24 * 7);
    const text = `Weekly report: ${s.closed} cases closed, ${s.open} open, ${s.overdue} overdue. Average to close ${s.mins_to_close ?? "–"} min; people answered ${s.answered} questions (${s.mins_to_answer ?? "–"} min on average), ${s.timed_out} unanswered.${s.channels?.length ? ` Answers by channel: ${s.channels.map((x) => `${x.channel} ${x.n}`).join(", ")}.` : ""}`;
    const sent = await this.sendTo((await this.cfg()).standup_to ?? ["ops_head"], text);
    await this.store("weekly", text, sent.join(", "));
    return { text, sent };
  }

  /** Every worker's desk at a glance. */
  async board() {
    const cases = await this.list({ since: new Date(Date.now() - 24 * 3600e3) });
    const by = {};
    for (const c of cases) {
      const b = (by[c.worker_id] ??= { worker: c.worker_id, working: 0, waiting: 0, ready: 0, blocked: 0, done_today: 0 });
      if (c.status === "done") b.done_today++; else if (c.status === "working") b.working++; else if (c.status === "waiting") b.waiting++; else if (c.status === "blocked") b.blocked++; else b.ready++;
    }
    return { workers: Object.values(by), cases, waits: await this.waits({ status: "open" }), lessons: (await this.lessons("pending")).length, summary: await this.summary(24) };
  }
}

/** Authority in plain words, per worker: alone | tell | ask | never, by tool name (globs). */
export function authorityFor(desk, workerId) {
  const a = desk?.authority?.[workerId] ?? desk?.authority?.["*"] ?? {};
  return { alone: a.alone ?? [], tell: a.tell ?? [], ask: a.ask ?? [], never: a.never ?? [] };
}
export function authorityVerdict(auth, toolName) {
  if (anyMatch(auth.never, toolName)) return "never";
  if (anyMatch(auth.ask, toolName)) return "ask";
  if (anyMatch(auth.tell, toolName)) return "tell";
  return "alone";
}
export { OPEN as OPEN_STATUSES };

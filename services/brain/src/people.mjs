// The People directory: everyone the workers may need to reach, and how. One place for numbers,
// WhatsApp, Telegram, email, shift and preferred channels, and which workers may reach them.
// Sumi does the calls and WhatsApp in local languages; the WhatsApp / Telegram bots are used when a person has them.
import { mod, moduleConnected } from "./clients.mjs";
import { activity } from "./db.mjs";

const CH = ["whatsapp", "call", "sms", "telegram", "email", "slack", "teams"];

// What must be known before a person is added, and how to ask for it.
export const REQUIRED = [
  { key: "name", ask: "What is the person's full name?" },
  { key: "role", ask: "What is their role? (for example shift_in_charge, supervisor, ops_head, technician, contractor)" },
  { key: "phone", ask: "What is their mobile number, with the country code? (for example +91 98765 43210)" },
  { key: "language", ask: "Which language should workers use with them? (for example Hindi, English, Gujarati, Tamil)" }
];
export const OPTIONAL = [
  { key: "zone", ask: "Which zone or area do they cover? (or 'all')" },
  { key: "shift", ask: "Which shift do they work? (a shift name like A, or hours like 06:00-14:00)" },
  { key: "whatsapp", ask: "Is their WhatsApp on the same number? If not, which?" },
  { key: "email", ask: "Their email, if workers should email them" },
  { key: "telegram", ask: "Their Telegram chat ID, if they use the Telegram bot" },
  { key: "channels", ask: "How should workers reach them first: WhatsApp, a call, Telegram or email?" },
  { key: "workers", ask: "Should every worker be able to reach them, or only some?" }
];
const LANG = { hindi: "hi", english: "en", gujarati: "gu", tamil: "ta", telugu: "te", marathi: "mr", bengali: "bn", bangla: "bn", kannada: "kn", malayalam: "ml", punjabi: "pa", odia: "or", oriya: "or", urdu: "ur", assamese: "as" };
const CODES = new Set([...Object.values(LANG), "en"]);
export const languageName = (c) => ({ hi: "Hindi", en: "English", gu: "Gujarati", ta: "Tamil", te: "Telugu", mr: "Marathi", bn: "Bengali", kn: "Kannada", ml: "Malayalam", pa: "Punjabi", or: "Odia", ur: "Urdu", as: "Assamese" })[c] ?? c;
/** "Hindi" / "hi" / "hi-IN" → "hi"; null when not a language we know. */
export function langCode(x) {
  const v = String(x ?? "").trim().toLowerCase();
  if (!v) return null;
  if (LANG[v]) return LANG[v];
  const c = v.split(/[-_]/)[0];
  return CODES.has(c) ? c : null;
}
/** A mobile number in +<country><number> form (10-digit numbers get the site's country code). Null when it is not a number. */
export function phoneE164(x, cc = "91") {
  let d = String(x ?? "").replace(/[^\d+]/g, "");
  if (!d) return null;
  if (d.startsWith("00")) d = "+" + d.slice(2);
  if (!d.startsWith("+")) d = d.replace(/^0+/, "").length === 10 ? `+${cc}${d.replace(/^0+/, "")}` : `+${d}`;
  return /^\+[1-9]\d{7,14}$/.test(d) ? d : null;
}
/** What is still missing or wrong, each with the question to ask. */
export function check(p, cc = "91") {
  const problems = [];
  for (const r of REQUIRED) {
    const v = p[r.key];
    if (v == null || String(v).trim() === "") problems.push({ field: r.key, ask: r.ask });
  }
  if (p.phone && !phoneE164(p.phone, cc)) problems.push({ field: "phone", ask: `"${p.phone}" is not a mobile number. ${REQUIRED[2].ask}` });
  if (p.whatsapp && !phoneE164(p.whatsapp, cc)) problems.push({ field: "whatsapp", ask: `"${p.whatsapp}" is not a WhatsApp number. Which number do they use on WhatsApp?` });
  if (p.language && !langCode(p.language)) problems.push({ field: "language", ask: `"${p.language}" is not a language I know. ${REQUIRED[3].ask}` });
  if (p.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(p.email))) problems.push({ field: "email", ask: `"${p.email}" is not an email address. What is their email?` });
  if (p.shift && !/^\s*\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2}\s*$/.test(String(p.shift)) && !/^[\w ]{1,20}$/.test(String(p.shift))) problems.push({ field: "shift", ask: OPTIONAL[1].ask });
  return problems;
}
const roleOf = (r) => String(r ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
const slug = (s) => String(s ?? "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);

/** How far apart two name spellings are, after the usual Indian-English spelling variants are evened out. */
export function nameDistance(a, b) {
  const key = (x) => String(x).toLowerCase().normalize("NFKD").replace(/[^a-z]/g, "").replace(/([bcdgkpstj])h/g, "$1").replace(/ee|ie/g, "i").replace(/oo|ou/g, "u").replace(/aa/g, "a").replace(/w/g, "v").replace(/z/g, "j").replace(/(.)\1+/g, "$1");
  const s = key(a), t = key(b);
  if (!s || !t) return 99;
  const d = Array.from({ length: s.length + 1 }, (_, i) => [i, ...Array(t.length).fill(0)]);
  for (let j = 1; j <= t.length; j++) d[0][j] = j;
  for (let i = 1; i <= s.length; i++) for (let j = 1; j <= t.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (s[i - 1] === t[j - 1] ? 0 : 1));
  return d[s.length][t.length];
}

/** True when this worker may reach this person (no list = every worker). */
export const allows = (p, workerId) => !workerId || !Array.isArray(p?.workers) || !p.workers.length || p.workers.includes(workerId);

export class People {
  constructor(ctx) { this.ctx = ctx; }

  async list(q = {}) {
    const args = [], where = ["active"];
    if (q.role) { args.push(q.role); where.push(`role = $${args.length}`); }
    if (q.zone) { args.push(q.zone); where.push(`(zone = $${args.length} OR zone = 'all' OR zone IS NULL)`); }
    if (q.q) { args.push(`%${q.q}%`); where.push(`(name ILIKE $${args.length} OR role ILIKE $${args.length} OR zone ILIKE $${args.length} OR phone ILIKE $${args.length})`); }
    if (q.all) where.shift();
    const rows = (await this.ctx.db.query(`SELECT * FROM brain_people ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY name`, args)).rows;
    return q.worker ? rows.filter((p) => allows(p, q.worker)) : rows;
  }
  /** People by name, role or words; when nothing matches a name, close spellings (Nitish → Nithish, Suresh → Sooresh). */
  async search(q = {}) {
    const rows = await this.list(q);
    if (rows.length || !q.q) return rows;
    const all = await this.list({ ...q, q: undefined });
    const want = String(q.q).toLowerCase().split(/\s+/).filter(Boolean);
    return all.map((p) => ({ p, d: Math.min(...want.map((w) => Math.min(...String(p.name).toLowerCase().split(/\s+/).map((n) => nameDistance(w, n))))) }))
      .filter((x) => x.d <= 2).sort((a, b) => a.d - b.d).slice(0, 5).map((x) => ({ ...x.p, similar_name: true }));
  }
  /** One person by a close spelling of their name, only when it is the single close match. */
  async closest(name, worker) {
    const hits = (await this.search({ q: name, worker })).filter((p) => p.similar_name);
    return hits.length === 1 ? hits[0] : null;
  }
  async get(idOrName) {
    const r = await this.ctx.db.query(`SELECT * FROM brain_people WHERE id=$1 OR lower(name)=lower($1) LIMIT 1`, [String(idOrName ?? "")]);
    return r.rows[0] ?? null;
  }
  async cc() { return String((await this.ctx.settings.get().catch(() => ({})))?.sumi?.country_code || "91"); }

  /** Checks a new or changed person and puts it in its stored form. Throws 422 listing what is missing. */
  async prepare(p, { existing } = {}) {
    const merged = { ...(existing ?? {}), ...Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)) };
    const cc = await this.cc();
    const problems = check(merged, cc);
    if (problems.length) throw Object.assign(new Error(`Missing or not valid: ${[...new Set(problems.map((x) => x.field))].join(", ")}. ${problems.map((x) => x.ask).join(" ")}`), { status: 422, problems });
    const phone = phoneE164(merged.phone, cc);
    const whatsapp = merged.whatsapp ? phoneE164(merged.whatsapp, cc) : phone;
    // The same number for two different people is almost always a typo.
    const dup = (await this.ctx.db.query(`SELECT id, name FROM brain_people WHERE (phone=$1 OR whatsapp=$1) AND id <> $2 LIMIT 1`, [phone, merged.id ?? ""])).rows[0];
    if (dup) throw Object.assign(new Error(`${phone} already belongs to ${dup.name} in People. Is this the same person? Then change ${dup.name} instead.`), { status: 409, duplicate: dup });
    return { ...merged, name: String(merged.name).trim(), role: roleOf(merged.role), phone, whatsapp, language: langCode(merged.language), zone: merged.zone ? String(merged.zone).trim() : null };
  }

  async save(p, by) {
    if (!p.name?.trim() && !p.id) throw Object.assign(new Error("name is required"), { status: 422 });
    const existing = p.id ? await this.get(p.id) : null;
    p = await this.prepare(p, { existing });
    const id = p.id || slug(p.name);
    if (!p.id && (await this.get(id))) throw Object.assign(new Error(`${p.name} is already in People. Change that entry, or give a fuller name.`), { status: 409 });
    const workers = (Array.isArray(p.workers) ? p.workers : String(p.workers ?? "").split(",")).map((w) => String(w).trim()).filter(Boolean);
    const channels = (Array.isArray(p.channels) ? p.channels : String(p.channels ?? "").split(",")).map((c) => String(c).trim()).filter((c) => CH.includes(c));
    await this.ctx.db.query(
      `INSERT INTO brain_people (id, name, role, zone, language, phone, whatsapp, telegram, email, shift, channels, notes, active, workers, employee_id, badge)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
       ON CONFLICT (id) DO UPDATE SET name=$2, role=$3, zone=$4, language=$5, phone=$6, whatsapp=$7, telegram=$8, email=$9, shift=$10, channels=$11, notes=$12, active=$13, workers=$14, employee_id=$15, badge=$16, updated_at=now()`,
      [id, p.name.trim(), p.role || null, p.zone || null, p.language || null, p.phone || null, p.whatsapp || null, p.telegram || null, p.email || null, p.shift || null,
        JSON.stringify(channels.length ? channels : ["whatsapp", "call", "email"]), p.notes || null, p.active !== false, JSON.stringify(workers), p.employee_id ? String(p.employee_id).trim() : null, p.badge ? String(p.badge).trim() : null]);
    if (by) await activity(this.ctx.db, null, "people", `${by} saved ${p.name}`);
    return this.get(id);
  }
  async remove(id) { await this.ctx.db.query(`DELETE FROM brain_people WHERE id=$1`, [id]); return { deleted: id }; }
  async count() { return (await this.ctx.db.query(`SELECT count(*)::int n FROM brain_people`)).rows[0].n; }

  /** Copies everyone from an outside roster system (PEOPLE_URL), if one is connected, into the directory. */
  async importFromModule() {
    if (!moduleConnected(this.ctx.site, "people")) return { imported: 0, note: "No roster system is connected (PEOPLE_URL). Add people here or by chat." };
    const list = await mod(this.ctx.site, "people", "/shift");
    let n = 0;
    for (const x of list) {
      if (await this.get(x.id ?? x.name)) continue;
      // A roster entry without a number or language is skipped; it can be completed here later.
      try { await this.save({ id: x.id, name: x.name, role: x.role, zone: x.zone, language: x.language ?? "hi", phone: x.phone, whatsapp: x.phone, email: x.email, channels: ["whatsapp", "call", "email"] }); n++; } catch { /* incomplete */ }
    }
    return { imported: n };
  }

  /** The person for a role and zone that this worker may reach. */
  async find(role, zone, worker) {
    let mine = await this.list({ role, zone, worker });
    if (!mine.length && role === "ops_head") mine = await this.list({ role: "pl" + "ant_head", zone, worker }); // older rosters
    if (mine.length) return mine.find((p) => p.zone === zone) ?? mine[0];
    return null;
  }
}

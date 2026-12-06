// The People directory: everyone the workers may need to reach, and how. One place for numbers,
// WhatsApp, Telegram, email, shift and preferred channels, and which workers may reach them.
// Sumi does the calls and WhatsApp in local languages; the WhatsApp / Telegram bots are used when a person has them.
import { mod } from "./clients.mjs";
import { activity } from "./db.mjs";

const CH = ["whatsapp", "call", "telegram", "email"];
const slug = (s) => String(s ?? "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);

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
  async get(idOrName) {
    const r = await this.ctx.db.query(`SELECT * FROM brain_people WHERE id=$1 OR lower(name)=lower($1) LIMIT 1`, [String(idOrName ?? "")]);
    return r.rows[0] ?? null;
  }
  async save(p, by) {
    if (!p.name?.trim()) throw Object.assign(new Error("name is required"), { status: 422 });
    const id = p.id || slug(p.name);
    const workers = (Array.isArray(p.workers) ? p.workers : String(p.workers ?? "").split(",")).map((w) => String(w).trim()).filter(Boolean);
    const channels = (Array.isArray(p.channels) ? p.channels : String(p.channels ?? "").split(",")).map((c) => String(c).trim()).filter((c) => CH.includes(c));
    await this.ctx.db.query(
      `INSERT INTO brain_people (id, name, role, zone, language, phone, whatsapp, telegram, email, shift, channels, notes, active, workers)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       ON CONFLICT (id) DO UPDATE SET name=$2, role=$3, zone=$4, language=$5, phone=$6, whatsapp=$7, telegram=$8, email=$9, shift=$10, channels=$11, notes=$12, active=$13, workers=$14, updated_at=now()`,
      [id, p.name.trim(), p.role || null, p.zone || null, p.language || null, p.phone || null, p.whatsapp || null, p.telegram || null, p.email || null, p.shift || null,
        JSON.stringify(channels.length ? channels : ["whatsapp", "call", "email"]), p.notes || null, p.active !== false, JSON.stringify(workers)]);
    if (by) await activity(this.ctx.db, null, "people", `${by} saved ${p.name}`);
    return this.get(id);
  }
  async remove(id) { await this.ctx.db.query(`DELETE FROM brain_people WHERE id=$1`, [id]); return { deleted: id }; }
  async count() { return (await this.ctx.db.query(`SELECT count(*)::int n FROM brain_people`)).rows[0].n; }

  /** Copies everyone from the People module (roster) into the directory. */
  async importFromModule() {
    const list = await mod(this.ctx.site, "people", "/shift");
    let n = 0;
    for (const x of list) {
      if (await this.get(x.id ?? x.name)) continue;
      await this.save({ id: x.id, name: x.name, role: x.role, zone: x.zone, language: x.language, phone: x.phone, whatsapp: x.phone, email: x.email, channels: ["whatsapp", "call", "email"] });
      n++;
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

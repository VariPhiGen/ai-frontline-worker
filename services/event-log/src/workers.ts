import type { Db } from "./db.js";
import type { SiteConfig } from "./config.js";
import { deviceBlocked } from "./engine.js";
import { HttpError } from "./service.js";

/**
 * Worker records: who each AI worker is and what it may touch.
 * The worker engine runs each worker; this is the directory the engine, the chat app,
 * the pages and the Manager use, and the source of each worker's instructions.
 */
export interface Worker {
  id: string; code: string; name: string; initials: string; bot: string; about: string;
  kind: string; zones: string[]; languages: string[]; may_control: string[]; may_not_control: string[];
  reports_to: string | null; learns_from: string | null; status: "active" | "paused"; core: boolean;
  model: string | null; instructions: string; tools: string[]; channels: string[];
  settings: Record<string, string>; policy: Record<string, string>;
  created_at?: string; updated_at?: string;
}
export type WorkerInput = Partial<Omit<Worker, "core" | "created_at" | "updated_at">>;

const KINDS = ["manager", "brain", "watch", "follow_up", "inspector", "other"];
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
const list = (v: unknown): string[] => (Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : [])
  .map((x) => String(x).trim()).filter(Boolean);
const initialsOf = (name: string) => name.split(/\s+/).filter((w) => /[a-z0-9]/i.test(w)).map((w) => w[0]).join("").slice(0, 3).toUpperCase() || "W";

export class WorkerStore {
  constructor(private db: Db, private site: SiteConfig) {}

  /** First start only: copy the workers from config/site.json into the database. */
  async seed(): Promise<number> {
    const n = await this.db.query(`SELECT count(*)::int AS n FROM workers`);
    if (n.rows[0].n > 0) return 0;
    let added = 0;
    for (const w of this.site.workers ?? []) {
      const kind = w.kind ?? (w.id === "manager" ? "manager" : w.id === "brain" ? "brain" : w.id === "followup" ? "follow_up" : "watch");
      await this.insert({
        id: w.id, code: w.code, name: w.name, initials: w.initials, bot: w.bot, about: w.about, kind,
        zones: w.zones, languages: w.languages, may_control: w.may_control, learns_from: w.learns_from,
        ...(w.tools ? { tools: w.tools } : {}), ...(w.instructions ? { instructions: w.instructions } : {}),
        reports_to: kind === "manager" ? null : kind === "brain" ? "manager" : "brain"
      }, kind === "manager" || kind === "brain");
      added++;
    }
    return added;
  }

  async list(): Promise<Worker[]> {
    const r = await this.db.query(`SELECT * FROM workers ORDER BY core DESC, code`);
    return r.rows;
  }

  async get(id: string): Promise<Worker> {
    const r = await this.db.query(`SELECT * FROM workers WHERE id=$1`, [id]);
    if (!r.rowCount) throw new HttpError(404, `worker ${id} not found`);
    return r.rows[0];
  }

  private async nextCode(): Promise<string> {
    const r = await this.db.query(`SELECT code FROM workers WHERE code ~ '^AFW-[0-9]+$'`);
    const max = Math.max(0, ...r.rows.map((x: any) => Number(x.code.slice(4))));
    return `AFW-${String(max + 1).padStart(3, "0")}`;
  }

  private check(w: WorkerInput) {
    const blocked = this.site.safety.blocked_devices;
    const bad = list(w.may_control).filter((d) => deviceBlocked(d, blocked) || blocked.includes(d));
    if (bad.length) throw new HttpError(422, `${bad.join(", ")} cannot be given to any worker: ${this.site.safety.blocked_reason}`);
    if (w.kind && !KINDS.includes(w.kind)) throw new HttpError(422, `kind must be one of ${KINDS.join(", ")}`);
    if (w.status && !["active", "paused"].includes(w.status)) throw new HttpError(422, "status must be active or paused");
  }

  private async insert(w: WorkerInput, core = false): Promise<Worker> {
    if (!w.name?.trim()) throw new HttpError(422, "name is required");
    this.check(w);
    const id = slug(w.id || w.name);
    if (id.length < 2) throw new HttpError(422, "name or id is too short");
    const exists = await this.db.query(`SELECT 1 FROM workers WHERE id=$1`, [id]);
    if (exists.rowCount) throw new HttpError(409, `a worker with id "${id}" already exists`);
    const blocked = this.site.safety.blocked_devices;
    const mayNot = [...new Set([...blocked, ...list(w.may_not_control)])];
    await this.db.query(
      `INSERT INTO workers (id, code, name, initials, bot, about, kind, zones, languages, may_control, may_not_control, reports_to, learns_from, status, core, model, instructions, tools, channels, settings, policy)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
      [id, w.code || await this.nextCode(), w.name.trim(), (w.initials || initialsOf(w.name)).slice(0, 3), w.bot || id, w.about ?? "",
        w.kind ?? "watch", JSON.stringify(list(w.zones)), JSON.stringify(list(w.languages)), JSON.stringify(list(w.may_control)),
        JSON.stringify(mayNot), w.reports_to ?? "brain", w.learns_from ?? null, w.status ?? "active", core,
        w.model || null, w.instructions ?? "", JSON.stringify(list(w.tools)), JSON.stringify(list(w.channels)), JSON.stringify(obj(w.settings)), JSON.stringify(policyOf(w.policy))]);
    return this.get(id);
  }

  create(w: WorkerInput) { return this.insert(w, false); }

  async update(id: string, w: WorkerInput): Promise<Worker> {
    const cur = await this.get(id);
    this.check(w);
    const blocked = this.site.safety.blocked_devices;
    const next = {
      name: w.name?.trim() || cur.name,
      initials: (w.initials || (w.name ? initialsOf(w.name) : cur.initials)).slice(0, 3),
      bot: w.bot || cur.bot, about: w.about ?? cur.about, kind: cur.core ? cur.kind : (w.kind ?? cur.kind),
      zones: w.zones !== undefined ? list(w.zones) : cur.zones,
      languages: w.languages !== undefined ? list(w.languages) : cur.languages,
      may_control: w.may_control !== undefined ? list(w.may_control) : cur.may_control,
      // The locked devices always stay on the "may not control" list.
      may_not_control: [...new Set([...blocked, ...(w.may_not_control !== undefined ? list(w.may_not_control) : cur.may_not_control)])],
      reports_to: w.reports_to !== undefined ? (w.reports_to || null) : cur.reports_to,
      learns_from: w.learns_from !== undefined ? (w.learns_from || null) : cur.learns_from,
      status: w.status ?? cur.status,
      model: w.model !== undefined ? (w.model || null) : cur.model,
      instructions: w.instructions ?? cur.instructions,
      tools: w.tools !== undefined ? list(w.tools) : cur.tools,
      channels: w.channels !== undefined ? list(w.channels) : cur.channels,
      settings: w.settings !== undefined ? obj(w.settings) : cur.settings,
      policy: w.policy !== undefined ? policyOf(w.policy) : cur.policy
    };
    if (next.reports_to === id) throw new HttpError(422, "a worker cannot report to itself");
    await this.db.query(
      `UPDATE workers SET name=$2, initials=$3, bot=$4, about=$5, kind=$6, zones=$7, languages=$8, may_control=$9,
       may_not_control=$10, reports_to=$11, learns_from=$12, status=$13, model=$14, instructions=$15, tools=$16, channels=$17, settings=$18, policy=$19, updated_at=now() WHERE id=$1`,
      [id, next.name, next.initials, next.bot, next.about, next.kind, JSON.stringify(next.zones), JSON.stringify(next.languages),
        JSON.stringify(next.may_control), JSON.stringify(next.may_not_control), next.reports_to, next.learns_from, next.status,
        next.model, next.instructions, JSON.stringify(next.tools), JSON.stringify(next.channels), JSON.stringify(next.settings), JSON.stringify(next.policy)]);
    return this.get(id);
  }

  async remove(id: string): Promise<{ deleted: string }> {
    const cur = await this.get(id);
    if (cur.core) throw new HttpError(409, `${cur.name} is a core worker and cannot be deleted; pause it instead`);
    await this.db.query(`UPDATE workers SET reports_to='brain' WHERE reports_to=$1`, [id]);
    await this.db.query(`DELETE FROM workers WHERE id=$1`, [id]);
    return { deleted: id };
  }

  /** The worker's instructions (shared rules + its type + its card). The engine reads these every turn. */
  async instructions(id: string, shared = ""): Promise<string> {
    const w = await this.get(id);
    const all = await this.list();
    const boss = all.find((x) => x.id === w.reports_to);
    const line = (k: string, v: string | string[] | null) => `- **${k}:** ${Array.isArray(v) ? (v.length ? v.join(", ") : "—") : (v || "—")}`;
    return [
      `# ${w.name} (${w.code})`, "", w.about, "",
      "## Your card",
      line("Watches", w.zones), line("Speaks", w.languages), line("May control", w.may_control),
      line("May not control", w.may_not_control), line("Reports to", boss ? `${boss.name} (${boss.code})` : w.reports_to),
      line("Learns from", w.learns_from), line("Status", w.status), "",
      w.instructions?.trim() ? "## Extra instructions from your admin\n" + w.instructions.trim() + "\n" : "",
      w.settings && Object.keys(w.settings).length ? "## Your settings (use these values)\n" + Object.entries(w.settings).map(([k, v]) => `- ${k}: ${v}`).join("\n") + "\n" : "",
      shared.trim()
    ].join("\n").trim() + "\n";
  }
}

/** Custom settings: plain key → text pairs, e.g. { shift_start: "06:00" }. */
function obj(v: unknown): Record<string, string> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const out: Record<string, string> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>).slice(0, 50)) {
    const key = String(k).trim().slice(0, 60);
    if (key) out[key] = String(x ?? "").slice(0, 500);
  }
  return out;
}
/** Per-worker approval rules: tool or group → auto | ask | never. */
function policyOf(v: unknown): Record<string, string> {
  const o = obj(v);
  for (const k of Object.keys(o)) if (!["auto", "ask", "never"].includes(o[k])) delete o[k];
  return o;
}

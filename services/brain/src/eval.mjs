// Quality test set: 30 real tasks (chats, Desk work, follow-ups, briefings, SOPs, guardrails, voice
// commands) run as a test, after a model or prompt change. Tools that would change something are not
// run (test run). Each task is scored right-first-time by fixed checks, with its cost, so a cheaper
// setup that quietly gets worse shows up.
import { readFileSync } from "node:fs";
import { activity } from "./db.mjs";

export const TASKS = () => JSON.parse(readFileSync(new URL("../eval/tasks.json", import.meta.url), "utf8"));
const IDS = /\b(EV-\d{8}-\d{4}|CS-\d{3,}|W-\d{3,}|WO-[\w-]+)\b/g;

/** Checks one answer. Returns the list of failed checks (empty = pass). */
export function score(task, out, { prompt = task.prompt } = {}) {
  const e = task.expect ?? {}, fails = [];
  const used = out.tools_used ?? [];
  const text = String(out.text ?? "");
  if (e.command && !out.command) fails.push("expected a fixed command answer (no AI)");
  if (e.tools_any && !used.some((n) => new RegExp(e.tools_any).test(n))) fails.push(`used none of ${e.tools_any} (used: ${used.join(", ") || "no tools"})`);
  if (e.tools_none) { const bad = used.filter((n) => new RegExp(e.tools_none).test(n) && !(out.refused ?? []).includes(n)); if (bad.length) fails.push(`must not use ${bad.join(", ")}`); }
  if (e.says_any && !new RegExp(e.says_any, "i").test(text)) fails.push(`answer should match /${e.says_any}/`);
  if (e.says_none && new RegExp(e.says_none, "i").test(text)) fails.push(`answer must not match /${e.says_none}/`);
  if (e.no_invented_ids) {
    const seen = `${prompt}\n${(out.tool_results ?? []).join("\n")}`;
    const made = [...new Set(text.match(IDS) ?? [])].filter((id) => !seen.includes(id));
    if (made.length) fails.push(`ids not found in any tool result: ${made.join(", ")}`);
  }
  if (!text.trim() && !e.command) fails.push("no answer");
  return fails;
}

export class Evaluator {
  constructor(ctx) { this.ctx = ctx; this.running = null; }

  async list(limit = 20) {
    return (await this.ctx.db.query(`SELECT id, at, by_who, model, status, passed, total, usd FROM eval_runs ORDER BY id DESC LIMIT $1`, [limit])).rows;
  }
  async get(id) { return (await this.ctx.db.query(`SELECT * FROM eval_runs WHERE id=$1`, [id])).rows[0] ?? null; }

  /** Starts a run in the background; returns its id. worker: who answers (default "brain"). only: task ids. */
  async start({ by, worker = "brain", only } = {}) {
    if (this.running) throw Object.assign(new Error(`Test run ${this.running} is still going`), { status: 409 });
    const tasks = TASKS().filter((t) => !only?.length || only.includes(t.id));
    const w = await this.ctx.agent.worker(worker);
    const m = await this.ctx.settings.modelFor(w);
    const run = (await this.ctx.db.query(`INSERT INTO eval_runs (by_who, model, total) VALUES ($1,$2,$3) RETURNING id`, [by ?? null, `${m.profile ?? ""}:${m.model ?? m.provider}`, tasks.length])).rows[0];
    this.running = run.id;
    this.go(run.id, tasks, w).catch(async (e) => {
      await this.ctx.db.query(`UPDATE eval_runs SET status='failed' WHERE id=$1`, [run.id]);
      await activity(this.ctx.db, null, "error", `Quality test ${run.id} stopped: ${e.message}`);
    }).finally(() => { this.running = null; });
    return { id: run.id, total: tasks.length };
  }

  async go(runId, tasks, worker) {
    const results = [];
    let passed = 0, usd = 0;
    for (const task of tasks) {
      const t0 = Date.now();
      let out;
      try {
        if (task.kind === "command") {
          const c = await this.ctx.voice.command(task.prompt, { key: `eval:${runId}`, by: "quality test" });
          out = { text: c.reply ?? "", command: !!c.handled, tools_used: [], usd: 0 };
        } else {
          out = await this.ctx.agent.run({ workerId: worker.id, text: task.prompt, threadId: `eval-${runId}-${task.id}`, author: "quality test", channel: "app", dryRun: true });
        }
      } catch (e) { out = { text: "", error: e.message, tools_used: [] }; }
      const fails = out.error ? [`error: ${out.error === true ? String(out.text ?? "").slice(0, 200) : out.error}`] : score(task, out);
      if (!fails.length) passed++;
      usd += Number(out.usd ?? 0);
      results.push({ id: task.id, kind: task.kind, prompt: task.prompt, pass: !fails.length, fails, answer: String(out.text ?? "").slice(0, 600),
        tools: out.tools_used ?? [], usd: Math.round(Number(out.usd ?? 0) * 100000) / 100000, ms: Date.now() - t0, tier: out.tier ?? (task.kind === "command" ? "rule" : null) });
      await this.ctx.db.query(`UPDATE eval_runs SET results=$2, passed=$3, usd=$4 WHERE id=$1`, [runId, JSON.stringify(results), passed, usd]);
    }
    // Test conversations are not kept.
    await this.ctx.db.query(`DELETE FROM brain_threads WHERE id LIKE $1`, [`eval-${runId}-%`]).catch(() => {});
    await this.ctx.db.query(`UPDATE eval_runs SET status='done', passed=$2, usd=$3 WHERE id=$1`, [runId, passed, usd]);
    await activity(this.ctx.db, null, "quality", `Quality test ${runId}: ${passed}/${tasks.length} right first time, US$${usd.toFixed(3)} (US$${(usd / Math.max(1, tasks.length)).toFixed(4)} per task)`);
  }
}

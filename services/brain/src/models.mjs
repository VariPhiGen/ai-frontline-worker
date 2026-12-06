// The human feedback loop: alerts the model is sure about run automatically; the rest go to a person,
// whose verdict is sent to the training module. The threshold moves with that feedback, so the share of
// alerts handled automatically grows as the model proves itself.
import { activity, nextId } from "./db.mjs";
import { mod } from "./clients.mjs";

export const FLOOR = 0.55;          // never automate below this score
export const MIN_SAMPLES = 8;       // reviews needed above a threshold before trusting it

/**
 * Lowest threshold at which human-reviewed alerts were right often enough.
 * reviews: [{ score, verdict: "confirmed" | "false_alarm" }]
 */
export function suggestThreshold(reviews, current, target = 0.95, floor = FLOOR) {
  const scored = reviews.filter((r) => typeof r.score === "number" && r.verdict);
  let best = current;
  for (let t = Math.round(current * 100); t >= Math.round(floor * 100); t--) {
    const th = t / 100;
    const above = scored.filter((r) => r.score >= th);
    if (above.length < MIN_SAMPLES) continue;
    const precision = above.filter((r) => r.verdict === "confirmed").length / above.length;
    if (precision >= target) best = th; else break;
  }
  // Trust is earned slowly: lower by at most 0.05 at a time.
  best = Math.max(best, current - 0.05);
  // A false alarm the model was sure about pushes the threshold back up.
  const recentBad = scored.slice(-10).filter((r) => r.verdict === "false_alarm" && r.score >= best);
  if (recentBad.length) best = Math.min(0.99, Math.max(...recentBad.map((r) => r.score)) + 0.01);
  return Math.round(best * 100) / 100;
}

export class Models {
  constructor(ctx) { this.ctx = ctx; this.waiters = new Map(); }

  async stats(model, start = 0.9) {
    const db = this.ctx.db;
    await db.query(`INSERT INTO brain_model_stats (model, threshold, start_threshold) VALUES ($1,$2,$2) ON CONFLICT (model) DO NOTHING`, [model, start]);
    return (await db.query(`SELECT * FROM brain_model_stats WHERE model=$1`, [model])).rows[0];
  }

  /** Decide the route for one alert: auto (pass) or a person (low_confidence). */
  async route(model, score, start, spotPct = 0) {
    const st = await this.stats(model, start);
    let route = score >= st.threshold ? "auto" : "review";
    // Spot checks keep measuring the model above the threshold.
    if (route === "auto" && spotPct > 0 && Math.random() * 100 < spotPct) route = "spot_check";
    return { route, threshold: st.threshold };
  }

  async logRun(model, eventId, score, threshold, route) {
    const r = await this.ctx.db.query(`INSERT INTO brain_model_runs (model, event_id, score, threshold, route) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [model, eventId, score, threshold, route]);
    return r.rows[0].id;
  }

  async createReview(r) {
    const id = await nextId(this.ctx.db, "brain_reviews", "RV");
    await this.ctx.db.query(
      `INSERT INTO brain_reviews (id, event_id, step_id, model, alert, zone, camera, snapshot_id, score, threshold, question, reason) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [id, r.event_id, r.step_id, r.model, r.alert, r.zone, r.camera, r.snapshot_id, r.score, r.threshold, r.question, r.reason]);
    this.ctx.live?.push({ kind: "review", status: "pending", id, worker: "brain", text: r.question, score: r.score, threshold: r.threshold });
    await activity(this.ctx.db, "brain", "review", `${id}: a person is asked to check ${r.event_id} (score ${r.score} < ${r.threshold})`, { id });
    return id;
  }

  async list(status) {
    const r = status
      ? await this.ctx.db.query(`SELECT * FROM brain_reviews WHERE status=$1 ORDER BY created_at DESC LIMIT 100`, [status])
      : await this.ctx.db.query(`SELECT * FROM brain_reviews ORDER BY (status='pending') DESC, created_at DESC LIMIT 100`);
    return r.rows;
  }

  /** A person answers a review. verdict: confirmed | false_alarm */
  async decide(id, verdict, note, by) {
    const db = this.ctx.db;
    if (!["confirmed", "false_alarm"].includes(verdict)) throw Object.assign(new Error("verdict must be confirmed or false_alarm"), { status: 422 });
    const r = (await db.query(`SELECT * FROM brain_reviews WHERE id=$1`, [id])).rows[0];
    if (!r) throw Object.assign(new Error(`review ${id} not found`), { status: 404 });
    if (r.status !== "pending") throw Object.assign(new Error(`${id} is already ${r.status}`), { status: 409 });
    await db.query(`UPDATE brain_reviews SET status='done', verdict=$2, note=$3, decided_by=$4, decided_at=now() WHERE id=$1`, [id, verdict, note ?? null, by]);
    await db.query(`UPDATE brain_model_runs SET verdict=$3 WHERE model=$1 AND event_id=$2`, [r.model, r.event_id, verdict]);
    // Teach the model: send the verdict to the training module.
    let training = null;
    try { training = await mod(this.ctx.site, "training", "/feedback", "POST", { event_id: r.event_id, model: r.model, verdict, score: r.score, note, by, snapshot_id: r.snapshot_id }); }
    catch (err) { training = { error: err.message }; }
    const moved = await this.retune(r.model);
    await db.query(`INSERT INTO brain_memories (worker_id, kind, text, source, created_by) VALUES ('*','lesson',$1,'review',$2)`,
      [`${r.model} on ${r.zone ?? "?"} (score ${r.score}): ${verdict === "confirmed" ? "real" : "false alarm"}${note ? " — " + note : ""}`, by]);
    this.ctx.live?.push({ kind: "review", status: verdict, id, worker: "brain", by, text: note ?? "", threshold: moved.threshold, moved: moved.changed });
    await activity(db, "brain", "review", `${id}: ${verdict === "confirmed" ? "confirmed" : "false alarm"} by ${by}${moved.changed ? ` · threshold now ${moved.threshold}` : ""}`, { id, training });
    const w = this.waiters.get(id); if (w) w({ verdict, note, by });
    return { id, verdict, training, threshold: moved.threshold, threshold_changed: moved.changed };
  }

  /** Waits for a person's verdict (used by the workflow runner). */
  wait(id, timeoutS) {
    return new Promise((resolve) => {
      const t = setTimeout(() => { this.waiters.delete(id); resolve(null); }, timeoutS * 1000);
      this.waiters.set(id, (v) => { clearTimeout(t); this.waiters.delete(id); resolve(v); });
    });
  }
  async expire(id) { await this.ctx.db.query(`UPDATE brain_reviews SET status='expired', decided_at=now() WHERE id=$1 AND status='pending'`, [id]); }

  async retune(model) {
    const db = this.ctx.db;
    const st = await this.stats(model);
    const rows = (await db.query(`SELECT score, verdict FROM brain_model_runs WHERE model=$1 AND verdict IS NOT NULL ORDER BY at DESC LIMIT 200`, [model])).rows.reverse();
    const next = suggestThreshold(rows, st.threshold, st.target_precision);
    if (next === st.threshold) return { threshold: st.threshold, changed: false };
    const history = [...(st.history ?? []), { at: new Date().toISOString(), from: st.threshold, to: next, reviews: rows.length }].slice(-50);
    await db.query(`UPDATE brain_model_stats SET threshold=$2, history=$3, updated_at=now() WHERE model=$1`, [model, next, JSON.stringify(history)]);
    return { threshold: next, changed: true };
  }

  /** For dashboards: threshold, automation rate, precision, trend. */
  async summary() {
    const db = this.ctx.db;
    const models = (await db.query(`SELECT * FROM brain_model_stats ORDER BY model`)).rows;
    const out = [];
    for (const m of models) {
      const r = (await db.query(`SELECT
          count(*)::int AS alerts,
          count(*) FILTER (WHERE route='auto')::int AS auto,
          count(*) FILTER (WHERE route IN ('review','spot_check'))::int AS reviewed,
          count(*) FILTER (WHERE verdict='confirmed')::int AS confirmed,
          count(*) FILTER (WHERE verdict='false_alarm')::int AS false_alarms
        FROM brain_model_runs WHERE model=$1 AND at > now() - interval '30 days'`, [m.model])).rows[0];
      const daily = (await db.query(`SELECT to_char(date_trunc('day', at), 'YYYY-MM-DD') AS day, count(*)::int AS alerts, count(*) FILTER (WHERE route='auto')::int AS auto
        FROM brain_model_runs WHERE model=$1 AND at > now() - interval '14 days' GROUP BY 1 ORDER BY 1`, [m.model])).rows;
      out.push({
        model: m.model, threshold: m.threshold, start_threshold: m.start_threshold, target_precision: m.target_precision,
        ...r, automation_pct: r.alerts ? Math.round((r.auto / r.alerts) * 100) : null,
        precision_pct: r.confirmed + r.false_alarms ? Math.round((r.confirmed / (r.confirmed + r.false_alarms)) * 100) : null,
        history: m.history, daily
      });
    }
    return out;
  }
}

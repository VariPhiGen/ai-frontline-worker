// VariPhi Foundry, built in: VariPhi's model platform. Datasets, trainings, detection models, licence-plate
// OCR, model exports and the GPU server. Workers check camera stills with a site's own trained models, read
// number plates, follow trainings, and start one when a person approves. Trainings that finish or fail
// are noted on the Desk. Sign in with a Foundry user; the platform signs in again when the token expires.
import { activity } from "./db.mjs";

export const FOUNDRY_URL = "https://a4000-clearml.vgiskill.com/ml";
const DONE = /^(completed|complete|finished|success|succeeded|done)$/i;
const BAD = /^(failed|error|stopped|cancelled|canceled|killed)$/i;

/** The status word of a training job, whatever the field is called. */
export const jobStatus = (j) => String(j?.status ?? j?.state ?? "").toLowerCase();
export const jobId = (j) => String(j?.training_id ?? j?.id ?? j?.job_id ?? "");

/** The best detection of a class (or any class) in a prediction result, as 0–1. */
export function bestScore(pred, cls) {
  const items = [];
  const walk = (x) => {
    if (Array.isArray(x)) return x.forEach(walk);
    if (x && typeof x === "object") {
      const c = x.confidence ?? x.conf ?? x.score;
      const name = x.class_name ?? x.name ?? x.label ?? x.class;
      if (typeof c === "number" && (name != null || x.bbox || x.box)) items.push({ name: String(name ?? ""), c });
      for (const v of Object.values(x)) if (v && typeof v === "object") walk(v);
    }
  };
  walk(pred);
  const want = cls ? String(cls).toLowerCase().replace(/[\s_-]+/g, "") : null;
  const hits = want ? items.filter((i) => i.name.toLowerCase().replace(/[\s_-]+/g, "").includes(want) || want.includes(i.name.toLowerCase().replace(/[\s_-]+/g, ""))) : items;
  const max = hits.reduce((m, i) => Math.max(m, i.c > 1 ? i.c / 100 : i.c), 0);
  return { score: Math.round(max * 1000) / 1000, detections: items.length, matched: hits.length, classes: [...new Set(items.map((i) => i.name))].slice(0, 20) };
}

export class Foundry {
  constructor(ctx) { this.ctx = ctx; this.session = null; this.firstPoll = true; }
  async cfg() { return (await this.ctx.settings.get()).foundry ?? {}; }
  async ready() { const c = await this.cfg(); return !!(c.enabled !== false && ((c.username && c.password) || c.token)); }
  base(c) { return String(c.url || FOUNDRY_URL).replace(/\/+$/, ""); }

  async signIn(c, force = false) {
    if (c.auth === "token" && c.token) return String(c.token).trim().replace(/^Bearer\s+/i, "");
    const key = `${this.base(c)}|${c.username}`;
    const s = this.session;
    if (!force && s?.key === key && (!s.until || s.until - Date.now() > 60000)) return s.token;
    const r = await fetch(`${this.base(c)}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: c.username, password: c.password }), signal: AbortSignal.timeout(20000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) throw Object.assign(new Error(`VariPhi Foundry sign-in failed: ${typeof j.detail === "string" ? j.detail : `HTTP ${r.status}`}. Check the user name and password.`), { status: 401 });
    this.session = { key, token: j.access_token, until: j.expires_at ? (j.expires_at > 1e12 ? j.expires_at : j.expires_at * 1000) : null };
    return j.access_token;
  }

  /** One call to Foundry. body: JSON object, or { form: FormData }. raw: return bytes. */
  async api(path, { method = "GET", body, raw = false, cfg, timeout = 60000 } = {}) {
    const c = cfg ?? (await this.cfg());
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await this.signIn(c, attempt > 0);
      const form = body?.form;
      const r = await fetch(`${this.base(c)}${path}`, { method, signal: AbortSignal.timeout(timeout),
        headers: { accept: raw ? "*/*" : "application/json", authorization: `Bearer ${token}`, ...(body && !form ? { "content-type": "application/json" } : {}) },
        body: form ?? (body ? JSON.stringify(body) : undefined) });
      if (r.status === 401 && attempt === 0 && c.auth !== "token") continue;
      if (!r.ok) {
        const t = await r.text();
        let d; try { d = JSON.parse(t).detail; } catch { d = t.slice(0, 200); }
        if (Array.isArray(d)) d = d.map((x) => `${(x.loc ?? []).slice(1).join(".")}: ${x.msg}`).join("; ");
        const why = { 401: "the sign-in was not accepted", 403: `this Foundry user may not do that${d ? ` (${d})` : ""}`, 404: "not found in Foundry", 409: d || "it is busy or already finished", 503: d || "the GPU is busy" }[r.status];
        throw Object.assign(new Error(`VariPhi Foundry: ${why ?? d} (${r.status})`), { status: r.status >= 500 ? 502 : r.status });
      }
      if (raw) return { bytes: Buffer.from(await r.arrayBuffer()), type: (r.headers.get("content-type") ?? "").split(";")[0] };
      const text = await r.text();
      try { return text ? JSON.parse(text) : null; } catch { return text; }
    }
  }

  async test(c) {
    try {
      const health = await fetch(`${this.base(c)}/health`, { signal: AbortSignal.timeout(15000) }).then((r) => r.json()).catch(() => null);
      if (!health) return { ok: false, error: `No Foundry answers at ${this.base(c)}. Check the address.` };
      const me = await this.api("/auth/me", { cfg: c });
      const ds = await this.api("/datasets", { cfg: c }).catch(() => null);
      const tr = await this.api("/training-jobs", { cfg: c }).catch(() => null);
      const list = (x) => (Array.isArray(x) ? x : x?.datasets ?? x?.jobs ?? x?.items ?? x?.training_jobs ?? []);
      return { ok: true, user: me?.username ?? me?.user?.username ?? c.username, role: me?.role ?? me?.user?.role ?? null,
        permissions: me?.permissions ?? me?.user?.permissions ?? [], device: health.device ?? null,
        datasets: list(ds).length, trainings: list(tr).length };
    } catch (e) { return { ok: false, error: e.message }; }
  }

  async status() {
    const c = await this.cfg();
    const n = (await this.ctx.db.query(`SELECT count(*) FILTER (WHERE seen_at > now() - interval '24 hours' AND told)::int today FROM foundry_seen`)).rows[0];
    return { configured: !!(c.username || c.token), ready: await this.ready(), url: this.base(c), user: c.username ?? null, notify_trainings: c.notify_trainings !== false, trainings_24h: n.today };
  }

  /**
   * A model's view of an image: what it sees, and the best score for a class. Uses direct prediction for a
   * model in the model registry; otherwise runs a short inference job with a loaded (or trained) model.
   */
  async detect(model, image, { cls, confidence = 0.25 } = {}) {
    const blob = () => new Blob([image.bytes], { type: image.type || "image/jpeg" });
    try {
      const form = new FormData();
      form.append("files", blob(), image.name ?? "still.jpg");
      const pred = await this.api(`/predict/${encodeURIComponent(model)}?confidence=${confidence}`, { method: "POST", body: { form }, timeout: 120000 });
      return { model, via: "predict", ...bestScore(pred, cls), result: pred };
    } catch (e) { if (e.status !== 404 && e.status !== 400) throw e; }
    // Inference job: upload the still (one chunk), run it, wait up to 90 s.
    const up = new FormData();
    up.append("chunk", blob(), image.name ?? "still.jpg"); up.append("filename", image.name ?? "still.jpg"); up.append("chunk_index", "0"); up.append("total_chunks", "1");
    const u = await this.api("/inference/upload-chunk", { method: "POST", body: { form: up } });
    const uploadId = u?.upload_id ?? u?.id;
    const job = await this.api("/inference/jobs", { method: "POST", body: { model, uploads: [uploadId], confidence, name: `AI worker check ${new Date().toISOString()}` } });
    const id = job?.job_id ?? job?.id;
    for (let i = 0; i < 45; i++) {
      const j = await this.api(`/inference/jobs/${encodeURIComponent(id)}`);
      const st = jobStatus(j);
      if (DONE.test(st)) return { model, via: "inference job", job_id: id, ...bestScore(j, cls), result: j.results ?? j.summary ?? null };
      if (BAD.test(st)) throw new Error(`Foundry inference job ${id} ${st}${j.error ? `: ${j.error}` : ""}`);
      await new Promise((r) => setTimeout(r, 2000));
    }
    return { model, via: "inference job", job_id: id, note: "Still running after 90 s; check it later with the job id." };
  }

  /** Every minute: trainings that finished or failed since the last look are noted on the Desk. */
  async tick() {
    if (!(await this.ready())) return 0;
    const c = await this.cfg();
    if (c.notify_trainings === false) return 0;
    const res = await this.api("/training-jobs");
    const jobs = Array.isArray(res) ? res : res?.training_jobs ?? res?.jobs ?? res?.items ?? [];
    const quiet = this.firstPoll && !(await this.ctx.db.query(`SELECT 1 FROM foundry_seen LIMIT 1`)).rowCount;
    this.firstPoll = false;
    let n = 0;
    for (const j of jobs) {
      const id = jobId(j), st = jobStatus(j);
      if (!id || !(DONE.test(st) || BAD.test(st))) continue;
      const ins = await this.ctx.db.query(`INSERT INTO foundry_seen (id, status, told) VALUES ($1,$2,$3) ON CONFLICT (id) DO NOTHING RETURNING id`, [`${id}:${st}`, st, !quiet]);
      if (!ins.rowCount || quiet) continue;
      const name = j.model_name ?? j.name ?? id;
      const ok = DONE.test(st);
      const m = j.metrics ?? j.best_metrics ?? j.results ?? {};
      const map = m["metrics/mAP50(B)"] ?? m.map50 ?? m.mAP50 ?? j.map50 ?? null;
      const text = ok ? `Foundry training ${name} finished${map != null ? ` · mAP50 ${Number(map).toFixed(3)}` : ""}${j.dataset_name ? ` · dataset ${j.dataset_name}` : ""}` : `Foundry training ${name} ${st}${j.error ? `: ${String(j.error).slice(0, 160)}` : ""}`;
      await activity(this.ctx.db, "brain", "foundry", text, { training_id: id, status: st });
      this.ctx.live?.push({ kind: "alert", from: "in:foundry", worker: "brain", text });
      // Rule, no AI: a finished training is a notice for the Manager's people; only a failure needs a worker to look into it.
      const c = await this.ctx.desk?.open({ title: text.slice(0, 200), worker: "manager", priority: ok ? "low" : "high", source: "foundry", key: `foundry|${id}|${st}`,
        text: ok ? "Training finished: the managers were told. Export or deploy it when ready (foundry_training)." : "Find out why (foundry_training logs) and whether to restart it." }).catch(() => null);
      if (ok && c) {
        await this.ctx.desk.tell("manager", `${text}. Export or deploy it from the Manager chat when ready.`, { case_id: c.id }).catch(() => {});
        await this.ctx.desk.close(c.id, { summary: "Notice sent to the managers (rule, no AI)", by: "rule" }).catch(() => {});
      }
      n++;
    }
    return n;
  }
}

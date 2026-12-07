import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { env, loadSite, type TelemetryRule } from "./config.js";
import { createPool, migrate } from "./db.js";
import { Service, HttpError } from "./service.js";
import { validateSpec } from "./engine.js";
import { renderPage, pageData, PAGES, type PageName } from "./render.js";
import { RulesEngine, type Reading } from "./telemetry.js";
import { wakeBrain, sign } from "./webhook.js";
import { startHealthLoop } from "./health.js";
import { buildMcp } from "./mcp.js";
import { openApi } from "./openapi.js";
import { loadKeys, findKey, allows, presentedKey, type Scope } from "./auth.js";
import { WorkerStore } from "./workers.js";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

export async function buildApp(opts: { databaseUrl?: string; startLoops?: boolean } = {}) {
  const site = loadSite();
  const db = createPool(opts.databaseUrl ?? env.databaseUrl);
  await migrate(db);
  const svc = new Service(db, site);
  const seeded = await svc.seedWorkflows(env.workflowsDir);
  const workers = new WorkerStore(db, site);
  await workers.seed();
  const rules = new RulesEngine(site.telemetry_rules);
  const loadRules = async () => {
    const saved = (await db.query(`SELECT rule FROM telemetry_rules ORDER BY id`)).rows.map((x: any) => x.rule);
    rules.setRules([...site.telemetry_rules.filter((r) => !saved.some((s: any) => s.id === r.id)), ...saved]);
  };
  await loadRules();
  const keys = loadKeys();
  const openMode = keys.length === 0;

  const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? "info" }, bodyLimit: 2 * 1024 * 1024 });
  // Accept an empty JSON body (e.g. DELETE sent with content-type: application/json).
  app.removeContentTypeParser("application/json");
  app.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) => {
    if (body === "" || body == null) return done(null, undefined);
    try { done(null, JSON.parse(body as string)); } catch (e: any) { e.statusCode = 400; done(e, undefined); }
  });
  if (openMode) app.log.warn("No API keys set (EVENT_LOG_TOKEN / API_KEYS): the API is open. Set keys before connecting to a real site.");
  if (seeded) app.log.info(`seeded ${seeded} workflow versions`);

  // ── Auth ─────────────────────────────────────────────────
  const guard = (need: Scope, allowQuery = false) => async (req: FastifyRequest, reply: FastifyReply) => {
    const key = findKey(keys, presentedKey(req.headers as any, req.query as any, allowQuery));
    if (!allows(key, need, openMode)) {
      return reply.code(key ? 403 : 401).send({ error: key ? `key "${key.name}" needs ${need} access` : "missing or wrong API key" });
    }
  };
  const R = { preHandler: guard("read") }, W = { preHandler: guard("write") };

  app.setErrorHandler((err: any, _req, reply) => {
    const status = err instanceof HttpError ? err.status : err.statusCode ?? 500;
    if (status >= 500) app.log.error(err);
    reply.code(status).send({ error: err.message });
  });

  // ── Basics ───────────────────────────────────────────────
  app.get("/healthz", async () => ({ ok: true, service: "afw-event-log" }));
  app.get("/openapi.json", async (req) => openApi(env.publicUrl || `${req.protocol}://${req.headers.host}`));
  app.get("/docs", async (_req, reply) => reply.type("text/html").send(docsPage()));

  // ── MCP (streamable HTTP, stateless) ─────────────────────
  app.post("/mcp", W, async (req, reply) => {
    const server = buildMcp(svc, workers);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    reply.hijack();
    reply.raw.on("close", () => { transport.close(); server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req.raw, reply.raw, req.body);
  });
  app.get("/mcp", async (_req, reply) => reply.code(405).send({ error: "use POST" }));

  // ── Workflows ────────────────────────────────────────────
  app.get("/api/workflows", R, async () => svc.listSpecs());
  app.get("/api/workflows/:id", R, async (req: any) => svc.getSpec(req.params.id, req.query.version ? Number(req.query.version) : undefined));
  app.post("/api/workflows/validate", R, async (req: any) => validateSpec(req.body));
  app.post("/api/workflows", W, async (req: any) => {
    if (!req.body?.spec) throw new HttpError(400, "body needs {spec}");
    return svc.saveSpec(req.body.spec, req.body.note, req.body.by);
  });

  // ── Runs ─────────────────────────────────────────────────
  app.post("/api/runs", W, async (req: any) => {
    if (!req.body?.trigger) throw new HttpError(400, "body needs {trigger}");
    return svc.startRun(req.body);
  });
  app.get("/api/runs", R, async (req: any) => svc.listRuns({ ...req.query, limit: req.query.limit ? Number(req.query.limit) : undefined }));
  app.get("/api/runs/:id", R, async (req: any) => svc.getRun(req.params.id));
  app.post("/api/runs/:id/steps", W, async (req: any) => svc.reportStep({ ...req.body, event_id: req.params.id }));
  app.get("/api/stats/today", R, async () => svc.statsToday());

  // ── Follow-ups ───────────────────────────────────────────
  app.get("/api/followups", R, async (req: any) => svc.listFollowUps(req.query.status));
  app.get("/api/followups/due", R, async () => svc.dueFollowUps());
  app.post("/api/followups", W, async (req: any) => svc.createFollowUp(req.body ?? {}));
  app.get("/api/followups/:id", R, async (req: any) => svc.getFollowUp(req.params.id));
  app.patch("/api/followups/:id", W, async (req: any) => svc.updateFollowUp(req.params.id, req.body ?? {}));
  app.post("/api/followups/:id/log", W, async (req: any) => svc.logFollowUp(req.params.id, req.body ?? {}));
  app.post("/api/sumi/callback", W, async (req: any) => {
    const b = req.body ?? {};
    let logged = null;
    if (b.followup_id) {
      logged = await svc.logFollowUp(b.followup_id, {
        channel: b.channel ?? "call", outcome: b.outcome ?? "unknown", language: b.language,
        message: b.message, summary: b.summary ?? b.transcript_summary, resolved: !!b.resolved, result_only: b.result_only ?? true
      });
    }
    const forwarded = process.env.FOLLOWUP_WEBHOOK_URL ? await forward(process.env.FOLLOWUP_WEBHOOK_URL, process.env.FOLLOWUP_WEBHOOK_SECRET, { type: "sumi_result", ...b }) : null;
    return { ok: true, logged: !!logged, forwarded };
  });

  // ── Pages ────────────────────────────────────────────────
  app.get("/api/pages/:page", R, async (req: any) => renderPage(svc, req.params.page as PageName, req.query));
  app.get("/api/pages/:page/data", R, async (req: any) => {
    if (!PAGES.includes(req.params.page)) throw new HttpError(404, "unknown page");
    return pageData(svc, req.params.page as PageName, req.query);
  });
  // Browser preview of a page: /pages/control_room?key=...&event_id=...&mode=replay
  app.get("/pages/:page", { preHandler: guard("read", true) }, async (req: any, reply) => {
    const page = String(req.params.page).replace(/-/g, "_").replace(/\.html$/, "") as PageName;
    const r = await renderPage(svc, page, req.query);
    return reply.type("text/html").header("cache-control", "no-store").send(r.html);
  });

  // ── Telemetry ────────────────────────────────────────────
  app.post("/api/telemetry/ingest", W, async (req: any) => {
    const list: Reading[] = Array.isArray(req.body) ? req.body : [req.body];
    const transitions = [];
    for (const r of list) {
      if (!r?.asset || !r?.metric || r.value === undefined) throw new HttpError(400, "each reading needs asset, metric, value");
      const ts = r.ts ? new Date(r.ts as any).getTime() : Date.now();
      await db.query(`INSERT INTO telemetry_readings (asset, metric, value, ts) VALUES ($1,$2,$3,$4)`, [r.asset, r.metric, String(r.value), new Date(ts)]);
      transitions.push(...await onReading({ ...r, ts }));
    }
    return { accepted: list.length, transitions };
  });
  /** Rules over one reading: open or clear conditions, and wake the brain. */
  async function onReading(r: Reading & { ts: number }) {
    const transitions = [];
    {
      for (const t of rules.evaluate(r)) {
        await db.query(`INSERT INTO telemetry_conditions (rule_id, asset, phase, detail) VALUES ($1,$2,$3,$4)`, [t.rule.id, t.rule.asset, t.phase, { detail: t.detail, value: r.value }]);
        const recent = await db.query(`SELECT value, ts FROM telemetry_readings WHERE asset=$1 AND metric=$2 ORDER BY ts DESC LIMIT 10`, [r.asset, r.metric]);
        const woke = await wakeBrain({
          type: "telemetry", phase: t.phase, rule: t.rule.id, asset: t.rule.asset, metric: t.rule.metric,
          severity: t.rule.severity ?? "medium", workflow_id: t.rule.workflow_id ?? null, detail: t.detail,
          trigger: { module: "telemetry", rule: t.rule.id, asset: t.rule.asset }, last_readings: recent.rows
        });
        transitions.push({ rule: t.rule.id, phase: t.phase, detail: t.detail, brain: woke });
      }
    }
    return transitions;
  }
  // Rules: list, add or change, remove. Saved rules work at once.
  app.get("/api/telemetry/rules", R, async () => {
    const saved = new Set((await db.query(`SELECT id FROM telemetry_rules`)).rows.map((x: any) => x.id));
    const open = new Set(rules.openNow());
    return rules.list().map((r) => ({ ...r, source: saved.has(r.id) ? "saved" : "site", open: open.has(r.id) }));
  });
  app.put("/api/telemetry/rules/:id", W, async (req: any) => {
    const b = req.body ?? {};
    const id = String(req.params.id).toLowerCase().replace(/[^a-z0-9_.-]+/g, "_").slice(0, 80);
    const kind = b.kind ?? (b.from !== undefined ? "state_change" : b.per_min !== undefined ? "rate" : "threshold");
    if (!b.asset || !b.metric) throw new HttpError(400, "a rule needs asset and metric");
    if (!["threshold", "state_change", "rate"].includes(kind)) throw new HttpError(400, "kind is threshold, state_change or rate");
    if (kind === "threshold" && (b.value === undefined || isNaN(Number(b.value)))) throw new HttpError(400, "a threshold rule needs a number value");
    if (kind === "threshold" && b.op && ![">", "<", ">=", "<="].includes(b.op)) throw new HttpError(400, "op is >, <, >= or <=");
    if (kind === "state_change" && (b.from === undefined || b.to === undefined)) throw new HttpError(400, "a state change rule needs from and to");
    if (kind === "rate" && isNaN(Number(b.per_min))) throw new HttpError(400, "a rate rule needs per_min");
    const num = (x: any) => (x === undefined || x === null || x === "" ? undefined : Number(x));
    const rule: TelemetryRule = { id, asset: String(b.asset), metric: String(b.metric), kind, op: b.op, value: num(b.value), for_s: num(b.for_s), from: b.from === undefined ? undefined : String(b.from), to: b.to === undefined ? undefined : String(b.to),
      per_min: num(b.per_min), cooldown_s: num(b.cooldown_s) ?? 600, severity: b.severity ?? "medium", workflow_id: b.workflow_id || undefined };
    await db.query(`INSERT INTO telemetry_rules (id, rule, created_by) VALUES ($1,$2,$3) ON CONFLICT (id) DO UPDATE SET rule=$2, created_by=$3, updated_at=now()`, [id, JSON.parse(JSON.stringify(rule)), b.created_by ?? null]);
    await loadRules();
    // A new rule looks at the latest reading at once (a value already over the line opens it now).
    const last = (await db.query(`SELECT value, ts FROM telemetry_readings WHERE asset=$1 AND metric=$2 AND ts > now() - interval '1 hour' ORDER BY ts DESC LIMIT 1`, [rule.asset, rule.metric])).rows[0];
    const opened = last ? await onReading({ asset: rule.asset, metric: rule.metric, value: isNaN(Number(last.value)) ? last.value : Number(last.value), ts: Date.now() }) : [];
    return { ...rule, opened_now: opened.some((t: any) => t.rule === id && t.phase === "open") };
  });
  app.delete("/api/telemetry/rules/:id", W, async (req: any) => {
    const r = await db.query(`DELETE FROM telemetry_rules WHERE id=$1`, [req.params.id]);
    if (!r.rowCount) throw new HttpError(404, site.telemetry_rules.some((x) => x.id === req.params.id) ? "this rule is in the site file; change it there" : "no such rule");
    await loadRules();
    return { removed: req.params.id };
  });
  // Assets and metrics seen, with the latest value of each.
  app.get("/api/telemetry", R, async (req: any) => {
    const like = req.query.asset ? String(req.query.asset) : null;
    return (await db.query(`SELECT DISTINCT ON (asset, metric) asset, metric, value, ts FROM telemetry_readings
      WHERE ts > now() - interval '7 days' ${like ? "AND asset ILIKE $1" : ""} ORDER BY asset, metric, ts DESC LIMIT 2000`, like ? [`%${like}%`] : [])).rows;
  });
  app.get("/api/telemetry/:asset", R, async (req: any) => {
    const args: unknown[] = [req.params.asset];
    let q = `SELECT asset, metric, value, ts FROM telemetry_readings WHERE asset=$1`;
    if (req.query.metric) { args.push(req.query.metric); q += ` AND metric=$${args.length}`; }
    if (req.query.since) { args.push(new Date(String(req.query.since))); q += ` AND ts >= $${args.length}`; }
    if (req.query.until) { args.push(new Date(String(req.query.until))); q += ` AND ts <= $${args.length}`; }
    args.push(Math.min(Number(req.query.limit ?? 100), 1000));
    q += ` ORDER BY ts DESC LIMIT $${args.length}`;
    return (await db.query(q, args)).rows;
  });

  // ── Workers (directory; the worker engine runs them) ─────
  app.get("/api/workers", R, async () => workers.list());
  app.get("/api/workers/:id", R, async (req: any) => workers.get(req.params.id));
  app.post("/api/workers", W, async (req: any) => workers.create(req.body ?? {}));
  app.patch("/api/workers/:id", W, async (req: any) => workers.update(req.params.id, req.body ?? {}));
  app.delete("/api/workers/:id", W, async (req: any) => workers.remove(req.params.id));
  app.get("/api/workers/:id/instructions", R, async (req: any, reply) =>
    reply.type("text/markdown; charset=utf-8").send(await workers.instructions(req.params.id, instructionsFor((await workers.get(req.params.id)).kind))));

  // ── Modules ──────────────────────────────────────────────
  app.get("/api/modules", R, async () => svc.modulesStatus());

  let loop: NodeJS.Timeout | undefined;
  if (opts.startLoops !== false) loop = startHealthLoop(db, site, env.moduleCheckIntervalS);
  app.addHook("onClose", async () => { if (loop) clearInterval(loop); await db.end(); });
  return { app, svc, db };
}

/** The worker-type template and the shared rules from prompts/ (mounted at PROMPTS_DIR). */
function instructionsFor(kind: string): string {
  const dir = process.env.PROMPTS_DIR ?? "../../prompts";
  const file: Record<string, string> = { manager: "manager.md", brain: "brain.md", follow_up: "follow-up-agent.md", inspector: "second-look-inspector.md", watch: "watch-worker.md" };
  const read = (f: string) => { const p = join(dir, f); return existsSync(p) ? readFileSync(p, "utf8") : ""; };
  const typeText = file[kind] ? read(file[kind]).replace(/^# .*\n/, "## How you work\n") : "";
  return [typeText, read("_shared-rules.md")].filter(Boolean).join("\n\n");
}

async function forward(url: string, secret: string | undefined, payload: unknown) {
  const body = JSON.stringify(payload);
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (secret) headers[env.signatureHeader] = sign(body, secret);
  try { const r = await fetch(url, { method: "POST", headers, body, signal: AbortSignal.timeout(5000) }); return { status: r.status }; }
  catch (e: any) { return { error: e.message }; }
}

function docsPage() {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Event log API</title>
<style>body{font:16px/1.5 Inter,system-ui,sans-serif;max-width:980px;margin:40px auto;padding:0 20px;color:#1C1B19}code,pre{font-family:ui-monospace,monospace;background:#F6F5F2;border-radius:6px;padding:2px 6px}pre{padding:14px;overflow:auto}h1{font-size:28px}.m{display:inline-block;width:64px;font-weight:700;color:#C23A12}li{margin:4px 0}</style></head>
<body><h1>AI Frontline Worker · event log API</h1>
<p><b>OpenAPI:</b> <a href="/openapi.json">/openapi.json</a> · <b>MCP:</b> <code>POST /mcp</code> (streamable HTTP) · <b>Auth:</b> <code>Authorization: Bearer &lt;key&gt;</code> or <code>X-API-Key</code></p>
<ul id="l"></ul>
<h2>Try it</h2><pre>curl -H "Authorization: Bearer $KEY" -X POST localhost:8080/api/runs \\
  -H 'content-type: application/json' \\
  -d '{"trigger":{"module":"vms","alert":"person_in_zone","zone":"zone-1","camera":"1"}}'</pre>
<script>fetch('/openapi.json').then(r=>r.json()).then(s=>{const l=document.getElementById('l');for(const [p,ops] of Object.entries(s.paths))for(const [m,o] of Object.entries(ops)){const li=document.createElement('li');li.innerHTML='<span class=m>'+m.toUpperCase()+'</span><code>'+p+'</code> — '+(o.summary||o.operationId);l.append(li)}})</script>
</body></html>`;
}

// Start when run directly
if (import.meta.url === `file://${process.argv[1]}`) {
  const { app } = await buildApp();
  // IPv4; the health check calls 127.0.0.1 (Docker Desktop resolves "localhost" to ::1 first).
  await app.listen({ host: process.env.HOST ?? "0.0.0.0", port: env.port });
  const stop = async () => { await app.close(); process.exit(0); };
  process.on("SIGTERM", stop); process.on("SIGINT", stop);
}

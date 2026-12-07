// Worker engine HTTP API: chat (SSE), settings, approvals, routines, memory, channels, webhooks,
// an OpenAI-compatible endpoint and an MCP server so outside apps and agents can talk to the workers.
import { readdirSync, readFileSync } from "node:fs";
import { Voice, speaker } from "./voice.mjs";
import { CHANNELS } from "./sumi-agents.mjs";
import { Router } from "./router.mjs";
import { Knowledge } from "./knowledge.mjs";
import { Evaluator, TASKS } from "./eval.mjs";
import { Skills, CustomSteps, Usage } from "./extras.mjs";
import { runCode, fileResponse, health as sandboxHealth, sessionOf } from "./sandbox.mjs";
import { isLocalUrl } from "./settings.mjs";
import { Sumi } from "./sumi.mjs";
import { SumiAgents } from "./sumi-agents.mjs";
import { VisionVms } from "./vision.mjs";
import { Desk } from "./desk.mjs";
import { Viot } from "./viot.mjs";
import { Foundry } from "./foundry.mjs";
import { isDmr, download as dmrDownload, status as dmrStatus } from "./dmr.mjs";
import { localId } from "./llm.mjs";
import { startSignIn, finishSignIn, takeState, signOut, status as signInStatus, redirectUrl as oauthRedirect, clientMetadataUrl } from "./oauth.mjs";
import { WorkflowKit } from "./workflow-kit.mjs";
import Fastify from "fastify";
import { createHmac, timingSafeEqual } from "node:crypto";
import { env, loadSite, loadKeys } from "./config.mjs";
import { connect, migrate, activity } from "./db.mjs";
import { el } from "./clients.mjs";
import { makeProvider, listModels, localHelp, modelName, modelNames } from "./llm.mjs";
import { Tools, searchMemory } from "./tools.mjs";
import { Agent } from "./agent.mjs";
import { Approvals, Routines, Proposals } from "./services.mjs";
import { Channels } from "./channels.mjs";
import { Runner } from "./runner.mjs";
import { Settings, Users } from "./settings.mjs";
import { Live } from "./live.mjs";
import { Models } from "./models.mjs";
import { People, REQUIRED } from "./people.mjs";
import { CATALOG, mapEvent } from "./catalog.mjs";
import { httpCall, moduleBase, mod, fetchBytes, moduleHeaders, moduleConnected } from "./clients.mjs";
import { randomBytes } from "node:crypto";
import { Plant } from "./plant.mjs";
import { Field } from "./field.mjs";
import { Workforce } from "./workforce.mjs";
import { Maintenance, SYSTEMS as MAINT_SYSTEMS } from "./maintenance.mjs";
import { Safety } from "./safety.mjs";
import { Records } from "./records.mjs";

export async function buildApp(opts = {}) {
  const site = opts.site ?? loadSite();
  const db = opts.db ?? connect(env.databaseUrl);
  await migrate(db);

  const ctx = {
    db, site,
    limits: { history: env.historyMessages, maxSteps: env.maxSteps, stepPauseMs: opts.stepPauseMs ?? env.stepPauseMs },
    providerFor: opts.providerFor,
    detailsUrl: (c) => `${env.chatPublicUrl}/details/${c.page}${c.event_id ? `?event_id=${encodeURIComponent(c.event_id)}` : ""}`
  };
  ctx.settings = new Settings(db);
  ctx.users = new Users(db);
  ctx.effectiveSite = async () => {
    const s = await ctx.settings.get();
    const extra = s.safety?.extra_blocked_devices ?? [];
    const ap = s.safety?.approvals ?? {};
    return {
      ...site,
      safety: { ...site.safety, blocked_devices: [...new Set([...(site.safety?.blocked_devices ?? []), ...extra])], allow_stop: s.safety?.allow_stop ?? [] },
      brain: { ...site.brain, policy: s.safety?.policy ?? {}, approvals: { ...(site.brain?.approvals ?? {}), ...(ap.tools ? { tools: ap.tools } : {}), ...(ap.devices ? { devices: ap.devices } : {}) } }
    };
  };
  ctx.tools = new Tools(ctx);
  ctx.agent = new Agent(ctx);
  ctx.approvals = new Approvals(ctx);
  ctx.routines = new Routines(ctx);
  ctx.proposals = new Proposals(ctx);
  ctx.kit = new WorkflowKit(ctx);
  ctx.skills = new Skills(ctx);
  ctx.steps = new CustomSteps(ctx);
  ctx.usage = new Usage(ctx);
  ctx.channels = new Channels(ctx);
  ctx.sumi = new Sumi(ctx);
  ctx.sumiAgents = new SumiAgents(ctx);
  ctx.vms = new VisionVms(ctx);
  ctx.desk = new Desk(ctx);
  ctx.viot = new Viot(ctx);
  ctx.foundry = new Foundry(ctx);
  ctx.runner = new Runner(ctx);
  ctx.live = new Live(ctx);
  ctx.models = new Models(ctx);
  ctx.people = new People(ctx);
  ctx.voice = new Voice(ctx);
  ctx.knowledge = new Knowledge(ctx);
  ctx.evals = new Evaluator(ctx);
  ctx.router = new Router(ctx);
  ctx.plant = new Plant(ctx);
  ctx.field = new Field(ctx);
  ctx.workforce = new Workforce(ctx);
  ctx.maintenance = new Maintenance(ctx);
  ctx.safety = new Safety(ctx);
  ctx.records = new Records(ctx);
  ctx.appUrl = env.chatPublicUrl;
  await ctx.tools.load();
  await ctx.users.seed();
  // Channels and routing: endpoints from connected integrations; first start makes routes that match today's settings.
  if (!opts.noSeed) ctx.router.seed().then((n) => n && app.log.info(`channels: ${n} routes made from settings`)).catch((e) => app.log.warn(`channels: ${e.message}`));
  if (!opts.noSeed) await ctx.routines.seed();
  // First start: fill the People directory from the People module (the roster), if it answers.
  if (!opts.noSeed && (await ctx.people.count()) === 0) ctx.people.importFromModule().catch(() => {});

  const app = Fastify({ logger: opts.logger ?? { level: process.env.LOG_LEVEL ?? "info" }, bodyLimit: 8 * 1024 * 1024 });
  app.decorate("ctx", ctx);
  // Voice notes and recordings arrive as raw audio.
  app.addContentTypeParser(/^(audio\/.*|video\/webm|application\/(octet-stream|pdf|vnd\.openxmlformats))/, { parseAs: "buffer", bodyLimit: 25 * 1024 * 1024 }, (_req, body, done) => done(null, body));
  app.addContentTypeParser("text/csv", { parseAs: "string", bodyLimit: 5 * 1024 * 1024 }, (_req, body, done) => done(null, body));
  app.addContentTypeParser("application/json", { parseAs: "string" }, (req, body, done) => {
    req.rawBody = body;
    if (body === "" || body == null) return done(null, undefined);
    try { done(null, JSON.parse(body)); } catch (e) { e.statusCode = 400; done(e, undefined); }
  });
  app.setErrorHandler((err, _req, reply) => {
    const status = err.status ?? err.statusCode ?? 500;
    if (status >= 500) app.log.error(err);
    reply.code(status).send({ error: err.message });
  });

  // ── Auth ────────────────────────────────────────────────
  const keys = opts.keys ?? loadKeys();
  const openMode = keys.length === 0;
  if (openMode) app.log.warn("No API keys (EVENT_LOG_TOKEN / API_KEYS): the worker API is open. Set keys before going live.");
  const RANK = { read: 1, write: 2, admin: 3 };
  const presented = (req) => {
    const h = req.headers.authorization;
    if (h?.startsWith("Bearer ")) return h.slice(7);
    return req.headers["x-api-key"];
  };
  const findKey = (p) => {
    if (!p) return null;
    const b = Buffer.from(p);
    return keys.find((k) => { const a = Buffer.from(k.key); return a.length === b.length && timingSafeEqual(a, b); }) ?? null;
  };
  // The app passes who is signed in. The role can never be higher than the API key allows.
  const who = (req) => {
    const keyAdmin = req.key?.scope === "admin";
    const said = req.headers["x-afw-role"];
    return { user: req.headers["x-afw-user"] ? decodeURIComponent(req.headers["x-afw-user"]) : (req.key?.name ?? "api"),
      role: keyAdmin ? (said ?? "admin") : "operator" };
  };
  /** A chat belongs to its owner; admins see all. Chats with no owner (channels, older ones) are admin-only. */
  const ownThread = async (req, id) => {
    const t = (await db.query(`SELECT * FROM brain_threads WHERE id=$1`, [id])).rows[0];
    if (!t) return { t: null, ok: false };
    const w = who(req);
    return { t, ok: w.role === "admin" || (t.owner && t.owner === w.user) };
  };
  const need = (scope, { adminUser = false } = {}) => async (req, reply) => {
    const k = openMode ? { name: "open", scope: "admin" } : findKey(presented(req));
    if (!k || RANK[k.scope] < RANK[scope]) return reply.code(401).send({ error: "API key missing or not allowed" });
    req.key = k;
    if (adminUser && who(req).role !== "admin") return reply.code(403).send({ error: "only an admin can do this" });
  };
  const R = { preHandler: need("read") }, W = { preHandler: need("write") }, A = { preHandler: need("write", { adminUser: true }) };

  // ── Health and status ──────────────────────────────────
  app.get("/healthz", async () => ({ ok: true }));
  app.get("/api/brain/status", R, async () => {
    const s = await ctx.settings.get();
    const main = await ctx.settings.modelFor({});
    return {
      model: { provider: main.provider, model: main.model, name: modelName(main.model), profile: main.profile, ready: main.provider === "offline" || (main.provider === "anthropic" ? !!main.apiKey : main.provider === "vgi" ? !!(main.apiKey || env.vgiKey) : !!main.baseUrl) },
      model_names: modelNames(),
      channels: await ctx.channels.status(),
      tools: ctx.tools.all.length,
      groups: ctx.tools.groups(),
      connectors: ctx.tools.connectors.summary(),
      runner: { auto_run: s.runner.auto_run, active_jobs: [...ctx.runner.active.keys()] },
      pending_approvals: (await db.query(`SELECT count(*)::int n FROM brain_approvals WHERE status='pending'`)).rows[0].n,
      open_proposals: (await db.query(`SELECT count(*)::int n FROM brain_proposals WHERE status='open'`)).rows[0].n
    };
  });

  const MAX_CHARS = Number(process.env.MAX_MESSAGE_CHARS ?? 20000);
  // ── Chat ────────────────────────────────────────────────
  app.post("/api/chat/:worker", W, async (req, reply) => {
    const b = req.body ?? {};
    if (!b.text && !b.images?.length) return reply.code(400).send({ error: "text is needed" });
    if (String(b.text ?? "").length > MAX_CHARS) return reply.code(413).send({ error: `That message is too long (${String(b.text).length} characters; the most is ${MAX_CHARS}). Put long text in a file instead.` });
    const author = b.author ?? who(req).user;
    const owner = who(req).user;
    if (b.thread_id) {
      const { t, ok } = await ownThread(req, b.thread_id);
      if (t && !ok) return reply.code(403).send({ error: "This conversation belongs to someone else." });
      if (!t) b.thread_id = undefined;   // a new chat gets a new id; ids are not chosen by the caller
    }
    const images = (b.images ?? []).slice(0, 4).map((im) => ({ type: "base64", media_type: im.media_type, data: im.data }));
    if (!String(req.headers.accept ?? "").includes("text/event-stream")) {
      return ctx.agent.run({ workerId: req.params.worker, text: b.text ?? "", images, threadId: b.thread_id, author, owner, channel: "app" });
    }
    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive", "x-accel-buffering": "no" });
    const send = (ev) => { try { raw.write(`data: ${JSON.stringify(ev)}\n\n`); } catch { /* client left */ } };
    const ping = setInterval(() => { try { raw.write(": ping\n\n"); } catch { /* gone */ } }, 15000);
    try {
      const out = await ctx.agent.run({ workerId: req.params.worker, text: b.text ?? "", images, threadId: b.thread_id, author, owner, channel: "app", emit: send });
      send({ type: "done", ...out });
    } catch (err) {
      send({ type: "error", message: err.message });
    } finally { clearInterval(ping); raw.end(); }
  });

  app.get("/api/threads", R, async (req) => {
    const args = [], where = [];
    if (req.query.worker) { args.push(req.query.worker); where.push(`worker_id=$${args.length}`); }
    if (req.query.channel) { args.push(req.query.channel); where.push(`channel=$${args.length}`); }
    if (who(req).role !== "admin") { args.push(who(req).user); where.push(`owner=$${args.length}`); }
    args.push(Math.min(Number(req.query.limit ?? 30), 200));
    return (await db.query(`SELECT * FROM brain_threads ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY updated_at DESC LIMIT $${args.length}`, args)).rows;
  });
  app.get("/api/threads/:id", R, async (req, reply) => {
    const { t, ok } = await ownThread(req, req.params.id);
    if (!t || !ok) return reply.code(404).send({ error: "not found" });
    const m = await db.query(`SELECT id, role, content, author, at FROM brain_messages WHERE thread_id=$1 ORDER BY id`, [req.params.id]);
    return { ...t, messages: m.rows };
  });
  app.delete("/api/threads/:id", W, async (req, reply) => {
    const { t, ok } = await ownThread(req, req.params.id);
    if (!t || !ok) return reply.code(404).send({ error: "not found" });
    await db.query(`DELETE FROM brain_threads WHERE id=$1`, [req.params.id]); return { deleted: req.params.id };
  });

  // ── Memory ──────────────────────────────────────────────
  app.get("/api/memories", R, async (req) => {
    if (req.query.q) return searchMemory(db, req.query.worker ?? "*", req.query.q, 50);
    const args = [Math.min(Number(req.query.limit ?? 100), 500)];
    let where = "";
    if (req.query.worker) { args.push(req.query.worker); where = `WHERE worker_id=$2`; }
    return (await db.query(`SELECT * FROM brain_memories ${where} ORDER BY created_at DESC LIMIT $1`, args)).rows;
  });
  app.post("/api/memories", W, async (req) => {
    const b = req.body ?? {};
    if (!b.text) throw Object.assign(new Error("text is needed"), { status: 400 });
    return (await db.query(`INSERT INTO brain_memories (worker_id, kind, text, source, created_by) VALUES ($1,$2,$3,'app',$4) RETURNING *`, [b.worker_id ?? "*", b.kind ?? "fact", b.text, who(req).user])).rows[0];
  });
  app.delete("/api/memories/:id", W, async (req) => { await db.query(`DELETE FROM brain_memories WHERE id=$1`, [req.params.id]); return { deleted: Number(req.params.id) }; });

  // ── Routines ────────────────────────────────────────────
  app.get("/api/routines", R, async (req) => ctx.routines.list(req.query.worker));
  app.post("/api/routines", W, async (req) => ctx.routines.create({ ...(req.body ?? {}), created_by: who(req).user }));
  app.patch("/api/routines/:id", W, async (req) => ctx.routines.update(req.params.id, req.body ?? {}));
  app.delete("/api/routines/:id", W, async (req) => ctx.routines.remove(req.params.id));
  app.post("/api/routines/:id/run", W, async (req) => ctx.routines.runNow(req.params.id));

  // ── Approvals and proposals ─────────────────────────────
  app.get("/api/approvals", R, async (req) => ctx.approvals.list(req.query.status));

  // ── The desk: cases, waits, lessons, notes ─────────────
  const asUser = (req) => ({ type: "user", name: who(req).user, role: who(req).role, channel: "app" });
  app.get("/api/desk/board", R, async () => ctx.desk.board());
  app.get("/api/desk/cases", R, async (req) => ctx.desk.list({ worker: req.query.worker, status: req.query.status, open: req.query.open === "1", since: req.query.status ? undefined : new Date(Date.now() - 24 * 3600e3) }));
  app.post("/api/desk/cases", W, async (req) => {
    const b = req.body ?? {};
    return ctx.desk.open({ title: b.title, worker: b.worker ?? "brain", priority: b.priority ?? "normal", due_at: b.due_at, text: b.text, source: "app", by: who(req).user });
  });
  app.get("/api/desk/cases/:id", R, async (req) => ctx.desk.get(req.params.id));
  app.post("/api/desk/cases/:id/:action", W, async (req) => {
    const b = req.body ?? {}, by = who(req).user, id = req.params.id;
    switch (req.params.action) {
      case "note": await ctx.desk.log(id, by, "instruction", b.text); if (b.lesson) await ctx.desk.proposeLesson({ worker: (await ctx.desk.get(id, { lite: true })).worker_id, text: b.text, case_id: id, by }); return ctx.desk.wake(id, by, null);
      case "take": return ctx.desk.set(id, { status: "blocked" }, by, `${by} took this case over`);
      case "handover": return ctx.desk.handover(id, b.worker, b.note, by);
      case "priority": return ctx.desk.set(id, { priority: b.priority }, by, `Priority set to ${b.priority} by ${by}`);
      case "wake": return ctx.desk.wake(id, by, `${by}: work on this now${b.text ? ` — ${b.text}` : ""}`);
      case "close": return ctx.desk.close(id, { summary: b.summary ?? `Closed by ${by}`, by });
      case "ask": {
        const c = await ctx.desk.get(id, { lite: true });
        return ctx.desk.ask({ case_id: c.id, worker: c.worker_id, kind: b.kind ?? "answer", question: b.question, to: b.to, colleague: b.colleague, answers: b.answers, ladder: b.ladder, agent: b.agent, close_on: b.close_on, deadline_s: b.deadline_min ? b.deadline_min * 60 : undefined, by });
      }
      default: throw Object.assign(new Error(`unknown action ${req.params.action}`), { status: 404 });
    }
  });
  app.get("/api/desk/waits", R, async (req) => ctx.desk.waits({ status: req.query.status ?? "open", worker: req.query.worker }));
  app.post("/api/desk/waits/:id/answer", W, async (req) => ctx.desk.answer(req.params.id, { answer: req.body?.answer, said: req.body?.note, actor: asUser(req) }));
  app.get("/api/desk/lessons", R, async (req) => ctx.desk.lessons(req.query.status ?? "pending"));
  app.post("/api/desk/lessons/:id", A, async (req) => ctx.desk.decideLesson(req.params.id, req.body?.decision, who(req).user));
  app.get("/api/desk/notes", R, async () => ctx.desk.notes());
  app.post("/api/samples", A, async (req) => ctx.runner.samples(who(req).user?.name ?? "admin"));
  // Which outside systems are connected: the workflow view marks steps that need a missing one in red.
  app.get("/api/connected", R, async () => ctx.runner.connected());
  app.post("/api/desk/report/:kind", A, async (req) => req.params.kind === "handover" ? ctx.desk.handoverNote() : req.params.kind === "weekly" ? ctx.desk.weekly() : ctx.desk.standup());
  app.post("/api/approvals/:id", A, async (req) => ctx.approvals.decide(req.params.id, req.body?.decision === "approve" ? "approve" : "decline", who(req).user));
  app.get("/api/proposals", R, async (req) => ctx.proposals.list(req.query.status));
  app.get("/api/proposals/:id", R, async (req) => ctx.proposals.get(req.params.id));
  // A person changed a workflow in the editor: it becomes a proposal shown in that worker's chat.
  app.put("/api/proposals", A, async (req) => {
    const b = req.body ?? {};
    if (!b.spec) throw Object.assign(new Error("spec is required"), { status: 400 });
    return ctx.proposals.create({ worker_id: b.worker_id ?? "manager", workflow_id: b.spec.workflow_id, title: b.title || `Change to ${b.spec.name ?? b.spec.workflow_id}`, detail: b.detail ?? "", spec: b.spec, by: who(req).user });
  });
  app.post("/api/proposals/:id", A, async (req) => ctx.proposals.decide(req.params.id, req.body?.decision === "accept" ? "accept" : "reject", who(req).user));

  // ── Activity (what every worker is doing) ───────────────
  app.get("/api/activity", R, async (req) => {
    const args = [Math.min(Number(req.query.limit ?? 50), 500)];
    let where = "";
    if (req.query.after) { args.push(Number(req.query.after)); where = `WHERE id > $2`; }
    return (await db.query(`SELECT * FROM brain_activity ${where} ORDER BY id DESC LIMIT $1`, args)).rows;
  });

  // ── Tools ───────────────────────────────────────────────
  app.get("/api/tools", R, async (req) => {
    const list = req.query.worker ? ctx.tools.forWorker(await ctx.agent.worker(req.query.worker)) : ctx.tools.all;
    return list.map((t) => ({ name: t.name, title: t.title, group: t.group, write: !!t.write, description: t.description }));
  });
  app.get("/api/tool-groups", R, async () => ctx.tools.groups());
  app.post("/api/connectors/reload", A, async () => { await ctx.tools.load(); return ctx.tools.connectors.summary(); });

  // ── People directory ───────────────────────────────────
  app.get("/api/people", R, async (req) => ctx.people.list({ ...req.query, all: true }));
  app.get("/api/people/meta", R, async () => {
    const d = (await ctx.settings.get()).desk ?? {};
    const roles = new Set(["shift_in_charge", "supervisor", "ops_head", ...Object.keys(d.role_above ?? {}), ...Object.values(d.role_above ?? {})]);
    for (const p of await ctx.people.list({ all: true })) if (p.role) roles.add(p.role);
    return { roster: moduleConnected(site, "people"), required: REQUIRED.map((r) => r.key), roles: [...roles].sort() };
  });
  app.put("/api/people/:id", A, async (req) => ctx.people.save({ ...(req.body ?? {}), id: req.params.id === "new" ? undefined : req.params.id }, who(req).user));
  app.delete("/api/people/:id", A, async (req) => ctx.people.remove(req.params.id));
  app.post("/api/people/import", A, async () => ctx.people.importFromModule());
  app.post("/api/people/:id/contact", W, async (req) => {
    const p = await ctx.people.get(req.params.id);
    if (!p) throw Object.assign(new Error("not found"), { status: 404 });
    return ctx.channels.send({ channel: req.body?.channel ?? p.channels?.[0] ?? "whatsapp", to: p.name, text: req.body?.text ?? "Test message from the AI Frontline Worker", language: p.language });
  });

  // ── Human review and model learning ─────────────────────
  app.get("/api/reviews", R, async (req) => ctx.models.list(req.query.status));
  app.post("/api/reviews/:id", W, async (req) => ctx.models.decide(req.params.id, req.body?.verdict, req.body?.note, who(req).user));
  app.get("/api/models", R, async () => ctx.models.summary());
  app.get("/api/reviews/:id/image", R, async (req, reply) => {
    const r = (await db.query(`SELECT snapshot_id, camera FROM brain_reviews WHERE id=$1`, [req.params.id])).rows[0];
    if (!r) return reply.code(404).send({ error: "not found" });
    try {
      let url;
      if (r.snapshot_id) url = `${moduleBase(ctx.site, "vms")}/snapshots/${encodeURIComponent(r.snapshot_id)}`;
      else { const s = await mod(ctx.site, "vms", "/snapshot", "POST", { camera: r.camera }); url = new URL(s.url, moduleBase(ctx.site, "vms") + "/").toString(); }
      let img;
      try { img = await fetchBytes(url, moduleHeaders("vms")); } catch { img = await fetchBytes(url + ".svg", moduleHeaders("vms")); }
      return reply.type(img.type || "application/octet-stream").header("cache-control", "private, max-age=300").send(img.bytes);
    } catch (err) { return reply.code(404).send({ error: err.message }); }
  });

  // ── Live view ───────────────────────────────────────────
  app.get("/api/live/state", R, async () => ctx.live.state());
  app.get("/api/live/stream", R, async (req, reply) => {
    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive", "x-accel-buffering": "no" });
    const send = (e) => { try { raw.write(`data: ${JSON.stringify(e)}\n\n`); } catch { /* gone */ } };
    ctx.live.on("event", send);
    const ping = setInterval(() => { try { raw.write(": ping\n\n"); } catch { /* gone */ } }, 15000);
    req.raw.on("close", () => { clearInterval(ping); ctx.live.off("event", send); });
  });
  // A link for a TV or a client screen: read-only Live view without signing in.
  app.get("/api/live/link", A, async () => ({ token: (await ctx.settings.get()).live?.token ?? null }));
  app.post("/api/live/link", A, async (req) => {
    const token = req.body?.off ? null : randomBytes(18).toString("base64url");
    await ctx.settings.save("live", { token }, who(req).user);
    return { token };
  });
  app.post("/api/live/check", W, async (req) => ({ ok: !!req.body?.token && (await ctx.settings.get()).live?.token === req.body.token }));

  // ── Integrations: catalog, connectors, enterprise module addresses, alert inboxes ──
  const masked = (v) => (v ? "••••" + String(v).slice(-4) : "");
  const hookUrl = (id) => `${env.publicUrl || "http://localhost:8070"}/hooks/in/${encodeURIComponent(id)}`;
  async function integrations() {
    const s = await ctx.settings.get();
    const site = ctx.site;
    const status = Object.fromEntries(ctx.tools.connectors.summary().map((c) => [c.id, c]));
    return {
      catalog: CATALOG,
      connectors: await Promise.all((await ctx.tools.connectors.configured()).map(async (c) => ({ ...c, token: masked(c.token), client_secret: masked(c.client_secret), spec: undefined, status: status[c.id] ?? null,
        signin: c.auth === "oauth" ? await signInStatus(ctx, c.id) : null }))),
      redirect_url: oauthRedirect(),
      public_https: !!clientMetadataUrl(),
      modules: (site.modules ?? []).map((m) => {
        const o = s.modules?.[m.id] ?? {};
        return { id: m.id, name: m.name, role: m.role, connection: m.connection, url: o.url || process.env[m.base_url_env] || "", from: o.url ? "app" : process.env[m.base_url_env] ? ".env" : "none", token: masked(o.token || process.env[`${m.id.toUpperCase()}_TOKEN`]), health_path: m.health_path };
      }),
      inboxes: (s.inboxes ?? []).map((x) => ({ ...x, token: masked(x.token), url: hookUrl(x.id) }))
    };
  }
  const keepSecret = (incoming, stored) => (!incoming || String(incoming).startsWith("••••") ? stored ?? "" : incoming);
  app.get("/api/integrations", A, async () => integrations());
  app.post("/api/integrations/test", A, async (req) => {
    const c = { ...(req.body ?? {}) };
    const stored = ((await ctx.settings.get()).connectors ?? []).find((x) => x.id === c.id);
    c.token = keepSecret(c.token, stored?.token);
    c.client_secret = keepSecret(c.client_secret, stored?.client_secret);
    c.id ||= "test";
    const conn = new (ctx.tools.connectors.constructor)(ctx);
    const t0 = Date.now();
    try {
      const tools = await conn.toolsFor(c);
      return { ok: true, ms: Date.now() - t0, tools: tools.length, sample: tools.slice(0, 8).map((t) => t.short ?? t.title), writes: tools.filter((t) => t.write).length };
    } catch (err) { return { ok: false, ms: Date.now() - t0, error: err.message }; }
    finally { for (const cl of conn.clients.values()) await cl.close().catch(() => {}); }
  });
  app.put("/api/integrations/connectors/:id", A, async (req) => {
    const s = await ctx.settings.get();
    const list = [...(s.connectors ?? [])];
    // Settings a card brings that its form does not show (an API description, sign-in extras) come with it.
    const tpl = CATALOG.find((t) => t.id === req.body?.template);
    const hidden = tpl ? Object.fromEntries(Object.entries(tpl.defaults ?? {}).filter(([k]) => ["spec", "extra_params", "base_url", "token_auth"].includes(k))) : {};
    const body = { ...hidden, ...(req.body ?? {}), id: req.params.id };
    if (!/^[a-z0-9][a-z0-9_-]{0,30}$/i.test(body.id)) throw Object.assign(new Error("Short name: letters, digits, - and _ only"), { status: 422 });
    const i = list.findIndex((x) => x.id === body.id);
    body.token = keepSecret(body.token, i >= 0 ? list[i].token : "");
    body.client_secret = keepSecret(body.client_secret, i >= 0 ? list[i].client_secret : "");
    if (i >= 0) list[i] = body; else list.push(body);
    await ctx.settings.save("connectors", list, who(req).user);
    await ctx.tools.load();
    await activity(db, null, "settings", `${who(req).user} saved integration ${body.name ?? body.id}`);
    return integrations();
  });
  // ── Sign in with … (OAuth) ──
  const connectorById = async (id) => {
    const c = (await ctx.tools.connectors.configured()).find((x) => x.id === id) ?? ((await ctx.settings.get()).connectors ?? []).find((x) => x.id === id);
    if (!c) throw Object.assign(new Error("Save the integration first, then sign in"), { status: 404 });
    return c;
  };
  app.post("/api/integrations/connectors/:id/signin", A, async (req) => {
    const c = await connectorById(req.params.id);
    try {
      const r = await startSignIn(ctx, { ...c, auth: "oauth" });
      if (r.connected) await ctx.tools.load();
      return r;
    } catch (e) {
      throw Object.assign(new Error(`Could not start sign-in with ${c.name ?? c.id}: ${e.message}`), { status: e.status ?? 502 });
    }
  });
  app.post("/api/integrations/oauth/callback", A, async (req, reply) => {
    const b = req.body ?? {};
    const id = takeState(b.state);
    if (!id) return reply.code(400).send({ error: "This sign-in link has expired or was already used. Press Sign in again." });
    const c = await connectorById(id);
    if (b.error) return reply.code(400).send({ error: `${c.name ?? c.id} did not allow it: ${b.error_description || b.error}` });
    try { await finishSignIn(ctx, { ...c, auth: "oauth" }, String(b.code ?? "")); }
    catch (e) { return reply.code(502).send({ error: `${c.name ?? c.id}: ${e.message}` }); }
    await ctx.tools.load();
    await activity(db, null, "settings", `${who(req).user} signed in to ${c.name ?? c.id}`);
    const st = ctx.tools.connectors.summary().find((x) => x.id === id);
    return { ok: true, id, name: c.name ?? c.id, tools: st?.tools ?? 0, error: st?.ok === false ? st.error : null };
  });
  app.post("/api/integrations/connectors/:id/signout", A, async (req) => {
    await signOut(ctx, req.params.id);
    await ctx.tools.load();
    await activity(db, null, "settings", `${who(req).user} signed out of ${req.params.id}`);
    return integrations();
  });
  app.delete("/api/integrations/connectors/:id", A, async (req) => {
    const s = await ctx.settings.get();
    await signOut(ctx, req.params.id).catch(() => {});
    await ctx.settings.save("connectors", (s.connectors ?? []).filter((x) => x.id !== req.params.id), who(req).user);
    await ctx.tools.load();
    return integrations();
  });
  app.put("/api/integrations/modules/:id", A, async (req) => {
    const s = await ctx.settings.get();
    const m = (ctx.site.modules ?? []).find((x) => x.id === req.params.id);
    if (!m) throw Object.assign(new Error("unknown module"), { status: 404 });
    const cur = s.modules?.[m.id] ?? {};
    const next = { ...(s.modules ?? {}), [m.id]: { url: String(req.body?.url ?? "").replace(/\/$/, ""), token: keepSecret(req.body?.token, cur.token) } };
    await ctx.settings.save("modules", next, who(req).user);
    let check = null;
    const base = next[m.id].url || process.env[m.base_url_env];
    if (base) {
      try { await httpCall(base + (m.health_path ?? "/health"), "GET", undefined, next[m.id].token ? { authorization: `Bearer ${next[m.id].token}` } : {}, 8000); check = { ok: true }; }
      catch (err) { check = { ok: false, error: err.message }; }
    }
    return { ...(await integrations()), check };
  });
  app.put("/api/integrations/inboxes/:id", A, async (req) => {
    const s = await ctx.settings.get();
    const list = [...(s.inboxes ?? [])];
    const body = { ...(req.body ?? {}), id: req.params.id };
    if (!/^[a-z0-9][a-z0-9_-]{0,30}$/i.test(body.id)) throw Object.assign(new Error("Short name: letters, digits, - and _ only"), { status: 422 });
    const i = list.findIndex((x) => x.id === body.id);
    body.token = keepSecret(body.token, i >= 0 ? list[i].token : "") || randomBytes(18).toString("base64url");
    if (i >= 0) list[i] = body; else list.push(body);
    await ctx.settings.save("inboxes", list, who(req).user);
    return { ...(await integrations()), token: body.token, url: `${hookUrl(body.id)}?token=${body.token}` };
  });
  app.delete("/api/integrations/inboxes/:id", A, async (req) => {
    const s = await ctx.settings.get();
    await ctx.settings.save("inboxes", (s.inboxes ?? []).filter((x) => x.id !== req.params.id), who(req).user);
    return integrations();
  });
  app.post("/api/integrations/inboxes/test", A, async (req) => {
    let sample = req.body?.sample;
    if (typeof sample === "string") { try { sample = JSON.parse(sample); } catch { throw Object.assign(new Error("The sample is not valid JSON"), { status: 422 }); } }
    const alert = mapEvent({ id: req.body?.inbox?.id ?? "test", ...(req.body?.inbox ?? {}) }, sample ?? {});
    const list = await el("/api/workflows").catch(() => []);
    const flows = await Promise.all(list.map((w) => el(`/api/workflows/${encodeURIComponent(w.workflow_id)}`).catch(() => null)));
    const match = flows.filter(Boolean).find((w) => alert.workflow_id ? w.workflow_id === alert.workflow_id : w.trigger && Object.keys(w.trigger).length && Object.entries(w.trigger).every(([k, v]) => String(alert[k] ?? "") === String(v)));
    return { alert, workflow: match ? { id: match.workflow_id, name: match.name } : null, note: match ? null : "No workflow matches yet: the Brain will decide what to do with this alert." };
  });
  // The inbox itself: any VMS posts its events here.
  app.post("/hooks/in/:id", async (req, reply) => {
    const inbox = ((await ctx.settings.get()).inboxes ?? []).find((x) => x.id === req.params.id && x.enabled !== false);
    if (!inbox) return reply.code(404).send({ error: "no such inbox" });
    const given = req.query?.token ?? req.headers["x-afw-token"] ?? String(req.headers.authorization ?? "").replace(/^Bearer /, "");
    const a = Buffer.from(String(given ?? "")), b = Buffer.from(String(inbox.token ?? ""));
    if (!b.length || a.length !== b.length || !timingSafeEqual(a, b)) return reply.code(401).send({ error: "bad token" });
    const events = Array.isArray(req.body) ? req.body : [req.body ?? {}];
    const out = [];
    for (const ev of events.slice(0, 20)) out.push(await ctx.runner.handleAlert(mapEvent(inbox, ev)).catch((e) => ({ error: e.message })));
    return { accepted: out.length, results: out };
  });

  // ── Settings and users ─────────────────────────────────
  app.get("/api/settings", A, async () => ctx.settings.publicView());
  app.put("/api/settings/:section", A, async (req) => {
    const out = await ctx.settings.save(req.params.section, req.body ?? {}, who(req).user);
    await activity(db, null, "settings", `${who(req).user} changed ${req.params.section} settings`);
    // An integration connected or changed: refresh what it can deliver through.
    if (["channels", "sumi", "voice"].includes(req.params.section)) await ctx.router.sync().catch(() => {});
    if (req.params.section === "plant") await ctx.plant.apply().catch(() => {});
    return out;
  });
  // Older conversations: a file Claude made on Anthropic's side, downloaded through the engine.
  app.get("/api/files/:id", R, async (req, reply) => {
    const s = await ctx.settings.get();
    const prof = (s.model.profiles ?? []).find((p) => p.id === req.query.profile && p.provider === "anthropic") ?? (s.model.profiles ?? []).find((p) => p.provider === "anthropic");
    if (!prof) return reply.code(404).send({ error: "no Claude profile in Settings → Model" });
    const p = makeProvider({ provider: "anthropic", baseUrl: prof.base_url, apiKey: prof.api_key });
    try {
      const info = await p.fileInfo(req.params.id).catch(() => ({}));
      const r = await p.fileContent(req.params.id);
      const name = String(info.filename ?? req.params.id).replace(/[^\w.\- ]/g, "_");
      return reply.type(info.mime_type ?? r.headers.get("content-type") ?? "application/octet-stream").header("content-disposition", `${req.query.inline ? "inline" : "attachment"}; filename="${name}"`).send(Buffer.from(await r.arrayBuffer()));
    } catch (e) { return reply.code(e.status ?? 502).send({ error: e.message }); }
  });

  // Skills, custom steps and model use.
  app.get("/api/skills", R, async () => ctx.skills.all());
  app.put("/api/skills/:name", A, async (req) => ctx.skills.save({ ...(req.body ?? {}), name: req.params.name === "new" ? req.body?.name : req.params.name }, who(req).user));
  app.delete("/api/skills/:name", A, async (req) => ctx.skills.remove(req.params.name, who(req).user));
  app.get("/api/steps", R, async () => (await ctx.steps.list()).map((s) => ({ ...s, http: s.http ? { ...s.http, secret: s.http.secret ? "••••" + String(s.http.secret).slice(-4) : "" } : null })));
  app.put("/api/steps/:id", A, async (req) => ctx.steps.save({ ...(req.body ?? {}), id: req.params.id === "new" ? undefined : req.params.id }, who(req).user));
  app.delete("/api/steps/:id", A, async (req) => ctx.steps.remove(req.params.id, who(req).user));
  app.post("/api/steps/try", A, async (req) => { try { return { ok: true, ...(await ctx.steps.run(req.body?.step ?? {}, { vars: req.body?.with ?? {}, steps: req.body?.steps ?? {}, trigger: req.body?.trigger ?? {} })) }; } catch (e) { return { ok: false, error: e.message }; } });
  app.get("/api/usage", R, async () => ctx.usage.summary(14));
  // The numbers that say whether AI use is accurate and cheap (Settings → Agent → Model use).
  app.get("/api/usage/stats", R, async () => {
    const q = async (sql) => (await db.query(sql)).rows[0];
    const u = await q(`SELECT coalesce(sum(usd),0)::float usd, coalesce(sum(input_tokens),0)::float inp, coalesce(sum(cached_tokens),0)::float cached,
      coalesce(sum(calls) FILTER (WHERE worker_id LIKE '%:background'),0)::int bg_calls, coalesce(sum(calls),0)::int calls FROM brain_usage WHERE day = current_date`);
    const esc = await q(`SELECT count(*)::int n FROM brain_activity WHERE kind='model' AND at > date_trunc('day', now())`);
    const rule = await q(`SELECT count(*)::int n FROM desk_log WHERE kind='done' AND by_who='rule' AND at > date_trunc('day', now())`);
    const g = (await ctx.settings.get()).guardrails ?? {};
    return { usd_today: u.usd, limit_usd: Number(g.daily_usd_limit ?? 5), calls_today: u.calls, background_calls_today: u.bg_calls,
      cached_share: u.inp ? Math.round(100 * u.cached / u.inp) : null, escalations_today: esc.n, closed_by_rule_today: rule.n };
  });

  // Try a code step's Python with sample values, in the platform sandbox (nothing is saved).
  app.post("/api/code/try", A, async (req) => runCode(String(req.body?.code ?? ""), { steps: req.body?.steps ?? {}, vars: req.body?.vars ?? {}, trigger: req.body?.trigger ?? {}, input: req.body?.input ?? null }, { session: "try" }));
  app.get("/api/sandbox", R, async () => sandboxHealth());
  // Files a worker or workflow made in the platform sandbox (reports, charts, exports).
  app.get("/api/sandbox-files/:session/:name", R, async (req, reply) => {
    // Chat files follow the chat's owner; workflow (EV-) files anyone signed in may see; the rest admins.
    const s = String(req.params.session);
    if (s.startsWith("TH-") || s.startsWith("api-")) { const { t, ok } = await ownThread(req, s); if (!t || !ok) return reply.code(404).send({ error: "file not found" }); }
    else if (!s.startsWith("EV-") && who(req).role !== "admin") return reply.code(404).send({ error: "file not found" });
    const r = await fileResponse(sessionOf(req.params.session), req.params.name);
    if (!r.ok) return reply.code(r.status).send({ error: "file not found" });
    reply.header("content-type", r.headers.get("content-type") ?? "application/octet-stream");
    reply.header("content-disposition", r.headers.get("content-disposition") ?? `attachment; filename="${req.params.name}"`);
    return reply.send(Buffer.from(await r.arrayBuffer()));
  });

  // Models this key can use, for the Model dropdown (no chat request is made).
  app.post("/api/settings/model/models", A, async (req) => {
    const b = req.body ?? {};
    const s = await ctx.settings.get();
    const stored = (s.model.profiles ?? []).find((p) => p.id === b.id) ?? {};
    const key = !b.api_key || String(b.api_key).startsWith("••••") ? stored.api_key : String(b.api_key).trim();
    if (b.provider === "offline") return { models: [] };
    try { return { models: (await listModels({ provider: b.provider, baseUrl: b.base_url, apiKey: key })).slice(0, 200) }; }
    catch (err) { return { models: [], error: (b.provider === "openai" && isLocalUrl(b.base_url) ? localHelp({ baseUrl: b.base_url }, err, []) : "") || err.message }; }
  });
  // Download a local model into Docker Model Runner (Docker Desktop), with progress.
  app.post("/api/settings/model/download", A, async (req) => {
    const b = req.body ?? {};
    if (!isLocalUrl(b.base_url ?? "")) throw Object.assign(new Error("Download works for a Local model"), { status: 422 });
    if (!/^[a-z0-9._/-]+(:[A-Za-z0-9._-]+)?$/.test(b.model ?? "")) throw Object.assign(new Error("model name?"), { status: 422 });
    return dmrDownload(b.base_url, localId(b.base_url, b.model));
  });
  app.get("/api/settings/model/download", A, async (req) => (dmrStatus(String(req.query.model ?? "")) ?? dmrStatus(localId("http://model-runner.docker.internal/engines/v1", String(req.query.model ?? "")))) ?? { state: "none" });
  app.post("/api/settings/model/test", A, async (req) => {
    const b = req.body ?? {};
    const s = await ctx.settings.get();
    const stored = (s.model.profiles ?? []).find((p) => p.id === b.id) ?? {};
    const key = !b.api_key || String(b.api_key).startsWith("••••") ? stored.api_key : String(b.api_key).trim();
    const cfg = { provider: b.provider, baseUrl: b.base_url, apiKey: key, model: b.provider === "openai" ? localId(b.base_url, b.model) : b.model };
    if (cfg.provider === "offline") return { ok: true, reply: "Offline mode needs no model." };
    const t0 = Date.now();
    try {
      const models = await listModels(cfg).catch(() => []);
      const local = cfg.provider === "openai" && isLocalUrl(cfg.baseUrl);
      if (local && models.length && cfg.model) { const help = localHelp(cfg, null, models); if (help) return { ok: false, error: help, ms: Date.now() - t0, models }; }
      const p = makeProvider(cfg);
      const r = await p.create({ system: "Reply with exactly: OK", messages: [{ role: "user", content: [{ type: "text", text: "Say OK" }] }], tools: [], model: cfg.model, maxTokens: 20 });
      return { ok: true, reply: r.content.filter((x) => x.type === "text").map((x) => x.text).join("").slice(0, 100), ms: Date.now() - t0, models: models.slice(0, 50) };
    } catch (err) {
      const help = cfg.provider === "openai" && isLocalUrl(cfg.baseUrl) ? localHelp(cfg, err, []) : "";
      return { ok: false, error: help || err.message, ms: Date.now() - t0 };
    }
  });
  app.get("/api/users", A, async () => ctx.users.list());
  app.post("/api/users", A, async (req) => ctx.users.upsert(req.body ?? {}, { create: true }));
  app.patch("/api/users/:u", A, async (req) => ctx.users.upsert({ ...(req.body ?? {}), username: req.params.u }));
  app.delete("/api/users/:u", A, async (req) => ctx.users.remove(req.params.u));
  // Login check used by the chat app (it keeps the session cookie).
  app.post("/api/auth/login", W, async (req, reply) => {
    const u = await ctx.users.login(req.body?.username, req.body?.password);
    return u ?? reply.code(401).send({ error: "wrong username or password" });
  });
  app.get("/api/auth/setup", W, async () => ({ users: await ctx.users.count() }));
  app.post("/api/auth/first-admin", W, async (req, reply) => {
    if ((await ctx.users.count()) > 0) return reply.code(409).send({ error: "an admin already exists" });
    return ctx.users.upsert({ ...(req.body ?? {}), role: "admin" }, { create: true });
  });

  // ── Contacts on outside channels ───────────────────────
  app.get("/api/contacts", R, async () => (await db.query(`SELECT * FROM brain_contacts ORDER BY allowed, last_seen DESC`)).rows);
  app.patch("/api/contacts/:channel/:id", A, async (req) => {
    const b = req.body ?? {};
    const r = await db.query(`UPDATE brain_contacts SET allowed=COALESCE($3, allowed), worker_id=COALESCE($4, worker_id), name=COALESCE($5, name) WHERE channel=$1 AND external_id=$2 RETURNING *`,
      [req.params.channel, req.params.id, b.allowed ?? null, b.worker_id ?? null, b.name ?? null]);
    return r.rows[0] ?? {};
  });
  app.delete("/api/contacts/:channel/:id", A, async (req) => { await db.query(`DELETE FROM brain_contacts WHERE channel=$1 AND external_id=$2`, [req.params.channel, req.params.id]); return { deleted: true }; });
  app.post("/api/channels/telegram/setup", A, async (req) => ctx.channels.setupTelegram(req.body?.public_url || env.publicUrl));
  // VariPhi Vision VMS setup (Settings → Integrations → VariPhi Vision VMS).
  const vmsBody = async (b) => {
    const cur = (await ctx.settings.get()).vision_vms ?? {};
    const keep = (v, old) => (!v || String(v).startsWith("••••") ? old : String(v));
    return { ...cur, ...b, url: String(b.url ?? cur.url ?? "").trim().replace(/\/+$/, ""), password: keep(b.password, cur.password), token: keep(b.token, cur.token) };
  };
  // VariPhi Foundry setup (Settings → Integrations → VariPhi Foundry).
  const foundryBody = async (b) => {
    const cur = (await ctx.settings.get()).foundry ?? {};
    const keep = (v, old) => (!v || String(v).startsWith("••••") ? old : String(v));
    return { ...cur, ...b, url: String(b.url ?? cur.url ?? "").trim().replace(/\/+$/, ""), password: keep(b.password, cur.password), token: keep(b.token, cur.token) };
  };
  app.get("/api/integrations/foundry", A, async () => ctx.foundry.status());
  app.post("/api/integrations/foundry/test", A, async (req) => { ctx.foundry.session = null; return ctx.foundry.test(await foundryBody(req.body ?? {})); });
  app.put("/api/integrations/foundry", A, async (req) => {
    const allowed = ["enabled", "url", "auth", "username", "password", "token", "notify_trainings"];
    const next = await foundryBody(Object.fromEntries(Object.entries(req.body ?? {}).filter(([k]) => allowed.includes(k))));
    if (next.url && !/^https?:\/\//.test(next.url)) throw Object.assign(new Error("Foundry address must start with http:// or https://"), { status: 422 });
    await ctx.settings.save("foundry", next, who(req).user);
    ctx.foundry.session = null;
    await ctx.tools.load();
    await activity(db, null, "settings", `${who(req).user} saved VariPhi Foundry`);
    return ctx.foundry.status();
  });

  // VIOT setup (Settings → Integrations → VIOT).
  const viotBody = async (b) => {
    const cur = (await ctx.settings.get()).viot ?? {};
    const keep = (v, old) => (!v || String(v).startsWith("••••") ? old : String(v));
    return { ...cur, ...b, url: String(b.url ?? cur.url ?? "").trim().replace(/\/+$/, ""), password: keep(b.password, cur.password), token: keep(b.token, cur.token) };
  };
  app.get("/api/integrations/viot", A, async () => ctx.viot.status());
  app.post("/api/integrations/viot/test", A, async (req) => { ctx.viot.session = null; return ctx.viot.test(await viotBody(req.body ?? {})); });
  app.put("/api/integrations/viot", A, async (req) => {
    const allowed = ["enabled", "url", "auth", "username", "password", "token", "alarms_to_jobs"];
    const next = await viotBody(Object.fromEntries(Object.entries(req.body ?? {}).filter(([k]) => allowed.includes(k))));
    if (next.url && !/^https?:\/\//.test(next.url)) throw Object.assign(new Error("VIOT address must start with http:// or https://"), { status: 422 });
    await ctx.settings.save("viot", next, who(req).user);
    ctx.viot.session = null;
    await ctx.tools.load();
    await activity(db, null, "settings", `${who(req).user} saved VIOT`);
    return ctx.viot.status();
  });
  app.get("/api/integrations/vision-vms", A, async () => ctx.vms.status());
  app.post("/api/integrations/vision-vms/test", A, async (req) => ctx.vms.test(await vmsBody(req.body ?? {})));
  app.put("/api/integrations/vision-vms", A, async (req) => {
    const allowed = ["enabled", "url", "auth", "username", "password", "token", "alerts_to_jobs"];
    const next = await vmsBody(Object.fromEntries(Object.entries(req.body ?? {}).filter(([k]) => allowed.includes(k))));
    if (next.url && !/^https?:\/\//.test(next.url)) throw Object.assign(new Error("VMS address must start with http:// or https://"), { status: 422 });
    await ctx.settings.save("vision_vms", next, who(req).user);
    ctx.vms.session = null;
    await ctx.tools.load();
    await activity(db, null, "settings", `${who(req).user} saved VariPhi Vision VMS`);
    return ctx.vms.status();
  });

  // SUMI setup (Settings → Integrations → SUMI).
  const sumiBody = async (b) => {
    const cur = (await ctx.settings.get()).sumi ?? {};
    const key = !b.api_key || String(b.api_key).startsWith("••••") ? cur.api_key : String(b.api_key).trim();
    return { ...cur, ...b, api_key: key };
  };
  app.get("/api/integrations/sumi", A, async () => ctx.sumi.status());
  app.post("/api/integrations/sumi/test", A, async (req) => {
    try { return await ctx.sumi.test(await sumiBody(req.body ?? {})); } catch (err) { return { ok: false, error: err.message }; }
  });
  app.put("/api/integrations/sumi", A, async (req) => {
    const b = req.body ?? {};
    const keep = ["enabled", "base_url", "api_key", "workspace_id", "agent_id", "agent_name", "omni_agent_id", "country_code"];
    const next = await sumiBody(Object.fromEntries(Object.entries(b).filter(([k]) => keep.includes(k))));
    if (next.base_url && !/^https:\/\//.test(next.base_url) && !/^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(next.base_url)) throw Object.assign(new Error("API address must start with https://"), { status: 422 });
    await ctx.settings.save("sumi", next, who(req).user);
    await ctx.tools.load();
    await activity(db, null, "settings", `${who(req).user} saved SUMI`);
    await ctx.router.sync().catch(() => {});
    return ctx.sumi.status();
  });
  app.post("/api/integrations/sumi/webhook", A, async (req) => ctx.sumi.registerWebhook(req.body?.public_url || env.publicUrl));
  app.post("/api/integrations/sumi/call", A, async (req) => {
    const b = req.body ?? {};
    return ctx.channels.send({ channel: "call", to: b.to, text: b.text || "This is a test call from VariPhi AI Frontline Worker. No action is needed.", language: b.language, as: b.worker || "brain",
      agent: b.worker === "*" ? "shared" : undefined, from: { name: req.headers["x-afw-name"] ? decodeURIComponent(req.headers["x-afw-name"]) : "Admin" } });
  });
  // Each worker's own SUMI agents (worker "*" = the shared agent every worker falls back to).
  app.get("/api/sumi/agents", A, async () => ctx.sumiAgents.list());
  app.get("/api/sumi/voices", A, async () => ctx.sumiAgents.voices());
  app.get("/api/sumi/workers", R, async () => ctx.sumiAgents.overview());
  app.get("/api/workers/:id/sumi", R, async (req) => ({ rows: await ctx.sumiAgents.rows(req.params.id), uses: await ctx.sumiAgents.resolve(req.params.id, "call"),
    uses_omni: await ctx.sumiAgents.resolve(req.params.id, "omni") }));
  app.post("/api/workers/:id/sumi/create", A, async (req) => {
    const b = req.body ?? {};
    return ctx.sumiAgents.create(req.params.id, { channel: b.channel || "call", language: b.language ?? "*", voice_id: b.voice_id || undefined, persona: b.persona, gender: b.gender,
      greeting: b.greeting, purpose: b.purpose, instructions: b.instructions, inbound: b.inbound, by: who(req).user });
  });
  app.get("/api/sumi/channels", R, async () => Object.entries(CHANNELS).map(([id, c]) => ({ id, label: c.label, type: c.type, needs: c.needs })));
  app.put("/api/workers/:id/sumi/link", A, async (req) => ctx.sumiAgents.link(req.params.id, { ...(req.body ?? {}), by: who(req).user }));
  app.delete("/api/workers/:id/sumi/:kind/:language", A, async (req) => ctx.sumiAgents.unlink(req.params.id, req.params.kind, req.params.language));
  app.post("/api/workers/:id/sumi/preview", R, async (req) => ctx.sumiAgents.preview(req.params.id, req.body ?? {}));
  app.post("/api/channels/send", W, async (req) => ctx.channels.send(req.body ?? {}));

  // ── Jobs: start, acknowledge ───────────────────────────
  app.post("/api/alerts", W, async (req) => ctx.runner.handleAlert(req.body ?? {}));
  app.post("/api/runs/:id/ack", W, async (req) => ctx.runner.ack(req.params.id, req.body?.by ?? who(req).user));
  app.post("/api/followups/tick", W, async () => ({ handled: await ctx.runner.followupTick() }));

  // ── Worker removed: erase its memory, routines, chats ──
  app.delete("/api/workers/:id/data", A, async (req) => {
    const id = req.params.id;
    const out = {};
    for (const [t, col] of [["brain_memories", "worker_id"], ["brain_routines", "worker_id"], ["brain_threads", "worker_id"]]) out[t] = (await db.query(`DELETE FROM ${t} WHERE ${col}=$1`, [id])).rowCount;
    await db.query(`UPDATE brain_contacts SET worker_id=NULL WHERE worker_id=$1`, [id]);
    ctx.agent.forget(id);
    return { worker: id, erased: out };
  });

  // ── Webhooks in (signed) ───────────────────────────────
  const signed = (secret) => async (req, reply) => {
    if (!secret) return;
    const sig = String(req.headers[env.signatureHeader] ?? "");
    const expected = env.signaturePrefix + createHmac("sha256", secret).update(req.rawBody ?? "").digest("hex");
    const a = Buffer.from(expected), b = Buffer.from(sig);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return reply.code(401).send({ error: "bad signature" });
  };
  app.post("/hooks/alert", { preHandler: signed(opts.webhookSecret ?? env.webhookSecret) }, async (req) => ctx.runner.handleAlert(req.body ?? {}));
  app.post("/hooks/followup", { preHandler: signed(env.followupSecret) }, async (req) => {
    ctx.runner.followupResult(req.body ?? {}).catch((e) => app.log.warn(e.message));
    return { ok: true };
  });

  // SUMI results (signed: HMAC over timestamp and body, at most 5 minutes old).
  app.post("/channels/sumi", async (req, reply) => {
    if (!(await ctx.sumi.verify(req.rawBody, req.headers))) return reply.code(401).send({ error: "bad signature" });
    const e = req.body ?? {};
    if (e.type === "webhook.test") return { ok: true };
    ctx.sumi.onEvent(e).catch((err) => app.log.warn(`sumi: ${err.message}`));
    return { ok: true };
  });

  // ── Playbooks: ready-made rule-driven workflows for common Desk cases (AI only for the unusual step) ──
  const PB_DIR = new URL("../playbooks/", import.meta.url);
  const playbooks = () => readdirSync(PB_DIR).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(new URL(f, PB_DIR), "utf8")));
  app.get("/api/playbooks", R, async () => {
    const list = await el("/api/workflows").catch(() => []);
    const installed = new Map(list.map((w) => [w.workflow_id, w.version]));
    const taken = new Map();
    const specs = await Promise.all(list.map((w) => el(`/api/workflows/${encodeURIComponent(w.workflow_id)}`).catch(() => null)));
    specs.forEach((spec, i) => { if (spec?.trigger?.alert) taken.set(`${spec.trigger.module}:${spec.trigger.alert}`, list[i].workflow_id); });
    return playbooks().map((p) => {
      const other = taken.get(`${p.trigger.module}:${p.trigger.alert}`);
      return { id: p.workflow_id, name: p.name, about: p.playbook?.about, trigger: p.trigger, steps: p.steps.length,
        ai_steps: p.steps.filter((x) => x.type === "decide" && !x.rule && x.module !== "erp").length, installed: installed.has(p.workflow_id),
        conflict: other && other !== p.workflow_id ? other : null };
    });
  });
  app.post("/api/playbooks/:id/install", A, async (req, reply) => {
    const p = playbooks().find((x) => x.workflow_id === req.params.id);
    if (!p) return reply.code(404).send({ error: "no such playbook" });
    const { playbook, ...spec } = p;
    return el("/api/workflows", "POST", { spec, note: `Playbook: ${p.name}`, by: who(req).user });
  });

  // ── Channels and routing ───────────────────────────────
  app.get("/api/channels/overview", R, async (req) => { if (req.query.sync !== "0") await ctx.router.sync().catch(() => {}); return ctx.router.overview(); });
  app.put("/api/channels/connectors/:id", A, async (req) => ctx.router.connect(req.params.id, req.body ?? {}, who(req).user));
  app.post("/api/channels/sync", A, async () => ({ endpoints: await ctx.router.sync() }));
  app.put("/api/channels/routes", A, async (req) => ctx.router.setRoute(req.body ?? {}, who(req).user));
  app.delete("/api/channels/routes/:id", A, async (req) => ctx.router.deleteRoute(req.params.id));
  app.post("/api/channels/ensure", A, async (req) => ctx.router.ensure({ channel: req.body?.channel, language: req.body?.language, by: who(req).user }));
  app.post("/api/channels/explain", R, async (req) => ctx.router.explain(req.body ?? {}));
  app.post("/api/channels/provision", A, async (req, reply) => {
    const b = req.body ?? {}, c = ctx.router.connectors[b.connector ?? "sumi"];
    if (!c?.provision) return reply.code(422).send({ error: "This integration cannot make agents" });
    const r = await c.provision({ ...b, by: who(req).user });
    await ctx.router.sync();
    return { ...r, endpoint: `sumi:${r.agent_id}` };
  });
  app.get("/api/workers/:id/identity", R, async (req) => (await db.query(`SELECT * FROM worker_identity WHERE worker_id=$1`, [req.params.id])).rows[0] ?? { worker_id: req.params.id });
  app.put("/api/workers/:id/identity", A, async (req) => {
    const b = req.body ?? {};
    return (await db.query(`INSERT INTO worker_identity (worker_id, persona, about, voice_gender, voice, signature, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT (worker_id) DO UPDATE SET persona=EXCLUDED.persona, about=EXCLUDED.about, voice_gender=EXCLUDED.voice_gender, voice=EXCLUDED.voice, signature=EXCLUDED.signature, updated_by=EXCLUDED.updated_by, updated_at=now() RETURNING *`,
      [req.params.id, b.persona || null, b.about || null, b.voice_gender || null, b.voice || null, b.signature || null, who(req).user])).rows[0];
  });
  app.get("/api/workers/:id/reach", R, async (req) => {
    const out = [];
    for (const channel of ["call", "whatsapp", "telegram", "sms", "email", "pa"]) out.push(await ctx.router.explain({ channel, worker: req.params.id }));
    return out;
  });

  // ── Quality test set ───────────────────────────────────
  app.get("/api/quality/tasks", R, async () => TASKS());
  app.get("/api/quality/runs", R, async () => ctx.evals.list());
  app.get("/api/quality/runs/:id", R, async (req, reply) => (await ctx.evals.get(req.params.id)) ?? reply.code(404).send({ error: "not found" }));
  app.post("/api/quality/runs", A, async (req) => ctx.evals.start({ by: who(req).user, worker: req.body?.worker, only: req.body?.only }));

  // ── Knowledge (SOPs, manuals) ──────────────────────────
  app.get("/api/knowledge", R, async () => ctx.knowledge.list());
  app.get("/api/knowledge/search", R, async (req) => ctx.knowledge.search(req.query.q, { limit: req.query.limit }));
  app.post("/api/knowledge", A, async (req) => ctx.knowledge.add({ ...req.body, by: who(req).user }));
  // A file as the body; its name in x-filename (PDF, Word, text, Markdown).
  app.post("/api/knowledge/file", A, async (req, reply) => {
    if (!Buffer.isBuffer(req.body)) return reply.code(422).send({ error: "send the file as the request body" });
    const name = decodeURIComponent(String(req.headers["x-filename"] ?? "document.txt"));
    const text = await ctx.knowledge.extract(name, req.body);
    return ctx.knowledge.add({ title: req.query.title || name.replace(/\.[^.]+$/, ""), text, source: name, by: who(req).user });
  });
  app.delete("/api/knowledge/:id", A, async (req) => ctx.knowledge.remove(req.params.id));

  // ── Voice ──────────────────────────────────────────────
  app.get("/api/voice/status", R, async () => ctx.voice.status());
  // Audio in → what was heard, then a fixed command answered without AI, or { pass: true } for the worker.
  app.post("/api/voice/turn", W, async (req, reply) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) return reply.code(422).send({ error: "send the recording as the request body (audio/webm, audio/ogg, audio/wav…)" });
    const heard = await ctx.voice.transcribe(req.body, { language: req.query.language, mime: req.headers["content-type"] });
    if (!heard.text) return { heard: "", ...heard, reply: "I could not hear that clearly. Please try again, closer to the mic." };
    const u = who(req).user;
    const c = await ctx.voice.command(heard.text, { key: speaker("app", u), by: u, worker: req.query.worker });
    return { heard: heard.text, language: heard.language, engine: heard.engine, seconds: heard.seconds, ...(c.handled ? { command: true, reply: c.reply, confirm: !!c.confirm } : { pass: true }) };
  });
  app.post("/api/voice/command", W, async (req) => {
    const u = who(req).user;
    const c = await ctx.voice.command(req.body?.text ?? "", { key: speaker("app", u), by: u, worker: req.body?.worker });
    return c.handled ? { command: true, reply: c.reply, confirm: !!c.confirm } : { pass: true };
  });
  app.post("/api/voice/transcribe", W, async (req, reply) => {
    if (!Buffer.isBuffer(req.body)) return reply.code(422).send({ error: "send audio as the body" });
    return ctx.voice.transcribe(req.body, { language: req.query.language, engine: req.query.engine, mime: req.headers["content-type"] });
  });
  app.post("/api/voice/speak", W, async (req, reply) => {
    const o = await ctx.voice.speak(req.body?.text, { language: req.body?.language, format: req.body?.format === "ogg" ? "ogg" : "wav", purpose: req.body?.purpose === "pa" ? "pa" : "reply" });
    return reply.type(o.type || "audio/wav").header("x-voice-engine", o.engine).send(o.audio);
  });
  app.post("/api/voice/announce", A, async (req) => ctx.voice.announce({ ...req.body, worker: null }));
  // PA systems fetch announcement audio here (unguessable id, kept 7 days).
  app.get("/voice/clips/:id", async (req, reply) => {
    const c = await ctx.voice.clip(req.params.id);
    if (!c) return reply.code(404).send({ error: "not found" });
    return reply.type(c.type || "audio/wav").send(c.audio);
  });

  // ── Plant data, field work and people systems ──
  app.get("/api/plant/status", R, async () => ctx.plant.status());
  app.get("/api/plant/live", R, async (req) => ctx.plant.live({ asset: req.query.asset }));
  app.post("/api/plant/read", A, async (req) => ctx.plant.readNow(req.body?.point));
  app.post("/api/plant/check", A, async (req) => {
    const { parsePoints, parseTopics, parseOpcua, parseBacnet } = await import("./plant.mjs");
    return { points: parsePoints(req.body?.points), topics: parseTopics(req.body?.topics), opcua: parseOpcua(req.body?.opcua), bacnet: parseBacnet(req.body?.bacnet) };
  });
  app.get("/api/telemetry/rules", R, async () => el("/api/telemetry/rules"));
  app.put("/api/telemetry/rules/:id", A, async (req) => el(`/api/telemetry/rules/${encodeURIComponent(req.params.id)}`, "PUT", { ...req.body, created_by: who(req).user }));
  app.delete("/api/telemetry/rules/:id", A, async (req) => el(`/api/telemetry/rules/${encodeURIComponent(req.params.id)}`, "DELETE"));
  app.get("/api/field/weather", R, async (req) => ctx.field.weather({ fresh: req.query.fresh === "1" }));
  app.get("/api/field/checklists", R, async () => ctx.field.checklists());
  app.put("/api/field/checklists", A, async (req) => ctx.field.saveChecklist(req.body ?? {}, who(req).user));
  app.delete("/api/field/checklists/:id", A, async (req) => ctx.field.deleteChecklist(req.params.id));
  app.post("/api/field/checklists/send", W, async (req) => ctx.field.send({ ...req.body, worker: null }));
  app.get("/api/field/runs", R, async (req) => ctx.field.runs(req.query));
  app.get("/api/field/photos", R, async (req) => ctx.field.photos(req.query));
  app.get("/api/field/photos/:id", R, async (req, reply) => {
    const p = await ctx.field.photo(req.params.id);
    if (!p) return reply.code(404).send({ error: "not found" });
    return reply.type(p.mime).header("cache-control", "private, max-age=86400").send(p.bytes);
  });
  // The phone page for a checklist link (no sign-in: the link itself is the key, and it expires).
  app.get("/f/:token", async (req, reply) => {
    const run = await ctx.field.runByToken(req.params.token);
    return reply.type("text/html; charset=utf-8").header("cache-control", "no-store").header("x-robots-tag", "noindex").send(ctx.field.page(run));
  });
  app.post("/f/:token", { bodyLimit: 12 * 1024 * 1024 }, async (req, reply) => {
    try { return await ctx.field.submit(req.params.token, req.body ?? {}); }
    catch (e) { return reply.code(e.status ?? 500).send({ error: e.status ? e.message : "Could not save. Try again." }); }
  });
  app.get("/api/workforce/status", R, async () => ctx.workforce.status());
  app.get("/api/workforce/today", R, async (req) => ctx.workforce.today(req.query));
  app.get("/api/workforce/events", R, async (req) => ctx.workforce.events(req.query));
  app.post("/api/workforce/pull", A, async () => ctx.workforce.pull());
  // Attendance punches pushed by an HRMS or biometric bridge: /hooks/attendance?key=… or header x-afw-key.
  app.post("/hooks/attendance", async (req, reply) => {
    if (!(await ctx.workforce.verify(req.headers["x-afw-key"] ?? req.query.key))) return reply.code(401).send({ error: "bad key" });
    const body = typeof req.body === "string" ? (await import("./workforce.mjs")).parseCsv(req.body) : req.body;
    return ctx.workforce.ingest(body ?? [], "webhook");
  });

  // ── Maintenance work orders ──
  app.get("/api/maintenance/systems", R, async () => Object.entries(MAINT_SYSTEMS).map(([id, x]) => ({ id, name: x.name, fields: x.fields, help: x.help })));
  app.post("/api/maintenance/test", A, async (req) => ctx.maintenance.test({ ...(await ctx.settings.get()).maintenance, ...Object.fromEntries(Object.entries(req.body ?? {}).filter(([, v]) => v && !String(v).startsWith("••"))) }));
  app.get("/api/maintenance/orders", R, async (req) => ctx.maintenance.list(req.query));
  app.post("/api/maintenance/orders", W, async (req) => ctx.maintenance.create({ ...req.body, by: who(req).user }));
  app.post("/api/maintenance/sync", A, async () => { await ctx.maintenance.tick(); return ctx.maintenance.list({ limit: 20 }); });
  app.patch("/api/maintenance/orders/:id", W, async (req) => ctx.maintenance.update(req.params.id, req.body ?? {}, who(req).user));
  // ── Who is where, mustering, safety devices ──
  const safetyKey = async (req, reply) => { if (!(await ctx.safety.verify(req.headers["x-afw-key"] ?? req.query.key))) return reply.code(401).send({ error: "bad key" }); };
  app.post("/hooks/access", { preHandler: safetyKey }, async (req) => ctx.safety.ingest(typeof req.body === "string" ? (await import("./workforce.mjs")).parseCsv(req.body) : req.body ?? [], "access"));
  app.post("/hooks/location", { preHandler: safetyKey }, async (req) => ctx.safety.ingest(req.body ?? [], "location"));
  app.post("/hooks/safety-device", { preHandler: safetyKey }, async (req) => ctx.safety.device(req.body ?? []));
  app.get("/api/safety/onsite", R, async (req) => ctx.safety.onSite(req.query));
  app.get("/api/safety/muster", R, async (req) => ctx.safety.status(req.query.id));
  app.post("/api/safety/muster", A, async (req) => ctx.safety.start({ ...(req.body ?? {}), by: who(req).user }));
  app.post("/api/safety/muster/end", A, async (req) => ctx.safety.end(req.body?.id, { by: who(req).user, note: req.body?.note }));
  app.post("/api/safety/muster/safe", W, async (req) => ({ marked: await ctx.safety.markSafe(req.body?.name, req.body?.note ?? `marked by ${who(req).user}`) }));
  // ── History, SOP sync, incidents ──
  app.get("/api/history", R, async (req) => ctx.records.history(req.query));
  app.post("/api/history/test", A, async (req) => ctx.records.testHistorian({ ...(await ctx.settings.get()).historian, ...Object.fromEntries(Object.entries(req.body ?? {}).filter(([, v]) => v && !String(v).startsWith("••"))) }));
  app.post("/api/knowledge/sync", A, async () => ctx.records.syncDocs());
  app.get("/api/incidents", R, async (req) => ctx.records.incidents(req.query));
  app.post("/api/incidents", W, async (req) => ctx.records.report({ ...req.body, reported_by: req.body?.reported_by ?? who(req).user }, who(req).user));

  // Telegram
  app.post("/channels/telegram", async (req, reply) => {
    const c = (await ctx.settings.get()).channels.telegram;
    if (!c.token) return reply.code(404).send({ error: "telegram not set up" });
    if (c.secret && req.headers["x-telegram-bot-api-secret-token"] !== c.secret) return reply.code(401).send({ error: "bad secret" });
    const cb = req.body?.callback_query;
    if (cb?.data && cb.message?.chat?.id) {
      // A tap on an answer button.
      const name = [cb.from?.first_name, cb.from?.last_name].filter(Boolean).join(" ") || cb.from?.username;
      ctx.channels.telegram("answerCallbackQuery", { callback_query_id: cb.id }).catch(() => {});
      ctx.channels.inbound({ channel: "telegram", externalId: cb.message.chat.id, name, text: cb.data.split(":").pop(), payload: cb.data,
        reply: (t) => ctx.channels.send({ channel: "telegram", to: String(cb.message.chat.id), text: t }) }).catch((e) => app.log.warn(`telegram: ${e.message}`));
      return { ok: true };
    }
    const m = req.body?.message;
    const note = m?.voice ?? m?.audio;
    if (note?.file_id && m.chat?.id) {
      const name = [m.from?.first_name, m.from?.last_name].filter(Boolean).join(" ") || m.from?.username;
      ctx.channels.voiceNote({ channel: "telegram", externalId: m.chat.id, name, fetchAudio: () => ctx.channels.telegramFile(note.file_id), mime: note.mime_type || "audio/ogg" })
        .catch((e) => app.log.warn(`telegram voice: ${e.message}`));
      return { ok: true };
    }
    const pic = m?.photo?.length ? m.photo.at(-1) : (m?.document && /^image\//.test(m.document.mime_type ?? "") ? m.document : null);
    if (pic?.file_id && m.chat?.id) {
      const name = [m.from?.first_name, m.from?.last_name].filter(Boolean).join(" ") || m.from?.username;
      ctx.channels.photo({ channel: "telegram", externalId: m.chat.id, name, fetch: () => ctx.channels.telegramFile(pic.file_id), mime: m.document?.mime_type || "image/jpeg", caption: m.caption })
        .catch((e) => app.log.warn(`telegram photo: ${e.message}`));
      return { ok: true };
    }
    if (m?.text && m.chat?.id) {
      const name = [m.from?.first_name, m.from?.last_name].filter(Boolean).join(" ") || m.from?.username;
      ctx.channels.inbound({ channel: "telegram", externalId: m.chat.id, name, text: m.text, reply: (t) => ctx.channels.send({ channel: "telegram", to: String(m.chat.id), text: t }) })
        .catch((e) => app.log.warn(`telegram: ${e.message}`));
    }
    return { ok: true };
  });

  // WhatsApp through Gupshup: replies and answers come back here (callback URL with ?key=).
  app.post("/channels/gupshup", async (req, reply) => {
    const c = (await ctx.settings.get()).channels.gupshup ?? {};
    if (!c.secret || req.query.key !== c.secret) return reply.code(401).send({ error: "bad key" });
    const b = req.body ?? {};
    if (b.type !== "message" || !b.payload) return { ok: true }; // delivery reports, opt-ins
    const p = b.payload, from = p.sender?.phone ?? p.source, name = p.sender?.name;
    const text = p.payload?.text ?? p.payload?.title ?? p.payload?.caption ?? null;
    if (!from) return { ok: true };
    const replyFn = (t) => ctx.channels.send({ channel: "whatsapp", to: String(from), text: t });
    if (p.type === "image" && p.payload?.url) {
      ctx.channels.photo({ channel: "whatsapp", externalId: from, name, fetch: async () => Buffer.from(await (await fetch(p.payload.url, { signal: AbortSignal.timeout(30000) })).arrayBuffer()), mime: p.payload.contentType || "image/jpeg", caption: p.payload.caption })
        .catch((e) => app.log.warn(`gupshup photo: ${e.message}`));
      return { ok: true };
    }
    if (text) ctx.channels.inbound({ channel: "whatsapp", externalId: from, name, text, payload: p.payload?.postbackText ?? p.payload?.id ?? null, reply: replyFn }).catch((e) => app.log.warn(`gupshup: ${e.message}`));
    return { ok: true };
  });

  // WhatsApp (Meta Cloud API)
  app.get("/channels/whatsapp", async (req, reply) => {
    const c = (await ctx.settings.get()).channels.whatsapp;
    if (req.query["hub.mode"] === "subscribe" && c.verify_token && req.query["hub.verify_token"] === c.verify_token) return reply.type("text/plain").send(req.query["hub.challenge"]);
    return reply.code(403).send("forbidden");
  });
  app.post("/channels/whatsapp", async (req, reply) => {
    const c = (await ctx.settings.get()).channels.whatsapp;
    if (!c.token) return reply.code(404).send({ error: "whatsapp not set up" });
    if (!ctx.channels.verifyWhatsApp(req.rawBody, req.headers["x-hub-signature-256"], c.app_secret)) return reply.code(401).send({ error: "bad signature" });
    for (const m of Channels.whatsappMessages(req.body)) {
      const replyFn = (t) => ctx.channels.send({ channel: "whatsapp", to: m.from, text: t });
      if (m.type === "audio" && m.audio_id) {
        ctx.channels.voiceNote({ channel: "whatsapp", externalId: m.from, name: m.name, fetchAudio: () => ctx.channels.whatsappMedia(m.audio_id), mime: m.mime || "audio/ogg" })
          .catch((e) => app.log.warn(`whatsapp voice: ${e.message}`));
        continue;
      }
      if (m.image_id) {
        ctx.channels.photo({ channel: "whatsapp", externalId: m.from, name: m.name, fetch: () => ctx.channels.whatsappMedia(m.image_id), mime: m.mime || "image/jpeg", caption: m.caption })
          .catch((e) => app.log.warn(`whatsapp photo: ${e.message}`));
        continue;
      }
      if (!m.text) { replyFn("Please send text, a photo or a voice note.").catch(() => {}); continue; }
      ctx.channels.inbound({ channel: "whatsapp", externalId: m.from, name: m.name, text: m.text, payload: m.payload, reply: replyFn }).catch((e) => app.log.warn(`whatsapp: ${e.message}`));
    }
    return { ok: true };
  });

  // ── OpenAI-compatible: any app that speaks the OpenAI chat API can talk to a worker ──
  app.get("/v1/models", R, async () => {
    const ws = await el("/api/workers").catch(() => site.workers ?? []);
    return { object: "list", data: ws.map((w) => ({ id: `worker/${w.id}`, object: "model", owned_by: "afw", name: w.name })) };
  });
  app.post("/v1/chat/completions", W, async (req, reply) => {
    const b = req.body ?? {};
    const workerId = String(b.model ?? "brain").replace(/^worker\//, "");
    const msgs = b.messages ?? [];
    const last = [...msgs].reverse().find((m) => m.role === "user");
    const text = typeof last?.content === "string" ? last.content : (last?.content ?? []).filter((p) => p.type === "text").map((p) => p.text).join("\n");
    const threadId = `api-${req.key.name}-${(b.user ?? req.headers["x-thread-id"] ?? "default")}-${workerId}`.replace(/[^\w-]/g, "_").slice(0, 120);
    const id = `chatcmpl-${Date.now().toString(36)}`;
    const created = Math.floor(Date.now() / 1000);
    if (!b.stream) {
      const out = await ctx.agent.run({ workerId, text, threadId, author: b.user ?? req.key.name, channel: "api" });
      return { id, object: "chat.completion", created, model: `worker/${workerId}`, choices: [{ index: 0, message: { role: "assistant", content: out.text }, finish_reason: "stop" }], usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } };
    }
    reply.hijack();
    reply.raw.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    const chunk = (delta, finish = null) => reply.raw.write(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model: `worker/${workerId}`, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    chunk({ role: "assistant" });
    await ctx.agent.run({ workerId, text, threadId, author: b.user ?? req.key.name, channel: "api", emit: (ev) => { if (ev.type === "text" && !ev.depth) chunk({ content: ev.delta }); } })
      .catch((e) => chunk({ content: `\n[error: ${e.message}]` }));
    chunk({}, "stop");
    reply.raw.write("data: [DONE]\n\n");
    reply.raw.end();
  });

  // ── MCP: other agents (Claude, other AI agents, IDEs) can ask our workers ──
  app.post("/mcp", W, async (req, reply) => {
    const { McpServer } = await import("@modelcontextprotocol/sdk/server/mcp.js");
    const { StreamableHTTPServerTransport } = await import("@modelcontextprotocol/sdk/server/streamableHttp.js");
    const { z } = await import("zod");
    const server = new McpServer({ name: "afw-workers", version: "1.0.0" }, { instructions: "Talk to the enterprise's AI frontline workers. list_workers first, then ask_worker." });
    const text = (v) => ({ content: [{ type: "text", text: typeof v === "string" ? v : JSON.stringify(v, null, 2) }] });
    server.registerTool("list_workers", { description: "The enterprise's AI workers and what each does." }, async () => text((await el("/api/workers")).map((w) => ({ id: w.id, name: w.name, about: w.about, status: w.status }))));
    server.registerTool("ask_worker", {
      description: "Send a message to a worker and get its answer. It can check enterprise systems and act within its permissions.",
      inputSchema: { worker_id: z.string(), message: z.string(), conversation: z.string().optional().describe("Reuse the same value to continue a conversation") }
    }, async (a) => {
      const out = await ctx.agent.run({ workerId: a.worker_id, text: a.message, threadId: `mcp-${req.key.name}-${a.conversation ?? "default"}-${a.worker_id}`.replace(/[^\w-]/g, "_"), author: `mcp:${req.key.name}`, channel: "api" });
      return text(out.text);
    });
    server.registerTool("enterprise_activity", { description: "Latest things the workers did." }, async () => text((await db.query(`SELECT at, worker_id, kind, text FROM brain_activity ORDER BY id DESC LIMIT 30`)).rows));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    reply.hijack();
    reply.raw.on("close", () => { transport.close(); server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req.raw, reply.raw, req.body);
  });

  app.get("/openapi.json", async () => OPENAPI);
  app.get("/v1/openapi.json", async () => OPENAPI);

  // ── Loops ───────────────────────────────────────────────
  if (!opts.noLoops) {
    const t1 = setInterval(() => ctx.runner.followupTick().catch((e) => app.log.warn(`follow-ups: ${e.message}`)), env.followupEveryS * 1000);
    const t2 = setInterval(() => ctx.routines.tick().catch((e) => app.log.warn(`routines: ${e.message}`)), env.schedulerEveryS * 1000);
    const t3 = setInterval(() => ctx.sumi.tick().catch((e) => app.log.warn(`sumi: ${e.message}`)), 20000);
    const t4 = setInterval(() => ctx.vms.tick().catch((e) => app.log.warn(`vision vms: ${e.message}`)), 15000);
    // The desk: ladders and deadlines every 15 s, the work loop every 20 s, shift ends and stand-ups every minute.
    const t8 = setInterval(() => ctx.viot.tick().catch((e) => app.log.warn(`viot: ${e.message}`)), 30000);
    const t9 = setInterval(() => ctx.foundry.tick().catch((e) => app.log.warn(`foundry: ${e.message}`)), 60000);
    // Plant readers, site weather and attendance.
    const t10 = setInterval(() => ctx.plant.tick().catch((e) => app.log.warn(`plant: ${e.message}`)), 5000);
    const t11 = setInterval(() => ctx.field.tick().catch((e) => app.log.warn(`weather: ${e.message}`)), 60000);
    const t12 = setInterval(() => ctx.workforce.tick().catch((e) => app.log.warn(`attendance: ${e.message}`)), 60000);
    const t13 = setInterval(() => ctx.maintenance.tick().catch((e) => app.log.warn(`maintenance: ${e.message}`)), 120000);
    const t14 = setInterval(() => ctx.records.tick().catch((e) => app.log.warn(`sop sync: ${e.message}`)), 300000);
    const t15 = setInterval(() => ctx.safety.status().catch(() => {}), 30000); // roll call follows answers
    app.addHook("onClose", async () => { for (const t of [t8, t9, t10, t11, t12, t13, t14, t15]) clearInterval(t); ctx.plant.stop(); });
    const t5 = setInterval(() => ctx.desk.tickWaits().catch((e) => app.log.warn(`desk waits: ${e.message}`)), 15000);
    const t6 = setInterval(() => ctx.desk.beat().catch((e) => app.log.warn(`desk: ${e.message}`)), 20000);
    const t7 = setInterval(() => ctx.desk.tickClock().catch((e) => app.log.warn(`desk clock: ${e.message}`)), 60000);
    setTimeout(() => ctx.runner.recover().catch((e) => app.log.warn(`recover: ${e.message}`)), 3000);
    app.addHook("onClose", async () => { for (const t of [t1, t2, t3, t4, t5, t6, t7]) clearInterval(t); });
  }
  app.addHook("onClose", async () => { if (!opts.db) await db.end(); });
  return app;
}

const OPENAPI = {
  openapi: "3.1.0",
  info: { title: "AI Frontline Worker — worker engine", version: "1.0.0", description: "Chat with workers, approvals, routines, memory, channels. Auth: Authorization: Bearer <key>." },
  components: { securitySchemes: { bearer: { type: "http", scheme: "bearer" } } },
  security: [{ bearer: [] }],
  paths: {
    "/api/chat/{worker}": { post: { operationId: "chat", summary: "Send a message to a worker (Accept: text/event-stream for live replies)", parameters: [{ name: "worker", in: "path", required: true, schema: { type: "string" } }], requestBody: { content: { "application/json": { schema: { type: "object", properties: { text: { type: "string" }, thread_id: { type: "string" } }, required: ["text"] } } } }, responses: { 200: { description: "Reply" } } } },
    "/v1/chat/completions": { post: { operationId: "openaiChat", summary: "OpenAI-compatible chat. model = worker/<id>", responses: { 200: { description: "Completion" } } } },
    "/api/alerts": { post: { operationId: "alert", summary: "Send an alert; the matching workflow runs", responses: { 200: { description: "Job started" } } } },
    "/api/approvals": { get: { operationId: "approvals", summary: "Actions waiting for a person", responses: { 200: { description: "List" } } } },
    "/api/routines": { get: { operationId: "routines", summary: "Scheduled jobs", responses: { 200: { description: "List" } } } },
    "/api/memories": { get: { operationId: "memories", summary: "What workers remember", responses: { 200: { description: "List" } } } },
    "/api/activity": { get: { operationId: "activity", summary: "What workers did", responses: { 200: { description: "List" } } } },
    "/mcp": { post: { operationId: "mcp", summary: "MCP server (streamable HTTP): list_workers, ask_worker, enterprise_activity", responses: { 200: { description: "MCP" } } } }
  }
};

if (import.meta.url === `file://${process.argv[1]}`) {
  const app = await buildApp();
  await app.listen({ port: env.port, host: env.host });
}

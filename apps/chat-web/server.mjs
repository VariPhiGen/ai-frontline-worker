/**
 * Chat app for the AI Frontline Worker.
 * - Serves the UI (public/) behind a login.
 * - Talks to the worker engine (brain) and the event log with server-side keys; the browser never sees a key.
 * - Streams worker replies (SSE), shows cards, opens dashboards ("Get details").
 */
import Fastify from "fastify";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, extname } from "node:path";
import { createHmac, timingSafeEqual } from "node:crypto";
import { registerControl } from "./control.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 3000);
const SITE_CONFIG = process.env.SITE_CONFIG ?? join(here, "../../config/site.json");
const EVENT_LOG_URL = (process.env.EVENT_LOG_URL ?? "http://localhost:8080").replace(/\/$/, "");
const BRAIN_URL = (process.env.BRAIN_URL ?? "http://localhost:8070").replace(/\/$/, "");
const TOKEN = process.env.EVENT_LOG_TOKEN ?? "";
const LOGIN = !/^(off|false|0|no)$/i.test(process.env.APP_LOGIN ?? "on");
const SECURE_COOKIE = /^https:/.test(process.env.CHAT_PUBLIC_URL ?? "");
const SESSION_KEY = createHmac("sha256", process.env.SESSION_SECRET || TOKEN || "afw-dev-session").update("session").digest();
const SESSION_HOURS = Number(process.env.SESSION_HOURS ?? 12);

const site = existsSync(SITE_CONFIG) ? JSON.parse(readFileSync(SITE_CONFIG, "utf8")) : { workers: [] };
const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? "info" }, bodyLimit: 10 * 1024 * 1024, trustProxy: true });
app.addContentTypeParser("text/csv", { parseAs: "string", bodyLimit: 5 * 1024 * 1024 }, (_req, body, done) => done(null, body));
app.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) => {
  if (!body) return done(null, undefined);
  try { done(null, JSON.parse(body)); } catch (e) { e.statusCode = 400; done(e, undefined); }
});

// ── Sessions ──────────────────────────────────────────────
const b64 = (s) => Buffer.from(s).toString("base64url");
function sign(user) {
  const payload = b64(JSON.stringify({ u: user.username, n: user.name, r: user.role, exp: Date.now() + SESSION_HOURS * 3600000 }));
  return `${payload}.${createHmac("sha256", SESSION_KEY).update(payload).digest("base64url")}`;
}
function readSession(req) {
  if (!LOGIN) return { u: "local", n: "Local admin", r: "admin" };
  const raw = (req.headers.cookie ?? "").split(/;\s*/).find((c) => c.startsWith("afw_s="))?.slice(6);
  if (!raw) return null;
  const [payload, sig] = raw.split(".");
  const want = createHmac("sha256", SESSION_KEY).update(payload ?? "").digest("base64url");
  if (!sig || sig.length !== want.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
  try { const s = JSON.parse(Buffer.from(payload, "base64url").toString()); return s.exp > Date.now() ? s : null; } catch { return null; }
}
const cookie = (v, maxAge) => `afw_s=${v}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${SECURE_COOKIE ? "; Secure" : ""}`;

const OPEN = new Set(["/healthz", "/oauth/client.json", "/login", "/live", "/api/live/state", "/api/live/stream", "/static/live.js", "/static/live.css", "/static/archivo-latin.woff2", "/static/archivo-latin-ext.woff2", "/static/login.css", "/brand/logo.svg", "/api/brand", "/api/auth/login", "/api/auth/state", "/api/auth/first-admin", "/static/app.css", "/static/login.js", "/static/theme.js"]);
app.addHook("onRequest", async (req, reply) => {
  const path = req.url.split("?")[0];
  if (OPEN.has(path) || /^\/f\/[A-Za-z0-9_-]{20,}$/.test(path) || HOOKS.includes(path)) return;
  const s = readSession(req);
  if (s) { req.session = s; return; }
  if (path.startsWith("/api/") || path.startsWith("/details/")) return reply.code(401).send({ error: "please sign in" });
  return reply.redirect("/login");
});
const admin = async (req, reply) => { if (req.session?.r !== "admin") return reply.code(403).send({ error: "only an admin can do this" }); };

// ── Calls to the backend services ─────────────────────────
function headersFor(req) {
  return {
    ...(TOKEN ? { authorization: `Bearer ${TOKEN}` } : {}),
    // The username identifies the person (owner of their chats); the display name is only for show.
    ...(req?.session ? { "x-afw-user": encodeURIComponent(req.session.u), "x-afw-name": encodeURIComponent(req.session.n || req.session.u), "x-afw-role": req.session.r } : {})
  };
}
async function call(base, path, { method = "GET", body, req, timeout = 15000 } = {}) {
  const r = await fetch(base + path, {
    method, headers: { ...headersFor(req), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeout)
  });
  const text = await r.text();
  let data; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!r.ok) throw Object.assign(new Error(data?.error ?? `${r.status}`), { status: r.status });
  return data;
}
const el = (path, o) => call(EVENT_LOG_URL, path, o);
const brain = (path, o) => call(BRAIN_URL, path, o);

// ── Static UI ─────────────────────────────────────────────
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".png": "image/png", ".txt": "text/plain; charset=utf-8" };
const file = (name) => readFileSync(join(here, "public", name));
app.get("/", async (_q, reply) => reply.type(TYPES[".html"]).header("cache-control", "no-store").send(file("index.html")));
app.get("/login", async (_q, reply) => reply.type(TYPES[".html"]).send(file("login.html")));
app.get("/static/:file", async (req, reply) => {
  const f = join(here, "public", String(req.params.file).replace(/[^a-z0-9._-]/gi, ""));
  if (!existsSync(f)) return reply.code(404).send("not found");
  return reply.type(TYPES[extname(f)] ?? "application/octet-stream").header("cache-control", "no-cache").send(readFileSync(f));
});
app.get("/healthz", async () => ({ ok: true }));
// Brand: logo file from config/ (site.json "brand.logo"), name and tagline.
const brand = { name: site.brand?.name ?? site.company ?? "VariPhi", tagline: site.brand?.tagline ?? site.product_name ?? "AI Frontline Worker" };
const logoFile = site.brand?.logo ? join(dirname(SITE_CONFIG), site.brand.logo) : null;
app.get("/brand/logo.svg", async (_q, reply) => {
  if (!logoFile || !existsSync(logoFile)) return reply.code(404).send("no logo");
  return reply.type("image/svg+xml").header("cache-control", "public, max-age=3600").send(readFileSync(logoFile));
});
app.get("/api/brand", async () => ({ ...brand, logo: logoFile && existsSync(logoFile) ? "/brand/logo.svg" : null }));

// ── Login ─────────────────────────────────────────────────
app.get("/api/auth/state", async (req) => {
  const s = readSession(req);
  let users = null;
  if (LOGIN) { try { users = (await brain("/api/auth/setup", { method: "GET" })).users; } catch { users = null; } }
  return { login: LOGIN, signed_in: !!s, user: s ? { username: s.u, name: s.n, role: s.r } : null, needs_first_admin: LOGIN && users === 0, engine: users !== null || !LOGIN };
});
// Sign-in attempts: after 5 wrong passwords for a username (30 from one address), wait 1 minute,
// then 2, 4… up to 15 minutes. Stops password guessing on servers that are reachable from outside.
const failures = new Map();
function locked(key) {
  const f = failures.get(key);
  return f && f.until > Date.now() ? Math.ceil((f.until - Date.now()) / 1000) : 0;
}
function failed(key) {
  const f = failures.get(key) ?? { n: 0, until: 0 };
  f.n++;
  // A username locks after 5; an address only after 30, because a whole site often shares one address.
  const limit = key.startsWith("ip:") ? 30 : 5;
  if (f.n >= limit) f.until = Date.now() + Math.min(15 * 60, 60 * 2 ** (f.n - limit)) * 1000;
  failures.set(key, f);
  if (failures.size > 10000) for (const [k, v] of failures) if (v.until < Date.now()) failures.delete(k);
}
app.post("/api/auth/login", async (req, reply) => {
  const keys = [`u:${String(req.body?.username ?? "").toLowerCase()}`, `ip:${req.ip}`];
  const wait = Math.max(...keys.map(locked));
  if (wait) return reply.code(429).header("retry-after", String(wait)).send({ error: `Too many wrong passwords. Try again in ${wait > 90 ? Math.ceil(wait / 60) + " minutes" : wait + " seconds"}.` });
  try {
    const u = await brain("/api/auth/login", { method: "POST", body: { username: req.body?.username, password: req.body?.password } });
    keys.forEach((k) => failures.delete(k));
    reply.header("set-cookie", cookie(sign(u), SESSION_HOURS * 3600));
    return u;
  } catch (e) {
    if (e.status === 401) keys.forEach(failed);
    await new Promise((r) => setTimeout(r, 600));
    return reply.code(e.status === 401 ? 401 : 502).send({ error: e.status === 401 ? "Wrong username or password" : `Sign-in service not reachable (${e.message})` });
  }
});
app.post("/api/auth/first-admin", async (req, reply) => {
  try {
    const u = await brain("/api/auth/first-admin", { method: "POST", body: { username: req.body?.username, name: req.body?.name, password: req.body?.password } });
    reply.header("set-cookie", cookie(sign(u), SESSION_HOURS * 3600));
    return u;
  } catch (e) { return reply.code(e.status ?? 502).send({ error: e.message }); }
});
app.post("/api/auth/logout", async (_req, reply) => { reply.header("set-cookie", cookie("", 0)); return { ok: true }; });

// ── Config for the UI ─────────────────────────────────────
async function loadWorkers() {
  try { return await el("/api/workers"); } catch { return site.workers ?? []; }
}
app.get("/api/config", async (req) => {
  const status = await brain("/api/brain/status", { req }).catch(() => null);
  return {
    product: site.product_name, company: site.company, brand: { ...brand, logo: logoFile && existsSync(logoFile) ? "/brand/logo.svg" : null }, site: site.site, theme: site.theme, pages: site.pages ?? {},
    workers: (await loadWorkers()).map((w) => ({ id: w.id, name: w.name, code: w.code, initials: w.initials, about: w.about, status: w.status, kind: w.kind, core: w.core, model: w.model })),
    user: { username: req.session.u, name: req.session.n, role: req.session.r }, login: LOGIN,
    engine: status ? { ok: true, model: status.model, model_names: status.model_names, pending_approvals: status.pending_approvals, open_proposals: status.open_proposals } : { ok: false }
  };
});

// ── Chat with a worker (live) ─────────────────────────────
app.post("/api/chat/:worker", async (req, reply) => {
  let res;
  try {
    res = await fetch(`${BRAIN_URL}/api/chat/${encodeURIComponent(req.params.worker)}`, {
      method: "POST",
      headers: { ...headersFor(req), "content-type": "application/json", accept: "text/event-stream" },
      body: JSON.stringify({ text: req.body?.text, thread_id: req.body?.thread_id, images: req.body?.images, author: req.session.n || req.session.u })
    });
  } catch (e) { return reply.code(502).send({ error: `worker engine not reachable: ${e.message}` }); }
  if (!res.ok) return reply.code(res.status).send(await res.json().catch(() => ({ error: `worker engine ${res.status}` })));
  reply.hijack();
  reply.raw.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", "x-accel-buffering": "no" });
  try { for await (const chunk of res.body) reply.raw.write(chunk); } catch { /* client or engine left */ }
  reply.raw.end();
});

/** Cards for job and follow-up ids mentioned in a reply. */
app.post("/api/cards", async (req) => {
  const text = String(req.body?.text ?? "");
  const cards = [];
  for (const id of [...new Set(text.match(/EV-\d{8}-\d{4}/g) ?? [])].slice(0, 3)) { try { cards.push(jobCard(await el(`/api/runs/${id}`))); } catch { /* not found */ } }
  for (const id of [...new Set(text.match(/FU-\d{4}/g) ?? [])].slice(0, 3)) { try { cards.push(followUpCard(await el(`/api/followups/${id}`))); } catch { /* not found */ } }
  for (const id of [...new Set(text.match(/PR-\d{4}/g) ?? [])].slice(0, 3)) { try { cards.push(await proposalCard(id, req)); } catch { /* not found */ } }
  return cards;
});
/** A proposed workflow change, with what it adds, removes and changes compared with the live version. */
async function proposalCard(id, req) {
  const p = await brain(`/api/proposals/${id}`, { req });
  let before = null;
  if (p.workflow_id) { try { before = await el(`/api/workflows/${encodeURIComponent(p.workflow_id)}`); } catch { /* new workflow */ } }
  return { kind: "proposal", id: p.id, title: p.title, detail: p.detail, status: p.status, by: p.worker_id, workflow_id: p.workflow_id,
    version: before?.version ?? null, spec: p.spec, diff: p.spec ? diffSpecs(before, p.spec) : null, admin: req.session?.r === "admin" };
}
function diffSpecs(a, b) {
  const label = (s) => s.name || s.id;
  const A = new Map((a?.steps ?? []).map((s) => [s.id, s])), B = new Map((b?.steps ?? []).map((s) => [s.id, s]));
  const skip = new Set(["new_in"]);
  const clean = (s) => JSON.stringify(Object.fromEntries(Object.entries(s).filter(([k]) => !skip.has(k)).sort()));
  const out = { added: [], removed: [], changed: [], paths: [] };
  for (const [id, s] of B) if (!A.has(id)) out.added.push(label(s));
  for (const [id, s] of A) if (!B.has(id)) out.removed.push(label(s));
  for (const [id, s] of B) {
    const o = A.get(id); if (!o || clean(o) === clean(s)) continue;
    const keys = [...new Set([...Object.keys(o), ...Object.keys(s)])].filter((k) => !skip.has(k) && JSON.stringify(o[k]) !== JSON.stringify(s[k]));
    out.changed.push(`${label(s)}: ${keys.map((k) => `${k} ${o[k] === undefined ? "added" : s[k] === undefined ? "removed" : `${short(o[k])} → ${short(s[k])}`}`).join(", ")}`);
  }
  const ek = (e) => `${e.from}|${e.on}|${e.to}`, name = (m, id) => label(m.get(id) ?? { id });
  const ea = new Set((a?.edges ?? []).map(ek)), eb = new Set((b.edges ?? []).map(ek));
  for (const e of b.edges ?? []) if (!ea.has(ek(e))) out.paths.push(`+ ${name(B, e.from)} → ${name(B, e.to)} (${e.on})`);
  for (const e of a?.edges ?? []) if (!eb.has(ek(e))) out.paths.push(`− ${name(A, e.from)} → ${name(A, e.to)} (${e.on})`);
  if (JSON.stringify(a?.trigger ?? null) !== JSON.stringify(b.trigger ?? null) && a) out.changed.push(`Starts on: ${short(a.trigger)} → ${short(b.trigger)}`);
  out.new_workflow = !a;
  if (!a) {
    const order = [], seen = new Set(), start = (b.steps ?? []).find((s) => s.type === "trigger") ?? b.steps?.[0], q = start ? [start.id] : [];
    while (q.length) { const id = q.shift(); if (seen.has(id)) continue; seen.add(id); order.push(label(B.get(id) ?? { id })); for (const e of b.edges ?? []) if (e.from === id && (e.on === "done" || e.on === "pass" || e.on === "acknowledged" || e.on === "confirmed" || e.on === (B.get(id)?.options ?? [])[0])) q.push(e.to); }
    out.added = [order.join(" → ")];
    const other = (b.steps ?? []).filter((s) => !seen.has(s.id)).map(label);
    if (other.length) out.added.push("Otherwise: " + other.join(", "));
    out.paths = [`${(b.edges ?? []).length} paths, including what happens on failure and timeout`];
    out.trigger = `Starts when ${b.trigger?.module ?? "?"} reports ${b.trigger?.alert ?? b.trigger?.rule ?? "?"}${b.trigger?.zone ? " in " + b.trigger.zone : ""}`;
  }
  return out;
}
const short = (v) => { const t = typeof v === "string" ? v : JSON.stringify(v); return t && t.length > 40 ? t.slice(0, 39) + "…" : t; };
function jobCard(run) {
  const steps = run.spec.steps.map((s) => ({ name: s.name ?? s.id, status: run.state[s.id]?.status ?? "pending", new: !!(s.new_in && s.new_in === run.version) }));
  const waiting = steps.find((s) => s.status === "running" || s.status === "waiting");
  return {
    kind: "job", label: run.closed ? "Job closed" : "Live job", ref: run.event_id, title: run.name,
    subtitle: `${run.workflow_id} v${run.version}${run.zone ? " · zone " + run.zone : ""}`, steps, note: waiting ? `Now: ${waiting.name}` : null,
    ack: run.closed ? null : run.event_id, details: { page: "control_room", event_id: run.event_id }
  };
}
function followUpCard(f) {
  return {
    kind: "followup", label: `Follow-up · ${f.status}`, ref: f.followup_id,
    title: `${f.person}${f.role ? " · " + f.role.replace(/_/g, " ") : ""}`, subtitle: f.reason,
    lines: (f.log ?? []).slice(-3).map((l) => [`${new Date(l.at).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })} · ${l.channel}`, l.summary ?? l.outcome]),
    note: f.status === "resolved" ? "Resolved" : `Try ${f.tries}/${f.max_tries}`, details: { page: "followups" }
  };
}

// ── Live view: signed-in users, or anyone with the screen link (?t=…) ──
const liveTokens = new Map();
async function liveAllowed(req) {
  if (readSession(req)) return true;
  const t = String(req.query?.t ?? "");
  if (!t) return false;
  const hit = liveTokens.get(t);
  if (hit && hit.until > Date.now()) return hit.ok;
  const ok = await brain("/api/live/check", { method: "POST", body: { token: t } }).then((r) => !!r.ok).catch(() => false);
  liveTokens.set(t, { ok, until: Date.now() + 30000 });
  return ok;
}
app.get("/live", async (req, reply) => {
  if (!(await liveAllowed(req))) return reply.redirect("/login");
  return reply.type(TYPES[".html"]).header("cache-control", "no-store").send(file("live.html"));
});
app.get("/api/live/state", async (req, reply) => {
  if (!(await liveAllowed(req))) return reply.code(401).send({ error: "please sign in" });
  try { return await brain("/api/live/state", { timeout: 20000 }); } catch (e) { return reply.code(502).send({ error: e.message }); }
});
app.get("/api/live/stream", async (req, reply) => {
  if (!(await liveAllowed(req))) return reply.code(401).send({ error: "please sign in" });
  let res;
  const ac = new AbortController();
  try { res = await fetch(`${BRAIN_URL}/api/live/stream`, { headers: headersFor(null), signal: ac.signal }); }
  catch (e) { return reply.code(502).send({ error: e.message }); }
  reply.hijack();
  reply.raw.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", "x-accel-buffering": "no" });
  req.raw.on("close", () => ac.abort());
  try { for await (const chunk of res.body) reply.raw.write(chunk); } catch { /* closed */ }
  reply.raw.end();
});

// ── Engine passthrough (threads, approvals, routines, memory, settings…) ──
const pass = (method, path, { adminOnly = false, target = (req) => path.replace(/:(\w+)/g, (_, k) => encodeURIComponent(req.params[k])) } = {}) => {
  app.route({
    method, url: `/api${path}`, preHandler: adminOnly ? admin : undefined,
    handler: async (req, reply) => {
      const qs = req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : "";
      try { return await brain(`/api${target(req)}${qs}`, { method, body: ["POST", "PUT", "PATCH"].includes(method) ? (req.body ?? {}) : undefined, req, timeout: 60000 }); }
      catch (e) { return reply.code(e.status ?? 502).send({ error: e.message }); }
    }
  });
};
pass("GET", "/brain/status");
pass("GET", "/threads"); pass("GET", "/threads/:id"); pass("DELETE", "/threads/:id");
pass("GET", "/approvals"); pass("POST", "/approvals/:id", { adminOnly: true });
// The desk: cases, questions waiting on people, lessons, handover and stand-up notes.
pass("GET", "/desk/board"); pass("GET", "/desk/cases"); pass("POST", "/desk/cases"); pass("GET", "/desk/cases/:id"); pass("POST", "/desk/cases/:id/:action");
pass("GET", "/desk/waits"); pass("POST", "/desk/waits/:id/answer"); pass("GET", "/desk/lessons"); pass("POST", "/desk/lessons/:id", { adminOnly: true });
pass("POST", "/samples", { adminOnly: true });
   
 
  pass("GET", "/connected"); pass("GET", "/usage/stats");
// Voice, playbooks, quality test, documents.
pass("GET", "/plant/status"); pass("GET", "/plant/live"); pass("POST", "/plant/read", { adminOnly: true }); pass("POST", "/plant/check", { adminOnly: true });
pass("GET", "/telemetry/rules"); pass("PUT", "/telemetry/rules/:id", { adminOnly: true }); pass("DELETE", "/telemetry/rules/:id", { adminOnly: true });
pass("GET", "/field/weather"); pass("GET", "/field/checklists"); pass("PUT", "/field/checklists", { adminOnly: true }); pass("DELETE", "/field/checklists/:id", { adminOnly: true });
pass("POST", "/field/checklists/send"); pass("GET", "/field/runs"); pass("GET", "/field/photos");
pass("GET", "/maintenance/systems"); pass("POST", "/maintenance/test", { adminOnly: true }); pass("GET", "/maintenance/orders"); pass("POST", "/maintenance/orders"); pass("PATCH", "/maintenance/orders/:id"); pass("POST", "/maintenance/sync", { adminOnly: true });
pass("GET", "/safety/onsite"); pass("GET", "/safety/muster"); pass("POST", "/safety/muster", { adminOnly: true }); pass("POST", "/safety/muster/end", { adminOnly: true }); pass("POST", "/safety/muster/safe");
pass("GET", "/history"); pass("POST", "/history/test", { adminOnly: true }); pass("POST", "/knowledge/sync", { adminOnly: true }); pass("GET", "/incidents"); pass("POST", "/incidents");
pass("GET", "/workforce/status"); pass("GET", "/workforce/today"); pass("GET", "/workforce/events"); pass("POST", "/workforce/pull", { adminOnly: true });
pass("GET", "/channels/overview"); pass("POST", "/channels/sync", { adminOnly: true }); pass("PUT", "/channels/connectors/:id", { adminOnly: true }); pass("PUT", "/channels/routes", { adminOnly: true }); pass("DELETE", "/channels/routes/:id", { adminOnly: true });
pass("POST", "/channels/explain"); pass("POST", "/channels/ensure", { adminOnly: true }); pass("POST", "/channels/provision", { adminOnly: true });
pass("GET", "/workers/:id/identity"); pass("PUT", "/workers/:id/identity", { adminOnly: true }); pass("GET", "/workers/:id/reach");
pass("GET", "/voice/status");  
pass("GET", "/playbooks"); pass("POST", "/playbooks/:id/install", { adminOnly: true });
 pass("GET", "/quality/runs"); pass("GET", "/quality/runs/:id"); pass("POST", "/quality/runs", { adminOnly: true });
pass("GET", "/knowledge");  pass("POST", "/knowledge", { adminOnly: true }); pass("DELETE", "/knowledge/:id", { adminOnly: true });
// Raw bodies: audio in (voice turn), audio out (speech), files in (documents).
app.addContentTypeParser(/^(audio\/.*|video\/webm|application\/octet-stream)/, { parseAs: "buffer", bodyLimit: 25 * 1024 * 1024 }, (_req, body, done) => done(null, body));
const rawPass = (method, path, { adminOnly = false, timeout = 120000 } = {}) => app.route({
  method, url: `/api${path}`, preHandler: adminOnly ? admin : undefined,
  handler: async (req, reply) => {
    const qs = req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : "";
    const isBuf = Buffer.isBuffer(req.body);
    try {
      const r = await fetch(`${BRAIN_URL}/api${path}${qs}`, { method, signal: AbortSignal.timeout(timeout),
        headers: { ...headersFor(req), "content-type": isBuf ? (req.headers["content-type"] || "application/octet-stream") : "application/json", ...(req.headers["x-filename"] ? { "x-filename": req.headers["x-filename"] } : {}) },
        body: isBuf ? req.body : JSON.stringify(req.body ?? {}) });
      const type = r.headers.get("content-type") || "application/octet-stream";
      const buf = Buffer.from(await r.arrayBuffer());
      return reply.code(r.status).type(type).send(buf);
    } catch (e) { return reply.code(502).send({ error: e.message }); }
  }
});
rawPass("POST", "/voice/turn"); rawPass("POST", "/voice/speak"); rawPass("POST", "/voice/transcribe"); rawPass("POST", "/knowledge/file", { adminOnly: true });
pass("GET", "/desk/notes"); pass("POST", "/desk/report/:kind", { adminOnly: true });
pass("GET", "/proposals"); pass("GET", "/proposals/:id"); pass("POST", "/proposals/:id", { adminOnly: true }); pass("PUT", "/proposals", { adminOnly: true });
app.get("/api/proposal-card/:id", async (req, reply) => { try { return await proposalCard(req.params.id, req); } catch (e) { return reply.code(e.status ?? 502).send({ error: e.message }); } });
pass("GET", "/routines"); pass("POST", "/routines"); pass("PATCH", "/routines/:id"); pass("DELETE", "/routines/:id"); pass("POST", "/routines/:id/run");
pass("GET", "/memories"); pass("POST", "/memories"); pass("DELETE", "/memories/:id");
pass("GET", "/activity"); pass("GET", "/tools"); pass("GET", "/tool-groups");
pass("GET", "/settings", { adminOnly: true }); pass("PUT", "/settings/:section", { adminOnly: true }); pass("POST", "/settings/model/test", { adminOnly: true }); pass("POST", "/settings/model/models", { adminOnly: true }); pass("POST", "/settings/model/download", { adminOnly: true }); pass("GET", "/settings/model/download", { adminOnly: true }); pass("POST", "/code/try", { adminOnly: true });
pass("GET", "/skills"); pass("PUT", "/skills/:name", { adminOnly: true }); pass("DELETE", "/skills/:name", { adminOnly: true });
pass("GET", "/steps"); pass("PUT", "/steps/:id", { adminOnly: true }); pass("DELETE", "/steps/:id", { adminOnly: true }); pass("POST", "/steps/try", { adminOnly: true });
pass("GET", "/usage", { adminOnly: true });
pass("GET", "/users", { adminOnly: true }); pass("POST", "/users", { adminOnly: true }); pass("PATCH", "/users/:u", { adminOnly: true }); pass("DELETE", "/users/:u", { adminOnly: true });
pass("GET", "/contacts", { adminOnly: true }); pass("PATCH", "/contacts/:channel/:id", { adminOnly: true }); pass("DELETE", "/contacts/:channel/:id", { adminOnly: true });
pass("POST", "/channels/telegram/setup", { adminOnly: true });
pass("POST", "/connectors/reload", { adminOnly: true });
pass("POST", "/runs/:id/ack");
pass("GET", "/live/link", { adminOnly: true });
pass("GET", "/reviews"); pass("POST", "/reviews/:id"); pass("GET", "/models");
pass("GET", "/people"); pass("GET", "/people/meta"); pass("PUT", "/people/:id", { adminOnly: true }); pass("DELETE", "/people/:id", { adminOnly: true });
pass("POST", "/people/import", { adminOnly: true }); pass("POST", "/people/:id/contact");
pass("GET", "/integrations", { adminOnly: true }); pass("POST", "/integrations/test", { adminOnly: true });
pass("PUT", "/integrations/connectors/:id", { adminOnly: true }); pass("DELETE", "/integrations/connectors/:id", { adminOnly: true });
pass("POST", "/integrations/connectors/:id/signin", { adminOnly: true }); pass("POST", "/integrations/connectors/:id/signout", { adminOnly: true });

// Who this app is, for vendors that identify apps by a web address instead of a registered app ID
// (OAuth "client ID metadata document", used by ServiceNow, monday.com and others). Only useful when
// CHAT_PUBLIC_URL is an https:// address the vendor can reach.
app.get("/oauth/client.json", async (_req, reply) => {
  const base = String(process.env.CHAT_PUBLIC_URL || "http://localhost:3000").replace(/\/+$/, "");
  return reply.header("cache-control", "public, max-age=3600").send({
    client_id: `${base}/oauth/client.json`, client_name: "VariPhi AI Frontline Worker", client_uri: base,
    redirect_uris: [`${base}/oauth/callback`], grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"], token_endpoint_auth_method: "none"
  });
});

// Where a vendor sends the admin back after "Sign in with …". The engine swaps the code for tokens;
// this small page tells the Integrations screen and closes itself.
app.get("/oauth/callback", async (req, reply) => {
  const q = req.query ?? {};
  const s = readSession(req);
  const esc = (t) => String(t ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const page = (ok, title, text, extra = {}) => reply.type("text/html; charset=utf-8").header("cache-control", "no-store").send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>body{font:16px/1.5 system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#fff;color:#18181b}
main{max-width:440px;padding:32px;text-align:center}h1{font-size:22px;margin:0 0 8px}.ok{color:#2b8a3e}.bad{color:#c92a2a}p{color:#52525b}
@media(prefers-color-scheme:dark){body{background:#111113;color:#f4f4f5}p{color:#a1a1aa}}</style></head>
<body><main><h1 class="${ok ? "ok" : "bad"}">${esc(title)}</h1><p>${esc(text)}</p><p><a href="/">Back to the app</a></p></main>
<script>try{if(window.opener){window.opener.postMessage(${JSON.stringify({ type: "afw-signin", ok, text, ...extra }).replace(/</g, "\\u003c")}, location.origin);${ok ? "setTimeout(function(){window.close()},1200);" : ""}}}catch(e){}</script></body></html>`);
  if (LOGIN && (!s || s.r !== "admin")) return page(false, "Please sign in to the app first", "Sign in to the app as an admin, then press Sign in on the integration again.");
  req.session = s;
  try {
    const r = await brain("/api/integrations/oauth/callback", { method: "POST", req, timeout: 30000,
      body: { state: q.state, code: q.code, error: q.error, error_description: q.error_description } });
    return page(true, `Connected to ${r.name}`, r.error ? `Signed in, but connecting failed: ${r.error}` : `Signed in. Workers can use ${r.tools} tools from ${r.name}. You can close this window.`, { id: r.id });
  } catch (e) {
    return page(false, "Sign-in did not finish", e.message);
  }
});
pass("PUT", "/integrations/modules/:id", { adminOnly: true });
pass("GET", "/integrations/foundry", { adminOnly: true }); pass("PUT", "/integrations/foundry", { adminOnly: true }); pass("POST", "/integrations/foundry/test", { adminOnly: true });
pass("GET", "/integrations/viot", { adminOnly: true }); pass("PUT", "/integrations/viot", { adminOnly: true }); pass("POST", "/integrations/viot/test", { adminOnly: true });
pass("GET", "/integrations/vision-vms", { adminOnly: true }); pass("PUT", "/integrations/vision-vms", { adminOnly: true }); pass("POST", "/integrations/vision-vms/test", { adminOnly: true });
pass("GET", "/integrations/sumi", { adminOnly: true }); pass("PUT", "/integrations/sumi", { adminOnly: true }); pass("POST", "/integrations/sumi/test", { adminOnly: true }); pass("POST", "/integrations/sumi/webhook", { adminOnly: true }); pass("POST", "/integrations/sumi/call", { adminOnly: true });
pass("PUT", "/integrations/inboxes/:id", { adminOnly: true }); pass("DELETE", "/integrations/inboxes/:id", { adminOnly: true }); pass("POST", "/integrations/inboxes/test", { adminOnly: true }); pass("POST", "/live/link", { adminOnly: true });

// Files workers and workflows made in the platform sandbox (reports, charts, exports).
app.get("/api/sandbox-files/:session/:name", async (req, reply) => {
  try {
    const r = await fetch(`${BRAIN_URL}/api/sandbox-files/${encodeURIComponent(req.params.session)}/${encodeURIComponent(req.params.name)}`, { headers: headersFor(req), signal: AbortSignal.timeout(60000) });
    if (!r.ok) return reply.code(r.status).send(await r.json().catch(() => ({ error: "file not available" })));
    for (const h of ["content-type", "content-disposition"]) if (r.headers.get(h)) reply.header(h, r.headers.get(h));
    return reply.header("cache-control", "private, max-age=600").send(Buffer.from(await r.arrayBuffer()));
  } catch (e) { return reply.code(502).send({ error: e.message }); }
});
pass("GET", "/sandbox", { adminOnly: true });

// Camera still for a review (binary, so not through pass()).
app.get("/api/files/:id", async (req, reply) => {
  try {
    const q = new URLSearchParams(req.query).toString();
    const r = await fetch(`${BRAIN_URL}/api/files/${encodeURIComponent(req.params.id)}${q ? "?" + q : ""}`, { headers: headersFor(req), signal: AbortSignal.timeout(60000) });
    if (!r.ok) return reply.code(r.status).send(await r.json().catch(() => ({ error: "file not available" })));
    for (const h of ["content-type", "content-disposition"]) if (r.headers.get(h)) reply.header(h, r.headers.get(h));
    return reply.header("cache-control", "private, max-age=3600").send(Buffer.from(await r.arrayBuffer()));
  } catch (e) { return reply.code(502).send({ error: e.message }); }
});
// A photo from the floor (signed-in viewers only).
app.get("/field/photos/:id", async (req, reply) => {
  try {
    const r = await fetch(`${BRAIN_URL}/api/field/photos/${encodeURIComponent(req.params.id)}`, { headers: headersFor(req), signal: AbortSignal.timeout(15000) });
    if (!r.ok) return reply.code(r.status).send({ error: "no photo" });
    return reply.type(r.headers.get("content-type") ?? "image/jpeg").header("cache-control", "private, max-age=86400").send(Buffer.from(await r.arrayBuffer()));
  } catch (e) { return reply.code(502).send({ error: e.message }); }
});
// Webhooks from site systems (the brain checks each one's key): attendance, badge readers, location tags, safety devices.
const HOOKS = ["/hooks/attendance", "/hooks/access", "/hooks/location", "/hooks/safety-device"];
for (const path of HOOKS) app.post(path, async (req, reply) => {
  try {
    const csv = typeof req.body === "string";
    const r = await fetch(`${BRAIN_URL}${path}${req.query.key ? `?key=${encodeURIComponent(req.query.key)}` : ""}`, { method: "POST",
      headers: { "content-type": csv ? "text/csv" : "application/json", ...(req.headers["x-afw-key"] ? { "x-afw-key": String(req.headers["x-afw-key"]) } : {}) }, body: csv ? req.body : JSON.stringify(req.body ?? []), signal: AbortSignal.timeout(60000) });
    return reply.code(r.status).send(await r.json().catch(() => ({})));
  } catch { return reply.code(502).send({ error: "service not reachable" }); }
});
// Checklist links open on a phone without signing in: the unguessable link is the key, and it expires.
app.get("/f/:token", async (req, reply) => {
  try {
    const r = await fetch(`${BRAIN_URL}/f/${encodeURIComponent(req.params.token)}`, { signal: AbortSignal.timeout(15000) });
    return reply.code(r.status).type("text/html; charset=utf-8").header("cache-control", "no-store").header("x-robots-tag", "noindex").send(await r.text());
  } catch { return reply.code(502).type("text/plain").send("The checklist service is not reachable. Try again in a minute."); }
});
app.post("/f/:token", { bodyLimit: 12 * 1024 * 1024 }, async (req, reply) => {
  try {
    const r = await fetch(`${BRAIN_URL}/f/${encodeURIComponent(req.params.token)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(req.body ?? {}), signal: AbortSignal.timeout(60000) });
    return reply.code(r.status).send(await r.json().catch(() => ({ error: "Could not save. Try again." })));
  } catch { return reply.code(502).send({ error: "No connection to the server. Try again." }); }
});
app.get("/api/reviews/:id/image", async (req, reply) => {
  try {
    const r = await fetch(`${BRAIN_URL}/api/reviews/${encodeURIComponent(req.params.id)}/image`, { headers: headersFor(req), signal: AbortSignal.timeout(15000) });
    if (!r.ok) return reply.code(r.status).send({ error: "no image" });
    return reply.type(r.headers.get("content-type") ?? "image/jpeg").header("cache-control", "private, max-age=300").send(Buffer.from(await r.arrayBuffer()));
  } catch (e) { return reply.code(502).send({ error: e.message }); }
});

// ── Workflows (event log): read for everyone, save for admins ──
app.get("/api/workflows", wrapFlow(() => el("/api/workflows")));
app.get("/api/workflows/:id", wrapFlow((req) => el(`/api/workflows/${encodeURIComponent(req.params.id)}${req.query.version ? `?version=${Number(req.query.version)}` : ""}`)));
app.post("/api/workflows/validate", wrapFlow((req) => el("/api/workflows/validate", { method: "POST", body: req.body ?? {} })));
app.post("/api/workflows", { preHandler: admin }, wrapFlow((req) => el("/api/workflows", { method: "POST", body: { spec: req.body?.spec, note: req.body?.note, by: req.session.n || req.session.u } })));
app.get("/api/lanes", async () => ({ lanes: site.lanes ?? [], modules: (site.modules ?? []).map((m) => ({ id: m.id, name: m.name })), blocked: site.safety?.blocked_devices ?? [], allow_stop: site.safety?.allow_stop ?? [] }));
function wrapFlow(fn) { return async (req, reply) => { try { return await fn(req); } catch (e) { return reply.code(e.status ?? 502).send({ error: e.message }); } }; }

// ── Workers (records live in the event log; memory and routines in the engine) ──
const wrap = (fn) => async (req, reply) => { try { return await fn(req); } catch (e) { return reply.code(e.status ?? 502).send({ error: e.message }); } };
app.get("/api/workers", wrap(() => loadWorkers()));
app.post("/api/workers", { preHandler: admin }, wrap((req) => el("/api/workers", { method: "POST", body: req.body ?? {} })));
app.patch("/api/workers/:id", { preHandler: admin }, wrap((req) => el(`/api/workers/${encodeURIComponent(req.params.id)}`, { method: "PATCH", body: req.body ?? {} })));
app.delete("/api/workers/:id", { preHandler: admin }, wrap(async (req) => {
  const out = await el(`/api/workers/${encodeURIComponent(req.params.id)}`, { method: "DELETE" });
  const erased = await brain(`/api/workers/${encodeURIComponent(req.params.id)}/data`, { method: "DELETE", req }).catch(() => null);
  return { ...out, erased: erased?.erased ?? null };
}));
app.get("/api/workers/:id/instructions", async (req, reply) => {
  try { return reply.type("text/plain; charset=utf-8").send(await el(`/api/workers/${encodeURIComponent(req.params.id)}/instructions`)); }
  catch (e) { return reply.code(e.status ?? 502).send({ error: e.message }); }
});

registerControl(app, { site, el, brain, admin, EVENT_LOG_PUBLIC_URL: process.env.EVENT_LOG_PUBLIC_URL ?? "http://localhost:8080", BRAIN_PUBLIC_URL: process.env.BRAIN_PUBLIC_URL ?? "http://localhost:8070", CHAT_PUBLIC_URL: process.env.CHAT_PUBLIC_URL ?? "http://localhost:3000" });

// ── Get details: dashboards rendered by the event log ─────
app.get("/details/:page", async (req, reply) => {
  const page = String(req.params.page).replace(/[^a-z_]/g, "");
  const custom = (site.pages ?? {})[page];
  if (custom) return reply.redirect(custom);
  const qs = new URLSearchParams();
  if (req.query.event_id) qs.set("event_id", String(req.query.event_id));
  if (req.query.mode) qs.set("mode", String(req.query.mode));
  try {
    const j = await el(`/api/pages/${page}?${qs}`);
    return reply.type("text/html; charset=utf-8").header("cache-control", "no-store").send(j.html);
  } catch (e) {
    return reply.code(502).type("text/html").send(`<p style="font:18px sans-serif;padding:40px">Could not load this page (${e.message}).</p>`);
  }
});

app.listen({ host: process.env.HOST ?? "0.0.0.0", port: PORT });

/**
 * Chat front end for the AI Frontline Worker.
 * - Serves the chat UI (public/).
 * - Proxies chat to Rakazo's OpenAI-compatible API (key stays on the server).
 * - Turns event IDs and follow-up IDs in replies into cards with live data.
 * - /details/:page shows a dashboard page from the event log (Get details).
 */
import Fastify from "fastify";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, extname } from "node:path";
import { registerControl } from "./control.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 3000);
const SITE_CONFIG = process.env.SITE_CONFIG ?? join(here, "../../config/site.json");
const RAKAZO_API_URL = (process.env.RAKAZO_API_URL ?? "").replace(/\/$/, "");
const RAKAZO_API_KEY = process.env.RAKAZO_API_KEY ?? "";
const EVENT_LOG_URL = (process.env.EVENT_LOG_URL ?? "http://localhost:8080").replace(/\/$/, "");
const EVENT_LOG_TOKEN = process.env.EVENT_LOG_TOKEN ?? "";
const CHAT_TIMEOUT_MS = Number(process.env.CHAT_TIMEOUT_MS ?? 120000);
const MOCKS_URL = (process.env.MOCKS_URL ?? "http://localhost:8090").replace(/\/$/, "");
const EVENT_LOG_PUBLIC_URL = process.env.EVENT_LOG_PUBLIC_URL ?? "http://localhost:8080";

const site = existsSync(SITE_CONFIG) ? JSON.parse(readFileSync(SITE_CONFIG, "utf8")) : { workers: [] };
const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? "info" }, bodyLimit: 1024 * 1024 });

const el = async (path) => {
  const r = await fetch(EVENT_LOG_URL + path, { headers: EVENT_LOG_TOKEN ? { authorization: `Bearer ${EVENT_LOG_TOKEN}` } : {}, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`event log ${r.status}`);
  return r;
};

// ── Static UI ─────────────────────────────────────────────
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };
app.get("/", async (_q, reply) => reply.type(TYPES[".html"]).send(readFileSync(join(here, "public/index.html"))));
app.get("/static/:file", async (req, reply) => {
  const f = join(here, "public", String(req.params.file).replace(/[^a-z0-9._-]/gi, ""));
  if (!existsSync(f)) return reply.code(404).send("not found");
  return reply.type(TYPES[extname(f)] ?? "application/octet-stream").send(readFileSync(f));
});

/** Workers come from the event log (editable); config/site.json is only the fallback. */
async function loadWorkers() {
  try { return (await (await el("/api/workers")).json()).map((w) => ({ id: w.id, name: w.name, code: w.code, initials: w.initials, bot: w.bot, about: w.about, status: w.status, kind: w.kind, core: w.core })); }
  catch { return site.workers ?? []; }
}
app.get("/api/config", async () => ({
  product: site.product_name, company: site.company, site: site.site, theme: site.theme,
  workers: await loadWorkers(), pages: site.pages ?? {}, rakazo: !!RAKAZO_API_URL
}));
app.get("/healthz", async () => ({ ok: true, rakazo: !!RAKAZO_API_URL }));

registerControl(app, {
  site, EVENT_LOG_URL, EVENT_LOG_TOKEN, EVENT_LOG_PUBLIC_URL, MOCKS_URL, RAKAZO_API_URL,
  BRAIN_WEBHOOK_URL: process.env.BRAIN_WEBHOOK_URL ?? "", CHAT_PUBLIC_URL: process.env.CHAT_PUBLIC_URL ?? "http://localhost:3000"
});

// ── Chat ──────────────────────────────────────────────────
app.post("/api/chat", async (req, reply) => {
  const { worker, messages } = req.body ?? {};
  const w = (await loadWorkers()).find((x) => x.id === worker);
  if (!w) return reply.code(400).send({ error: "unknown worker" });
  if (!Array.isArray(messages) || !messages.length) return reply.code(400).send({ error: "messages required" });
  let text;
  if (!RAKAZO_API_URL) {
    text = await offlineReply(w, messages.at(-1)?.content ?? "");
  } else {
    try {
      const r = await fetch(`${RAKAZO_API_URL}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(RAKAZO_API_KEY ? { authorization: `Bearer ${RAKAZO_API_KEY}` } : {}) },
        body: JSON.stringify({ model: w.bot, messages: messages.slice(-30).map((m) => ({ role: m.role, content: String(m.content).slice(0, 8000) })), stream: false }),
        signal: AbortSignal.timeout(CHAT_TIMEOUT_MS)
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return reply.code(502).send({ error: j.error?.message ?? `worker returned ${r.status}` });
      text = j.choices?.[0]?.message?.content ?? "";
    } catch (e) {
      return reply.code(502).send({ error: `could not reach the worker: ${e.message}` });
    }
  }
  return { text, cards: await cardsFor(text) };
});

/** Cards: explicit ```afw-card {json}``` blocks, plus any EV-/FU- ids the reply mentions. */
async function cardsFor(text) {
  const cards = [];
  for (const m of text.matchAll(/```afw-card\s*([\s\S]*?)```/g)) { try { cards.push(JSON.parse(m[1])); } catch { /* ignore bad block */ } }
  const evs = [...new Set(text.match(/EV-\d{8}-\d{4}/g) ?? [])].slice(0, 3);
  for (const id of evs) { try { cards.push(jobCard(await (await el(`/api/runs/${id}`)).json())); } catch { /* not found */ } }
  const fus = [...new Set(text.match(/FU-\d{4}/g) ?? [])].slice(0, 3);
  for (const id of fus) { try { cards.push(followUpCard(await (await el(`/api/followups/${id}`)).json())); } catch { /* not found */ } }
  return cards;
}

function jobCard(run) {
  const steps = run.spec.steps.map((s) => ({ name: s.name ?? s.id, status: run.state[s.id]?.status ?? "pending", new: !!(s.new_in && s.new_in === run.version) }));
  const waiting = steps.find((s) => s.status === "running" || s.status === "waiting");
  return {
    kind: "job", label: run.closed ? "Job closed" : "Live job", ref: run.event_id, title: run.name,
    subtitle: `${run.workflow_id} v${run.version}${run.zone ? " · zone " + run.zone : ""}`,
    steps, note: waiting ? `Now: ${waiting.name}` : null,
    actions: run.closed ? [] : [{ label: "Acknowledge", prompt: `Acknowledge ${run.event_id}`, style: "primary" }, { label: "Close job", prompt: `Close job ${run.event_id} with proof` }],
    details: { page: "control_room", event_id: run.event_id }
  };
}
function followUpCard(f) {
  return {
    kind: "followup", label: `Follow-up · ${f.status}`, ref: f.followup_id,
    title: `${f.person}${f.role ? " · " + f.role.replace(/_/g, " ") : ""}`, subtitle: f.reason,
    lines: (f.log ?? []).slice(-3).map((l) => [`${new Date(l.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · ${l.channel}`, l.summary ?? l.outcome]),
    note: f.status === "resolved" ? "Resolved" : `Try ${f.tries}/${f.max_tries} · next ${new Date(f.next_try_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`,
    details: { page: "followups" }
  };
}

/** Without Rakazo: still useful for testing the screens. */
async function offlineReply(w, text) {
  const t = text.toLowerCase();
  try {
    if (/job|open|today|live|status/.test(t)) {
      const runs = await (await el(`/api/runs?limit=3`)).json();
      if (runs.length) return `The worker engine is not connected yet, so here is the event log directly. Latest job: ${runs[0].event_id} (${runs[0].name}).`;
    }
    if (/follow/.test(t)) {
      const f = await (await el(`/api/followups`)).json();
      if (f.length) return `The worker engine is not connected yet. Latest follow-up: ${f[0].followup_id}.`;
    }
  } catch { /* event log down */ }
  return `${w.name} is not connected yet. Set RAKAZO_API_URL and RAKAZO_API_KEY in .env, then restart chat-web. You can still open the dashboards from the left.`;
}

// ── Get details ───────────────────────────────────────────
app.get("/details/:page", async (req, reply) => {
  const page = String(req.params.page).replace(/[^a-z_]/g, "");
  const custom = (site.pages ?? {})[page];
  if (custom) return reply.redirect(custom);
  const qs = new URLSearchParams();
  if (req.query.event_id) qs.set("event_id", String(req.query.event_id));
  if (req.query.mode) qs.set("mode", String(req.query.mode));
  try {
    const r = await el(`/api/pages/${page}?${qs}`);
    const j = await r.json();
    return reply.type("text/html; charset=utf-8").header("cache-control", "no-store").send(j.html);
  } catch (e) {
    return reply.code(502).type("text/html").send(`<p style="font:18px sans-serif;padding:40px">Could not load this page from the event log (${e.message}).</p>`);
  }
});

app.listen({ host: process.env.HOST ?? "0.0.0.0", port: PORT });

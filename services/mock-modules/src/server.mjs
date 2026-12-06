/**
 * Mock enterprise modules for building and rehearsing without the real systems:
 * VMS, Home Assistant, asset telemetry, ERP, People, Sumi and model training.
 * Open http://localhost:8090 for a control panel (fire alerts, switch modules off).
 */
import Fastify from "fastify";
import { createHmac, randomUUID } from "node:crypto";
import { SPECS } from "./specs.mjs";
import { readFileSync } from "node:fs";

// Sample camera stills (JPEG, so vision models can look at them).
const STILL = Object.fromEntries(["conveyor-person", "conveyor-clear", "yard-person"].map((n) => [n, readFileSync(new URL(`./assets/${n}.jpg`, import.meta.url))]));
const stillFor = new Map();
const pickStill = (camera, zone) => /yard/.test(zone ?? "") || /^(6|7)$/.test(String(camera ?? "")) ? "yard-person" : /^(12)$/.test(String(camera ?? "")) ? "conveyor-clear" : "conveyor-person";

const PORT = Number(process.env.PORT ?? 8090);
const ALERT_TARGET_URL = process.env.ALERT_TARGET_URL ?? "";
const ALERT_SECRET = process.env.ALERT_SECRET ?? "";
const SIG_HEADER = process.env.WEBHOOK_SIGNATURE_HEADER ?? "X-Signature-256";
const SIG_PREFIX = process.env.WEBHOOK_SIGNATURE_PREFIX ?? "sha256=";
const EVENT_LOG_URL = process.env.EVENT_LOG_URL ?? "http://localhost:8080";
const EVENT_LOG_TOKEN = process.env.EVENT_LOG_TOKEN ?? "";
const SUMI_CALLBACK_URL = process.env.SUMI_CALLBACK_URL || `${EVENT_LOG_URL}/api/sumi/callback`;
const SUMI_DELAY_MS = Number(process.env.MOCK_SUMI_DELAY_MS ?? 4000);

const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? "info" } });
const down = new Set();
const log = [];
const note = (module, action, detail) => { log.unshift({ at: new Date().toISOString(), module, action, detail }); log.length = Math.min(log.length, 200); };
const id = (p) => `${p}-${Math.floor(10000 + Math.random() * 89999)}`;

// ── Shared ────────────────────────────────────────────────
const MODULES = { vms: "vms", ha: "home_assistant", telemetry: "telemetry", erp: "erp", people: "people", sumi: "sumi", training: "training" };
app.addHook("onRequest", async (req, reply) => {
  const prefix = req.url.split("/")[1];
  if (MODULES[prefix] && down.has(MODULES[prefix])) return reply.code(503).send({ error: `${MODULES[prefix]} is switched off in the mock control panel` });
});
for (const [prefix, mod] of Object.entries(MODULES)) {
  app.get(`/${prefix}/health`, async () => ({ ok: true, module: mod }));
  if (SPECS[mod]) app.get(`/${prefix}/openapi.json`, async (req) => ({ ...SPECS[mod], servers: [{ url: `${req.protocol}://${req.headers.host}/${prefix}` }] }));
}
app.post("/admin/down/:module", async (req) => { down.add(req.params.module); note("admin", "down", req.params.module); return { down: [...down] }; });
app.post("/admin/up/:module", async (req) => { down.delete(req.params.module); note("admin", "up", req.params.module); return { down: [...down] }; });
app.get("/admin/log", async () => log);
app.get("/admin/status", async () => ({ down: [...down], alert_target: !!ALERT_TARGET_URL }));

async function post(url, payload, secret, headers = {}) {
  if (!url) return { sent: false, error: "no target URL configured" };
  const body = JSON.stringify(payload);
  const h = { "content-type": "application/json", ...headers };
  if (secret) h[SIG_HEADER] = SIG_PREFIX + createHmac("sha256", secret).update(body).digest("hex");
  try { const r = await fetch(url, { method: "POST", headers: h, body, signal: AbortSignal.timeout(5000) }); return { sent: r.ok, status: r.status }; }
  catch (e) { return { sent: false, error: e.message }; }
}

// ── VMS ───────────────────────────────────────────────────
const cameras = [
  { id: "14", name: "Conveyor 2 – tail end", zone: "conveyor-2", status: "online" },
  { id: "15", name: "Conveyor 1 – head end", zone: "conveyor-1", status: "online" },
  { id: "6", name: "Yard – north", zone: "yard", status: "online" },
  { id: "22", name: "Substation gate", zone: "substation", status: "online" }
];
const alerts = [];
const ALERT_KINDS = {
  "conveyor": { alert: "person_in_zone", zone: "conveyor-2", camera: "14", text: "Person in conveyor 2 danger zone" },
  "lone-worker": { alert: "no_motion", zone: "yard", camera: "6", text: "No motion for 5 min in the yard", for_s: 300 },
  "permit": { alert: "person_in_restricted_zone", zone: "substation", camera: "22", text: "Person entered the substation" },
  "conveyor-1": { alert: "person_in_zone", zone: "conveyor-1", camera: "15", text: "Person near conveyor 1" }
};
app.get("/vms/cameras", async () => cameras);
app.get("/vms/alerts", async (req) => alerts.filter((a) => !req.query.zone || a.zone === req.query.zone).slice(0, 50));
app.post("/vms/alerts/simulate", async (req) => {
  const kind = ALERT_KINDS[req.body?.kind ?? "conveyor"] ?? ALERT_KINDS.conveyor;
  const a = { id: randomUUID(), module: "vms", ...kind, confidence: req.body?.confidence ?? 0.94, snapshot_id: id("snap"), at: new Date().toISOString(), ...(req.body?.override ?? {}) };
  stillFor.set(a.snapshot_id, pickStill(a.camera, a.zone));
  alerts.unshift(a);
  const delivered = await post(ALERT_TARGET_URL, { type: "vms_alert", ...a }, ALERT_SECRET);
  note("vms", "alert", `${a.text} → ${delivered.sent ? "sent to brain" : delivered.error ?? delivered.status}`);
  return { alert: a, delivered };
});
app.post("/vms/snapshot", async (req) => { const sid = id("snap"); stillFor.set(sid, pickStill(req.body?.camera, req.body?.zone)); note("vms", "snapshot", `cam ${req.body?.camera}`); return { snapshot_id: sid, camera: req.body?.camera, url: `/vms/snapshots/${sid}.jpg`, media_type: "image/jpeg", at: new Date().toISOString() }; });
app.get("/vms/snapshots/:sid", async (req, reply) => reply.type("image/jpeg").send(STILL[stillFor.get(String(req.params.sid).replace(/\.(jpg|svg)$/, "")) ?? "conveyor-person"]));
app.post("/vms/pa/announce", async (req) => { note("vms", "announce", `${req.body?.device}: "${req.body?.text}" (${req.body?.language ?? "en"})`); return { ok: true, device: req.body?.device, played_at: new Date().toISOString(), duration_s: 6 }; });
app.post("/vms/siren", async (req) => { note("vms", "siren", `${req.body?.device} ${req.body?.duration_s ?? 60} s`); return { ok: true, device: req.body?.device, state: "on" }; });
app.post("/vms/gate", async (req) => { note("vms", "gate", `${req.body?.device} ${req.body?.action}`); return { ok: true, device: req.body?.device, state: req.body?.action === "open" ? "open" : "closed" }; });

// ── Home Assistant (same shape as its REST API) ────────────
const ha = new Map(Object.entries({
  "siren.conveyor_2": "off", "beacon.conveyor_2": "off", "beacon.yard": "off", "light.yard": "on", "switch.fan_substation": "on"
}));
app.get("/ha/api/", async () => ({ message: "API running." }));
app.get("/ha/api/states", async () => [...ha].map(([entity_id, state]) => ({ entity_id, state, last_changed: new Date().toISOString() })));
app.get("/ha/api/states/:entity_id", async (req, reply) => ha.has(req.params.entity_id) ? { entity_id: req.params.entity_id, state: ha.get(req.params.entity_id) } : reply.code(404).send({ message: "Entity not found." }));
app.post("/ha/api/services/:domain/:service", async (req) => {
  const e = req.body?.entity_id;
  const state = req.params.service === "turn_on" ? "on" : req.params.service === "turn_off" ? "off" : (ha.get(e) ?? "unknown");
  ha.set(e, state);
  note("home_assistant", `${req.params.domain}.${req.params.service}`, e);
  if (state === "on" && req.body?.duration_s) setTimeout(() => ha.set(e, "off"), req.body.duration_s * 1000);
  return [{ entity_id: e, state }];
});

// ── Asset telemetry ───────────────────────────────────────
app.post("/telemetry/simulate", async (req) => {
  const b = { asset: "conveyor_2", metric: "motor_temp_c", start: 70, end: 92, steps: 12, interval_ms: 1000, ...(req.body ?? {}) };
  note("telemetry", "simulate", `${b.asset} ${b.metric} ${b.start}→${b.end}`);
  (async () => {
    for (let i = 0; i <= b.steps; i++) {
      const value = Math.round((b.start + (b.end - b.start) * i / b.steps) * 10) / 10;
      await post(`${EVENT_LOG_URL}/api/telemetry/ingest`, { asset: b.asset, metric: b.metric, value }, "", EVENT_LOG_TOKEN ? { authorization: `Bearer ${EVENT_LOG_TOKEN}` } : {});
      await new Promise((r) => setTimeout(r, b.interval_ms));
    }
  })();
  return { started: true, ...b };
});

// ── ERP ───────────────────────────────────────────────────
const permits = [
  { id: "PRM-2231", person: "Suresh P.", zone: "substation", valid_from: "2026-12-01T06:00:00Z", valid_to: "2026-12-04T18:00:00Z" },
  { id: "PRM-2240", person: "Anil M.", zone: "substation", valid_from: "2026-12-01T06:00:00Z", valid_to: "2027-01-31T18:00:00Z" }
];
const workOrders = new Map();
app.get("/erp/permits", async (req) => permits
  .filter((p) => (!req.query.person || p.person.toLowerCase().includes(String(req.query.person).toLowerCase())) && (!req.query.zone || p.zone === req.query.zone))
  .map((p) => ({ ...p, valid_now: Date.now() >= Date.parse(p.valid_from) && Date.now() <= Date.parse(p.valid_to) })));
app.get("/erp/permits/:id", async (req, reply) => permits.find((p) => p.id === req.params.id) ?? reply.code(404).send({ error: "not found" }));
app.get("/erp/work-orders", async (req) => [...workOrders.values()].filter((w) => !req.query.status || w.status === req.query.status));
app.post("/erp/work-orders", async (req) => {
  const w = { id: id("WO"), status: "open", kind: "work_order", created_at: new Date().toISOString(), ...(req.body ?? {}) };
  workOrders.set(w.id, w); note("erp", "work_order", `${w.id} ${w.title ?? ""}`); return w;
});
app.get("/erp/work-orders/:id", async (req, reply) => workOrders.get(req.params.id) ?? reply.code(404).send({ error: "not found" }));
app.post("/erp/work-orders/:id/close", async (req, reply) => {
  const w = workOrders.get(req.params.id); if (!w) return reply.code(404).send({ error: "not found" });
  Object.assign(w, { status: "closed", closed_at: new Date().toISOString(), note: req.body?.note, proof_ref: req.body?.proof_ref });
  note("erp", "close", w.id); return w;
});
app.get("/erp/roster", async () => people);

// ── People ────────────────────────────────────────────────
const people = [
  { id: "ravi", name: "Ravi K.", role: "supervisor", zone: "conveyor-2", language: "hi", phone: "+91-90000-00001" },
  { id: "meena", name: "Meena S.", role: "shift_in_charge", zone: "conveyor-2", language: "hi", phone: "+91-90000-00002" },
  { id: "imran", name: "Imran A.", role: "maintenance", zone: "conveyor-2", language: "hi", phone: "+91-90000-00003" },
  { id: "kiran", name: "Kiran P.", role: "worker", zone: "yard", language: "gu", phone: "+91-90000-00004" },
  { id: "dev", name: "Dev R.", role: "worker", zone: "yard", language: "hi", phone: "+91-90000-00005" },
  { id: "asha", name: "Asha N.", role: "area_in_charge", zone: "substation", language: "en", phone: "+91-90000-00006" },
  { id: "ops-head", name: "Operations head", role: "ops_head", zone: "all", language: "en", phone: "+91-90000-00007" }
];
const jobs = new Map();
app.get("/people/shift", async (req) => people.filter((p) => (!req.query.zone || p.zone === req.query.zone || p.zone === "all") && (!req.query.role || p.role === req.query.role)));
app.post("/people/assign", async (req) => {
  const j = { id: id("JOB"), status: "sent", created_at: new Date().toISOString(), ...(req.body ?? {}) };
  jobs.set(j.id, j); note("people", "assign", `${j.id} → ${j.to}: ${j.task}`); return j;
});
app.get("/people/jobs", async (req) => [...jobs.values()].filter((j) => !req.query.event_id || j.event_id === req.query.event_id));
app.post("/people/jobs/:id/ack", async (req, reply) => {
  const j = jobs.get(req.params.id); if (!j) return reply.code(404).send({ error: "not found" });
  Object.assign(j, { status: "acknowledged", acknowledged_by: req.body?.by ?? j.to, acknowledged_at: new Date().toISOString() });
  note("people", "ack", j.id); return j;
});

// ── Sumi ──────────────────────────────────────────────────
const convos = new Map();
const SCRIPT = {
  whatsapp: { outcome: "no_reply", summary: "Delivered · no reply yet" },
  call: { outcome: "answered", summary: "Answered · \"Belt stopped by the fitter, area cleared, I will close the work order.\"" },
  email: { outcome: "sent", summary: "Email delivered" }
};
function sumi(channel) {
  return async (req) => {
    const c = { id: id("SUMI"), channel, status: "queued", ...(req.body ?? {}), created_at: new Date().toISOString() };
    convos.set(c.id, c); note("sumi", channel, `${c.to}: ${c.message}`);
    setTimeout(async () => {
      const r = { ...SCRIPT[channel], ...(req.body?.mock_result ?? {}) };
      Object.assign(c, { status: "finished", ...r });
      const res = await post(SUMI_CALLBACK_URL, { conversation_id: c.id, channel, to: c.to, language: c.language, followup_id: c.followup_id, event_id: c.event_id, outcome: r.outcome, summary: r.summary }, "", EVENT_LOG_TOKEN ? { authorization: `Bearer ${EVENT_LOG_TOKEN}` } : {});
      note("sumi", "callback", `${c.id} ${r.outcome} → ${res.sent ? "delivered" : res.error ?? res.status}`);
    }, SUMI_DELAY_MS);
    return { conversation_id: c.id, status: "queued", result_in_ms: SUMI_DELAY_MS };
  };
}
app.post("/sumi/call", sumi("call"));
app.post("/sumi/whatsapp", sumi("whatsapp"));
app.post("/sumi/email", sumi("email"));
app.get("/sumi/conversations/:id", async (req, reply) => convos.get(req.params.id) ?? reply.code(404).send({ error: "not found" }));

// ── Model training ────────────────────────────────────────
app.get("/training/models", async () => [
  { id: "person-in-zone", version: "2026.11", score: 0.94 }, { id: "no-motion", version: "2026.10", score: 0.89 }, { id: "ppe", version: "2026.09", score: 0.91 }
]);
// Second-opinion check: the sample model gets a little better with each piece of feedback.
const feedback = [];
app.post("/training/check", async (req) => {
  const b = req.body ?? {};
  const learned = Math.min(0.08, feedback.filter((f) => f.model === (b.model ?? "person-in-zone")).length * 0.004);
  const score = Number(b.score ?? Math.min(0.99, 0.62 + Math.random() * 0.36 + learned).toFixed(2));
  note("training", "check", `${b.model ?? "model"} on ${b.event_id ?? "?"}: ${score}`);
  return { model: b.model ?? "person-in-zone", version: "2026.11", score, checked_at: new Date().toISOString() };
});
app.post("/training/feedback", async (req) => {
  const f = { id: id("FB"), at: new Date().toISOString(), ...(req.body ?? {}) };
  feedback.push(f);
  note("training", "feedback", `${f.model}: ${f.verdict}${f.note ? " · " + f.note : ""}`);
  return { feedback_id: f.id, queued_for_training: true, dataset_size: feedback.filter((x) => x.model === f.model).length };
});
app.post("/training/clips", async (req) => { const c = { id: id("CLIP"), status: "queued_for_review", ...(req.body ?? {}) }; note("training", "clip", c.reason ?? ""); return c; });

// ── Control panel ─────────────────────────────────────────
app.get("/", async (_req, reply) => reply.type("text/html").send(`<!doctype html><html><head><meta charset="utf-8"><title>Mock modules</title>
<style>body{font:16px/1.5 Inter,system-ui,sans-serif;margin:32px;color:#1C1B19;background:#FCFCFA}h1{font-size:26px}button{font:600 15px Inter,sans-serif;height:42px;padding:0 16px;border-radius:10px;border:1px solid #D6D3CC;background:#fff;cursor:pointer;margin:4px}button.p{background:#D9481F;color:#fff;border-color:#D9481F}section{background:#fff;border:1px solid #ECEAE5;border-radius:14px;padding:16px 20px;margin:16px 0}code{font-family:ui-monospace,monospace;font-size:14px}#log div{border-bottom:1px solid #F0EEEA;padding:4px 0;font-size:14px}</style></head><body>
<h1>Mock modules · rehearsal panel</h1>
<section><b>Fire an alert</b> (sent to <code>${ALERT_TARGET_URL || "ALERT_TARGET_URL not set"}</code>)<br>
<button class="p" onclick="go('/vms/alerts/simulate',{kind:'conveyor'})">Person in conveyor zone</button>
<button class="p" onclick="go('/vms/alerts/simulate',{kind:'conveyor',confidence:0.6})">Conveyor · low confidence</button>
<button class="p" onclick="go('/vms/alerts/simulate',{kind:'lone-worker'})">Lone worker not moving</button>
<button class="p" onclick="go('/vms/alerts/simulate',{kind:'permit'})">Restricted zone</button>
<button onclick="go('/telemetry/simulate',{})">Motor heating up (telemetry)</button></section>
<section><b>Switch a module off</b> (the Modules page should turn red)<br>${Object.values(MODULES).map((m) => `<button onclick="go('/admin/down/${m}')">${m} off</button><button onclick="go('/admin/up/${m}')">on</button>`).join(" ")}</section>
<section><b>What the modules were asked to do</b><div id="log"></div></section>
<script>async function go(u,b){const r=await fetch(u,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b||{})});load();}
async function load(){const l=await (await fetch('/admin/log')).json();document.getElementById('log').innerHTML=l.map(x=>'<div>'+new Date(x.at).toLocaleTimeString()+' · <b>'+x.module+'</b> '+x.action+' · '+String(x.detail).replace(/</g,'&lt;')+'</div>').join('')}
load();setInterval(load,2000)</script></body></html>`));

app.listen({ host: process.env.HOST ?? "0.0.0.0", port: PORT });

/**
 * On-prem smoke test. Runs INSIDE the compose network (see onprem-check.sh).
 * Uses only Node's built-in fetch: no packages, no internet.
 */
const EL = process.env.EL ?? "http://event-log:8080";
const CHAT = process.env.CHAT ?? "http://chat-web:3000";
const MOCKS = process.env.MOCKS ?? "http://mocks:8090";
const KEY = process.env.KEY ?? "";
const EXPECT_NO_INTERNET = process.env.EXPECT_NO_INTERNET === "1";
let pass = 0, fail = 0;
const ok = (name, cond, detail = "") => { cond ? pass++ : fail++; console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`); };
const H = { "content-type": "application/json", authorization: `Bearer ${KEY}` };
const get = async (u, h = H) => { const r = await fetch(u, { headers: h, signal: AbortSignal.timeout(10000) }); return { s: r.status, t: await r.text() }; };
const post = async (u, b, h = H) => { const r = await fetch(u, { method: "POST", headers: h, body: JSON.stringify(b), signal: AbortSignal.timeout(10000) }); return { s: r.status, t: await r.text() }; };
const j = (r) => { try { return JSON.parse(r.t); } catch { return null; } };

// 1. No internet from inside the stack
for (const host of ["https://registry.npmjs.org", "https://github.com", "https://api.openai.com", "https://fonts.googleapis.com"]) {
  let reached = false;
  try { await fetch(host, { signal: AbortSignal.timeout(5000) }); reached = true; } catch { /* blocked */ }
  if (EXPECT_NO_INTERNET) ok(`internet blocked: ${host}`, !reached);
  else console.log(`INFO  ${host} ${reached ? "is reachable (not an air-gapped network)" : "not reachable"}`);
}

// 2. Event log basics and auth
ok("event log is up", (await get(`${EL}/healthz`, {})).s === 200);
ok("API refuses calls without a key", (await get(`${EL}/api/workflows`, {})).s === 401);
const wf = j(await get(`${EL}/api/workflows`)) ?? [];
ok("workflows loaded from the repo", wf.length >= 4, wf.map((w) => `${w.workflow_id} v${w.version}`).join(", "));
ok("OpenAPI served locally", j(await get(`${EL}/openapi.json`, {}))?.openapi === "3.1.0");

// 3. A full job, both safety rules
const start = j(await post(`${EL}/api/runs`, { trigger: { module: "vms", alert: "person_in_zone", zone: "conveyor-2", camera: "14" } }));
ok("job started", !!start?.event_id, start?.event_id);
const id = start?.event_id;
const step = async (b) => j(await post(`${EL}/api/runs/${id}/steps`, b));
await step({ step_id: "verify", status: "done", confidence: 0.94 });
await step({ step_id: "siren", status: "done" });
await step({ step_id: "whatsapp", status: "done" });
await step({ step_id: "announce", status: "done" });
await step({ step_id: "ack", status: "done", outcome: "timeout" });
const esc = await step({ step_id: "escalate", status: "done" });
ok("conveyor stop is locked for every worker", esc?.blocked?.[0]?.step_id === "stop");
const refused = await post(`${EL}/api/runs/${id}/steps`, { step_id: "assign", status: "done", device: "conveyor.conveyor_2.stop" });
ok("asking for a blocked device directly is refused", refused.s === 403);
await step({ step_id: "assign", status: "done", actor: "person:ravi" });
await step({ step_id: "record", status: "done", result: "WO-1" });
const closed = await step({ step_id: "close", status: "done", proof_ref: "snap-1" });
ok("job closes with proof", closed?.closed === true);

// 4. Pages: self-contained, nothing loaded from outside
for (const p of ["control_room", "history", "insights", "modules", "followups"]) {
  const r = j(await get(`${EL}/api/pages/${p}${p === "control_room" ? "?event_id=" + id : ""}`));
  const ext = (r?.html.match(/(src|href)\s*=\s*["']https?:\/\/[^"']+/gi) ?? []).concat(r?.html.match(/url\(\s*["']?https?:/gi) ?? [], r?.html.match(/@import/gi) ?? []);
  ok(`page ${p}: no external files, ${Math.round((r?.bytes ?? 0) / 1024)} KB`, !!r && ext.length === 0 && r.bytes < 60 * 1024, ext.join(" "));
}

// 5. MCP over plain JSON-RPC
const mh = { ...H, accept: "application/json, text/event-stream" };
const init = j(await post(`${EL}/mcp`, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "onprem-check", version: "1" } } }, mh));
ok("MCP server answers", !!init?.result?.serverInfo, init?.result?.serverInfo?.name);
const tools = j(await post(`${EL}/mcp`, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }, mh));
ok("MCP tools listed", (tools?.result?.tools?.length ?? 0) >= 17, `${tools?.result?.tools?.length} tools`);

// 6. Follow-ups and telemetry rules
const fu = j(await post(`${EL}/api/followups`, { person: "Ravi K.", reason: "on-prem check", cadence_s: 0 }));
ok("follow-up created", !!fu?.followup_id, fu?.followup_id);
const tel = j(await post(`${EL}/api/telemetry/ingest`, [{ asset: "conveyor_2", metric: "state", value: "running" }, { asset: "conveyor_2", metric: "state", value: "stopped" }]));
ok("telemetry rule fires locally", tel?.transitions?.some((t) => t.phase === "open"));

// 7. Chat app and Get details
ok("chat app is up", (await get(`${CHAT}/healthz`, {})).s === 200);
const cfg = j(await get(`${CHAT}/api/config`, {}));
ok("chat app reads site config", !!cfg?.workers?.length, `${cfg?.workers?.length} workers`);
const det = await get(`${CHAT}/details/control_room?event_id=${id}`, {});
ok("Get details opens the Control room", det.s === 200 && det.t.includes('id="afw-data"'));
const ui = await get(`${CHAT}/`, {});
ok("chat UI loads nothing from outside", !/(src|href)=["']https?:\/\//i.test(ui.t));

// 8. Modules (mocks, if running)
try {
  const m = await get(`${MOCKS}/vms/health`, {});
  ok("mock modules are up", m.s === 200);
  const mods = j(await get(`${EL}/api/modules`)) ?? [];
  ok("module health checked", mods.some((x) => x.ok !== null), mods.map((x) => `${x.id}:${x.ok}`).join(" "));
} catch { console.log("INFO  mock modules not running (fine on a site with real modules)"); }

console.log(`\n${fail ? "NOT READY" : "READY"} — ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

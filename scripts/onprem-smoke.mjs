/**
 * On-prem smoke test. Runs INSIDE the compose network (see onprem-check.sh).
 * Uses only Node's built-in fetch: no packages, no internet.
 */
const EL = process.env.EL ?? "http://event-log:8080";
const CHAT = process.env.CHAT ?? "http://chat-web:3000";
const MOCKS = process.env.MOCKS ?? "http://mocks:8090";
const BRAIN = process.env.BRAIN ?? "http://brain:8070";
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
const state = j(await get(`${CHAT}/api/auth/state`, {}));
ok("chat app reaches the worker engine for sign-in", state?.engine === true);
ok("chat app needs sign-in", state?.login === false || (await get(`${CHAT}/api/config`, {})).s === 401);
const login = await get(`${CHAT}/login`, {});
ok("sign-in page loads nothing from outside", login.s === 200 && !/(src|href)=["']https?:\/\//i.test(login.t));

// 8. Modules (mocks, if running)
try {
  const m = await get(`${MOCKS}/vms/health`, {});
  ok("mock modules are up", m.s === 200);
  const mods = j(await get(`${EL}/api/modules`)) ?? [];
  ok("module health checked", mods.some((x) => x.ok !== null), mods.map((x) => `${x.id}:${x.ok}`).join(" "));
} catch { console.log("INFO  mock modules not running (fine on a site with real modules)"); }

// 9. Worker engine: alert → workflow through the modules, chat API, MCP
ok("worker engine is up", (await get(`${BRAIN}/healthz`, {})).s === 200);
const bs = j(await get(`${BRAIN}/api/brain/status`));
ok("engine loaded its tools", (bs?.tools ?? 0) >= 30, `${bs?.tools} tools · model ${bs?.model?.provider}/${bs?.model?.model ?? "-"}`);
const al = j(await post(`${BRAIN}/api/alerts`, { type: "vms_alert", module: "vms", alert: "person_in_zone", zone: "conveyor-2", camera: "14", confidence: 0.95, text: "on-prem check" }));
ok("engine starts the workflow for an alert", !!al?.event_id, al?.event_id);
if (al?.event_id) {
  let run = null;
  for (let i = 0; i < 20; i++) { await new Promise((r) => setTimeout(r, 1000)); run = j(await get(`${EL}/api/runs/${al.event_id}`)); if (run?.state?.siren?.status === "done") break; }
  ok("engine sounded the siren through the module", run?.state?.siren?.status === "done", run?.state?.siren?.status);
  await post(`${BRAIN}/api/runs/${al.event_id}/ack`, { by: "onprem-check" });
}
// 10. Code sandbox on the platform: workflow code nodes and reports run on site
ok("code sandbox is up", j(await get(`${BRAIN}/api/sandbox`))?.ok === true);
const code = j(await post(`${BRAIN}/api/code/try`, { code: "'above' if value('t1') + value('t2') > vars['limit'] else 'below'", steps: { t1: { value: 85 }, t2: { value: 90 } }, vars: { limit: 150 } }));
ok("workflow code node runs on the platform", code?.value === "above", code?.error ?? code?.value);
const chat = await post(`${BRAIN}/v1/chat/completions`, { model: "worker/brain", messages: [{ role: "user", content: "enterprise status" }] });
ok("workers answer on the chat API", chat.s === 200, (j(chat)?.choices?.[0]?.message?.content ?? "").slice(0, 60).replace(/\n/g, " "));
const bm = j(await post(`${BRAIN}/mcp`, { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }, mh));
ok("workers MCP lists ask_worker", (bm?.result?.tools ?? []).some((t) => t.name === "ask_worker"));

console.log(`\n${fail ? "NOT READY" : "READY"} — ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

/** Runs against a real Postgres: TEST_DATABASE_URL (a throwaway database; tables are wiped). */
const DB = process.env.TEST_DATABASE_URL;
const KEY = "test-write-key-0123456789";
const READ = "test-read-key-0123456789";
process.env.API_KEYS = `engine:${KEY}:write,screen:${READ}:read`;
process.env.SITE_CONFIG = new URL("./site.json", import.meta.url).pathname; // test example site
process.env.WORKFLOWS_DIR = new URL("./workflows/", import.meta.url).pathname; // test examples, not shipped

describe.skipIf(!DB)("event-log API (Postgres)", () => {
  let app: any, base = "";
  const call = async (method: string, path: string, body?: unknown, key = KEY) => {
    const r = await fetch(base + path, { method, headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => null) };
  };

  beforeAll(async () => {
    const pg = (await import("pg")).default;
    const c = new pg.Client({ connectionString: DB }); await c.connect();
    await c.query(`DROP TABLE IF EXISTS workers, follow_up_log, follow_ups, events, runs, workflow_specs, telemetry_readings, telemetry_conditions, module_checks CASCADE`);
    await c.end();
    const { buildApp } = await import("../src/index.js");
    ({ app } = await buildApp({ databaseUrl: DB, startLoops: false }));
    await app.listen({ port: 0, host: "127.0.0.1" });
    base = `http://127.0.0.1:${app.server.address().port}`;
  });
  afterAll(async () => { await app?.close(); });

  it("needs a key, and a read key cannot write", async () => {
    expect((await fetch(base + "/api/workflows")).status).toBe(401);
    expect((await call("GET", "/api/workflows", undefined, READ)).status).toBe(200);
    expect((await call("POST", "/api/runs", { trigger: {} }, READ)).status).toBe(403);
  });

  it("seeds the test workflows, latest version first", async () => {
    const r = await call("GET", "/api/workflows");
    const conv = r.body.find((x: any) => x.workflow_id === "conveyor-danger-zone");
    expect(conv.version).toBe(4);
  });

  it("runs the conveyor workflow end to end on the timeout branch", async () => {
    const start = await call("POST", "/api/runs", { trigger: { module: "vms", alert: "person_in_zone", zone: "conveyor-2", camera: "14" } });
    expect(start.status).toBe(200);
    const id = start.body.event_id;
    expect(id).toMatch(/^EV-\d{8}-\d{4}$/);
    expect(start.body.next.map((s: any) => s.id)).toEqual(["verify"]);

    const step = (b: any) => call("POST", `/api/runs/${id}/steps`, b);
    let r = await step({ step_id: "verify", status: "done", confidence: 0.94, actor: "ai:AFW-002" });
    expect(r.body.next.map((s: any) => s.id)).toEqual(["siren"]);
    expect(r.body.skipped).toEqual([{ step_id: "learn", reason: "Not needed: 94 % ≥ 85 %" }]);
    r = await step({ step_id: "siren", status: "done", device: "siren.conveyor_2" });
    expect(r.body.next.map((s: any) => s.id)).toEqual(["whatsapp"]);
    r = await step({ step_id: "whatsapp", status: "done", result: "Sent to shift in-charge" });
    r = await step({ step_id: "announce", status: "done" });
    r = await step({ step_id: "ack", status: "running" });
    expect(r.body.next).toEqual([]);
    r = await step({ step_id: "ack", status: "done", outcome: "timeout" });
    expect(r.body.next.map((s: any) => s.id)).toEqual(["escalate"]);
    r = await step({ step_id: "escalate", status: "done", result: "Follow-up FU-0001 created" });
    expect(r.body.blocked).toEqual([{ step_id: "stop", reason: "A person must do this" }]);
    expect(r.body.next.map((s: any) => s.id)).toEqual(["assign"]);
    r = await step({ step_id: "assign", status: "done", actor: "person:ravi" });
    r = await step({ step_id: "record", status: "done", result: "WO-55131" });
    r = await step({ step_id: "close", status: "done", proof_ref: "snap-001" });
    expect(r.body.closed).toBe(true);

    const run = await call("GET", `/api/runs/${id}`);
    expect(run.body.state.stop.status).toBe("blocked");
    const stats = await call("GET", "/api/stats/today");
    expect(stats.body.jobs_today).toBe(1);
    expect(stats.body.closed_with_proof_pct).toBe(100);
  });

  it("refuses a blocked device even when asked directly", async () => {
    const start = await call("POST", "/api/runs", { workflow_id: "conveyor-danger-zone", trigger: { module: "vms", zone: "conveyor-2" } });
    const r = await call("POST", `/api/runs/${start.body.event_id}/steps`, { step_id: "siren", status: "done", device: "conveyor.conveyor_2.stop" });
    expect(r.status).toBe(403);
  });

  it("saves a new workflow version by chat and validates it", async () => {
    const spec = (await call("GET", "/api/workflows/permit-zone")).body;
    spec.steps.splice(2, 0, { id: "notify", type: "talk", module: "sumi", name: "Tell in-charge", new_in: 2 });
    spec.edges.push({ from: "permit", to: "notify", on: "valid" }, { from: "notify", to: "close", on: "done" });
    const r = await call("POST", "/api/workflows", { spec, note: "Also tell the in-charge" });
    expect(r.body).toEqual({ workflow_id: "permit-zone", version: 2, errors: [] });
    const bad = await call("POST", "/api/workflows", { spec: { ...spec, edges: [] } });
    expect(bad.status).toBe(422);
  });

  it("tracks a follow-up through tries", async () => {
    const f = (await call("POST", "/api/followups", { person: "Ravi K.", role: "shift_supervisor", reason: "Conveyor job not acknowledged", channels: ["whatsapp", "call"], cadence_s: 0 })).body;
    expect(f.followup_id).toMatch(/^FU-\d{4}$/);
    let due = (await call("GET", "/api/followups/due")).body;
    expect(due[0].channel_now).toBe("whatsapp");
    await call("POST", `/api/followups/${f.followup_id}/log`, { channel: "whatsapp", outcome: "no_reply", next_in_s: 0 });
    due = (await call("GET", "/api/followups/due")).body;
    expect(due[0].channel_now).toBe("call");
    const done = (await call("POST", `/api/followups/${f.followup_id}/log`, { channel: "call", outcome: "answered", summary: "Belt stopped, closing WO", resolved: true })).body;
    expect(done.status).toBe("resolved");
    expect(done.log.length).toBe(2);
  });

  it("renders every page under 60 KB with one data block", async () => {
    for (const p of ["control_room", "history", "insights", "modules", "followups"]) {
      const r = await call("GET", `/api/pages/${p}`);
      expect(r.status, p).toBe(200);
      expect(r.body.bytes, p).toBeLessThan(60 * 1024);
      expect(r.body.html.match(/id="afw-data"/g)?.length, p).toBe(1);
      expect(r.body.html, p).not.toMatch(/rakazo/i);
    }
  });

  it("wakes nothing for normal telemetry and opens a condition on breach", async () => {
    const r = await call("POST", "/api/telemetry/ingest", [{ asset: "conveyor_2", metric: "state", value: "running" }, { asset: "conveyor_2", metric: "state", value: "stopped" }]);
    expect(r.body.transitions.map((t: any) => t.phase)).toEqual(["open"]);
  });

  it("manages workers: seed, add, edit, safety locks, delete", async () => {
    const seeded = (await call("GET", "/api/workers")).body;
    expect(seeded.map((w: any) => w.id)).toEqual(expect.arrayContaining(["manager", "brain", "conveyor"]));
    const bad = await call("POST", "/api/workers", { name: "Belt Boss", may_control: ["conveyor.conveyor_2.stop"] });
    expect(bad.status).toBe(422);
    const w = (await call("POST", "/api/workers", { name: "Permit Clerk", about: "Checks permits", zones: "substation", languages: ["hi", "en"], may_control: ["pa.substation"] })).body;
    expect(w.id).toBe("permit-clerk");
    expect(w.code).toMatch(/^AFW-\d{3}$/);
    expect(w.may_not_control).toEqual(expect.arrayContaining(["conveyor.*", "crane.*"]));
    const up = (await call("PATCH", "/api/workers/permit-clerk", { languages: ["gu"], may_not_control: [] })).body;
    expect(up.languages).toEqual(["gu"]);
    expect(up.may_not_control).toEqual(expect.arrayContaining(["conveyor.*"]));
    expect((await call("DELETE", "/api/workers/brain")).status).toBe(409);
    const ins = await fetch(base + "/api/workers/permit-clerk/instructions", { headers: { authorization: `Bearer ${KEY}` } });
    expect(await ins.text()).toMatch(/Permit Clerk[\s\S]*May not control[\s\S]*conveyor/);
    expect((await call("DELETE", "/api/workers/permit-clerk")).body).toEqual({ deleted: "permit-clerk" });
    expect((await call("GET", "/api/workers/permit-clerk")).status).toBe(404);
  });

  it("serves OpenAPI and MCP tools", async () => {
    const spec = await (await fetch(base + "/openapi.json")).json();
    expect(spec.paths["/api/runs/{event_id}/steps"].post.operationId).toBe("reportStep");
    const client = new Client({ name: "test", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(base + "/mcp"), { requestInit: { headers: { authorization: `Bearer ${KEY}` } } }));
    const tools = (await client.listTools()).tools.map((t) => t.name);
    expect(tools).toEqual(expect.arrayContaining(["run_start", "step_report", "workflow_save", "page_render", "followup_due", "worker_create", "worker_delete"]));
    const res: any = await client.callTool({ name: "stats_today", arguments: {} });
    expect(JSON.parse(res.content[0].text).jobs_today).toBeGreaterThan(0);
    await client.close();
  });
});

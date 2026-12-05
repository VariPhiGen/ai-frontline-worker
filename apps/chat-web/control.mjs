/**
 * Control panel API: one place to see and drive everything.
 * Talks to the event log (with the server-side key) and to the mock plant modules.
 * Keep the chat app on the site network: these routes can fire alerts and switch mocks off.
 */
export function registerControl(app, o) {
  const { site, EVENT_LOG_URL, EVENT_LOG_TOKEN, EVENT_LOG_PUBLIC_URL, MOCKS_URL, RAKAZO_API_URL, BRAIN_WEBHOOK_URL, CHAT_PUBLIC_URL } = o;
  const auth = EVENT_LOG_TOKEN ? { authorization: `Bearer ${EVENT_LOG_TOKEN}` } : {};
  const call = async (base, path, method = "GET", body) => {
    const r = await fetch(base + path, {
      method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...(base === EVENT_LOG_URL ? auth : {}) },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(8000)
    });
    const text = await r.text();
    let data = null; try { data = JSON.parse(text); } catch { data = text; }
    if (!r.ok) throw Object.assign(new Error(data?.error ?? `${r.status}`), { status: r.status });
    return data;
  };
  const el = (p, m, b) => call(EVENT_LOG_URL, p, m, b);
  const mocks = (p, m, b) => call(MOCKS_URL, p, m, b);
  const safe = async (fn, fallback = null) => { try { return await fn(); } catch { return fallback; } };

  // ── Status of everything ──────────────────────────────────
  app.get("/api/control/status", async () => {
    const [elUp, mockStatus, modules, workflows, stats, fu, workers] = await Promise.all([
      safe(() => el("/healthz"), null), safe(() => mocks("/admin/status"), null),
      safe(() => el("/api/modules"), []), safe(() => el("/api/workflows"), []),
      safe(() => el("/api/stats/today"), null), safe(() => el("/api/followups?status=open"), []),
      safe(() => el("/api/workers"), [])
    ]);
    const pub = EVENT_LOG_PUBLIC_URL.replace(/\/$/, "");
    return {
      services: {
        event_log: { ok: !!elUp },
        workers: { ok: !!RAKAZO_API_URL, detail: RAKAZO_API_URL ? "Connected through the OpenAI-compatible API" : "Not connected yet (set RAKAZO_API_URL)" },
        brain_webhook: { ok: !!BRAIN_WEBHOOK_URL, detail: BRAIN_WEBHOOK_URL ? "Alerts go to the Brain" : "Not set: fired alerts are not handled by a worker yet" },
        mocks: { ok: !!mockStatus, detail: mockStatus ? "Mock plant running" : "Mock plant not running (fine with real modules)" }
      },
      mocks_down: mockStatus?.down ?? [],
      modules, workflows, stats, workers, open_followups: Array.isArray(fu) ? fu.length : 0,
      connections: {
        mcp: `${pub}/mcp`, openapi: `${pub}/openapi.json`, docs: `${pub}/docs`, chat: CHAT_PUBLIC_URL,
        module_openapi: (site.modules ?? []).map((m) => m.id)
      }
    };
  });

  // ── Simulate the plant (mock modules) ─────────────────────
  app.post("/api/control/alert", async (req, reply) => {
    const { kind = "conveyor", confidence } = req.body ?? {};
    try { return await mocks("/vms/alerts/simulate", "POST", { kind, ...(confidence ? { confidence } : {}) }); }
    catch (e) { return reply.code(502).send({ error: `mock VMS not reachable: ${e.message}` }); }
  });
  app.post("/api/control/telemetry", async (req, reply) => {
    const preset = req.body?.preset ?? "stop";
    try {
      if (preset === "stop") {
        return await el("/api/telemetry/ingest", "POST", [
          { asset: "conveyor_2", metric: "state", value: "running" }, { asset: "conveyor_2", metric: "state", value: "stopped" }]);
      }
      // Motor heats past 80 °C and stays there long enough for the 2-minute rule.
      return await mocks("/telemetry/simulate", "POST", { asset: "conveyor_2", metric: "motor_temp_c", start: 76, end: 92, steps: 40, interval_ms: 4000 });
    } catch (e) { return reply.code(502).send({ error: e.message }); }
  });
  app.post("/api/control/module", async (req, reply) => {
    const { id, on } = req.body ?? {};
    if (!id) return reply.code(400).send({ error: "id required" });
    try { return await mocks(`/admin/${on ? "up" : "down"}/${encodeURIComponent(id)}`, "POST"); }
    catch (e) { return reply.code(502).send({ error: `mock modules not reachable: ${e.message}` }); }
  });

  // ── Scripted demo job (a stand-in Brain; also the stall fallback) ──
  app.post("/api/control/demo", async (req, reply) => {
    const { kind = "conveyor", ack = false } = req.body ?? {};
    try {
      const start = await el("/api/runs", "POST", { trigger: TRIGGERS[kind] ?? TRIGGERS.conveyor, actor: "ai:demo" });
      runDemo(start, !!ack).catch((e) => app.log.warn(`demo ${start.event_id}: ${e.message}`));
      return { event_id: start.event_id, name: start.name, version: start.version };
    } catch (e) { return reply.code(502).send({ error: e.message }); }
  });

  async function runDemo(start, ack) {
    const id = start.event_id, wait = (s) => new Promise((r) => setTimeout(r, s * 1000));
    const step = (b) => el(`/api/runs/${id}/steps`, "POST", b);
    let queue = [...start.next];
    while (queue.length) {
      const s = queue.shift();
      const say = SAY[s.id] ?? {};
      let res;
      if (s.type === "wait_human") {
        await step({ step_id: s.id, status: "running" });
        await wait(ack ? 6 : Math.min(s.timeout_s ?? 30, 15));
        res = await step({ step_id: s.id, status: "done", outcome: say.outcome ?? (ack ? "acknowledged" : "timeout"), actor: say.actor });
      } else if (s.type === "follow_up") {
        await wait(2);
        const f = await el("/api/followups", "POST", { event_id: id, person: "Ravi K.", role: "shift_supervisor", reason: `${start.name}: not acknowledged`, channels: s.channels ?? ["whatsapp", "call"], language: "hi", cadence_s: 120 });
        await safe(() => mocks("/sumi/whatsapp", "POST", { to: "Ravi K.", language: "hi", message: `${start.name} ${id}: please confirm you are handling it`, followup_id: f.followup_id, event_id: id }));
        await safe(() => el(`/api/followups/${f.followup_id}/log`, "POST", { channel: "whatsapp", outcome: "sent", next_in_s: 20 }));
        setTimeout(() => safe(() => mocks("/sumi/call", "POST", { to: "Ravi K.", language: "hi", message: `Follow-up on ${id}`, followup_id: f.followup_id, event_id: id })), 12000);
        res = await step({ step_id: s.id, status: "done", result: `${f.followup_id} · Follow-up Agent chasing` });
      } else {
        await wait(s.type === "talk" ? 3 : 2);
        res = await step({ step_id: s.id, status: "done", actor: "ai:demo", ...say });
      }
      queue.push(...res.next.filter((n) => !queue.some((q) => q.id === n.id)));
      if (res.closed) break;
    }
  }

  // ── Workers: add, edit, delete (stored in the event log) ──
  const pass = async (reply, fn) => { try { return await fn(); } catch (e) { return reply.code(e.status ?? 502).send({ error: e.message }); } };
  app.get("/api/workers", async (_q, reply) => pass(reply, () => el("/api/workers")));
  app.post("/api/workers", async (req, reply) => pass(reply, () => el("/api/workers", "POST", req.body ?? {})));
  app.patch("/api/workers/:id", async (req, reply) => pass(reply, () => el(`/api/workers/${encodeURIComponent(req.params.id)}`, "PATCH", req.body ?? {})));
  app.delete("/api/workers/:id", async (req, reply) => pass(reply, () => el(`/api/workers/${encodeURIComponent(req.params.id)}`, "DELETE")));
  app.get("/api/workers/:id/instructions", async (req, reply) => pass(reply, async () => reply.type("text/plain; charset=utf-8").send(await el(`/api/workers/${encodeURIComponent(req.params.id)}/instructions`))));

  // ── Activity: what the mock plant was asked to do + recent jobs ──
  app.get("/api/control/activity", async () => ({
    plant: await safe(() => mocks("/admin/log"), []),
    jobs: await safe(() => el("/api/runs?limit=8"), [])
  }));
}

const TRIGGERS = {
  conveyor: { module: "vms", alert: "person_in_zone", zone: "conveyor-2", camera: "14", confidence: 0.94 },
  "lone-worker": { module: "vms", alert: "no_motion", zone: "yard", camera: "6" },
  permit: { module: "vms", alert: "person_in_restricted_zone", zone: "substation", camera: "22" }
};
const SAY = {
  verify: { confidence: 0.94 }, siren: { result: "Siren on · 60 s" }, whatsapp: { result: "Sent to shift in-charge · read" },
  announce: { result: "Zone 2 · Hindi" }, assign: { actor: "person:ravi", result: "Ravi K. · supervisor" },
  record: { result: "WO-55131" }, close: { proof_ref: "snap-demo", result: "Closed with proof" },
  checkin: { result: "Gujarati call · no answer" }, answered: { outcome: "no" }, colleague: { actor: "person:dev", result: "Dev R. sent" },
  beacon: { result: "beacon.yard on · 60 s" }, incident: { result: "WO-55140" }, confirm: { outcome: "acknowledged", actor: "person:dev" },
  permit: { outcome: "expired_or_none", result: "PRM-2231 expired 4 Dec" }, warn: { result: "Hindi warning played" },
  incharge: { actor: "person:asha", result: "Asha N. · area in-charge" }, log: { result: "Logged" }, learn: { result: "Clip sent" },
  tell: { result: "WhatsApp to fitter" }, notify: { result: "Told in-charge" }
};

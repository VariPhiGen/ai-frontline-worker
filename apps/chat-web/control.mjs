/**
 * Control panel API: one place to see and drive everything.
 * Alerts go to the worker engine, which runs the real workflow through the enterprise modules.
 */
export function registerControl(app, o) {
  const { site, el, brain, mocks, admin, EVENT_LOG_PUBLIC_URL, BRAIN_PUBLIC_URL, CHAT_PUBLIC_URL } = o;
  const safe = async (fn, fallback = null) => { try { return await fn(); } catch { return fallback; } };

  app.get("/api/control/status", async (req) => {
    const [elUp, engine, mockStatus, modules, workflows, stats, fu, workers, approvals, proposals, routines] = await Promise.all([
      safe(() => el("/healthz"), null), safe(() => brain("/api/brain/status", { req }), null), safe(() => mocks("/admin/status"), null),
      safe(() => el("/api/modules"), []), safe(() => el("/api/workflows"), []),
      safe(() => el("/api/stats/today"), null), safe(() => el("/api/followups"), []),
      safe(() => el("/api/workers"), []), safe(() => brain("/api/approvals?status=pending", { req }), []),
      safe(() => brain("/api/proposals?status=open", { req }), []), safe(() => brain("/api/routines", { req }), [])
    ]);
    const pub = (u) => String(u).replace(/\/$/, "");
    const m = engine?.model;
    return {
      services: {
        event_log: { ok: !!elUp, detail: elUp ? "Jobs, workflows, dashboards" : "Not reachable" },
        engine: { ok: !!engine, detail: engine ? `${engine.tools} tools · ${engine.runner.active_jobs.length} job(s) running` : "Worker engine not reachable" },
        model: { ok: engine ? m.ready : false, detail: engine ? (m.provider === "offline" ? "Offline (no model) · add one in Settings" : `${m.model} · ${m.provider === "anthropic" ? "Claude" : "OpenAI-compatible"}${m.ready ? "" : " · key missing"}`) : "—" },
        mocks: { ok: !!mockStatus, detail: mockStatus ? "Sample enterprise running" : "No sample modules (fine with real systems)" }
      },
      mocks_down: mockStatus?.down ?? [],
      engine, modules, workflows, stats, workers, approvals, proposals, routines,
      followups: (Array.isArray(fu) ? fu : []).filter((f) => ["open", "waiting"].includes(f.status)),
      connections: {
        chat: CHAT_PUBLIC_URL,
        workers_api: `${pub(BRAIN_PUBLIC_URL)}/v1/chat/completions`, workers_mcp: `${pub(BRAIN_PUBLIC_URL)}/mcp`,
        engine_openapi: `${pub(BRAIN_PUBLIC_URL)}/v1/openapi.json`,
        events_mcp: `${pub(EVENT_LOG_PUBLIC_URL)}/mcp`, events_openapi: `${pub(EVENT_LOG_PUBLIC_URL)}/openapi.json`,
        whatsapp_webhook: `${pub(BRAIN_PUBLIC_URL)}/channels/whatsapp`, telegram_webhook: `${pub(BRAIN_PUBLIC_URL)}/channels/telegram`
      }
    };
  });

  // ── Simulate an alert ──────────────────────────────────
  const TRIGGERS = {
    conveyor: { type: "vms_alert", module: "vms", alert: "person_in_zone", zone: "conveyor-2", camera: "14", text: "Person in conveyor 2 danger zone" },
    "lone-worker": { type: "vms_alert", module: "vms", alert: "no_motion", zone: "yard", camera: "6", text: "No motion for 5 min in the yard" },
    permit: { type: "vms_alert", module: "vms", alert: "person_in_restricted_zone", zone: "substation", camera: "22", text: "Person entered the substation" },
    "conveyor-1": { type: "vms_alert", module: "vms", alert: "person_in_zone", zone: "conveyor-1", camera: "15", text: "Person near conveyor 1" }
  };
  app.post("/api/control/alert", { preHandler: admin }, async (req, reply) => {
    const { kind = "conveyor", confidence } = req.body ?? {};
    // Through the sample VMS when it runs (it signs and posts to the engine), otherwise straight to the engine.
    const viaMock = await safe(() => mocks("/vms/alerts/simulate", { method: "POST", body: { kind, ...(confidence ? { confidence } : {}) } }), null);
    if (viaMock?.delivered?.sent) return { via: "vms", alert: viaMock.alert };
    try {
      const out = await brain("/api/alerts", { method: "POST", body: { ...(TRIGGERS[kind] ?? TRIGGERS.conveyor), confidence: confidence ?? 0.94 }, req });
      return { via: "engine", ...out };
    } catch (e) { return reply.code(502).send({ error: `worker engine not reachable: ${e.message}` }); }
  });
  app.post("/api/control/telemetry", { preHandler: admin }, async (req, reply) => {
    const preset = req.body?.preset ?? "stop";
    try {
      if (preset === "stop") return await el("/api/telemetry/ingest", { method: "POST", body: [{ asset: "conveyor_2", metric: "state", value: "running" }, { asset: "conveyor_2", metric: "state", value: "stopped" }] });
      return await mocks("/telemetry/simulate", { method: "POST", body: { asset: "conveyor_2", metric: "motor_temp_c", start: 76, end: 92, steps: 40, interval_ms: 4000 } });
    } catch (e) { return reply.code(502).send({ error: e.message }); }
  });
  app.post("/api/control/module", { preHandler: admin }, async (req, reply) => {
    const { id, on } = req.body ?? {};
    if (!id) return reply.code(400).send({ error: "id required" });
    try { return await mocks(`/admin/${on ? "up" : "down"}/${encodeURIComponent(id)}`, { method: "POST" }); }
    catch (e) { return reply.code(502).send({ error: `sample enterprise not reachable: ${e.message}` }); }
  });

  app.get("/api/control/activity", async (req) => ({
    team: await safe(() => brain("/api/activity?limit=40", { req }), []),
    systems: await safe(() => mocks("/admin/log"), []),
    jobs: await safe(() => el("/api/runs?limit=8"), [])
  }));
}

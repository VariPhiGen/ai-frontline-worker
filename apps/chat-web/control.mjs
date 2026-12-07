/**
 * Control panel API: one place to see and drive everything.
 * Alerts go to the worker engine, which runs the real workflow through the enterprise modules.
 */
export function registerControl(app, o) {
  const { site, el, brain, admin, EVENT_LOG_PUBLIC_URL, BRAIN_PUBLIC_URL, CHAT_PUBLIC_URL } = o;
  const safe = async (fn, fallback = null) => { try { return await fn(); } catch { return fallback; } };

  app.get("/api/control/status", async (req) => {
    const [elUp, engine, modules, workflows, stats, fu, workers, approvals, proposals, routines, desk] = await Promise.all([
      safe(() => el("/healthz"), null), safe(() => brain("/api/brain/status", { req }), null),
      safe(() => el("/api/modules"), []), safe(() => el("/api/workflows"), []),
      safe(() => el("/api/stats/today"), null), safe(() => el("/api/followups"), []),
      safe(() => el("/api/workers"), []), safe(() => brain("/api/approvals?status=pending", { req }), []),
      safe(() => brain("/api/proposals?status=open", { req }), []), safe(() => brain("/api/routines", { req }), []),
      safe(() => brain("/api/desk/board", { req }), null)
    ]);
    const pub = (u) => String(u).replace(/\/$/, "");
    const m = engine?.model;
    return {
      services: {
        event_log: { ok: !!elUp, detail: elUp ? "Jobs, workflows, dashboards" : "Not reachable" },
        engine: { ok: !!engine, detail: engine ? `${engine.tools} tools · ${engine.runner.active_jobs.length} job(s) running` : "Worker engine not reachable" },
        model: { ok: engine ? m.ready : false, detail: engine ? (m.provider === "offline" ? "Offline (no model) · add one in Settings" : `${engine.model?.name ?? m.model}${m.ready ? "" : " · key missing"}`) : "—" }
      },
      engine, modules, workflows, stats, workers, approvals, proposals, routines,
      // The Desk at a glance: counts, cases that need a person, and urgent cases nobody has picked up.
      desk: desk ? { summary: desk.summary, blocked: desk.cases.filter((c) => c.status === "blocked"),
        unpicked: desk.cases.filter((c) => c.status === "new" && Date.now() - new Date(c.created_at).getTime() > 120000),
        waits: desk.waits.length } : null,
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

  // ── Test alert: sent to the worker engine as a camera would send it ──
  app.post("/api/control/alert", { preHandler: admin }, async (req, reply) => {
    const { confidence } = req.body ?? {};
    const alert = { type: "vms_alert", module: "vms", alert: "person_in_zone", zone: "zone-1", camera: "1", text: "Test: person in a danger zone", confidence: confidence ?? 0.94 };
    try { return { via: "engine", ...(await brain("/api/alerts", { method: "POST", body: alert, req })) }; }
    catch (e) { return reply.code(502).send({ error: `worker engine not reachable: ${e.message}` }); }
  });

  app.get("/api/control/activity", async (req) => ({
    team: await safe(() => brain("/api/activity?limit=40", { req }), []),
    systems: [],
    jobs: await safe(() => el("/api/runs?limit=8"), [])
  }));
}

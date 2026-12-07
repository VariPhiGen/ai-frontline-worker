/** OpenAPI 3.1 description of the event-log REST API. Any agent platform can import it as an OpenAPI tool. */
const ref = (n: string) => ({ $ref: `#/components/schemas/${n}` });
const json = (schema: unknown) => ({ content: { "application/json": { schema } } });
const ok = (schema: unknown, d = "OK") => ({ "200": { description: d, ...json(schema) } });
const obj = { type: "object", additionalProperties: true };
const p = (name: string, where: "path" | "query", schema: unknown = { type: "string" }, required = where === "path", description?: string) =>
  ({ name, in: where, required, schema, ...(description ? { description } : {}) });

export function openApi(serverUrl: string) {
  return {
    openapi: "3.1.0",
    info: {
      title: "AI Frontline Worker – event log",
      version: "0.1.0",
      description: "Workflow specs, job runs (event records), follow-ups, telemetry rules, module health and page rendering. Decisions follow the spec; workers report what happened and get the next steps back."
    },
    servers: [{ url: serverUrl }],
    security: [{ bearer: [] }, { apiKey: [] }],
    tags: [{ name: "workflows" }, { name: "runs" }, { name: "follow-ups" }, { name: "pages" }, { name: "telemetry" }, { name: "modules" }, { name: "workers" }],
    paths: {
      "/api/workflows": {
        get: { tags: ["workflows"], operationId: "listWorkflows", summary: "List workflows (latest version of each)", responses: ok({ type: "array", items: obj }) },
        post: { tags: ["workflows"], operationId: "saveWorkflow", summary: "Save a new version of a workflow (the version number is assigned for you)", requestBody: json({ type: "object", required: ["spec"], properties: { spec: ref("WorkflowSpec"), note: { type: "string" }, by: { type: "string" } } }), responses: ok(obj) }
      },
      "/api/workflows/validate": {
        post: { tags: ["workflows"], operationId: "validateWorkflow", summary: "Check a workflow spec without saving it", requestBody: json(ref("WorkflowSpec")), responses: ok({ type: "object", properties: { ok: { type: "boolean" }, errors: { type: "array", items: { type: "string" } } } }) }
      },
      "/api/workflows/{workflow_id}": {
        get: { tags: ["workflows"], operationId: "getWorkflow", summary: "Get a workflow spec", parameters: [p("workflow_id", "path"), p("version", "query", { type: "integer" })], responses: ok(ref("WorkflowSpec")) }
      },
      "/api/runs": {
        get: { tags: ["runs"], operationId: "listRuns", summary: "List jobs, newest first (History rows)", parameters: [p("date", "query", { type: "string", format: "date" }), p("zone", "query"), p("workflow_id", "query"), p("limit", "query", { type: "integer" })], responses: ok({ type: "array", items: obj }) },
        post: { tags: ["runs"], operationId: "startRun", summary: "Start a job for an alert. Returns the event ID and the first steps to run.", requestBody: json({ type: "object", required: ["trigger"], properties: { workflow_id: { type: "string", description: "Leave out to match the trigger against workflow triggers" }, trigger: { type: "object", additionalProperties: true, description: "e.g. {module:'vms', alert:'person_in_zone', zone:'zone-1', camera:'1'}" }, actor: { type: "string" } } }), responses: ok(ref("NextSteps")) }
      },
      "/api/runs/{event_id}": {
        get: { tags: ["runs"], operationId: "getRun", summary: "A job with its spec, event rows and step states", parameters: [p("event_id", "path")], responses: ok(obj) }
      },
      "/api/runs/{event_id}/steps": {
        post: { tags: ["runs"], operationId: "reportStep", summary: "Record what happened to a step; returns the next steps, blocked steps and skipped branches", parameters: [p("event_id", "path")], requestBody: json(ref("StepReport")), responses: ok(ref("NextSteps")) }
      },
      "/api/stats/today": { get: { tags: ["runs"], operationId: "statsToday", summary: "Four headline numbers for today", responses: ok(obj) } },
      "/api/followups": {
        get: { tags: ["follow-ups"], operationId: "listFollowUps", summary: "All follow-ups with their tries", parameters: [p("status", "query")], responses: ok({ type: "array", items: obj }) },
        post: { tags: ["follow-ups"], operationId: "createFollowUp", summary: "Start chasing a person", requestBody: json(ref("FollowUpNew")), responses: ok(obj) }
      },
      "/api/followups/due": { get: { tags: ["follow-ups"], operationId: "dueFollowUps", summary: "Follow-ups due now, each with the channel to use", responses: ok({ type: "array", items: obj }) } },
      "/api/followups/{followup_id}": {
        get: { tags: ["follow-ups"], operationId: "getFollowUp", parameters: [p("followup_id", "path")], responses: ok(obj) },
        patch: { tags: ["follow-ups"], operationId: "updateFollowUp", summary: "Change status, add a rule by chat, or move the next try", parameters: [p("followup_id", "path")], requestBody: json({ type: "object", properties: { status: { enum: ["open", "waiting", "resolved", "escalated", "cancelled"] }, add_rule: { type: "string" }, next_try_at: { type: "string", format: "date-time" } } }), responses: ok(obj) }
      },
      "/api/followups/{followup_id}/log": {
        post: { tags: ["follow-ups"], operationId: "logFollowUp", summary: "Log one try and schedule the next", parameters: [p("followup_id", "path")], requestBody: json({ type: "object", required: ["channel", "outcome"], properties: { channel: { type: "string", description: "whatsapp, call, email, erp_check, note" }, outcome: { type: "string", description: "sent, delivered, no_reply, answered, confirmed, closed, failed" }, language: { type: "string" }, message: { type: "string" }, summary: { type: "string" }, resolved: { type: "boolean" }, next_in_s: { type: "integer" } } }), responses: ok(obj) }
      },
      "/api/sumi/callback": { post: { tags: ["follow-ups"], operationId: "sumiCallback", summary: "Sumi posts call and WhatsApp results here; logged against the follow-up and forwarded to the Follow-up Agent", requestBody: json(obj), responses: ok(obj) } },
      "/api/pages/{page}": {
        get: { tags: ["pages"], operationId: "renderPage", summary: "Full self-contained HTML for a page, ready for save_page", parameters: [p("page", "path", { enum: ["control_room", "history", "insights", "modules", "followups"] }), p("event_id", "query"), p("mode", "query", { enum: ["live", "replay"] })], responses: ok({ type: "object", properties: { page: { type: "string" }, html: { type: "string" }, bytes: { type: "integer" }, data_block_id: { type: "string" } } }) }
      },
      "/api/pages/{page}/data": {
        get: { tags: ["pages"], operationId: "pageData", summary: "Only the JSON for the page's data block (for replacing just that block)", parameters: [p("page", "path"), p("event_id", "query")], responses: ok(obj) }
      },
      "/api/telemetry/ingest": {
        post: { tags: ["telemetry"], operationId: "ingestTelemetry", summary: "Post readings (one or a batch). Rules run here; only open and clear wake the brain.", requestBody: json({ oneOf: [ref("Reading"), { type: "array", items: ref("Reading") }] }), responses: ok(obj) }
      },
      "/api/telemetry/{asset}": { get: { tags: ["telemetry"], operationId: "recentTelemetry", parameters: [p("asset", "path"), p("metric", "query"), p("limit", "query", { type: "integer" })], responses: ok({ type: "array", items: obj }) } },
      "/api/workers": {
        get: { tags: ["workers"], operationId: "listWorkers", summary: "All workers with their cards", responses: ok({ type: "array", items: ref("Worker") }) },
        post: { tags: ["workers"], operationId: "createWorker", summary: "Create a worker (conveyor, crane and power isolation can never be given)", requestBody: json(ref("Worker")), responses: ok(ref("Worker")) }
      },
      "/api/workers/{id}": {
        get: { tags: ["workers"], operationId: "getWorker", parameters: [p("id", "path")], responses: ok(ref("Worker")) },
        patch: { tags: ["workers"], operationId: "updateWorker", summary: "Change a worker's card", parameters: [p("id", "path")], requestBody: json(ref("Worker")), responses: ok(ref("Worker")) },
        delete: { tags: ["workers"], operationId: "deleteWorker", summary: "Delete a worker (not Manager or Brain)", parameters: [p("id", "path")], responses: ok(obj) }
      },
      "/api/workers/{id}/instructions": { get: { tags: ["workers"], operationId: "workerInstructions", summary: "The worker's instructions", parameters: [p("id", "path")], responses: { "200": { description: "Markdown", content: { "text/markdown": { schema: { type: "string" } } } } } } },
      "/api/modules": { get: { tags: ["modules"], operationId: "modulesStatus", summary: "Connection, last good call, last error per module", responses: ok({ type: "array", items: obj }) } }
    },
    components: {
      securitySchemes: {
        bearer: { type: "http", scheme: "bearer" },
        apiKey: { type: "apiKey", in: "header", name: "X-API-Key" }
      },
      schemas: {
        WorkflowSpec: {
          type: "object", required: ["workflow_id", "name", "trigger", "steps", "edges"],
          properties: {
            workflow_id: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{1,63}$" }, version: { type: "integer" }, name: { type: "string" },
            trigger: { type: "object", additionalProperties: true },
            steps: { type: "array", items: { type: "object", required: ["id", "type"], properties: { id: { type: "string" }, type: { enum: ["trigger", "ai_check", "decide", "act", "talk", "assign", "record", "wait_human", "ask", "learn", "close", "follow_up", "human_review", "read", "code", "custom"] }, module: { type: "string" }, name: { type: "string" }, device: { type: "string" } }, additionalProperties: true } },
            edges: { type: "array", items: { type: "object", required: ["from", "to", "on"], properties: { from: { type: "string" }, to: { type: "string" }, on: { type: "string" } } } }
          }
        },
        StepReport: {
          type: "object", required: ["step_id", "status"],
          properties: {
            step_id: { type: "string" }, status: { enum: ["running", "waiting", "done", "failed"] },
            outcome: { type: "string", description: "acknowledged/timeout for wait_human, an answer or timeout for ask, an option for decide; worked out for you otherwise" },
            confidence: { type: "number", minimum: 0, maximum: 1, description: "ai_check only" },
            result: { type: "string", description: "One line shown under the step" },
            actor: { type: "string", description: "ai:AFW-002 or person:ravi" },
            device: { type: "string" }, proof_ref: { type: "string" }, data: { type: "object", additionalProperties: true }
          }
        },
        NextSteps: {
          type: "object",
          properties: {
            event_id: { type: "string" }, outcome: { type: "string" }, closed: { type: "boolean" },
            next: { type: "array", items: { type: "object", additionalProperties: true, description: "Step definition plus an instruction line" } },
            blocked: { type: "array", items: { type: "object", properties: { step_id: { type: "string" }, reason: { type: "string" } } } },
            skipped: { type: "array", items: { type: "object", properties: { step_id: { type: "string" }, reason: { type: "string" } } } }
          }
        },
        FollowUpNew: {
          type: "object", required: ["person", "reason"],
          properties: { event_id: { type: "string" }, ref: { type: "string" }, person: { type: "string" }, role: { type: "string" }, reason: { type: "string" }, channels: { type: "array", items: { type: "string" } }, language: { type: "string" }, max_tries: { type: "integer" }, cadence_s: { type: "integer" }, until: { type: "string" }, tell_after_max: { type: "string" } }
        },
        Worker: {
          type: "object",
          properties: {
            id: { type: "string" }, code: { type: "string", description: "AFW-NNN, assigned for you" }, name: { type: "string" }, about: { type: "string" },
            kind: { enum: ["manager", "brain", "watch", "follow_up", "inspector", "other"] }, bot: { type: "string", description: "Short handle" },
            zones: { type: "array", items: { type: "string" } }, languages: { type: "array", items: { type: "string" } },
            may_control: { type: "array", items: { type: "string" } }, may_not_control: { type: "array", items: { type: "string" } },
            reports_to: { type: "string" }, learns_from: { type: "string" }, status: { enum: ["active", "paused"] },
            model: { type: "string", description: "Model for this bot, e.g. claude-sonnet-5-5; empty = default" },
            instructions: { type: "string", description: "Extra instructions added to the bot's built-in ones" },
            tools: { type: "array", items: { type: "string" }, description: "Tool groups or tool names; empty = defaults for its kind" },
            channels: { type: "array", items: { type: "string" }, description: "Outside channels this bot answers: whatsapp, telegram" },
            settings: { type: "object", additionalProperties: { type: "string" }, description: "Custom settings the worker reads, e.g. {shift_start: '06:00'}" },
            policy: { type: "object", additionalProperties: { enum: ["auto", "ask", "never"] }, description: "This worker's approval rules (tool or group → auto | ask | never)" }
          }
        },
        Reading: { type: "object", required: ["asset", "metric", "value"], properties: { asset: { type: "string" }, metric: { type: "string" }, value: { oneOf: [{ type: "number" }, { type: "string" }] }, ts: { type: "string", format: "date-time" } } }
      }
    }
  };
}

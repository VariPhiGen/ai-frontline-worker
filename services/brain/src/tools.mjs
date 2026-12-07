// Every tool a worker can use: built-ins, enterprise modules (from their OpenAPI files),
// and outside connectors (any OpenAPI service or MCP server listed in config/connectors.json).
import { allows, check as checkPerson, OPTIONAL as OPTIONAL_PEOPLE, languageName } from "./people.mjs";
import { activity } from "./db.mjs";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { env, loadConnectors, fillEnv } from "./config.mjs";
import { isLocalUrl } from "./settings.mjs";
import { McpSignIn, restSignIn, appToken } from "./oauth.mjs";
import { runCode, makeReport, listFiles, fileResponse, writeFile, fileCard } from "./sandbox.mjs";
import { el, mod, moduleBase, moduleConnected, fetchBytes, httpCall, moduleHeaders } from "./clients.mjs";
import { authHeaders, parseArgs, parseEnv } from "./catalog.mjs";

const S = (properties = {}, required = []) => ({ type: "object", properties, required });
const str = (description) => ({ type: "string", description });
const MAX_RESULT = 12000;

/** Tool groups each kind of worker gets when its "tools" list is empty. */
export const KIND_TOOLS = {
  brain: ["integrations", "field", "workforce", "maintenance", "safety", "voice", "code", "reports", "web", "steps", "http", "enterprise", "memory", "team", "workflows", "followups", "routines", "channels", "vision", "vms", "home_assistant", "people", "sumi", "erp", "training", "telemetry", "connectors", "foundry"],
  manager: ["integrations", "field", "workforce", "telemetry", "maintenance", "safety", "code", "reports", "web", "steps", "enterprise", "memory", "team", "workflows", "workers", "routines", "foundry"],
  follow_up: ["field", "workforce", "maintenance", "code", "reports", "enterprise", "memory", "team", "followups", "routines", "channels", "people", "sumi", "erp"],
  watch: ["field", "workforce", "maintenance", "safety", "voice", "code", "reports", "enterprise", "memory", "team", "vision", "vms", "home_assistant", "people", "sumi", "telemetry", "followups", "foundry"],
  inspector: ["code", "reports", "enterprise", "memory", "team", "vision", "vms", "training", "foundry"]
};
// Older saves used other names. "sandbox" and "documents" were Claude-side; they now mean the platform's own.
const RENAMED = { ["pl" + "ant"]: "enterprise", ["pl" + "ant_status"]: "enterprise_status", sandbox: "code", documents: "reports" };

// Optional extras that only work with a Claude model and internet access (off when AIRGAP=1).
// The model only reads and writes; it never runs code — all code runs in the platform sandbox.
export const CAPS = {
  web: "Web search and reading web pages (Claude + internet only)"
};
export const ALWAYS = ["enterprise", "memory", "team", "routines", "directory", "skills", "desk", "knowledge"];

export const GROUPS = {
  enterprise: "Enterprise status, jobs and dashboards",
  desk: "Desk: cases, asking people and colleagues, handovers",
  foundry: "VariPhi Foundry: models, trainings, datasets, plate reading",
  memory: "Remember and recall",
  team: "Ask another worker",
  workflows: "Workflows: list, start, propose changes",
  workers: "Create and change workers",
  followups: "Follow-ups: chase people until done",
  routines: "Routines: scheduled jobs",
  channels: "Send WhatsApp, Telegram, calls, email",
  sumi: "SUMI: calls and messages in local languages",
  vision: "Look at camera stills",
  telemetry: "Machine readings: live plant data (MQTT, Modbus), alert rules",
  field: "Field work: photos as proof, meter readings, phone checklists, weather and heat stress",
  workforce: "Attendance (who is in) and shared calendars",
  maintenance: "Maintenance work orders (platform, Maximo, UpKeep, SAP PM)",
  safety: "Who is where, emergency mustering, safety incidents",
  connectors: "Outside systems (OpenAPI / MCP)",
  directory: "People directory",
  skills: "Skills (load know-how; propose new skills)",
  steps: "Custom workflow steps (list; propose new ones)",
  http: "Call web APIs (allowed hosts only)",
  code: "Run Python on the platform sandbox (data, charts, files)",
  reports: "Make Excel, Word, PDF and PowerPoint reports",
  knowledge: "Search the site's SOPs and manuals",
  integrations: "Set up channels and routing (which integration carries calls and messages)",
  voice: "Spoken PA announcements in the site's language"
};

// ── Built-in tools ────────────────────────────────────────
function builtins(ctx) {
  const { db } = ctx;
  return [
    // Enterprise
    {
      name: "enterprise_status", group: "enterprise", title: "Enterprise status",
      description: "Today's alerts and jobs (open, closed, times), the latest jobs, and which modules are up. Use first for any 'how are things' question.",
      input_schema: S(),
      run: async () => {
        const [today, runs, modules] = await Promise.all([el("/api/stats/today").catch(() => null), el("/api/runs?limit=8").catch(() => []), el("/api/modules").catch(() => [])]);
        return {
          today,
          recent_jobs: runs.map((r) => ({ event_id: r.event_id, name: r.name ?? r.workflow_id, zone: r.zone, status: r.status, owner: r.owner, opened_at: r.opened_at, time_to_warn_s: r.time_to_warn_s, result: r.result })),
          modules: (modules.modules ?? modules).map?.((m) => ({ id: m.id, name: m.name, ok: m.ok ?? m.status === "up", detail: m.detail })) ?? modules
        };
      }
    },
    {
      name: "jobs_list", group: "enterprise", title: "Jobs",
      description: "Jobs (one per alert) with status. Filter by date YYYY-MM-DD, zone or workflow_id.",
      input_schema: S({ date: str("YYYY-MM-DD"), zone: str("zone id"), workflow_id: str("workflow id"), limit: { type: "integer" } }),
      run: async (i) => el(`/api/runs?${new URLSearchParams(Object.entries(i).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)]))}`)
    },
    {
      name: "job_get", group: "enterprise", title: "Job detail",
      description: "One job: every step, who did it, when, results and proof.",
      input_schema: S({ event_id: str("e.g. EV-20261214-0001") }, ["event_id"]),
      run: async (i) => el(`/api/runs/${encodeURIComponent(i.event_id)}`)
    },
    {
      name: "page_link", group: "enterprise", title: "Open dashboard",
      description: "Puts a 'Get details' button in the chat that opens a dashboard: control_room (one job live, needs event_id), history, insights, modules, followups.",
      input_schema: S({ page: { type: "string", enum: ["control_room", "history", "insights", "modules", "followups"] }, event_id: str("for control_room") }, ["page"]),
      safe_for_outside: true,
      run: async (i) => {
        const titles = { control_room: `Job ${i.event_id ?? ""} live`, history: "History", insights: "Insights", modules: "Modules", followups: "Follow-ups" };
        const q = i.event_id ? `?event_id=${encodeURIComponent(i.event_id)}` : "";
        return { page: i.page, event_id: i.event_id ?? null, title: titles[i.page], url: `${env.chatPublicUrl}/details/${i.page}${q}`, __card: { type: "details", page: i.page, event_id: i.event_id ?? null, title: titles[i.page] } };
      }
    },
    {
      name: "telemetry_get", group: "telemetry", title: "Machine readings",
      description: "Latest readings for an asset (e.g. conveyor_2), optionally one metric (motor_temp_c, state, speed).",
      input_schema: S({ asset: str("asset id"), metric: str("metric"), limit: { type: "integer" } }, ["asset"]),
      run: async (i) => el(`/api/telemetry/${encodeURIComponent(i.asset)}?${new URLSearchParams({ ...(i.metric ? { metric: i.metric } : {}), limit: String(i.limit ?? 20) })}`)
    },

    // Skills
    {
      name: "skill_load", group: "skills", title: "Use a skill", short: "Skill", safe_for_outside: true,
      description: "Loads the full instructions of one of your skills (listed in your instructions under Skills). Load the skill before doing a task it covers, then follow it.",
      input_schema: S({ name: str("skill name") }, ["name"]),
      run: async (i, c) => { const s = await ctx.skills.get(i.name, c.worker.id); if (!s) throw new Error(`no skill "${i.name}" for this worker`); return `# Skill: ${s.name}\n\n${s.body}`; }
    },
    {
      name: "skill_save", group: "skills", title: "Save a skill", write: true,
      description: "Saves a new or improved skill (reusable know-how for a kind of task). A person approves it first. name: lowercase-with-dashes; description: what it does AND when to use it; body: clear step-by-step instructions with examples.",
      input_schema: S({ name: str("e.g. conveyor-restart-check"), description: str("what it does and when to use it"), body: str("instructions in Markdown"), workers: { type: "array", items: { type: "string" }, description: "worker ids who may use it; empty = all" } }, ["name", "description", "body"]),
      run: async (i, c) => ctx.skills.save(i, c.worker.name)
    },

    // Code and reports: run on the platform sandbox (this site's server, no internet), with any model.
    {
      name: "python_run", group: "code", title: "Run Python", short: "Python",
      description: "Runs Python 3 on the platform's sandbox (no internet; pandas, numpy, matplotlib, openpyxl, python-docx, python-pptx, reportlab). Use it for any arithmetic, data analysis, tables and charts. Files you save in the current folder stay for this conversation and are offered to the person for download. print() what you want to see; set result = … for a value. Each run is a fresh process: re-read files, not variables.",
      input_schema: S({ code: str("Python code"), timeout_s: { type: "integer", description: "max seconds, default 30" } }, ["code"]),
      run: async (i, c) => {
        const r = await runCode(i.code, {}, { session: c.threadId, timeoutS: Math.min(Number(i.timeout_s ?? 30), 60) });
        const out = { ok: r.ok, ...(r.ok ? { result: r.value ?? null } : { error: r.error }), stdout: r.stdout || undefined, files_made: (r.files ?? []).map((f) => f.name) };
        return (r.files ?? []).length ? { ...out, __cards: r.files.map((f) => fileCard(c.threadId, f)) } : out;
      }
    },
    {
      name: "files_list", group: "code", title: "Files", safe_for_outside: true,
      description: "Lists the files in this conversation's workspace (made by Python or reports, or saved with file_write).",
      input_schema: S(), run: async (_i, c) => listFiles(c.threadId)
    },
    {
      name: "file_read", group: "code", title: "Read a file",
      description: "Reads a text file (csv, txt, md, json) from this conversation's workspace, first 20 kB. For Excel or Word files, read them with python_run instead.",
      input_schema: S({ name: str("file name") }, ["name"]),
      run: async (i, c) => {
        const r = await fileResponse(c.threadId, i.name);
        if (!r.ok) throw new Error(`no file "${i.name}"`);
        if (!/text|json|csv|markdown/.test(r.headers.get("content-type") ?? "")) return `"${i.name}" is not a text file; open it with python_run.`;
        return (await r.text()).slice(0, 20000);
      }
    },
    {
      name: "file_write", group: "code", title: "Save a file",
      description: "Saves a text file (csv, md, json, txt, html) in this conversation's workspace, e.g. data for python_run or a note to download. The person gets a download card.",
      input_schema: S({ name: str("file name, letters/digits/.-_ only"), content: str("the text") }, ["name", "content"]),
      run: async (i, c) => { const r = await writeFile(c.threadId, i.name, i.content); return { saved: r.name, size: r.size, __card: fileCard(c.threadId, r) }; }
    },
    {
      name: "report_create", group: "reports", title: "Make a report file", short: "Report",
      description: "Makes a finished Excel (xlsx), Word (docx), PDF or PowerPoint (pptx) file from a simple description, no code needed. Get the facts first (jobs, readings, people), then call this. Each section can have heading, text, bullets, a table {columns, rows, totals} and a chart {type: bar|line|pie, title, labels, series:[{name, values}]}. The person gets a download card.",
      input_schema: S({
        format: { type: "string", enum: ["xlsx", "docx", "pdf", "pptx"] },
        title: str("report title"), subtitle: str("period, area or site"), filename: str("optional file name without extension"),
        sections: { type: "array", items: { type: "object", properties: {
          heading: { type: "string" }, text: { type: "string" }, bullets: { type: "array", items: { type: "string" } },
          table: { type: "object", properties: { columns: { type: "array", items: { type: "string" } }, rows: { type: "array", items: { type: "array" } }, totals: { type: "boolean" } } },
          chart: { type: "object", properties: { type: { type: "string", enum: ["bar", "line", "pie"] }, title: { type: "string" }, labels: { type: "array", items: { type: "string" } }, series: { type: "array", items: { type: "object", properties: { name: { type: "string" }, values: { type: "array", items: { type: "number" } } } } } } }
        } } }
      }, ["format", "title", "sections"]),
      run: async (i, c) => {
        const r = await makeReport({ ...i, company: ctx.site.site?.name }, c.threadId);
        if (!r.ok) throw new Error(r.error ?? "report failed");
        const f = (r.files ?? []).find((x) => x.name === r.file) ?? { name: r.file };
        return { file: r.file, format: r.format, __card: fileCard(c.threadId, f) };
      }
    },

    // Custom workflow steps
    {
      name: "custom_step_list", group: "steps", title: "Custom steps", safe_for_outside: true,
      description: "The custom workflow steps on this site (code or HTTP calls): id, what each does, its inputs and its paths. Use them in workflows as { type: \"custom\", step: \"<id>\", with: { …inputs } }.",
      input_schema: S(), run: async () => (await ctx.steps.list()).map((s) => ({ id: s.id, name: s.name, description: s.description, kind: s.kind, inputs: s.inputs, outcomes: s.outcomes }))
    },
    {
      name: "custom_step_save", group: "steps", title: "Save a custom step", write: true,
      description: "Creates or changes a reusable custom workflow step. kind code: Python (runs in the platform sandbox, no internet) that sees `input` (a dict of its inputs), `steps`, `trigger` and sets result to a value or one of its outcomes. kind http: calls an API (method, url with {{input}} placeholders, body template, result_path) and optional Python to pick the outcome from the reply (`input` = reply). Test the code with python_run first. A person approves it.",
      input_schema: S({ name: str("short name"), description: str("what it does"), kind: { type: "string", enum: ["code", "http"] }, inputs: { type: "array", items: { type: "string" } }, outcomes: { type: "array", items: { type: "string" }, description: "paths, e.g. [\"above\",\"below\"]; empty = done" }, code: str("Python that sets result"), http: { type: "object", description: "{ method, url, body, result_path, headers }" } }, ["name", "kind"]),
      run: async (i, c) => ctx.steps.save(i, c.worker.name)
    },

    // HTTP
    {
      name: "http_request", group: "http", title: "Call a web API", short: "API call",
      description: "Calls an HTTP API on an allowed host (Settings → Agent → allowed hosts). GET reads freely; POST/PUT/PATCH/DELETE need a person's approval. Returns status and the reply (JSON or text, first 20 kB).",
      input_schema: S({ method: { type: "string", enum: ["GET", "POST", "PUT", "PATCH", "DELETE"] }, url: str("https://…"), body: { description: "JSON body for POST/PUT/PATCH" }, headers: { type: "object" } }, ["url"]),
      write: false,
      run: async (i) => {
        const g = (await ctx.settings.get()).guardrails ?? {};
        const u = new URL(i.url);
        const allowed = g.http_allowed_hosts ?? [];
        if (!/^https?:$/.test(u.protocol)) throw new Error("only http and https");
        if (!allowed.length) throw new Error("No hosts are allowed yet. An admin adds them in Settings → Agent → Guardrails → allowed hosts.");
        if (!allowed.some((a) => u.host === a || u.host.endsWith("." + a))) throw new Error(`${u.host} is not an allowed host`);
        if (env.offlineOnly && !isLocalUrl(u.href)) throw new Error(`${u.host} is outside the site network, and this on-prem site has no internet`);
        const method = (i.method ?? "GET").toUpperCase();
        const res = await fetch(u, { method, headers: { accept: "application/json", ...(i.body ? { "content-type": "application/json" } : {}), ...(i.headers ?? {}) }, body: i.body && method !== "GET" ? (typeof i.body === "string" ? i.body : JSON.stringify(i.body)) : undefined, signal: AbortSignal.timeout(15000) });
        const text = (await res.text()).slice(0, 20000);
        let data; try { data = JSON.parse(text); } catch { data = text; }
        return { status: res.status, ok: res.ok, data };
      }
    },

    // Memory
    {
      name: "memory_save", group: "memory", title: "Remember",
      description: "Saves something to remember for later: a fact about an asset, a person's preference, a lesson from an incident, an SOP. shared=true makes it enterprise knowledge every worker can recall.",
      input_schema: S({ text: str("what to remember, one clear sentence"), kind: { type: "string", enum: ["note", "fact", "lesson", "sop", "person", "asset"] }, shared: { type: "boolean" } }, ["text"]),
      safe_for_outside: true,
      run: async (i, c) => {
        const r = await db.query(`INSERT INTO brain_memories (worker_id, kind, text, source, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id, kind, text`,
          [i.shared ? "*" : c.worker.id, i.kind ?? "note", String(i.text).slice(0, 2000), c.channel, c.author]);
        return r.rows[0];
      }
    },
    {
      name: "memory_search", group: "memory", title: "Recall",
      description: "Searches what this worker and the enterprise knowledge base remember.",
      input_schema: S({ query: str("words to look for") }, ["query"]),
      safe_for_outside: true,
      run: async (i, c) => searchMemory(db, c.worker.id, i.query, 10)
    },

    // Team
    {
      name: "handoff", group: "team", title: "Ask another worker",
      description: "Asks another worker to do something or answer a question, and returns its reply. Use for their specialty (e.g. ask the follow-up agent to chase someone, or a zone worker about its cameras).",
      input_schema: S({ worker_id: str("id of the other worker"), message: str("what you need, with all the context they need") }, ["worker_id", "message"]),
      run: async (i, c) => {
        if ((c.depth ?? 0) >= 2) return { error: "Too many hand-offs in a row. Answer with what you have." };
        if (i.worker_id === c.worker.id) return { error: "That is you." };
        const out = await ctx.agent.run({ workerId: i.worker_id, text: `[From ${c.worker.name}] ${i.message}`, author: `worker:${c.worker.id}`, channel: "team", threadId: `team-${c.worker.id}-${i.worker_id}`, depth: (c.depth ?? 0) + 1, emit: c.emit });
        return { worker: i.worker_id, reply: out.text };
      }
    },

    // Workflows
    {
      name: "workflow_list", group: "workflows", title: "Workflows",
      description: "All workflows (alert type → steps).",
      input_schema: S(),
      run: async () => Promise.all((await el("/api/workflows")).map(async (w) => {
        const full = await el(`/api/workflows/${encodeURIComponent(w.workflow_id)}`).catch(() => ({}));
        return { workflow_id: w.workflow_id, name: w.name, version: w.version, trigger: full.trigger ?? null, steps: (full.steps ?? []).map((s) => s.name ?? s.id) };
      }))
    },
    {
      name: "workflow_get", group: "workflows", title: "Workflow",
      description: "One workflow's steps and edges.",
      input_schema: S({ workflow_id: str("id") }, ["workflow_id"]),
      run: async (i) => el(`/api/workflows/${encodeURIComponent(i.workflow_id)}`)
    },
    {
      name: "workflow_start", group: "workflows", title: "Start workflow", write: true,
      description: "Starts a workflow as if an alert came in. Real sirens, PA and messages will fire.",
      input_schema: S({ workflow_id: str("id"), zone: str("zone"), camera: str("camera id"), note: str("why") }, ["workflow_id"]),
      run: async (i, c) => ctx.runner.start({ workflow_id: i.workflow_id, trigger: { module: "chat", zone: i.zone, camera: i.camera, note: i.note, by: c.author } })
    },
    {
      name: "workflow_propose_change", group: "workflows", title: "Propose workflow change",
      description: "Proposes a change to a workflow. Always give the full new spec (start from workflow_get and edit it). A person sees the change in the chat and approves it; nothing changes until they do. Then tell them the proposal id.",
      input_schema: S({ workflow_id: str("id"), title: str("short title"), detail: str("what to change and why, with evidence from the job"), event_id: str("job it came from"), spec: { type: "object", description: "optional full new workflow spec" } }, ["workflow_id", "title", "detail"]),
      run: async (i, c) => ctx.proposals.create({ worker_id: c.worker.id, ...i })
    },
    {
      name: "workflow_save", group: "workflows", title: "Save workflow",
      description: "Sends a new or changed workflow for approval (same as workflow_propose_change). A person approves it in the chat before it goes live.",
      input_schema: S({ spec: { type: "object" }, title: str("what changes, in a few words") }, ["spec"]),
      run: async (i, c) => ctx.proposals.create({ worker_id: c.worker.id, workflow_id: i.spec?.workflow_id, title: i.title ?? `New version of ${i.spec?.workflow_id ?? "workflow"}`, detail: i.title ?? "", spec: i.spec })
    },
    {
      name: "workflow_reference", group: "workflows", title: "Workflow guide", safe_for_outside: true,
      description: "Everything needed to design a workflow on this site: step types with their fields and outcomes, the modules, the People roles, devices workers may not switch, existing workflows and a full example. Read it before drafting a new workflow.",
      input_schema: S(), run: async () => ctx.kit.reference()
    },
    {
      name: "workflow_check", group: "workflows", title: "Check a workflow", safe_for_outside: true,
      description: "Checks a draft workflow spec without saving: structure, unreachable steps, wrong outcomes, missing fields, devices only a person may switch, unknown roles. Fix every error, then propose it.",
      input_schema: S({ spec: { type: "object" } }, ["spec"]),
      run: async (i) => { const r = await ctx.kit.check(i.spec); const need = await ctx.router?.needs(r.spec ?? i.spec).catch(() => []) ?? [];
        return { ok: r.ok, errors: r.errors, warnings: r.warnings, version: r.version, new_workflow: r.new_workflow,
          channels: need.length ? need.map((n) => n.can_make ? `${n.channel}${n.language ? ` (${n.language})` : ""}: no agent yet; one will be made in ${n.by} when the change is approved` : `${n.channel}: no integration can carry it; tell the person to connect one`) : undefined }; }
    },
    {
      name: "proposal_get", group: "workflows", title: "Read a proposed change", safe_for_outside: true,
      description: "A proposed workflow change (PR-…): what it changes, who proposed it, and whether it was approved.",
      input_schema: S({ id: str("PR-0001") }, ["id"]),
      run: async (i) => { const p = await ctx.proposals.get(i.id); return { id: p.id, workflow_id: p.workflow_id, title: p.title, detail: p.detail, status: p.status, by: p.worker_id, steps: p.spec?.steps?.map((s) => ({ id: s.id, type: s.type, name: s.name })) }; }
    },

    // Workers (manager)
    { name: "worker_list", group: "workers", title: "Workers", description: "All workers.", input_schema: S(), run: async () => el("/api/workers") },
    {
      name: "worker_create", group: "workers", title: "Create worker", write: true,
      description: "Creates a worker. Needs approval. Fields: name, about, kind (watch|follow_up|inspector|brain), zones, languages, may_control (device patterns), model, instructions, tools, channels.",
      input_schema: S({ name: str("name"), about: str("one line"), kind: str("watch|follow_up|inspector"), zones: { type: "array", items: { type: "string" } }, languages: { type: "array", items: { type: "string" } }, may_control: { type: "array", items: { type: "string" } }, instructions: str("extra instructions"), model: str("optional model") }, ["name", "kind"]),
      run: async (i) => el("/api/workers", "POST", i)
    },
    {
      name: "worker_update", group: "workers", title: "Change worker", write: true,
      description: "Changes a worker. Needs approval.",
      input_schema: S({ worker_id: str("id"), changes: { type: "object" } }, ["worker_id", "changes"]),
      run: async (i) => el(`/api/workers/${encodeURIComponent(i.worker_id)}`, "PATCH", i.changes)
    },

    // Desk: the worker's own cases, asking people and colleagues, handovers
    ...deskTools(ctx),

    // Follow-ups
    {
      name: "followup_list", group: "followups", title: "Follow-ups",
      description: "Follow-ups being chased (person, reason, tries, status).",
      input_schema: S({ status: { type: "string", enum: ["open", "waiting", "resolved", "escalated"] } }),
      run: async (i) => (await el(`/api/followups${i.status ? `?status=${i.status}` : ""}`)).map((f) => ({ followup_id: f.followup_id, person: f.person, role: f.role, reason: f.reason, status: f.status, tries: f.tries, max_tries: f.max_tries, channels: f.channels, event_id: f.event_id, last: f.log?.at(-1)?.summary ?? f.log?.at(-1)?.outcome }))
    },
    {
      name: "followup_create", group: "followups", title: "Start follow-up", write: true,
      description: "Starts chasing a person until something is done: tries each channel in turn (whatsapp, call, email) every cadence_s, then tells tell_after_max.",
      input_schema: S({ person: str("name"), role: str("role"), reason: str("what they must do"), event_id: str("job"), channels: { type: "array", items: { type: "string" } }, language: str("hi, en, gu…"), max_tries: { type: "integer" }, cadence_s: { type: "integer" }, until: str("e.g. work_order_closed"), tell_after_max: str("role to tell if no answer") }, ["person", "reason"]),
      run: async (i) => el("/api/followups", "POST", i)
    },
    {
      name: "followup_close", group: "followups", title: "Close follow-up", write: true,
      description: "Marks a follow-up resolved or escalated.",
      input_schema: S({ followup_id: str("id"), status: { type: "string", enum: ["resolved", "escalated"] }, note: str("why") }, ["followup_id", "status"]),
      run: async (i) => {
        if (i.note) await el(`/api/followups/${i.followup_id}/log`, "POST", { channel: "note", outcome: i.status, summary: i.note, resolved: i.status === "resolved" });
        return el(`/api/followups/${i.followup_id}`, "PATCH", { status: i.status });
      }
    },

    // Routines
    {
      name: "routine_create", group: "routines", title: "Create routine",
      description: "Schedules a job for this worker. schedule: 'every 30m', 'every 2h', 'daily 08:45', 'weekdays 09:00', 'mon 10:00'. deliver: where the result goes: ['app'] and/or 'telegram:<chat id>', 'whatsapp:<number>'.",
      input_schema: S({ name: str("name"), schedule: str("when"), prompt: str("what to do each time"), deliver: { type: "array", items: { type: "string" } } }, ["name", "schedule", "prompt"]),
      run: async (i, c) => ctx.routines.create({ worker_id: c.worker.id, created_by: c.author, ...i })
    },
    { name: "routine_list", group: "routines", title: "Routines", description: "This worker's routines.", input_schema: S(), run: async (_i, c) => ctx.routines.list(c.worker.id) },
    {
      name: "routine_delete", group: "routines", title: "Delete routine",
      description: "Deletes one of this worker's routines.",
      input_schema: S({ routine_id: str("id") }, ["routine_id"]),
      run: async (i, c) => ctx.routines.remove(i.routine_id, c.worker.id)
    },

    // Channels
    {
      name: "send_message", group: "channels", title: "Send message", write: true,
      description: "Sends a message now on a channel: whatsapp, call, sms, email, telegram, slack, teams. 'to' is a person's name from People (best: their numbers and email are used), a phone number (+91…), an email address, or a Slack channel (#ops). The platform picks the integration for the channel (Settings → Channels and routing). A channel nobody has set up says so; channel_ensure sets it up.",
      input_schema: S({ channel: { type: "string", enum: ["whatsapp", "call", "sms", "email", "telegram", "slack", "teams"] }, to: str("person, number or chat id"), text: str("message"), language: str("hi, en, gu, ta…"), event_id: str("related job") }, ["channel", "to", "text"]),
      run: async (i, c) => ctx.channels.send({ ...i, from: c.worker, thread_id: c.threadId })
    },

    // ── Live plant data ──
    {
      name: "plant_live", group: "telemetry", title: "Live plant values",
      description: "Latest value of every machine reading the platform has (MQTT, Modbus, OPC UA, BACnet, sensors, meter readings, site weather), optionally for one asset (part of its name). Use telemetry_get for the history of one metric.",
      input_schema: S({ asset: str("asset name or part of it, e.g. dg1") }),
      run: async (i) => ctx.plant.live(i), safe_for_outside: true
    },
    {
      name: "plant_read", group: "telemetry", title: "Read a point now",
      description: "Reads a Modbus, OPC UA or BACnet point (asset.metric), or all points of an asset, right now from the device, instead of waiting for the next poll.",
      input_schema: S({ point: str("asset.metric, or an asset for all its points") }, ["point"]),
      run: async (i) => ctx.plant.readNow(i.point)
    },
    {
      name: "telemetry_rules", group: "telemetry", title: "Alert rules on readings",
      description: "The rules that watch machine readings (threshold, state change, rate) and which are open now. When a rule opens, its workflow runs, or a case opens on the Desk.",
      input_schema: S({}), run: async () => el("/api/telemetry/rules")
    },
    {
      name: "telemetry_rule_set", group: "telemetry", title: "Add or change an alert rule", write: true,
      description: "Watches a reading. threshold: op (>, <, >=, <=) and value, optionally for_s (held that long). state_change: from and to. rate: per_min rise. cooldown_s stops repeats (default 600). workflow_id runs that workflow when it opens; without one, the alert becomes a case. Check the asset and metric names with plant_live first.",
      input_schema: S({ id: str("short id, e.g. dg1_oil_hot"), asset: str("asset"), metric: str("metric"), kind: { type: "string", enum: ["threshold", "state_change", "rate"] }, op: { type: "string", enum: [">", "<", ">=", "<="] }, value: { type: "number" },
        for_s: { type: "number" }, from: str("state before"), to: str("state after"), per_min: { type: "number" }, cooldown_s: { type: "number" }, severity: { type: "string", enum: ["low", "medium", "high", "critical"] }, workflow_id: str("workflow to run") }, ["id", "asset", "metric"]),
      run: async (i, c) => el(`/api/telemetry/rules/${encodeURIComponent(i.id)}`, "PUT", { ...i, created_by: c.worker?.id })
    },
    {
      name: "telemetry_rule_delete", group: "telemetry", title: "Remove an alert rule", write: true,
      description: "Removes a saved alert rule (rules in the site file stay).", input_schema: S({ id: str("rule id") }, ["id"]),
      run: async (i) => el(`/api/telemetry/rules/${encodeURIComponent(i.id)}`, "DELETE")
    },

    // ── Field work ──
    {
      name: "meter_record", group: "field", title: "Record a reading", write: true,
      description: "Saves a reading as machine data (it then shows in plant_live and alert rules see it). Use it for a meter, gauge or display read from a photo (pass photo_id from the message) or told by a person. Read the number back to the person if the photo is unclear; never guess digits.",
      input_schema: S({ asset: str("asset, e.g. dg1, main_meter, boiler_2"), metric: str("e.g. kwh, pressure_bar, level_pct, hours"), value: { type: "number" }, photo_id: str("ph_… from the message"), note: str("what was read") }, ["asset", "metric", "value"]),
      run: async (i, c) => {
        const asset = String(i.asset).toLowerCase().replace(/[^a-z0-9_.-]+/g, "_"), metric = String(i.metric).toLowerCase().replace(/[^a-z0-9_.-]+/g, "_");
        const r = await el("/api/telemetry/ingest", "POST", [{ asset, metric, value: i.value }]);
        if (i.photo_id) await ctx.field.attach(i.photo_id, { note: `${asset}.${metric} = ${i.value}${i.note ? ` (${i.note})` : ""}` }).catch(() => {});
        return { saved: `${asset}.${metric} = ${i.value}`, alerts: (r.transitions ?? []).map((t) => t.detail) };
      }
    },
    {
      name: "photos_recent", group: "field", title: "Recent photos", description: "Photos people sent (WhatsApp, Telegram, checklists), newest first, with links.",
      input_schema: S({ person: str("name"), case_id: str("case"), limit: { type: "number" } }), run: async (i) => ctx.field.photos(i)
    },
    {
      name: "photo_attach", group: "field", title: "Add a photo to a case", write: true,
      description: "Adds a photo to a case as evidence (before/after, damage, a finished job), with a note.",
      input_schema: S({ photo_id: str("ph_…"), case_id: str("case id"), note: str("what it shows") }, ["photo_id"]), run: async (i) => ctx.field.attach(i.photo_id, i)
    },
    {
      name: "checklist_list", group: "field", title: "Checklists", description: "Saved checklists (inspections, permits, start-up, handover) and their items.",
      input_schema: S({}), run: async () => ctx.field.checklists()
    },
    {
      name: "checklist_save", group: "field", title: "Make or change a checklist", write: true,
      description: "Saves a checklist people fill on their phone. Items: { text, kind: yes_no | number | photo | text, expect: yes|no (for yes_no), min, max, unit (for number), photo: true to need a photo, required }. Plain strings become yes/no items. Show the items to the person and save after they agree.",
      input_schema: S({ name: str("e.g. Forklift daily check"), zone: str("zone"), items: { type: "array", items: { anyOf: [{ type: "string" }, { type: "object", additionalProperties: true }] } } }, ["name", "items"]),
      run: async (i, c) => ctx.field.saveChecklist(i, c.worker?.id)
    },
    {
      name: "checklist_send", group: "field", title: "Send a checklist link", write: true,
      description: "Sends a person a phone link to fill a checklist (with photos). Their answers come back here; any finding (a 'no', a number out of range) becomes an alert: field/checklist_finding. Without 'to', it only makes the link.",
      input_schema: S({ checklist: str("name or id"), to: str("person from People"), channel: { type: "string", enum: ["whatsapp", "sms", "telegram", "email", "slack", "teams"] }, case_id: str("case it belongs to"), hours: { type: "number", description: "link valid for (default 24)" } }, ["checklist"]),
      run: async (i, c) => ctx.field.send({ ...i, worker: c.worker?.id })
    },
    {
      name: "checklist_results", group: "field", title: "Checklist results", description: "Filled and open checklists: who, when, findings, missing items.",
      input_schema: S({ status: { type: "string", enum: ["open", "done"] }, checklist: str("name"), limit: { type: "number" } }), run: async (i) => ctx.field.runs(i)
    },
    {
      name: "weather_now", group: "field", title: "Site weather and heat stress",
      description: "Weather at the site now and for 12 hours: heat index with the work/rest band and advice, thunderstorms, wind gusts for cranes and work at height.",
      input_schema: S({}), run: async () => ctx.field.weather(), safe_for_outside: true
    },

    {
      name: "history_query", group: "telemetry", title: "Plant history",
      description: "History of one tag over a time range, from the site historian (AVEVA PI, InfluxDB) when one is connected, else the platform's own readings: min, max (and when), average, first, last and up to 120 points. tag: asset.metric (dg1.oil_temp), a PI tag, or measurement.field for InfluxDB. from/to: 7d, 24h, 90m or a date.",
      input_schema: S({ tag: str("tag"), from: str("e.g. 7d, 24h, 2026-12-01"), to: str("default now"), every: str("InfluxDB window, e.g. 1h") }, ["tag"]),
      run: async (i) => ctx.records.history(i), safe_for_outside: true
    },

    // ── Maintenance ──
    {
      name: "workorder_create", group: "maintenance", title: "Raise a work order", write: true,
      description: "Raises a maintenance work order (kept on the platform, and raised in Maximo, UpKeep or SAP PM when one is connected). Give a clear title, the asset or location, what was seen, and priority. Link the case.",
      input_schema: S({ title: str("what needs fixing"), details: str("what was seen, readings, photo ids"), asset: str("asset, e.g. dg1, conveyor_2"), location: str("where"), priority: { type: "string", enum: ["urgent", "high", "normal", "low"] },
        kind: { type: "string", enum: ["corrective", "breakdown", "preventive", "safety", "inspection"] }, case_id: str("case it belongs to"), owner: str("person to do it") }, ["title"]),
      run: async (i, c) => ctx.maintenance.create({ ...i, by: c.worker?.id })
    },
    {
      name: "workorder_list", group: "maintenance", title: "Work orders", description: "Work orders, newest first: open ones, or by asset. Shows the maintenance system's number and status.",
      input_schema: S({ open: { type: "boolean" }, status: { type: "string", enum: ["open", "in_progress", "waiting", "done", "cancelled"] }, asset: str("asset or words in the title"), limit: { type: "number" } }),
      run: async (i) => ctx.maintenance.list(i)
    },
    {
      name: "workorder_update", group: "maintenance", title: "Update a work order", write: true,
      description: "Changes a work order's status (in_progress, waiting, done, cancelled), owner, or adds a note (what the technician said).",
      input_schema: S({ id: str("WO-… or the maintenance system's number"), status: { type: "string", enum: ["open", "in_progress", "waiting", "done", "cancelled"] }, owner: str("person"), note: str("note") }, ["id"]),
      run: async (i, c) => ctx.maintenance.update(i.id, i, c.worker?.id)
    },

    // ── Who is where, mustering, incidents ──
    {
      name: "who_is_where", group: "safety", title: "Who is on site",
      description: "People on site now and their last zone, from badge readers and location tags (or attendance when there are none). Filter by zone, e.g. to see who is inside a confined space or near a crane.",
      input_schema: S({ zone: str("zone or part of its name") }), run: async (i) => ctx.safety.onSite(i)
    },
    {
      name: "muster_start", group: "safety", title: "Start an emergency muster", write: true,
      description: "Starts a roll call: everyone on site (or in a zone) is asked 'Are you safe?' on WhatsApp, then by call; the PA announces it. Use only for a real emergency (fire, gas leak, evacuation).",
      input_schema: S({ reason: str("e.g. Fire in compressor house"), zone: str("only this zone (default whole site)") }, ["reason"]),
      run: async (i, c) => ctx.safety.start({ ...i, by: c.worker?.id ?? "worker" })
    },
    {
      name: "muster_status", group: "safety", title: "Roll call", description: "The running (or last) muster: who is safe, who needs help, who is still missing.",
      input_schema: S({ id: str("muster id (default the running one)") }), run: async (i) => ctx.safety.status(i.id)
    },
    {
      name: "muster_mark_safe", group: "safety", title: "Mark someone safe", write: true,
      description: "Marks a person safe in the running muster when a supervisor confirms it (say who confirmed in the note).",
      input_schema: S({ name: str("person"), note: str("who confirmed, where") }, ["name", "note"]), run: async (i) => ({ marked: await ctx.safety.markSafe(i.name, i.note) })
    },
    {
      name: "muster_end", group: "safety", title: "End the muster", write: true,
      description: "Ends the roll call and closes its case with the result. Only when the person in charge says the emergency is over.",
      input_schema: S({ note: str("who called it off and why") }, ["note"]), run: async (i, c) => ctx.safety.end(null, { by: c.worker?.id, note: i.note })
    },
    {
      name: "incident_report", group: "safety", title: "Report an incident", write: true,
      description: "Records an incident, injury, near miss, unsafe act or condition, or observation, with zone, severity, people and photo ids. Serious ones open a case and go to the EHS system and the people set for it. Ask what happened, where, when, who; never guess.",
      input_schema: S({ kind: { type: "string", enum: ["incident", "injury", "near_miss", "unsafe_act", "unsafe_condition", "observation", "environment", "property_damage"] }, title: str("one line"), details: str("what happened, causes, action taken"),
        zone: str("where"), severity: { type: "string", enum: ["low", "medium", "high", "critical"] }, people: { type: "array", items: { type: "string" } }, photo_ids: { type: "array", items: { type: "string" } }, reported_by: str("who told you"), when: str("when it happened"), case_id: str("case") }, ["kind", "title"]),
      run: async (i, c) => ctx.records.report(i, c.worker?.id)
    },
    {
      name: "incident_list", group: "safety", title: "Incidents", description: "Incidents, near misses and observations, with counts by kind (for safety reports and toolbox talks).",
      input_schema: S({ kind: str("kind"), zone: str("zone"), since: str("e.g. 30d"), limit: { type: "number" } }), run: async (i) => ctx.records.incidents(i)
    },

    // ── People systems ──
    {
      name: "attendance_today", group: "workforce", title: "Who is in today",
      description: "From attendance punches: who is in now, who has left, and who is on shift but has not punched in. Filter by zone or shift.",
      input_schema: S({ zone: str("zone"), shift: str("shift name") }), run: async (i) => ctx.workforce.today(i)
    },
    {
      name: "attendance_record", group: "workforce", title: "Record a punch", write: true,
      description: "Records an in or out for a person when the machine missed it (a supervisor says so). Say who told you in the note.",
      input_schema: S({ person: str("name from People"), kind: { type: "string", enum: ["in", "out"] }, at: str("time, e.g. 2026-12-07 06:05; default now"), note: str("who said so") }, ["person", "kind"]),
      run: async (i, c) => {
        const p = await ctx.people.get(i.person);
        if (!p) throw Object.assign(new Error(`${i.person} is not in People`), { status: 404 });
        return ctx.workforce.ingest([{ employee_id: p.employee_id ?? p.id, name: p.name, type: i.kind, time: i.at ?? new Date().toISOString(), note: i.note, by: c.worker?.id }], "manual");
      }
    },
    {
      name: "calendar_events", group: "workforce", title: "Calendar",
      description: "Events from the site's calendars (signed-in Google Calendar and Outlook accounts, and iCal links): shutdowns, maintenance windows, audits, holidays, leave. Next 7 days by default, or a range, or a search.",
      input_schema: S({ calendar: str("calendar name"), from: str("start date"), to: str("end date"), q: str("search text") }), run: async (i) => ctx.workforce.events(i)
    },

    // VariPhi Vision VMS (built in; only when it is set up in Settings → Integrations)
    ...visionTools(ctx),
    // VIOT asset telemetry (built in; only when it is set up)
    ...viotTools(ctx),
    // VariPhi Foundry (built in; only when it is set up)
    ...foundryTools(ctx),
    // SUMI (built in; only when it is set up in Settings → Integrations)
    {
      name: "sumi_call", group: "sumi", title: "SUMI call", write: true, sumi: true,
      description: "SUMI phones a person and talks to them in their language (Hindi, Gujarati, Tamil, English…), then reports what they said. 'to' is a name from People or a phone number (+91…). 'message' is what SUMI should tell or ask them.",
      input_schema: S({ to: str("person's name or phone number"), message: str("what to tell or ask"), language: str("hi, en, gu, ta, mr, bn…"), event_id: str("related job") }, ["to", "message"]),
      run: async (i, c) => ({ ...(await ctx.channels.send({ channel: "call", to: i.to, text: i.message, language: i.language, event_id: i.event_id, from: c.worker, thread_id: c.threadId })), note: "The result comes back to this chat by itself when the call ends." })
    },
    {
      name: "sumi_agent", group: "sumi", title: "My SUMI agent", sumi: true, safe_for_outside: true,
      description: "Which SUMI agent this worker calls and messages through (its own, the shared one, or none), and a preview of what it says on a call.",
      input_schema: S({ language: str("hi, en, …: which language version to check") }, []),
      run: async (i, c) => ({ uses: await ctx.sumiAgents.resolve(c.worker?.id, "call", i.language), own: await ctx.sumiAgents.rows(c.worker?.id),
        preview: await ctx.sumiAgents.preview(c.worker?.id ?? "*", { language: i.language }).catch((e) => ({ error: e.message })) })
    },
    {
      name: "sumi_agent_create", group: "sumi", title: "Make my own SUMI agent", write: true, sumi: true,
      description: "Makes this worker its own SUMI call agent (from its name, role and site) and publishes it, so its calls are in its own name and voice. Optional language makes a version for that language (hi, en, gu…). Needs an admin's approval. Use it when asked to set up or refresh the worker's own SUMI agent.",
      input_schema: S({ language: str("hi, en, gu… (empty = one agent for all languages)") }, []),
      run: async (i, c) => ctx.sumiAgents.create(c.worker?.id, { language: i.language || "*", by: c.worker?.name ?? "worker" })
    },
    {
      name: "sumi_result", group: "sumi", title: "SUMI call result", sumi: true, safe_for_outside: true,
      description: "What happened on a SUMI call: status, outcome, a summary, the fields SUMI noted (e.g. acknowledged, ETA) and the last lines of the transcript.",
      input_schema: S({ conversation_id: str("from sumi_call or send_message") }, ["conversation_id"]),
      run: async (i) => ctx.sumi.conversation(i.conversation_id)
    },
    {
      name: "sumi_recent", group: "sumi", title: "Recent SUMI calls", sumi: true, safe_for_outside: true,
      description: "Recent SUMI calls and messages: who, channel, status and outcome.",
      input_schema: S({ person: str("optional name"), limit: { type: "number" } }),
      run: async (i) => (await ctx.db.query(`SELECT id, channel, person, status, followup_id, event_id, created_at, done_at, result->>'outcome' outcome, result->>'summary' summary
        FROM sumi_conversations WHERE ($1::text IS NULL OR person ILIKE '%'||$1||'%') ORDER BY created_at DESC LIMIT $2`, [i.person ?? null, Math.min(Number(i.limit ?? 10), 50)])).rows
    },

    // Knowledge: the site's SOPs and manuals (Postgres full-text search, no AI)
    {
      name: "knowledge_search", group: "knowledge", title: "Search SOPs and manuals", safe_for_outside: true,
      description: "Searches the site's own documents (SOPs, manuals, permits, safety rules) and returns the best passages with document names. Use it whenever a procedure or rule is needed; quote what it returns.",
      input_schema: S({ q: str("what to look for, e.g. 'conveyor lockout procedure'"), limit: { type: "integer", description: "passages, default 4" } }, ["q"]),
      run: async (i) => ctx.knowledge.search(i.q, { limit: i.limit })
    },
    // Channels and routing (set up by chat)
    {
      name: "channels_overview", group: "integrations", title: "Channels and routing",
      description: "Shows connected integrations, their endpoints (SUMI agents and omni agent, WhatsApp number, Telegram bot, PA voice) and the routing table: which endpoints carry each channel, language, purpose, zone or worker, in order. Call channels_sync first if an integration was just connected.",
      input_schema: S({}),
      run: async () => { const o = await ctx.router.overview(); return { connectors: o.connectors, endpoints: o.endpoints.map((e) => ({ id: e.id, name: e.name, channels: e.channels, status: e.status, health: e.health })), routes: o.routes.map((r) => ({ id: r.id, channel: r.channel, language: r.language, purpose: r.purpose, zone: r.zone, worker: r.worker, endpoints: r.endpoints, enabled: r.enabled })) }; }
    },
    {
      name: "channels_sync", group: "integrations", title: "Refresh endpoints",
      description: "Reads the endpoints every connected integration offers (for SUMI: its agents and omni agent) into the channel list.",
      input_schema: S({}), run: async () => (await ctx.router.sync()).map((e) => ({ id: e.id, name: e.name, channels: e.channels, status: e.status }))
    },
    {
      name: "channel_route_set", group: "integrations", title: "Set a route", write: true,
      description: "Adds or changes a routing rule: for a channel (call, whatsapp, telegram, sms, email, rcs, pa), optionally only a language, purpose (safety, ask, approval, chase…), zone or worker, the endpoints to try in order (first choice, then fallbacks). Leave the optional fields empty for the site default. Endpoint ids come from channels_overview. Needs a person's approval.",
      input_schema: S({ channel: str("call | whatsapp | telegram | sms | email | rcs | pa"), endpoints: { type: "array", items: { type: "string" }, description: "endpoint ids in order" },
        language: str("e.g. hi (optional)"), purpose: str("optional"), zone: str("optional"), worker: str("worker id (optional)"), id: { type: "integer", description: "route id to change (optional)" }, enabled: { type: "boolean" } }, ["channel", "endpoints"]),
      run: async (i, c) => ctx.router.setRoute(i, c.author ?? c.worker?.id)
    },
    {
      name: "channel_route_delete", group: "integrations", title: "Remove a route", write: true,
      description: "Removes a routing rule by id. Needs a person's approval.", input_schema: S({ id: { type: "integer" } }, ["id"]),
      run: async (i) => ctx.router.deleteRoute(i.id)
    },
    {
      name: "channel_explain", group: "integrations", title: "Which endpoint would be used",
      description: "Says which endpoint a call or message would go through, and the fallbacks, for a channel, language, purpose, zone and worker. Sends nothing.",
      input_schema: S({ channel: str("call | whatsapp | telegram | sms | email | rcs | pa"), language: str("optional"), purpose: str("optional"), zone: str("optional"), worker: str("optional") }, ["channel"]),
      run: async (i) => ctx.router.explain(i)
    },
    {
      name: "channel_ensure", group: "integrations", title: "Set up a channel", write: true,
      description: "Makes sure calls or messages on a channel (call, whatsapp, sms, email, rcs, pa) can go out, optionally in one language: uses an agent that already serves it, otherwise makes one through the connected integration (SUMI) and routes the channel to it. Nobody fills routes by hand. Workflow changes do this by themselves when approved, so use it only when asked to set up a channel. Needs a person's approval.",
      input_schema: S({ channel: str("call | whatsapp | sms | email | rcs | pa"), language: str("e.g. hi (optional)") }, ["channel"]),
      run: async (i, c) => ctx.router.ensure({ channel: i.channel, language: i.language, by: c.author })
    },
    {
      name: "channel_agent_make", group: "integrations", title: "Make a shared SUMI agent", write: true,
      description: "Makes one shared agent in SUMI for a channel (call, whatsapp, sms, email, rcs) and language from the platform's template; it speaks as whichever worker sends (the worker's name and persona are filled on every call or message). Returns its endpoint id for channel_route_set. Needs a person's approval.",
      input_schema: S({ channel: str("call | whatsapp | sms | email | rcs"), language: str("e.g. hi, or * for the worker's languages"), persona: str("optional name it presents"), gender: str("female | male (calls)") }, ["channel"]),
      run: async (i, c) => { const r = await ctx.router.connectors.sumi.provision({ channel: i.channel, language: i.language ?? "*", persona: i.persona, gender: i.gender, by: c.author }); await ctx.router.sync(); return { ...r, endpoint: `sumi:${r.agent_id}` }; }
    },
    // Voice
    {
      name: "voice_announce", group: "voice", title: "PA announcement", write: true,
      description: "Makes a spoken announcement in the site's language (for example a danger-zone warning) and sends it to the PA system for a zone. Keep it to one or two short sentences.",
      input_schema: S({ text: str("what to say"), language: str("e.g. hi, en, ta; default the site's PA language"), zone: str("zone id") }, ["text"]),
      run: async (i, c) => ctx.voice.announce({ ...i, worker: c.worker.id })
    },

    // People directory
    {
      name: "people_find", group: "directory", title: "Find people", safe_for_outside: true,
      description: "Looks up people in the enterprise directory: name, role, zone, language, shift, and how to reach them (phone, WhatsApp, Telegram, email, preferred channels). Spellings are matched loosely (Nitish finds Nithish); a result marked similar_name is a close spelling: say the name you found.",
      input_schema: S({ q: str("name or words"), role: str("e.g. supervisor, shift_in_charge"), zone: str("zone id") }),
      run: async (i, c) => (await ctx.people.search({ ...i, worker: c.worker.id })).map((p) => ({ id: p.id, name: p.name, role: p.role, zone: p.zone, language: p.language, shift: p.shift, channels: p.channels, has: { phone: !!p.phone, whatsapp: !!p.whatsapp, telegram: !!p.telegram, email: !!p.email } }))
    },
    {
      name: "people_add", group: "directory", title: "Add a person", write: true,
      description: "Adds a person to People so workers can reach them. Mandatory: name, role, mobile number with country code, language. Before calling, ask the user for anything mandatory you do not know: never guess a number or a role. Also offer the useful extras (zone, shift, WhatsApp if different, email, first channel, which workers may reach them). Call once with confirmed false: you get back what is missing (with the questions to ask) or a summary. Show the summary, ask the user to confirm, then call again with confirmed true.",
      input_schema: S({ name: str("full name"), role: str("e.g. shift_in_charge, supervisor, ops_head, technician"), phone: str("mobile with country code, e.g. +91 98765 43210"), language: str("e.g. Hindi, English, Gujarati"),
        zone: str("zone or area, or all"), shift: str("shift name (A) or hours (06:00-14:00)"), whatsapp: str("if different from the phone"), email: str("email"), telegram: str("Telegram chat id"),
        channels: { type: "array", items: { type: "string", enum: ["whatsapp", "call", "sms", "telegram", "email", "slack", "teams"] }, description: "order to try" }, employee_id: str("ID in the HRMS or attendance system, if known"), badge: str("access card / tag number, if known"), workers: { type: "array", items: { type: "string" }, description: "worker ids that may reach them; empty = all" },
        notes: str("anything else"), confirmed: { type: "boolean", description: "true only after the user confirmed the summary" } }),
      run: async (i, c) => {
        const { confirmed, ...p } = i;
        const cc = await ctx.people.cc();
        const missing = checkPerson(p, cc);
        if (missing.length) return { saved: false, missing: [...new Set(missing.map((x) => x.field))], ask_the_user: missing.map((x) => x.ask), note: "Ask the user these questions, then call people_add again with the answers." };
        let ready;
        try { ready = await ctx.people.prepare(p); } catch (e) { return { saved: false, problem: e.message, note: "Tell the user and ask how to go on." }; }
        if (await ctx.people.get(ready.name)) return { saved: false, problem: `${ready.name} is already in People. Use people_update to change them, or ask for a fuller name.` };
        const summary = { name: ready.name, role: ready.role, phone: ready.phone, whatsapp: ready.whatsapp, language: languageName(ready.language), zone: ready.zone ?? "(not set)", shift: ready.shift ?? "(not set)",
          email: ready.email ?? "(not set)", channels: ready.channels?.length ? ready.channels : ["whatsapp", "call", "email"], reachable_by: ready.workers?.length ? ready.workers : "every worker" };
        const optional = OPTIONAL_PEOPLE.filter((o) => ready[o.key] == null || (Array.isArray(ready[o.key]) && !ready[o.key].length)).map((o) => o.ask);
        if (!confirmed) return { saved: false, summary, could_also_ask: optional.slice(0, 4), note: "Show this summary to the user and ask them to confirm (and whether to add any of the extras). Then call again with confirmed true." };
        const saved = await ctx.people.save(p, c.author ?? c.worker?.id);
        await activity(db, c.worker?.id ?? null, "people", `${c.worker?.name ?? "A worker"} added ${saved.name} (${String(saved.role).replace(/_/g, " ")}) to People${c.author ? ` for ${c.author}` : ""}`);
        return { saved: true, id: saved.id, name: saved.name, role: saved.role, phone: saved.phone, language: saved.language };
      }
    },
    {
      name: "people_update", group: "directory", title: "Change a person", write: true,
      description: "Changes a person in People (new number, role, shift, language, zone, channels…). Ask the user for the exact new values; call once with confirmed false to see the change, confirm it with the user, then call with confirmed true. Mandatory details cannot be emptied.",
      input_schema: S({ person: str("name or id"), changes: { type: "object", additionalProperties: true, description: "fields to change, e.g. { \"phone\": \"+91…\", \"shift\": \"B\" }" }, confirmed: { type: "boolean" } }, ["person", "changes"]),
      run: async (i, c) => {
        const cur = await ctx.people.get(i.person);
        if (!cur) return { saved: false, problem: `${i.person} is not in People. Use people_add to add them.` };
        const allowed = ["name", "role", "phone", "language", "zone", "shift", "whatsapp", "email", "telegram", "channels", "workers", "notes", "active"];
        const changes = Object.fromEntries(Object.entries(i.changes ?? {}).filter(([k]) => allowed.includes(k)));
        if (!Object.keys(changes).length) return { saved: false, problem: `Nothing to change. Fields: ${allowed.join(", ")}.` };
        let ready;
        try { ready = await ctx.people.prepare({ ...changes, id: cur.id }, { existing: cur }); } catch (e) { return { saved: false, problem: e.message, ask_the_user: e.problems?.map((x) => x.ask) }; }
        const diff = Object.fromEntries(Object.keys(changes).map((k) => [k, { from: cur[k] ?? null, to: ready[k] ?? null }]));
        if (!i.confirmed) return { saved: false, person: cur.name, change: diff, note: "Show this change to the user and ask them to confirm. Then call again with confirmed true." };
        const saved = await ctx.people.save({ ...cur, ...changes, id: cur.id }, c.author ?? c.worker?.id);
        await activity(db, c.worker?.id ?? null, "people", `${c.worker?.name ?? "A worker"} changed ${saved.name}: ${Object.keys(changes).join(", ")}`);
        return { saved: true, id: saved.id, name: saved.name, changed: Object.keys(changes) };
      }
    },
    {
      name: "people_contact", group: "directory", title: "Contact a person", write: true,
      description: "Reaches a person from the directory on their preferred channel (or the one you name): SUMI calls or WhatsApp in their language, the WhatsApp/Telegram bot, or email.",
      input_schema: S({ person: str("name or id from the directory"), text: str("message"), channel: { type: "string", enum: ["whatsapp", "call", "sms", "telegram", "email", "slack", "teams"] }, event_id: str("related job") }, ["person", "text"]),
      run: async (i, c) => {
        const p = await ctx.people.get(i.person) ?? await ctx.people.closest(i.person, c.worker.id);
        if (!p || !allows(p, c.worker.id)) throw new Error(`${i.person} is not in the People directory for this worker`);
        const order = i.channel ? [i.channel] : (p.channels ?? ["whatsapp", "call", "email"]);
        let last;
        for (const ch of order) {
          try { return { ...(await ctx.channels.send({ channel: ch, to: p.name, text: i.text, language: p.language, event_id: i.event_id, from: c.worker, thread_id: c.threadId })), ...(ch === "call" ? { note: "The call's result comes back to this chat by itself when it ends." } : {}) }; }
          catch (err) { last = err; }
        }
        throw last ?? new Error("no way to reach this person");
      }
    },
    // Vision
    {
      name: "camera_look", group: "vision", title: "Look at camera",
      description: "Takes a still from a camera and shows it to you so you can see what is happening. Ask a clear question.",
      input_schema: S({ camera: str("camera id, e.g. 14"), question: str("what to check") }, ["camera"]),
      safe_for_outside: true,
      run: async (i) => {
        if (await ctx.vms?.ready()) {
          const img = await ctx.vms.snapshot(i.camera);
          return { __content: [
            { type: "image", source: { type: "base64", media_type: img.type, data: img.bytes.toString("base64") } },
            { type: "text", text: `Live still from camera ${i.camera} (VariPhi Vision VMS) at ${new Date().toISOString()}. ${i.question ?? ""}` }] };
        }
        const snap = await mod(ctx.site, "vms", "/snapshot", "POST", { camera: i.camera });
        const base = moduleBase(ctx.site, "vms");
        const url = new URL(snap.url, base + "/").toString();
        let img;
        try { img = await fetchBytes(url, moduleHeaders("vms")); } catch (e) { return { camera: i.camera, snapshot_id: snap.snapshot_id, note: `Still taken (${snap.snapshot_id}) but could not be downloaded: ${e.message}` }; }
        if (!/^image\/(jpeg|png|gif|webp)$/.test(img.type)) {
          return { camera: i.camera, snapshot_id: snap.snapshot_id, note: `Still ${snap.snapshot_id} from camera ${i.camera} is a ${img.type || "unknown"} file I cannot view (this happens with the sample camera). Real cameras send JPEG.` };
        }
        return {
          __content: [
            { type: "image", source: { type: "base64", media_type: img.type, data: img.bytes.toString("base64") } },
            { type: "text", text: `Still ${snap.snapshot_id} from camera ${i.camera} at ${snap.at ?? new Date().toISOString()}. ${i.question ?? ""}` }
          ]
        };
      }
    }
  ];
}

// ── Desk tools ──
function deskTools(ctx) {
  const d = () => ctx.desk;
  const caseOf = (i, call) => i.case_id ?? (String(call?.threadId ?? "").startsWith("case-") ? call.threadId.slice(5) : null);
  const need = (id) => { if (!id) throw Object.assign(new Error("which case? give case_id"), { status: 422 }); return id; };
  const T = (name, title, description, input_schema, run, extra = {}) => ({ name, group: "desk", title, description, input_schema, run, ...extra });
  const brief = (c) => ({ case_id: c.id, title: c.title, status: c.status, priority: c.priority_name, worker: c.worker_id, due_at: c.due_at, waiting_on: c.waiting_on ?? null, updated_at: c.updated_at });
  return [
    T("case_list", "My cases", "Your cases (or a colleague's): status, priority, what each waits on.", S({ worker: str("worker id; default you"), status: str("e.g. waiting,blocked"), all: { type: "boolean", description: "include today's closed ones" } }),
      async (i, call) => (await d().list({ worker: i.worker ?? call.worker?.id, status: i.status, open: !i.all, since: i.all ? new Date(Date.now() - 864e5) : undefined })).map(brief), { safe_for_outside: true }),
    T("case_get", "Case file", "One case with its whole history and open questions.", S({ case_id: str("CS-0001 or a job id") }, ["case_id"]),
      async (i) => { const c = await d().get(i.case_id); return { ...brief(c), summary: c.summary, log: c.log.slice(-40), waits: c.waits.map((w) => ({ code: w.code, question: w.question, status: w.status, answer: w.answer, by: w.answered_by, asked: w.asked })) }; }, { safe_for_outside: true }),
    T("case_open", "Open case", "Opens a case for work that will take time (follow it up, ask people, come back to it). Use it when someone asks for something you cannot finish in this reply.", S({ title: str("what has to be done"), priority: { type: "string", enum: ["urgent", "high", "normal", "low"] }, due_in_min: { type: "integer" }, note: str("details"), worker: str("owner; default you") }, ["title"]),
      async (i, call) => brief(await d().open({ title: i.title, worker: i.worker ?? call.worker?.id ?? "brain", priority: i.priority ?? "normal", due_at: i.due_in_min ? new Date(Date.now() + i.due_in_min * 60000) : null, text: i.note, source: call.channel ?? "chat", by: call.author ?? call.worker?.id })), { write: true, safe_for_outside: true }),
    T("case_note", "Case note", "Adds a note to a case's history.", S({ case_id: str("case"), text: str("note") }, ["text"]),
      async (i, call) => { await d().log(need(caseOf(i, call)), call.worker?.id, "note", i.text); return { ok: true }; }, { write: true, safe_for_outside: true }),
    T("case_ask", "Ask and wait", "Asks a person (role or name from People) or a colleague worker, and waits as long as it takes; their answer brings the case back to you. Approvals must come from a person: kind approval never goes to a colleague. Default ladder: WhatsApp 2 min, then a SUMI call, then the person above.",
      S({ case_id: str("case"), question: str("the question, short and clear"), to: str("role or name (people)"), colleague: str("worker id (facts only)"), answers: { type: "array", items: { type: "string" } }, kind: { type: "string", enum: ["answer", "approval", "ack"] }, deadline_min: { type: "integer" }, channels: { type: "array", items: { type: "string" }, description: "ladder order, e.g. [\"whatsapp\",\"call\"]" }, close_on: { type: "array", items: { type: "string" }, description: "answers that finish the case: on one of these it closes itself, no further session (e.g. [\"done\"])" } }, ["question"]),
      async (i, call) => {
        if (i.colleague && i.kind === "approval") throw Object.assign(new Error("an approval must come from a person, not a colleague worker"), { status: 422 });
        if (!i.to && !i.colleague) throw Object.assign(new Error("ask whom? give to (a person or role) or colleague (a worker)"), { status: 422 });
        const w = await d().ask({ case_id: caseOf(i, call), worker: call.worker?.id ?? "brain", kind: i.kind ?? "answer", question: i.question, to: i.to, colleague: i.colleague, answers: i.answers, close_on: i.close_on,
          ladder: i.channels?.length ? i.channels.map((c, n) => ({ channel: c, wait_s: n === 0 ? 120 : 180 })) : undefined, deadline_s: i.deadline_min ? i.deadline_min * 60 : undefined });
        return { code: w.code, asked: w.asked, status: w.status, note: "Saved. You will get the case back when they answer (or at the deadline). End this session now." };
      }, { write: true }),
    T("case_snooze", "Look again later", "Puts the case aside until a time (e.g. to check again in 30 min).", S({ case_id: str("case"), minutes: { type: "integer" }, reason: str("why") }, ["minutes"]),
      async (i, call) => { const c = await d().set(need(caseOf(i, call)), { status: "snoozed", next_at: new Date(Date.now() + Math.max(1, i.minutes) * 60000) }, call.worker?.id, `Look again in ${i.minutes} min${i.reason ? `: ${i.reason}` : ""}`); return brief(c); }, { write: true }),
    T("case_done", "Close case", "Closes a case with a one-line summary. Add a lesson if you learned something for next time (a person approves it before it is used).", S({ case_id: str("case"), summary: str("what was done"), lesson: str("optional: what to do differently next time") }, ["summary"]),
      async (i, call) => brief(await d().close(need(caseOf(i, call)), { summary: i.summary, lesson: i.lesson, by: call.worker?.id })), { write: true }),
    T("case_handover", "Hand over case", "Gives the case to a colleague worker with a note; it keeps its history.", S({ case_id: str("case"), worker: str("colleague worker id"), note: str("what they need to know") }, ["worker", "note"]),
      async (i, call) => brief(await d().handover(need(caseOf(i, call)), i.worker, i.note, call.worker?.id)), { write: true }),
    T("case_escalate", "Needs a person", "Marks the case blocked and tells your manager: use when a person must decide or you are stuck.", S({ case_id: str("case"), reason: str("what a person must decide") }, ["reason"]),
      async (i, call) => { const id = need(caseOf(i, call)); const c = await d().set(id, { status: "blocked" }, call.worker?.id, `Needs a person: ${i.reason}`); await d().tell(c.worker_id, `${id} needs you: ${i.reason}`, { case_id: id }); return brief(c); }, { write: true }),
    T("wait_reply", "Answer a colleague", "Answers a question a colleague worker asked you (its code). Facts only: you cannot give approvals.", S({ code: str("the 4-letter code"), answer: str("one of its answers"), note: str("what you found") }, ["code", "answer"]),
      async (i, call) => { const r = await d().answer(i.code, { answer: i.answer, said: i.note, actor: { type: "worker", name: call.worker?.id, channel: "worker" } }); return { ok: r.ok, note: r.note }; }, { write: true }),
    T("wait_list", "Open questions", "Questions waiting for an answer (yours, or all).", S({ mine: { type: "boolean" } }),
      async (i, call) => (await d().waits({ status: "open", worker: i.mine === false ? undefined : call.worker?.id })).map((w) => ({ code: w.code, case_id: w.case_id, question: w.question, answers: w.answers, asked: w.asked, kind: w.kind, since: w.created_at, deadline: w.deadline })), { safe_for_outside: true })
  ];
}

// ── VariPhi Foundry tools ──
function foundryTools(ctx) {
  const f = () => ctx.foundry;
  const enc = encodeURIComponent;
  const arr = (x, ...keys) => (Array.isArray(x) ? x : keys.map((k) => x?.[k]).find(Array.isArray) ?? []);
  const T = (name, title, description, input_schema, run, extra = {}) => ({ name, group: "foundry", title, description, input_schema, run, foundry: true, ...extra });
  const still = async (camera) => {
    if (!(await ctx.vms?.ready())) throw Object.assign(new Error("Checking a camera needs VariPhi Vision VMS (Settings → Integrations)"), { status: 422 });
    const img = await ctx.vms.snapshot(camera);
    return { ...img, name: `camera-${camera}.jpg` };
  };
  const brief = (j) => ({ training_id: j.training_id ?? j.id, model: j.model_name ?? j.name ?? null, dataset: j.dataset_name ?? null, type: j.model_type ?? null, status: j.status ?? null,
    epoch: j.current_epoch ?? j.epoch ?? null, epochs: j.epochs ?? null, owner: j.owner_name ?? j.owner ?? null, started: j.created_at ?? j.started_at ?? null });
  return [
    T("foundry_status", "Foundry status", "Is VariPhi Foundry up, its GPUs (use, memory), jobs running, models loaded.", S({}),
      async () => { const h = await fetch(`${f().base(await f().cfg())}/health`).then((r) => r.json()).catch(() => null); const m = await f().api("/monitor").catch(() => null);
        return { health: h, gpus: (m?.gpus ?? m?.gpu ?? []).map?.((g) => ({ name: g.name, util: g.utilization ?? g.util ?? g.gpu_util, memory_used: g.memory_used ?? g.mem_used, memory_total: g.memory_total ?? g.mem_total })) ?? null, jobs: m?.jobs ?? m?.platform_jobs ?? null }; }, { safe_for_outside: true }),
    T("foundry_datasets", "Foundry datasets", "Datasets in Foundry (name, images, classes, versions).", S({}),
      async () => arr(await f().api("/datasets"), "datasets", "items").map((d) => (typeof d === "string" ? { name: d } : { name: d.name ?? d.dataset_name, images: d.image_count ?? d.images ?? null, classes: d.classes ?? d.class_names ?? null, version: d.active_version ?? d.version ?? null, owner: d.owner_name ?? null })), { safe_for_outside: true }),
    T("foundry_dataset", "Dataset details", "One dataset: images and labels per class, versions, and whether its structure is valid.", S({ name: str("dataset name") }, ["name"]),
      async (i) => ({ statistics: await f().api(`/datasets/${enc(i.name)}/statistics`), versions: await f().api(`/datasets/${enc(i.name)}/versions`).catch(() => null), validation: await f().api(`/datasets/validate/${enc(i.name)}`).catch(() => null) }), { safe_for_outside: true }),
    T("foundry_trainings", "Foundry trainings", "Trainings (newest first): model, dataset, status, epochs.", S({ status: str("e.g. running, completed, failed"), limit: { type: "number" } }),
      async (i) => arr(await f().api("/training-jobs"), "training_jobs", "jobs", "items").map(brief).filter((j) => !i.status || String(j.status).toLowerCase().includes(String(i.status).toLowerCase())).slice(0, i.limit ?? 25), { safe_for_outside: true }),
    T("foundry_training", "Training details", "One training: settings, status, the last metrics (mAP, precision, recall, losses) and, if asked, the end of its log.", S({ training_id: str("training id"), log: { type: "boolean" } }, ["training_id"]),
      async (i) => { const j = await f().api(`/training-jobs/${enc(i.training_id)}`); const m = await f().api(`/training-jobs/${enc(i.training_id)}/metrics`).catch(() => null);
        const rows = arr(m, "metrics", "rows", "data"); const lg = i.log ? await f().api(`/training-jobs/${enc(i.training_id)}/logs`).catch(() => null) : null;
        return { ...brief(j), settings: { epochs: j.epochs, batch_size: j.batch_size, imgsz: j.imgsz, mode: j.mode }, last_metrics: rows.slice(-3), log_tail: lg ? String(typeof lg === "string" ? lg : lg.logs ?? JSON.stringify(lg)).slice(-2500) : undefined, notes: j.notes ?? null }; }, { safe_for_outside: true }),
    T("foundry_train", "Start a training", "Starts a training on Foundry's GPU (needs a person's approval). mode custom = train from a base model; finetune = continue from an earlier training (base_training_id).",
      S({ dataset_name: str("dataset"), model_name: str("name for the new model"), model_type: str("e.g. yolov8n, yolo11s"), epochs: { type: "integer" }, batch_size: { type: "integer" }, imgsz: { type: "integer" }, mode: str("custom | finetune"), base_training_id: str("for finetune"), version: str("dataset version") }, ["dataset_name", "model_name"]),
      async (i) => f().api("/train-model", { method: "POST", body: { epochs: 10, batch_size: 16, model_type: "yolov8n", ...i } }), { write: true }),
    T("foundry_training_stop", "Stop a training", "Stops a running training (needs approval). A stopped training is not resumed.", S({ training_id: str("training id") }, ["training_id"]),
      async (i) => f().api(`/training-jobs/${enc(i.training_id)}/stop`, { method: "POST" }), { write: true }),
    T("foundry_models", "Foundry models", "Detection models: loaded ones, completed trainings that can be loaded, and the model registry.", S({}),
      async () => ({ inference: await f().api("/inference/models").catch(() => null), registry: await f().api("/models").catch(() => null), trained: arr(await f().api("/trained-models").catch(() => []), "models", "items").slice(0, 30) }), { safe_for_outside: true }),
    T("foundry_load_model", "Load a model", "Loads a model for checking images: a completed training (training_id) or a pretrained one (weights, e.g. yolo11n).", S({ training_id: str("completed training"), weights: str("pretrained weights") }),
      async (i) => f().api("/inference/models/load", { method: "POST", body: i.training_id ? { source: "trained", training_id: i.training_id } : { source: "pretrained", weights: i.weights ?? "yolo11n" } }), { write: true }),
    T("foundry_check_camera", "Check a camera with a model", "Takes a live still from a VMS camera and runs a Foundry model on it: what it detects, and the best score for a class (for example person, helmet, forklift).", S({ camera: str("camera id or slug"), model: str("model name (loaded); default: the site's model for that class (Settings → Second opinion)"), class: str("class to look for"), confidence: { type: "number" } }, ["camera"]),
      async (i) => { const so = (await ctx.settings.get()).second_opinion ?? {}; i.model ||= so.models?.[i.class] ?? so.foundry_model;
        if (!i.model) throw Object.assign(new Error("Which Foundry model? Name one, or set the site default in Settings → Integrations → Second opinion."), { status: 422 });
        const r = await f().detect(i.model, await still(i.camera), { cls: i.class, confidence: i.confidence ?? 0.25 }); return { camera: i.camera, model: r.model, via: r.via, best_score: r.score, looking_for: i.class ?? "any", detections: r.detections, classes_seen: r.classes, job_id: r.job_id, note: r.note }; }, { safe_for_outside: true }),
    T("foundry_read_plate", "Read a number plate", "Reads number-plate text with a Foundry OCR model, from a VMS camera still (a plate crop works best).", S({ camera: str("camera id or slug"), model_id: str("OCR model; default the first one") }, ["camera"]),
      async (i) => { const models = arr(await f().api("/ocr/models"), "models", "items"); const id = i.model_id ?? (models[0]?.id ?? models[0]?.model_id ?? models[0]?.name);
        if (!id) throw new Error("Foundry has no OCR model yet"); const img = await still(i.camera); const form = new FormData(); form.append("files", new Blob([img.bytes], { type: img.type }), img.name);
        return { camera: i.camera, model: id, result: await f().api(`/ocr/models/${enc(id)}/predict`, { method: "POST", body: { form } }) }; }, { safe_for_outside: true }),
    T("foundry_evaluation", "Why a model misses", "The latest evaluation of a training and its diagnosis: where and what the problem is, and whether to fine-tune or retrain.", S({ training_id: str("training id") }, ["training_id"]),
      async (i) => { const ev = arr(await f().api(`/agents/evaluations?training_id=${enc(i.training_id)}`), "evaluations", "items")[0];
        if (!ev) return { note: "No evaluation for this training yet. Start one in Foundry (Evaluation Agent)." };
        const id = ev.eval_id ?? ev.id; return { evaluation: ev, diagnosis: await f().api(`/agents/evaluations/${enc(id)}/diagnosis`).catch(() => null) }; }, { safe_for_outside: true }),
    T("foundry_exports", "Model exports", "Exported models (for example TensorRT/ONNX for DeepStream) and their download links.", S({}),
      async () => arr(await f().api("/exports"), "exports", "items").slice(0, 30), { safe_for_outside: true }),
    T("foundry_export", "Export a model", "Exports a completed training for deployment (ONNX for TensorRT/DeepStream, with labels).", S({ training_id: str("completed training"), name: str("export name"), size: { type: "integer" } }, ["training_id"]),
      async (i) => f().api("/exports", { method: "POST", body: { source: "trained", training_id: i.training_id, ...(i.name ? { name: i.name } : {}), ...(i.size ? { size: i.size } : {}) } }), { write: true })
  ];
}

// ── VIOT asset telemetry tools ──
function viotTools(ctx) {
  const v = () => ctx.viot;
  const enc = encodeURIComponent;
  const page = (r) => ({ total: r?.totalElements ?? (r?.data ?? []).length, items: r?.data ?? r ?? [] });
  const T = (name, title, description, input_schema, run, extra = {}) => ({ name, group: "telemetry", title, description, input_schema, run, viot: true, ...extra });
  const idOf = (x) => (typeof x?.id === "object" ? x.id?.id : x?.id);
  return [
    T("viot_devices", "VIOT devices", "Devices in VIOT (sensors, meters, controllers): name, type, profile, online.", S({ search: str("part of a name"), limit: { type: "number" } }),
      async (i) => { const r = page(await v().api(`/api/tenant/deviceInfos?pageSize=${i.limit ?? 50}&page=0&sortProperty=name&sortOrder=ASC${i.search ? `&textSearch=${enc(i.search)}` : ""}`));
        return { total: r.total, devices: r.items.map((d) => ({ id: idOf(d), name: d.name, label: d.label ?? null, type: d.type, profile: d.deviceProfileName ?? null, active: d.active ?? null })) }; }, { safe_for_outside: true }),
    T("viot_assets", "VIOT assets", "Assets in VIOT (machines, plants, buildings, lines).", S({ search: str("part of a name"), limit: { type: "number" } }),
      async (i) => { const r = page(await v().api(`/api/tenant/assetInfos?pageSize=${i.limit ?? 50}&page=0&sortProperty=name&sortOrder=ASC${i.search ? `&textSearch=${enc(i.search)}` : ""}`));
        return { total: r.total, assets: r.items.map((a) => ({ id: idOf(a), name: a.name, label: a.label ?? null, type: a.type, profile: a.assetProfileName ?? null })) }; }, { safe_for_outside: true }),
    T("viot_readings", "Live readings", "Latest readings of a device or asset (all keys, or the ones named), with their times.", S({ name: str("device or asset name"), keys: str("comma-separated keys, e.g. temperature,current; empty = all") }, ["name"]),
      async (i) => v().latest(i.name, i.keys), { safe_for_outside: true }),
    T("viot_keys", "Reading names", "Which readings (keys) and attributes a device or asset has.", S({ name: str("device or asset name") }, ["name"]),
      async (i) => { const e = await v().entity(i.name); return { entity: e.name, readings: await v().api(`/api/plugins/telemetry/${e.type}/${e.id}/keys/timeseries`), attributes: await v().api(`/api/plugins/telemetry/${e.type}/${e.id}/keys/attributes`).catch(() => []) }; }, { safe_for_outside: true }),
    T("viot_history", "Past readings", "Readings over a time range, raw or averaged (agg AVG/MIN/MAX/SUM/COUNT with interval_min). from/to are ISO times with a timezone; default the last 24 hours.", S({ name: str("device or asset name"), keys: str("comma-separated keys"), from: str("ISO time"), to: str("ISO time"), agg: { type: "string", enum: ["NONE", "AVG", "MIN", "MAX", "SUM", "COUNT"] }, interval_min: { type: "number" }, limit: { type: "number" } }, ["name", "keys"]),
      async (i) => {
        const e = await v().entity(i.name);
        const end = i.to ? Date.parse(i.to) : Date.now(), start = i.from ? Date.parse(i.from) : end - 864e5;
        const agg = i.agg ?? "NONE", q = new URLSearchParams({ keys: i.keys, startTs: String(start), endTs: String(end), limit: String(i.limit ?? 500), agg, orderBy: "ASC" });
        if (agg !== "NONE") q.set("interval", String(Math.max(1, i.interval_min ?? 60) * 60000));
        const r = await v().api(`/api/plugins/telemetry/${e.type}/${e.id}/values/timeseries?${q}`);
        return { entity: e.name, from: new Date(start).toISOString(), to: new Date(end).toISOString(), agg, series: Object.fromEntries(Object.entries(r ?? {}).map(([k, arr]) => [k, arr.map((x) => [new Date(x.ts).toISOString(), isNaN(Number(x.value)) ? x.value : Number(x.value)])])) };
      }, { safe_for_outside: true }),
    T("viot_attributes", "Device details", "Attributes of a device or asset (settings, location, limits, firmware…).", S({ name: str("device or asset name") }, ["name"]),
      async (i) => { const e = await v().entity(i.name); const r = await v().api(`/api/plugins/telemetry/${e.type}/${e.id}/values/attributes`); return { entity: e.name, attributes: Object.fromEntries((r ?? []).map((a) => [a.key, a.value])) }; }, { safe_for_outside: true }),
    T("viot_alarms", "VIOT alarms", "Alarms from VIOT (newest first): type, device, severity, status.", S({ status: { type: "string", enum: ["ACTIVE", "CLEARED", "ACK", "UNACK"] }, limit: { type: "number" } }),
      async (i) => { const r = page(await v().api(`/api/v2/alarms?pageSize=${i.limit ?? 25}&page=0&sortProperty=createdTime&sortOrder=DESC&statusList=${i.status ?? "ACTIVE"}`));
        return { total: r.total, alarms: r.items.map((a) => ({ id: idOf(a), type: a.type, device: a.originatorName, severity: a.severity, status: a.status, acknowledged: a.acknowledged, cleared: a.cleared, at: a.createdTime ? new Date(a.createdTime).toISOString() : null })) }; }, { safe_for_outside: true }),
    T("viot_alarm_ack", "Acknowledge VIOT alarm", "Acknowledges an alarm in VIOT.", S({ alarm_id: str("alarm id") }, ["alarm_id"]), async (i) => v().api(`/api/alarm/${enc(i.alarm_id)}/ack`, { method: "POST" }), { write: true }),
    T("viot_alarm_clear", "Clear VIOT alarm", "Clears an alarm in VIOT once the cause is fixed.", S({ alarm_id: str("alarm id") }, ["alarm_id"]), async (i) => v().api(`/api/alarm/${enc(i.alarm_id)}/clear`, { method: "POST" }), { write: true }),
    T("viot_overview", "VIOT overview", "How many devices, assets, dashboards and users VIOT has, and its dashboards.", S({}),
      async () => ({ usage: await v().api("/api/usage").catch(() => null), dashboards: (page(await v().api("/api/tenant/dashboards?pageSize=50&page=0&sortProperty=title&sortOrder=ASC").catch(() => null)).items).map((d) => ({ id: idOf(d), title: d.title })) }), { safe_for_outside: true })
  ];
}

// ── VariPhi Vision VMS tools ──
function visionTools(ctx) {
  const v = () => ctx.vms;
  const qs = (o) => { const q = new URLSearchParams(); for (const [k, x] of Object.entries(o ?? {})) if (x != null && x !== "") q.set(k, String(x)); const t = q.toString(); return t ? `?${t}` : ""; };
  const enc = encodeURIComponent;
  const T = (name, title, description, input_schema, run, extra = {}) => ({ name, group: "vms", title, description, input_schema, run, vvms: true, ...extra });
  return [
    T("vms_cameras", "VMS cameras", "Cameras on the VariPhi Vision VMS: id/slug, name, status, location.", S({ enabled: { type: "boolean" }, limit: { type: "number" } }),
      async (i) => v().api(`/api/cameras${qs({ enabled: i.enabled, limit: i.limit ?? 200 })}`), { safe_for_outside: true }),
    T("vms_camera_health", "Camera health", "Health and uptime of one camera.", S({ camera: str("camera id or slug") }, ["camera"]),
      async (i) => ({ health: await v().api(`/api/cameras/${enc(i.camera)}/health`), uptime: await v().api(`/api/cameras/${enc(i.camera)}/uptime`).catch(() => null) }), { safe_for_outside: true }),
    T("vms_alerts", "VMS alerts", "Alerts raised by the VMS rules (newest first): which camera, rule, when, status.", S({ status: str("e.g. open"), camera: str("camera slug"), limit: { type: "number" } }),
      async (i) => v().api(`/api/alerts${qs({ status: i.status, camera: i.camera, limit: i.limit ?? 50 })}`), { safe_for_outside: true }),
    T("vms_alert_ack", "Acknowledge VMS alert", "Acknowledges an alert on the VMS (who and when are recorded there).", S({ alert_id: str("alert id"), note: str("optional note") }, ["alert_id"]),
      async (i) => v().api(`/api/alerts/${enc(i.alert_id)}/ack`, { method: "POST", body: i.note ? { note: i.note } : {} }), { write: true }),
    T("vms_alert_resolve", "Resolve VMS alert", "Marks an alert resolved on the VMS.", S({ alert_id: str("alert id"), note: str("what was done") }, ["alert_id"]),
      async (i) => v().api(`/api/alerts/${enc(i.alert_id)}/resolve`, { method: "POST", body: i.note ? { note: i.note } : {} }), { write: true }),
    T("vms_alert_hold", "Keep alert evidence", "Locks an alert's evidence so it is not deleted by retention.", S({ alert_id: str("alert id"), hold: { type: "boolean" } }, ["alert_id"]),
      async (i) => v().api(`/api/alerts/${enc(i.alert_id)}/hold`, { method: "POST", body: { hold: i.hold !== false } }), { write: true }),
    T("vms_events", "AI events", "AI events from the cameras (people, vehicles, zone entries, PPE…), newest first. from/to are ISO times with a timezone (e.g. 2026-12-07T09:00:00+05:30).", S({ camera: str("camera slug"), from: str("ISO time"), to: str("ISO time"), limit: { type: "number" } }),
      async (i) => v().api(`/api/analytics/events${qs({ camera: i.camera, from: i.from, to: i.to, limit: i.limit ?? 50 })}`), { safe_for_outside: true }),
    T("vms_events_summary", "AI events summary", "Counts across all matching AI events (by type and camera), for reports.", S({ camera: str("camera slug"), from: str("ISO time"), to: str("ISO time") }),
      async (i) => v().api(`/api/analytics/events/summary${qs({ camera: i.camera, from: i.from, to: i.to })}`), { safe_for_outside: true }),
    T("vms_people_count", "People in camera views", "Live occupancy per camera (people distribution).", S({}),
      async () => v().api(`/api/analytics/people-distribution`), { safe_for_outside: true }),
    T("vms_search", "Smart search", "Searches recorded video: kind person | vehicle | plate. filters is passed to the VMS as is (e.g. {plate:'MH12AB1234'}, {color:'red', type:'truck'}, {upper_color:'yellow'}), plus cameras and a time range.", S({ kind: str("person | vehicle | plate"), filters: { type: "object", additionalProperties: true }, cameras: { type: "array", items: { type: "string" } }, from: str("ISO time"), to: str("ISO time"), limit: { type: "number" } }, ["kind"]),
      async (i) => v().api(`/api/search/${{ person: "people", people: "people", vehicle: "vehicles", vehicles: "vehicles", plate: "plates", plates: "plates" }[String(i.kind).toLowerCase()] ?? "people"}`, { method: "POST", body: { ...(i.filters ?? {}), ...(i.cameras ? { cameras: i.cameras } : {}), ...(i.from ? { from: i.from } : {}), ...(i.to ? { to: i.to } : {}), limit: i.limit ?? 20 } }), { safe_for_outside: true }),
    T("vms_search_text", "Search video in words", "Searches recorded video with a sentence, e.g. 'person without helmet near gate 2 after 6 pm'.", S({ query: str("what to find") }, ["query"]),
      async (i) => v().api(`/api/search/natural`, { method: "POST", body: { query: i.query } }), { safe_for_outside: true }),
    T("vms_ptz_presets", "PTZ presets", "A PTZ camera's saved presets (name, token).", S({ camera: str("camera id or slug") }, ["camera"]),
      async (i) => v().api(`/api/cameras/${enc(i.camera)}/ptz/presets`), { safe_for_outside: true }),
    T("vms_ptz_goto", "Point PTZ camera", "Turns a PTZ camera to a saved preset (to look at something).", S({ camera: str("camera id or slug"), preset: str("preset token") }, ["camera", "preset"]),
      async (i) => v().api(`/api/cameras/${enc(i.camera)}/ptz/presets/${enc(i.preset)}/goto`, { method: "POST", body: {} }), { write: true }),
    T("vms_devices", "VMS devices", "Devices the VMS can operate (sirens, lights, relays via Home Assistant) and whether the bridge is up.", S({}),
      async () => ({ devices: await v().api(`/api/peripherals`), bridge: await v().api(`/api/peripherals/bridge/health`).catch(() => null) }), { safe_for_outside: true }),
    T("vms_device_command", "Operate VMS device", "Operates a VMS device by its slug (e.g. a siren or beacon), like an operator pressing its button; the VMS audits it. Only devices this worker may switch; conveyors, cranes and power isolation are always refused.", S({ device: str("device slug"), command: str("e.g. turn_on, turn_off"), args: { type: "object", additionalProperties: true } }, ["device", "command"]),
      async (i) => {
        if (/conveyor|crane|hoist|isolat|breaker|mcc|power|feeder|motor/i.test(`${i.device} ${i.command}`)) return { refused: true, note: `${i.device} looks like a conveyor, crane or power device. Workers never switch those; a person must.` };
        return v().api(`/api/peripherals/${enc(i.device)}/command`, { method: "POST", body: { command: i.command, ...(i.args ?? {}) } });
      }, { write: true }),
    T("vms_evidence", "Evidence package", "Creates an evidence export on the VMS for an incident (cameras and a time range). Building and download happen on the VMS.", S({ title: str("what happened"), cameras: { type: "array", items: { type: "string" } }, from: str("ISO time"), to: str("ISO time") }, ["title", "cameras", "from", "to"]),
      async (i) => v().api(`/api/evidence`, { method: "POST", body: { title: i.title, cameras: i.cameras, start: i.from, end: i.to } }), { write: true })
  ];
}

// ── Tools from OpenAPI files (enterprise modules and outside REST systems) ──
export function toolsFromOpenApi(spec, { group, prefix, title, baseUrl, headers = {}, external = false }) {
  const tools = [];
  for (const [path, ops] of Object.entries(spec.paths ?? {})) {
    for (const [method, op] of Object.entries(ops)) {
      if (!["get", "post", "put", "patch", "delete"].includes(method)) continue;
      const opId = (op.operationId ?? `${method}_${path}`).replace(/[^a-zA-Z0-9_-]/g, "_");
      const name = `${prefix}__${opId}`.slice(0, 64);
      const props = {}, required = [], where = {};
      for (const p of [...(ops.parameters ?? []), ...(op.parameters ?? [])]) {
        const pr = p.$ref ? resolve(spec, p.$ref) : p;
        if (!["path", "query"].includes(pr.in)) continue;
        props[pr.name] = { ...(pr.schema ?? { type: "string" }), description: pr.description ?? pr.schema?.description };
        where[pr.name] = pr.in;
        if (pr.required) required.push(pr.name);
      }
      let body = op.requestBody?.content?.["application/json"]?.schema;
      if (body?.$ref) body = resolve(spec, body.$ref);
      for (const [k, v] of Object.entries(body?.properties ?? {})) {
        props[k] = v.$ref ? resolve(spec, v.$ref) : v;
        where[k] = "body";
      }
      for (const r of body?.required ?? []) if (!required.includes(r)) required.push(r);
      tools.push({
        name, group, title: `${title}: ${op.summary ?? opId}`, external,
        short: String(op.summary ?? opId).split(/,| e\.g\.| \(/)[0].trim().slice(0, 48),
        description: `${title} — ${op.summary ?? ""}${op.description ? ". " + op.description : ""} (${method.toUpperCase()} ${path})`.slice(0, 1000),
        input_schema: S(props, required),
        write: method !== "get",
        run: async (input) => {
          let p = path;
          const query = new URLSearchParams();
          const json = {};
          for (const [k, v] of Object.entries(input ?? {})) {
            if (where[k] === "path") p = p.replace(`{${k}}`, encodeURIComponent(String(v)));
            else if (where[k] === "query") query.set(k, String(v));
            else json[k] = v;
          }
          const base = typeof baseUrl === "function" ? baseUrl() : baseUrl;
          const url = base + p + (query.toString() ? `?${query}` : "");
          return httpCall(url, method.toUpperCase(), method === "get" ? undefined : json, typeof headers === "function" ? await headers() : headers);
        }
      });
    }
  }
  return tools;
}
function resolve(spec, ref) {
  return ref.replace(/^#\//, "").split("/").reduce((o, k) => o?.[k], spec) ?? {};
}

function moduleTools(ctx) {
  const out = [];
  for (const m of ctx.site.modules ?? []) {
    const file = join(env.openapiDir, `${m.id}.openapi.json`);
    if (!existsSync(file)) continue;
    const spec = JSON.parse(readFileSync(file, "utf8"));
    out.push(...toolsFromOpenApi(spec, { group: m.id, prefix: m.id, title: m.name, baseUrl: () => moduleBase(ctx.site, m.id), headers: () => moduleHeaders(m.id) }));
  }
  return out;
}

// ── Outside connectors: OpenAPI services and MCP servers (from Settings → Integrations and config/connectors.json) ──
export class Connectors {
  constructor(ctx) { this.ctx = ctx; this.list = []; this.tools = []; this.clients = new Map(); }

  async configured() {
    const fromFile = loadConnectors().map(fillEnv).map((c) => ({ ...c, origin: "file" }));
    const fromSettings = this.ctx?.settings ? ((await this.ctx.settings.get()).connectors ?? []).map((c) => ({ ...c, origin: "app" })) : [];
    const ids = new Set(fromSettings.map((c) => c.id));
    return [...fromFile.filter((c) => !ids.has(c.id)), ...fromSettings].filter((c) => c.enabled !== false && c.type !== "inbox");
  }

  async load() {
    for (const cl of this.clients.values()) await cl.close().catch(() => {});
    this.clients.clear();
    this.list = await this.configured();
    this.tools = [];
    for (const c of this.list) {
      try {
        const t = await this.toolsFor(c);
        this.tools.push(...t);
        c.status = { ok: true, tools: t.length };
      } catch (err) {
        c.status = { ok: false, tools: 0, error: err.message };
      }
    }
    return this.summary();
  }

  /** Connects to one connector and lists its tools (also used by the Test button). */
  async toolsFor(c) {
    if (!/^[a-z0-9][a-z0-9_-]{0,30}$/i.test(c.id ?? "")) throw new Error("id: letters, digits, - and _ only");
    if (c.type === "openapi") {
      // Signed in: a fresh access token for every call (renewed when it runs out).
      // App ID and secret: the app's own token, fetched and renewed on its own.
      const headers = c.auth === "oauth" ? async () => ({ ...(c.headers ?? {}), authorization: `Bearer ${await restSignIn.accessToken(this.ctx, c)}` })
        : c.auth === "client_credentials" ? async () => ({ ...(c.headers ?? {}), authorization: `Bearer ${await appToken(c)}` })
        : authHeaders(c);
      const specHeaders = c.auth === "oauth" ? {} : c.auth === "client_credentials" ? await headers() : headers;
      const spec = c.spec ? (typeof c.spec === "string" ? JSON.parse(c.spec) : c.spec)
        : c.spec_url ? await httpCall(c.spec_url, "GET", undefined, specHeaders)
        : c.spec_file ? JSON.parse(readFileSync(c.spec_file, "utf8")) : null;
      if (!spec?.paths) throw new Error("no OpenAPI file (give its URL or upload it)");
      const base = (c.base_url || spec.servers?.[0]?.url || "").replace(/\/$/, "");
      if (!/^https?:\/\//.test(base)) throw new Error("API address is missing");
      const t = toolsFromOpenApi(spec, { group: `connector:${c.id}`, prefix: c.id, title: c.name ?? c.id, baseUrl: base, headers, external: true });
      // Read-only: keep only GET operations.
      return c.read_only ? t.filter((x) => !x.write) : t;
    }
    if (c.type === "mcp" || c.type === "mcp_stdio") return this.mcpTools(c);
    throw new Error(`unknown connector type ${c.type}`);
  }

  async client(c) {
    const hit = this.clients.get(c.id);
    if (hit) return hit;
    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
    const client = new Client({ name: "afw-worker-engine", version: "0.4.0" });
    if (c.type === "mcp_stdio") {
      const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
      if (!c.command) throw new Error("command is missing");
      await client.connect(new StdioClientTransport({ command: c.command, args: parseArgs(c.args), env: { ...process.env, ...parseEnv(c.env) }, stderr: "ignore" }));
    } else {
      const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
      if (!/^https?:\/\//.test(c.url ?? "")) throw new Error("MCP server URL is missing");
      // Signed in (OAuth): the SDK adds the token, renews it, and asks for sign-in again when needed.
      const opts = c.auth === "oauth" ? { authProvider: new McpSignIn(this.ctx, c), requestInit: { headers: { ...(c.headers ?? {}) } } }
        : c.auth === "client_credentials" ? { requestInit: { headers: { ...(c.headers ?? {}) } }, fetch: async (u, i) => {
            const h = new Headers(i?.headers); h.set("authorization", `Bearer ${await appToken(c)}`);
            return fetch(u, { ...i, headers: h });
          } }
        : { requestInit: { headers: authHeaders(c) } };
      // Older servers (Grafana in SSE mode and others) speak SSE: a URL ending in /sse, or a fallback.
      const sse = async () => {
        const { SSEClientTransport } = await import("@modelcontextprotocol/sdk/client/sse.js");
        const cl = new Client({ name: "afw-worker-engine", version: "0.4.0" });
        await cl.connect(new SSEClientTransport(new URL(c.url), { ...opts, eventSourceInit: { fetch: (u, i) => fetch(u, { ...i, headers: { ...(i?.headers ?? {}), ...authHeaders(c) } }) } }));
        return cl;
      };
      if (/\/sse\/?$/.test(new URL(c.url).pathname)) {
        const cl = await sse(); this.clients.set(c.id, cl); return cl;
      }
      try { await client.connect(new StreamableHTTPClientTransport(new URL(c.url), opts)); }
      catch (e) {
        if (e?.name === "UnauthorizedError" || /unauthori[sz]ed|401/i.test(e?.message ?? "")) {
          throw new Error(c.auth === "oauth" ? "Not signed in yet (or the sign-in ran out). Press Sign in on its card." : "The server refused the token (401). Check it, or use Sign in instead.");
        }
        const cl = await sse().catch(() => { throw e; }); this.clients.set(c.id, cl); return cl;
      }
    }
    this.clients.set(c.id, client);
    return client;
  }

  async mcpTools(c) {
    const listed = await withTimeout(this.client(c).then((cl) => cl.listTools()), 20000, "the MCP server did not answer in 20 s");
    return listed.tools.map((t) => ({
      name: `${c.id}__${t.name}`.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64),
      group: `connector:${c.id}`, title: `${c.name ?? c.id}: ${t.title ?? t.name}`, short: String(t.title ?? t.name).replace(/_/g, " "), external: true,
      description: `${c.name ?? c.id} — ${t.description ?? t.name}`.slice(0, 1000),
      input_schema: t.inputSchema ?? S(),
      write: c.read_only ? false : t.annotations?.readOnlyHint !== true,
      // Read-only: drop tools marked as changing things, or named like it when unmarked.
      hidden: c.read_only && (t.annotations?.readOnlyHint === false || (t.annotations?.readOnlyHint !== true && /(^|_|-)(write|set|update|delete|remove|create|put|post|call|execute|run|insert|drop)/i.test(t.name))),
      run: async (input) => {
        let r;
        try { r = await (await this.client(c)).callTool({ name: t.name, arguments: input ?? {} }); }
        catch (err) { this.clients.delete(c.id); r = await (await this.client(c)).callTool({ name: t.name, arguments: input ?? {} }); }
        const text = (r.content ?? []).filter((x) => x.type === "text").map((x) => x.text).join("\n");
        if (r.isError) throw new Error(text || "tool failed");
        return r.structuredContent ?? text;
      }
    })).filter((t) => !t.hidden);
  }

  summary() { return this.list.map((c) => ({ id: c.id, name: c.name ?? c.id, type: c.type, origin: c.origin, template: c.template ?? null, url: c.url ?? c.base_url ?? c.spec_url ?? c.command ?? null, read_only: !!c.read_only, ...c.status })); }
}

function withTimeout(p, ms, msg) {
  return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(msg)), ms))]);
}

// ── Registry ──────────────────────────────────────────────
export class Tools {
  constructor(ctx) { this.ctx = ctx; this.connectors = new Connectors(ctx); this.all = []; }
  async load() {
    await this.connectors.load();
    // SUMI built in replaces the SUMI module's tools; without it, its tools are left out.
    this.sumiReady = !!(await this.ctx.sumi?.ready().catch(() => false));
    this.vmsReady = !!(await this.ctx.vms?.ready().catch(() => false));
    this.viotReady = !!(await this.ctx.viot?.ready().catch(() => false));
    this.foundryReady = !!(await this.ctx.foundry?.ready().catch(() => false));
    this.all = [...builtins(this.ctx), ...moduleTools(this.ctx), ...this.connectors.tools]
      .filter((t) => (t.sumi ? this.sumiReady : !(this.sumiReady && t.group === "sumi")))
      .filter((t) => (t.vvms ? this.vmsReady : !(this.vmsReady && t.group === "vms")))
      .filter((t) => (t.viot ? this.viotReady : true))
      .filter((t) => (t.foundry ? this.foundryReady : true));
    return this.all.length;
  }
  get(name) { return this.all.find((t) => t.name === name); }

  /** Tools one worker may use: its list, or the defaults for its kind. Groups or exact tool names. */
  forWorker(worker) {
    // Older saves used other names for some groups and tools.
    const picked = (worker.tools?.length ? worker.tools : (KIND_TOOLS[worker.kind] ?? KIND_TOOLS.watch)).map((t) => RENAMED[t] ?? t);
    const want = new Set([...ALWAYS, ...picked]);
    if (want.has("connectors")) for (const c of this.connectors.list) want.add(`connector:${c.id}`);
    // A module that is not connected gives no tools, so workers never call a system that is not there.
    const off = new Set((this.ctx.site.modules ?? []).filter((m) => !moduleConnected(this.ctx.site, m.id)).map((m) => m.id));
    if (off.has("vms")) off.add("vision");
    if (this.sumiReady) off.delete("sumi");
    if (this.vmsReady) { off.delete("vms"); off.delete("vision"); }
    if (this.viotReady) off.delete("telemetry");
    return this.all.filter((t) => (want.has(t.group) || want.has(t.name)) && !off.has(t.group));
  }

  groups() {
    const g = new Map();
    for (const t of this.all) {
      if (!g.has(t.group)) g.set(t.group, { id: t.group, label: GROUPS[t.group] ?? (this.ctx.site.modules ?? []).find((m) => m.id === t.group)?.name ?? t.group, tools: 0, writes: 0 });
      const x = g.get(t.group);
      x.tools++; if (t.write) x.writes++;
    }
    const kinds = (id) => Object.keys(KIND_TOOLS).filter((k) => KIND_TOOLS[k].includes(id));
    return [...g.values(), ...Object.entries(CAPS).map(([id, label]) => ({ id, label, tools: 0, writes: 0, cloud: true }))]
      .map((x) => ({ ...x, always: ALWAYS.includes(x.id), kinds: kinds(x.id) }));
  }

  /** Claude-side extras this worker has (web). */
  capsFor(worker) {
    const picked = worker.tools?.length ? worker.tools : (KIND_TOOLS[worker.kind] ?? KIND_TOOLS.watch);
    return new Set(picked.filter((t) => CAPS[t]));
  }
}

// ── Tool routing for small local models ──
// A 7–14B model chooses well among about a dozen tools, badly among sixty. Each turn it gets the
// core tools plus the ones whose names, groups or descriptions match what the person asked.
const CORE = ["enterprise_status", "jobs_list", "memory_search", "memory_save", "skill_load", "python_run", "report_create", "page_link", "handoff"];
const HINTS = {
  vision: ["camera", "cam", "photo", "still", "image", "see", "look", "ppe", "helmet"], vms: ["camera", "cam", "video", "clip", "recording"],
  people: ["shift", "who", "supervisor", "operator", "phone", "contact", "person", "staff"], directory: ["who", "contact", "number"],
  erp: ["work order", "order", "maintenance", "spare", "stock", "invoice"], channels: ["whatsapp", "telegram", "call", "message", "send", "email", "tell", "notify", "announce"],
  followups: ["follow", "chase", "remind", "pending"], routines: ["every", "daily", "weekly", "schedule", "routine", "morning", "remind"],
  workflows: ["workflow", "flow", "steps", "process", "procedure"], telemetry: ["temperature", "temp", "speed", "reading", "sensor", "machine", "motor", "vibration"],
  home_assistant: ["light", "fan", "siren", "switch", "turn on", "turn off", "beacon", "announce", "stop"], sumi: ["supplier", "vendor", "plantops", "customer"],
  training: ["false alarm", "accuracy", "threshold", "model", "retrain"], reports: ["report", "excel", "xlsx", "word", "docx", "pdf", "powerpoint", "pptx", "slides", "summary file"],
  code: ["calculate", "sum", "average", "total", "percent", "chart", "graph", "analyse", "analyze", "csv", "data", "python", "compare", "trend", "file"],
  skills: ["sop", "skill", "handover", "investigation", "how to"], steps: ["custom step", "module", "node"], http: ["api", "http", "webhook", "url"],
  team: ["ask", "teammate", "hand over", "handoff"], workers: ["worker", "create worker", "new worker"], memory: ["remember", "recall", "forget", "know"],
  enterprise: ["job", "alert", "status", "today", "open", "incident", "history", "dashboard"],
  knowledge: ["sop", "procedure", "manual", "how to", "how do", "rule", "policy", "permit", "lockout", "loto", "checklist", "standard"],
  voice: ["announce", "announcement", "pa", "speaker", "siren", "loudspeaker"],
  integrations: ["route", "routing", "channel", "integration", "endpoint", "sumi agent", "fallback", "connector"]
};
export function pickTools(tools, text, max = 14) {
  if (tools.length <= max) return tools;
  const t = ` ${String(text ?? "").toLowerCase()} `;
  const words = new Set(t.split(/[^a-z0-9_]+/).filter((w) => w.length >= 3));
  const score = (tool) => {
    let n = 0;
    for (const h of HINTS[tool.group] ?? []) if (t.includes(h)) n += 4;
    const name = tool.name.toLowerCase().replace(/__/g, "_").split(/[_\s]+/);
    for (const w of name) if (w.length >= 3 && words.has(w)) n += 3;
    for (const w of String(tool.title ?? "").toLowerCase().split(/\W+/)) if (w.length >= 4 && words.has(w)) n += 2;
    for (const w of String(tool.description ?? "").toLowerCase().slice(0, 200).split(/\W+/)) if (w.length >= 5 && words.has(w)) n += 1;
    return n;
  };
  const core = CORE.map((n) => tools.find((x) => x.name === n)).filter(Boolean).slice(0, Math.max(4, max - 6));
  const rest = tools.filter((x) => !core.includes(x)).map((x) => [x, score(x)]).filter(([, s]) => s > 0).sort((a, b) => b[1] - a[1]).map(([x]) => x);
  const keep = new Set([...core, ...rest.slice(0, max - core.length)]);
  return tools.filter((x) => keep.has(x));
}

export function shapeResult(result) {
  if (result && result.__content) return { content: result.__content, card: null };
  const card = result?.__card ?? null, cards = result?.__cards ?? null;
  if (card || cards) { result = { ...result }; delete result.__card; delete result.__cards; }
  let text = typeof result === "string" ? result : JSON.stringify(result ?? null);
  if (text.length > MAX_RESULT) text = text.slice(0, MAX_RESULT) + "… (cut)";
  return { content: text, card, cards };
}

export async function searchMemory(db, workerId, query, limit = 8) {
  const q = String(query ?? "").trim();
  const r = await db.query(
    `SELECT id, worker_id, kind, text, created_at,
            ts_rank(to_tsvector('simple', text), plainto_tsquery('simple', $2)) AS rank
       FROM brain_memories
      WHERE worker_id IN ($1, '*')
        AND ($2 = '' OR to_tsvector('simple', text) @@ plainto_tsquery('simple', $2) OR text ILIKE '%' || $2 || '%')
      ORDER BY rank DESC, created_at DESC LIMIT $3`, [workerId, q, limit]);
  if (r.rowCount || !q) return r.rows.map(({ rank, ...m }) => m);
  // No direct hit: any word.
  const words = q.split(/\W+/).filter((w) => w.length > 3).slice(0, 6);
  if (!words.length) return [];
  const r2 = await db.query(
    `SELECT id, worker_id, kind, text, created_at FROM brain_memories
      WHERE worker_id IN ($1, '*') AND text ILIKE ANY($2) ORDER BY created_at DESC LIMIT $3`, [workerId, words.map((w) => `%${w}%`), limit]);
  return r2.rows;
}

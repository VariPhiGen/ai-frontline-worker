import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Service } from "./service.js";
import { validateSpec } from "./engine.js";
import { renderPage, pageData, PAGES, type PageName } from "./render.js";

const out = (v: unknown) => ({ content: [{ type: "text" as const, text: typeof v === "string" ? v : JSON.stringify(v, null, 2) }] });
const fail = (e: any) => ({ isError: true, content: [{ type: "text" as const, text: e?.message ?? String(e) }] });
const wrap = <A,>(fn: (a: A) => Promise<unknown>) => async (a: A) => { try { return out(await fn(a)); } catch (e) { return fail(e); } };

/** MCP tools for workers and outside agents. Mount at /mcp (streamable HTTP). */
export function buildMcp(svc: Service, workers?: import("./workers.js").WorkerStore): McpServer {
  const s = new McpServer({ name: "afw-event-log", version: "0.1.0" }, {
    instructions: "Event log for the AI Frontline Worker. To handle an alert: run_start → do each step in `next` with the module tools → step_report → repeat until closed. Never decide branches yourself: report what happened and follow `next`. After each step, re-save the Control room with page_render (or page_data for just the data block)."
  });

  s.registerTool("workflow_list", { description: "List workflows (latest version of each)." }, wrap(async () => svc.listSpecs()));
  s.registerTool("workflow_get", { description: "Get a workflow spec.", inputSchema: { workflow_id: z.string(), version: z.number().int().optional() } },
    wrap(async (a: any) => svc.getSpec(a.workflow_id, a.version)));
  s.registerTool("workflow_validate", { description: "Check a workflow spec without saving it.", inputSchema: { spec: z.record(z.string(), z.any()) } },
    wrap(async (a: any) => validateSpec(a.spec)));
  s.registerTool("workflow_save", {
    description: "Save a NEW VERSION of a workflow after a person asked for a change in chat. The version number is assigned here. Steps added in this version should carry new_in: <version> so the Control room outlines them.",
    inputSchema: { spec: z.record(z.string(), z.any()), note: z.string().describe("What changed, in the person's words"), by: z.string().optional() }
  }, wrap(async (a: any) => svc.saveSpec(a.spec, a.note, a.by)));

  s.registerTool("run_start", {
    description: "Start a job for an alert. Returns event_id and the first steps to run, each with an instruction.",
    inputSchema: { trigger: z.record(z.string(), z.any()).describe("Alert fields, e.g. {module:'vms', alert:'person_in_zone', zone:'zone-1', camera:'1'}"), workflow_id: z.string().optional(), actor: z.string().optional() }
  }, wrap(async (a: any) => svc.startRun(a)));
  s.registerTool("step_report", {
    description: "Record what happened to a step. status running/waiting while it is in progress; done or failed when finished. Returns next steps, blocked steps (a person must do them) and skipped branches.",
    inputSchema: {
      event_id: z.string(), step_id: z.string(), status: z.enum(["running", "waiting", "done", "failed"]),
      outcome: z.string().optional().describe("wait_human: acknowledged|timeout. ask: one of its answers or timeout. decide: one of its options."),
      confidence: z.number().min(0).max(1).optional().describe("ai_check only"),
      result: z.string().optional().describe("One short line shown under the step"),
      actor: z.string().optional().describe("ai:AFW-002 or person:ravi"),
      device: z.string().optional(), proof_ref: z.string().optional()
    }
  }, wrap(async (a: any) => svc.reportStep(a)));
  s.registerTool("run_get", { description: "A job with its spec and every event row.", inputSchema: { event_id: z.string() } },
    wrap(async (a: any) => { const r = await svc.getRun(a.event_id); return { ...r, spec: undefined, workflow: `${r.workflow_id} v${r.version}` }; }));
  s.registerTool("runs_list", { description: "Jobs, newest first, as History rows.", inputSchema: { date: z.string().optional(), zone: z.string().optional(), workflow_id: z.string().optional(), limit: z.number().int().optional() } },
    wrap(async (a: any) => svc.listRuns(a)));
  s.registerTool("stats_today", { description: "Jobs today, median alert→warning, median alert→closure, share closed with proof." }, wrap(async () => svc.statsToday()));

  s.registerTool("page_render", {
    description: "Full self-contained HTML for a page, ready for save_page (format html). Pages: " + PAGES.join(", "),
    inputSchema: { page: z.enum(PAGES), event_id: z.string().optional(), mode: z.enum(["live", "replay"]).optional() }
  }, async (a: any) => { try { const r = await renderPage(svc, a.page as PageName, a); return { content: [{ type: "text" as const, text: r.html }] }; } catch (e) { return fail(e); } });
  s.registerTool("page_data", {
    description: "Only the JSON for a page's data block (<script id=\"afw-data\">). Use when save_page can replace one block.",
    inputSchema: { page: z.enum(PAGES), event_id: z.string().optional() }
  }, wrap(async (a: any) => pageData(svc, a.page as PageName, a)));

  s.registerTool("followup_create", {
    description: "Start chasing a person until the issue is resolved.",
    inputSchema: { person: z.string(), reason: z.string(), role: z.string().optional(), event_id: z.string().optional(), ref: z.string().optional().describe("Work order or permit number"), channels: z.array(z.string()).optional(), language: z.string().optional(), max_tries: z.number().int().optional(), cadence_s: z.number().int().optional(), until: z.string().optional(), tell_after_max: z.string().optional() }
  }, wrap(async (a: any) => svc.createFollowUp(a)));
  s.registerTool("followup_due", { description: "Follow-ups due now, each with the channel to use (channel_now) or an instruction to tell the escalation contact." }, wrap(async () => svc.dueFollowUps()));
  s.registerTool("followup_log", {
    description: "Log one try (WhatsApp sent, call answered, ERP check) and schedule the next.",
    inputSchema: { followup_id: z.string(), channel: z.string(), outcome: z.string(), language: z.string().optional(), message: z.string().optional(), summary: z.string().optional(), resolved: z.boolean().optional(), next_in_s: z.number().int().optional() }
  }, wrap(async (a: any) => svc.logFollowUp(a.followup_id, a)));
  s.registerTool("followup_update", {
    description: "Change a follow-up: status, a rule added by chat (e.g. 'At 11:15 call the area in-charge'), or the next try time.",
    inputSchema: { followup_id: z.string(), status: z.enum(["open", "waiting", "resolved", "escalated", "cancelled"]).optional(), add_rule: z.string().optional(), next_try_at: z.string().optional() }
  }, wrap(async (a: any) => svc.updateFollowUp(a.followup_id, a)));
  s.registerTool("followup_list", { description: "All follow-ups with their tries.", inputSchema: { status: z.string().optional() } }, wrap(async (a: any) => svc.listFollowUps(a.status)));

  if (workers) {
    const wshape = {
      name: z.string().optional(), about: z.string().optional(), kind: z.enum(["manager", "brain", "watch", "follow_up", "inspector", "other"]).optional(),
      zones: z.array(z.string()).optional(), languages: z.array(z.string()).optional(),
      may_control: z.array(z.string()).optional().describe("Devices it may switch, e.g. siren.zone_1. Conveyor, crane and power isolation are always refused."),
      may_not_control: z.array(z.string()).optional(), reports_to: z.string().optional(), learns_from: z.string().optional(),
      bot: z.string().optional().describe("Bot name"), status: z.enum(["active", "paused"]).optional(),
      model: z.string().optional(), instructions: z.string().optional(), tools: z.array(z.string()).optional(), channels: z.array(z.string()).optional(),
      settings: z.record(z.string(), z.string()).optional(), policy: z.record(z.string(), z.enum(["auto", "ask", "never"])).optional()
    };
    s.registerTool("worker_list", { description: "All workers with their cards." }, wrap(async () => workers.list()));
    s.registerTool("worker_create", { description: "Create a worker AFTER a person approved its card in chat.", inputSchema: { ...wshape, name: z.string(), id: z.string().optional() } },
      wrap(async (a: any) => workers.create(a)));
    s.registerTool("worker_update", { description: "Change a worker's card after a person approved the change.", inputSchema: { id: z.string(), ...wshape } },
      wrap(async (a: any) => workers.update(a.id, a)));
    s.registerTool("worker_delete", { description: "Delete a worker after a person confirmed. Core workers (Manager, Brain) cannot be deleted.", inputSchema: { id: z.string() } },
      wrap(async (a: any) => workers.remove(a.id)));
  }
  s.registerTool("modules_status", { description: "Connection health of every module." }, wrap(async () => svc.modulesStatus()));
  return s;
}

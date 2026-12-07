/**
 * Workflow engine. Pure functions, no I/O.
 * Decisions follow the spec's rules; the model only words the messages.
 */

export const STEP_TYPES = [
  "trigger", "ai_check", "decide", "act", "talk", "assign",
  "record", "wait_human", "learn", "close", "follow_up", "human_review",
  "read", "code", "custom", "ask"
] as const;
export type StepType = (typeof STEP_TYPES)[number];

export const STATUSES = ["pending", "running", "done", "failed", "skipped", "waiting", "blocked"] as const;
export type Status = (typeof STATUSES)[number];

export interface Step {
  id: string; type: StepType; module?: string; name?: string; device?: string;
  min_confidence?: number; timeout_s?: number; options?: string[]; lane?: string;
  new_in?: number; [k: string]: unknown;
}
export interface Edge { from: string; to: string; on: string }
export interface Spec {
  workflow_id: string; version: number; name: string;
  trigger: Record<string, unknown>; steps: Step[]; edges: Edge[];
}

/** Latest known state of each step in a run (from event rows, newest wins). */
export interface StepState {
  status: Status; edge_taken?: string | null; result?: string | null;
  confidence?: number | null; started_at?: string | null; ended_at?: string | null;
}
export type RunState = Record<string, StepState>;

/** Outcomes each step type may produce. Edges must use one of these. */
export function outcomesFor(step: Step): string[] {
  switch (step.type) {
    case "ai_check": return ["pass", "low_confidence", "failed"];
    case "wait_human": return ["acknowledged", "timeout"];
    // Asks a person (or a colleague) and waits, as long as it takes; each answer is a path, plus timeout.
    case "ask": return [...new Set([...((step.answers as string[] | undefined)?.length ? (step.answers as string[]) : ["approve", "decline"]), "timeout", "failed"])];
    case "human_review": return ["confirmed", "rejected", "timeout"];
    case "decide": return [...(step.options ?? ["yes", "no"]), "failed"];
    // A code step names its own paths (for example ["above", "below"]); "failed" is always one.
    case "custom":
    case "code": return [...new Set([...((step.outcomes as string[] | undefined)?.length ? (step.outcomes as string[]) : ["done"]), "failed"])];
    default: return ["done", "failed"];
  }
}

export function validateSpec(spec: unknown): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  const s = spec as Partial<Spec>;
  if (!s || typeof s !== "object") return { ok: false, errors: ["spec must be an object"] };
  if (!s.workflow_id || !/^[a-z0-9][a-z0-9-]{1,63}$/.test(s.workflow_id)) errors.push("workflow_id must be kebab-case, 2-64 chars");
  if (!Number.isInteger(s.version) || (s.version as number) < 1) errors.push("version must be a positive integer");
  if (!s.name) errors.push("name is required");
  if (!Array.isArray(s.steps) || s.steps.length === 0) errors.push("steps must be a non-empty array");
  if (!Array.isArray(s.edges)) errors.push("edges must be an array");
  if (errors.length) return { ok: false, errors };

  const ids = new Set<string>();
  for (const st of s.steps!) {
    if (!st.id) errors.push("every step needs an id");
    else if (ids.has(st.id)) errors.push(`duplicate step id "${st.id}"`);
    ids.add(st.id);
    if (!STEP_TYPES.includes(st.type)) errors.push(`step "${st.id}" has unknown type "${st.type}"`);
  }
  const byId = new Map(s.steps!.map((x) => [x.id, x]));
  for (const e of s.edges!) {
    const from = byId.get(e.from);
    if (!from) { errors.push(`edge from unknown step "${e.from}"`); continue; }
    if (!byId.has(e.to)) errors.push(`edge to unknown step "${e.to}"`);
    if (!outcomesFor(from).includes(e.on)) errors.push(`edge ${e.from}→${e.to}: "${e.on}" is not an outcome of ${from.type} (use ${outcomesFor(from).join(", ")})`);
  }
  const entries = entrySteps(s as Spec);
  if (entries.length !== 1) errors.push(`spec needs exactly one entry step (found ${entries.map((x) => x.id).join(", ") || "none"})`);
  else if (entries[0].type !== "trigger") errors.push("the entry step must be a trigger");
  // reachability
  if (entries.length === 1) {
    const seen = new Set<string>([entries[0].id]);
    const queue = [entries[0].id];
    while (queue.length) {
      const id = queue.shift()!;
      for (const e of s.edges!) if (e.from === id && !seen.has(e.to)) { seen.add(e.to); queue.push(e.to); }
    }
    for (const st of s.steps!) if (!seen.has(st.id)) errors.push(`step "${st.id}" can never be reached`);
  }
  if (!s.steps!.some((x) => x.type === "close")) errors.push("spec needs a close step");
  return { ok: errors.length === 0, errors };
}

export function entrySteps(spec: Spec): Step[] {
  const targets = new Set(spec.edges.map((e) => e.to));
  return spec.steps.filter((s) => !targets.has(s.id));
}

export function stepById(spec: Spec, id: string): Step | undefined {
  return spec.steps.find((s) => s.id === id);
}

/** Works out the outcome of a finished step from what the worker reported. */
export function resolveOutcome(step: Step, report: { status: Status; outcome?: string; confidence?: number | null }): string | null {
  if (report.status === "failed") return "failed";
  if (report.status !== "done") return null;
  if (step.type === "ai_check") {
    // An adaptive check sends its own outcome (its threshold moves with human feedback).
    if (report.outcome && outcomesFor(step).includes(report.outcome)) return report.outcome;
    if (typeof report.confidence === "number") {
      return report.confidence >= (step.min_confidence ?? 0.85) ? "pass" : "low_confidence";
    }
    return report.outcome ?? "pass";
  }
  if (report.outcome) {
    if (!outcomesFor(step).includes(report.outcome)) {
      throw new Error(`"${report.outcome}" is not an outcome of ${step.id} (${outcomesFor(step).join(", ")})`);
    }
    return report.outcome;
  }
  if (step.type === "wait_human") return "acknowledged";
  if (step.type === "ask") throw new Error(`ask step "${step.id}" needs an outcome (${outcomesFor(step).join(", ")})`);
  if (step.type === "decide") throw new Error(`decide step "${step.id}" needs an outcome (${outcomesFor(step).join(", ")})`);
  return "done";
}

/** Steps that follow `stepId` on `outcome`. */
export function nextSteps(spec: Spec, stepId: string, outcome: string): Step[] {
  return spec.edges.filter((e) => e.from === stepId && e.on === outcome)
    .map((e) => stepById(spec, e.to)!).filter(Boolean);
}

const FINISHED: Status[] = ["done", "failed", "skipped", "blocked"];

/**
 * Steps that can no longer run: every incoming edge comes from a step that
 * finished with a different outcome, or from a step that is itself dead.
 */
export function deadSteps(spec: Spec, state: RunState): Set<string> {
  const dead = new Set<string>();
  let changed = true;
  while (changed) {
    changed = false;
    for (const st of spec.steps) {
      if (dead.has(st.id) || state[st.id]) continue;
      const incoming = spec.edges.filter((e) => e.to === st.id);
      if (incoming.length === 0) continue;
      const allClosed = incoming.every((e) => {
        if (dead.has(e.from)) return true;
        const fs = state[e.from];
        if (!fs || !FINISHED.includes(fs.status)) return false;
        if (fs.status === "skipped" || fs.status === "blocked") return true;
        return fs.edge_taken !== e.on;
      });
      if (allClosed) { dead.add(st.id); changed = true; }
    }
  }
  return dead;
}

/** Plain-language reason for a branch that was not taken. */
export function notTakenReason(spec: Spec, state: RunState, stepId: string): string {
  const incoming = spec.edges.filter((e) => e.to === stepId);
  for (const e of incoming) {
    const from = stepById(spec, e.from)!;
    const fs = state[e.from];
    if (!fs) continue;
    if (from.type === "ai_check" && typeof fs.confidence === "number") {
      const pct = Math.round(fs.confidence * 100), min = Math.round((from.min_confidence ?? 0.85) * 100);
      return fs.edge_taken === "pass" ? `Not needed: ${pct} % ≥ ${min} %` : `Not taken: ${pct} % < ${min} %`;
    }
    if (from.type === "ask") {
      return fs.edge_taken === "timeout" ? "Not taken: no answer in time" : `Not taken: answer was ${String(fs.edge_taken ?? "").replace(/_/g, " ")}`;
    }
    if (from.type === "wait_human") {
      return fs.edge_taken === "acknowledged" ? "Not needed: acknowledged" : `No answer in ${from.timeout_s ?? 30} s`;
    }
    if (fs.edge_taken) return `Not taken: ${from.name ?? from.id} → ${fs.edge_taken.replace(/_/g, " ")}`;
  }
  return "Not taken";
}

/** Simple glob: "conveyor.*" matches "conveyor.conveyor_2.stop". */
export function deviceBlocked(device: string | undefined, patterns: string[]): boolean {
  if (!device) return false;
  return patterns.some((p) => {
    const re = new RegExp("^" + p.split("*").map((x) => x.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$");
    return re.test(device);
  });
}

/** A step that only STOPS or switches OFF a device (never starts it). */
export function isStopAction(x: { service?: unknown; action?: unknown } | undefined): boolean {
  const v = String(x?.service ?? x?.action ?? "").toLowerCase();
  return ["stop", "turn_off", "off", "emergency_stop", "halt"].includes(v);
}

/** Builds the per-step state from event rows (rows in insert order). */
export function stateFromRows(rows: { step_id: string; status: Status; edge_taken?: string | null; result?: string | null; confidence?: number | null; started_at?: string | Date | null; ended_at?: string | Date | null }[]): RunState {
  const s: RunState = {};
  for (const r of rows) {
    const prev = s[r.step_id];
    s[r.step_id] = {
      status: r.status,
      edge_taken: r.edge_taken ?? prev?.edge_taken ?? null,
      result: r.result ?? prev?.result ?? null,
      confidence: r.confidence ?? prev?.confidence ?? null,
      started_at: iso(r.started_at) ?? prev?.started_at ?? null,
      ended_at: iso(r.ended_at) ?? prev?.ended_at ?? null
    };
  }
  return s;
}

function iso(v: string | Date | null | undefined): string | null {
  if (!v) return null;
  return v instanceof Date ? v.toISOString() : v;
}

export function runClosed(spec: Spec, state: RunState): boolean {
  return spec.steps.some((s) => s.type === "close" && state[s.id]?.status === "done");
}

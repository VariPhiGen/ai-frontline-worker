// Safety checks run in code before every tool call. The model cannot talk its way past these.

export function globMatch(pattern, value) {
  if (!pattern || value == null) return false;
  const re = new RegExp("^" + String(pattern).split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$", "i");
  return re.test(String(value));
}
export const anyMatch = (patterns, value) => (patterns ?? []).some((p) => globMatch(p, value));

/** The device a tool call would switch, if any. */
export function deviceOf(input) {
  if (!input || typeof input !== "object") return null;
  return input.device ?? input.entity_id ?? input.asset_device ?? null;
}

export function isStop(input) {
  const v = String(input?.service ?? input?.action ?? "").toLowerCase();
  return ["stop", "turn_off", "off", "emergency_stop", "halt"].includes(v);
}

export const DEFAULT_APPROVALS = {
  tools: ["vms__vmsGate", "erp__erpCloseWorkOrder", "worker_create", "worker_update", "worker_delete", "workflow_start", "skill_save", "custom_step_save", "foundry_train", "foundry_training_stop", "sumi_agent_create", "channel_route_set", "channel_route_delete", "channel_agent_make", "channel_ensure", "telemetry_rule_delete", "muster_start", "muster_end"],
  devices: ["gate.*", "pa.all*"],
  external_writes: true
};

/**
 * Decides whether a tool call may run now, needs a person's approval, or is refused.
 * @returns {{ allow: true } | { allow: false, reason: string } | { approval: true, reason: string }}
 */
export function checkTool({ worker, tool, input, site, caller = {} }) {
  const blocked = site.safety?.blocked_devices ?? [];
  const reasonBlocked = site.safety?.blocked_reason ?? "A person must do this";
  const device = deviceOf(input);

  // 1. Never: conveyor, crane, power isolation (or whatever the site blocks).
  //    One exception an admin can switch on: the Brain may STOP a device listed under allow_stop. Never start it.
  const stopOk = (d) => isStop(input) && anyMatch(site.safety?.allow_stop, d) && worker.kind === "brain";
  if (device && anyMatch(blocked, device) && !stopOk(device)) return { allow: false, reason: `${device} is blocked for every worker${isStop(input) ? "" : " (starting it is always a person's job)"}. ${reasonBlocked}.` };
  // A Home Assistant call can name the device in its path too.
  for (const v of Object.values(input ?? {})) {
    if (typeof v === "string" && /^[\w-]+\.[\w.*-]+$/.test(v) && anyMatch(blocked, v) && !stopOk(v)) return { allow: false, reason: `${v} is blocked for every worker. ${reasonBlocked}.` };
  }
  const unlockedStop = device && anyMatch(blocked, device) && stopOk(device);

  // 2. Devices: only the worker's own list.
  if (device && tool.write && !unlockedStop) {
    if (anyMatch(worker.may_not_control, device)) return { allow: false, reason: `${worker.name} may not control ${device}.` };
    if (!anyMatch(worker.may_control, device)) return { allow: false, reason: `${device} is not in ${worker.name}'s device list (${(worker.may_control ?? []).join(", ") || "none"}). Ask an admin to add it.` };
  }

  // 3. Outside chat users (WhatsApp/Telegram) never change anything without a person approving.
  if (tool.write && caller.channel && caller.channel !== "app" && caller.channel !== "routine" && caller.channel !== "runner" && caller.channel !== "desk" && !tool.safe_for_outside) {
    return { approval: true, reason: `Asked from ${caller.channel} by ${caller.author ?? "an outside user"}` };
  }

  // 3b. An API call that changes something (POST, PUT, PATCH, DELETE) always waits for a person.
  if (tool.name === "http_request" && String(input?.method ?? "GET").toUpperCase() !== "GET") {
    return { approval: true, reason: `${String(input.method).toUpperCase()} to ${String(input?.url ?? "").replace(/^https?:\/\//, "").split("/")[0]} changes something outside` };
  }

  // 4. The admin's policy per action (Settings → Safety): auto | ask | never.
  const policy = site.brain?.policy ?? {};
  const mine = worker.policy ?? {};
  const rule = mine[tool.name] ?? mine[tool.group] ?? (tool.external && tool.write ? mine.connectors : undefined)
    ?? policy[tool.name] ?? policy[tool.group] ?? (tool.external && tool.write ? policy.connectors : undefined);
  if (rule === "never") return { allow: false, reason: `${tool.title ?? tool.name} is switched off for AI workers in Settings.` };
  if (rule === "ask") return { approval: true, reason: `${tool.title ?? tool.name} needs a person to approve (Settings)` };
  if (rule === "auto") return { allow: true };

  // 5. Default approval lists.
  const ap = { ...DEFAULT_APPROVALS, ...(site.brain?.approvals ?? {}) };
  if (anyMatch(ap.tools, tool.name)) {
    if (tool.name === "workflow_start" && worker.kind === "brain") return { allow: true };
    return { approval: true, reason: `${tool.title ?? tool.name} needs a person to approve` };
  }
  if (device && tool.write && anyMatch(ap.devices, device)) return { approval: true, reason: `${device} needs a person to approve` };
  if (tool.external && tool.write && ap.external_writes) return { approval: true, reason: `Changes data in ${tool.group}` };
  return { allow: true };
}

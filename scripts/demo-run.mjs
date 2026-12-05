#!/usr/bin/env node
/**
 * Plays a whole job through the event log without Rakazo: a scripted brain.
 * Use it to test the pages, and as the stall fallback if the model or network is down.
 *   node scripts/demo-run.mjs conveyor [--ack] [--fast]
 *   node scripts/demo-run.mjs lone-worker | permit
 * Env: EVENT_LOG_URL (default http://localhost:8080), EVENT_LOG_KEY (a write key)
 */
const BASE = process.env.EVENT_LOG_URL ?? "http://localhost:8080";
const KEY = process.env.EVENT_LOG_KEY ?? process.env.EVENT_LOG_TOKEN ?? "";
const args = process.argv.slice(2);
const kind = args.find((a) => !a.startsWith("--")) ?? "conveyor";
const fast = args.includes("--fast"), ack = args.includes("--ack");
const wait = (s) => new Promise((r) => setTimeout(r, (fast ? 0.15 : 1) * s * 1000));
async function call(method, path, body) {
  const r = await fetch(BASE + path, { method, headers: { "content-type": "application/json", ...(KEY ? { authorization: `Bearer ${KEY}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json(); if (!r.ok) throw new Error(`${path}: ${j.error}`); return j;
}
const TRIGGERS = {
  conveyor: { module: "vms", alert: "person_in_zone", zone: "conveyor-2", camera: "14", confidence: 0.94 },
  "lone-worker": { module: "vms", alert: "no_motion", zone: "yard", camera: "6" },
  permit: { module: "vms", alert: "person_in_restricted_zone", zone: "substation", camera: "22" }
};
const SAY = {
  verify: { confidence: 0.94, actor: "ai:AFW-002" }, siren: { result: "Siren on · 60 s", actor: "ai:AFW-002" },
  whatsapp: { result: "Sent to shift in-charge · read" }, announce: { result: "Zone 2 · Hindi" },
  escalate: { result: "Follow-up FU created · Sumi calling supervisor" }, assign: { actor: "person:ravi", result: "Ravi K. · supervisor" },
  record: { result: "WO-55131" }, close: { proof_ref: "snap-demo", result: "Closed with proof" },
  checkin: { result: "Gujarati call · no answer" }, answered: { outcome: "no" }, colleague: { actor: "person:dev", result: "Dev R. sent" },
  beacon: { result: "beacon.yard on · 60 s" }, incident: { result: "WO-55140" }, confirm: { outcome: "acknowledged", actor: "person:dev" },
  permit: { outcome: "expired_or_none", result: "PRM-2231 expired 4 Dec" }, warn: { result: "Hindi warning played" }, incharge: { actor: "person:asha", result: "Asha N. · area in-charge" },
  log: { result: "Logged" }, learn: { result: "Clip sent" }, tell: { result: "WhatsApp to fitter" }, followup: { result: "Follow-up created" }
};
const start = await call("POST", "/api/runs", { trigger: TRIGGERS[kind] ?? TRIGGERS.conveyor });
console.log(`${start.event_id}  ${start.name} v${start.version}`);
let queue = start.next;
while (queue.length) {
  const step = queue.shift();
  const say = SAY[step.id] ?? {};
  let res;
  if (step.type === "wait_human") {
    await call("POST", `/api/runs/${start.event_id}/steps`, { step_id: step.id, status: "running" });
    await wait(ack ? 6 : (step.timeout_s ?? 30) > 60 ? 8 : (step.timeout_s ?? 30));
    res = await call("POST", `/api/runs/${start.event_id}/steps`, { step_id: step.id, status: "done", outcome: say.outcome ?? (ack ? "acknowledged" : "timeout"), actor: say.actor });
  } else {
    await wait(step.type === "talk" || step.type === "follow_up" ? 4 : 2);
    res = await call("POST", `/api/runs/${start.event_id}/steps`, { step_id: step.id, status: "done", ...say });
  }
  console.log(`  ✓ ${step.id}${res.outcome && res.outcome !== "done" ? " → " + res.outcome : ""}${res.blocked?.length ? "  (locked: " + res.blocked.map((b) => b.step_id).join(", ") + ")" : ""}${res.skipped?.length ? "  (not taken: " + res.skipped.map((b) => b.step_id).join(", ") + ")" : ""}`);
  queue.push(...res.next.filter((n) => !queue.some((q) => q.id === n.id)));
  if (res.closed) break;
}
console.log(`Closed. Replay: ${BASE}/pages/control_room?event_id=${start.event_id}&mode=replay`);

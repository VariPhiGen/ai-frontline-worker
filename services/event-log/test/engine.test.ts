import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { validateSpec, resolveOutcome, nextSteps, deadSteps, deviceBlocked, notTakenReason, outcomesFor, type Spec } from "../src/engine.js";
import { RulesEngine } from "../src/telemetry.js";

const layoutSrc = readFileSync(new URL("../templates/layout.js", import.meta.url), "utf8");
const sandbox: any = {};
new Function("window", "module", layoutSrc)(sandbox, undefined);
const layout = sandbox.AFWLayout;
const WF = new URL("./workflows/", import.meta.url);
const load = (f: string) => JSON.parse(readFileSync(new URL(f, WF), "utf8")) as Spec;
const lanes = JSON.parse(readFileSync(new URL("./site.json", import.meta.url), "utf8")).lanes;

describe("workflow specs", () => {
  for (const f of readdirSync(WF).filter((x) => x.endsWith(".json"))) {
    it(`${f} is valid`, () => expect(validateSpec(load(f))).toEqual({ ok: true, errors: [] }));
  }
  for (const f of ["safety-alert.v1.json", "safety-alert.v2.json"]) {
    it(`the shipped ${f} is valid`, () => {
      const shipped = JSON.parse(readFileSync(new URL(`../../../workflows/${f}`, import.meta.url), "utf8")) as Spec;
      expect(validateSpec(shipped)).toEqual({ ok: true, errors: [] });
    });
  }
  it("an ask step's paths are its answers plus timeout", () => {
    const shipped = JSON.parse(readFileSync(new URL("../../../workflows/safety-alert.v2.json", import.meta.url), "utf8")) as Spec;
    const ask = shipped.steps.find((x) => x.type === "ask")!;
    expect(outcomesFor(ask)).toEqual(["cleared", "need_help", "timeout", "failed"]);
    expect(outcomesFor({ id: "a", type: "ask" })).toEqual(["approve", "decline", "timeout", "failed"]);
    expect(() => resolveOutcome(ask, { status: "done" })).toThrow(/needs an outcome/);
    expect(resolveOutcome(ask, { status: "done", outcome: "need_help" })).toBe("need_help");
  });
  it("rejects unknown outcomes and unreachable steps", () => {
    const s = load("conveyor-danger-zone.v3.json");
    s.edges.push({ from: "ack", to: "close", on: "maybe" });
    s.steps.push({ id: "orphan", type: "record", module: "erp" });
    const v = validateSpec(s);
    expect(v.ok).toBe(false);
    expect(v.errors.join(" ")).toMatch(/maybe/);
    expect(v.errors.join(" ")).toMatch(/orphan/);
  });
});

describe("engine", () => {
  const s = load("conveyor-danger-zone.v3.json");
  const verify = s.steps.find((x) => x.id === "verify")!;
  it("decides ai_check from confidence, not the model", () => {
    expect(resolveOutcome(verify, { status: "done", confidence: 0.94 })).toBe("pass");
    expect(resolveOutcome(verify, { status: "done", confidence: 0.5 })).toBe("low_confidence");
  });
  it("follows edges and kills the branch not taken", () => {
    expect(nextSteps(s, "ack", "timeout").map((x) => x.id)).toEqual(["escalate"]);
    const state: any = { alert: { status: "done", edge_taken: "done" }, verify: { status: "done", edge_taken: "pass", confidence: 0.94 }, siren: { status: "done", edge_taken: "done" }, announce: { status: "done", edge_taken: "done" }, ack: { status: "done", edge_taken: "acknowledged" } };
    const dead = deadSteps(s, state);
    expect([...dead].sort()).toEqual(["assign", "escalate", "learn", "stop"]);
    expect(notTakenReason(s, state, "learn")).toBe("Not needed: 94 % ≥ 85 %");
    expect(notTakenReason(s, state, "escalate")).toBe("Not needed: acknowledged");
  });
  it("blocks dangerous devices by pattern", () => {
    const p = ["conveyor.*", "crane.*", "power.isolation.*"];
    expect(deviceBlocked("conveyor.conveyor_2.stop", p)).toBe(true);
    expect(deviceBlocked("siren.conveyor_2", p)).toBe(false);
  });
});

describe("layout routine", () => {
  it("places every step once, in its module lane, left to right", () => {
    for (const f of readdirSync(WF).filter((x) => x.endsWith(".json"))) {
      const s = load(f);
      const L = layout(s, lanes);
      const cells = new Set<string>();
      for (const st of s.steps) {
        const n = L.nodes[st.id];
        expect(n, `${f}:${st.id}`).toBeTruthy();
        const key = n.lane + ":" + n.col;
        expect(cells.has(key), `${f}: clash at ${key}`).toBe(false);
        cells.add(key);
      }
      for (const e of s.edges) expect(L.nodes[e.to].col, `${f}: ${e.from}→${e.to}`).toBeGreaterThan(L.nodes[e.from].col);
    }
  });
});

describe("telemetry rules", () => {
  const rule = { id: "t", asset: "c2", metric: "temp", kind: "threshold" as const, op: ">" as const, value: 80, for_s: 120, cooldown_s: 600 };
  it("opens once after the duration, debounces repeats, clears on return", () => {
    const e = new RulesEngine([rule]);
    const t = 1_000_000;
    expect(e.evaluate({ asset: "c2", metric: "temp", value: 85, ts: t })).toEqual([]);
    expect(e.evaluate({ asset: "c2", metric: "temp", value: 86, ts: t + 60_000 })).toEqual([]);
    const open = e.evaluate({ asset: "c2", metric: "temp", value: 87, ts: t + 121_000 });
    expect(open.map((x) => x.phase)).toEqual(["open"]);
    expect(e.evaluate({ asset: "c2", metric: "temp", value: 88, ts: t + 180_000 })).toEqual([]);
    expect(e.evaluate({ asset: "c2", metric: "temp", value: 70, ts: t + 240_000 }).map((x) => x.phase)).toEqual(["clear"]);
  });
  it("respects the cool-down after a clear", () => {
    const e = new RulesEngine([{ ...rule, for_s: 0 }]);
    const t = 0;
    expect(e.evaluate({ asset: "c2", metric: "temp", value: 90, ts: t }).length).toBe(1);
    e.evaluate({ asset: "c2", metric: "temp", value: 70, ts: t + 1000 });
    expect(e.evaluate({ asset: "c2", metric: "temp", value: 90, ts: t + 60_000 })).toEqual([]);
    expect(e.evaluate({ asset: "c2", metric: "temp", value: 90, ts: t + 700_000 }).length).toBe(1);
  });
  it("detects machine state changes", () => {
    const e = new RulesEngine([{ id: "s", asset: "c2", metric: "state", kind: "state_change", from: "running", to: "stopped" }]);
    e.evaluate({ asset: "c2", metric: "state", value: "running", ts: 0 });
    expect(e.evaluate({ asset: "c2", metric: "state", value: "stopped", ts: 1000 }).length).toBe(1);
  });
});

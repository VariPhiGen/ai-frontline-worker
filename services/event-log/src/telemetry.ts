import type { TelemetryRule } from "./config.js";

/**
 * Fixed rules over the telemetry stream, no model. One breach opens one
 * condition; repeats inside the cool-down join it; a return to normal clears it.
 * Only open and clear wake the brain.
 */
export interface Reading { asset: string; metric: string; value: number | string; ts?: number }
export interface Transition { phase: "open" | "clear"; rule: TelemetryRule; reading: Reading; detail: string }

interface RuleState {
  breachSince: number | null;    // first time the condition was seen (for duration rules)
  open: boolean;
  lastOpenedAt: number | null;
  repeats: number;
  last: { value: number | string; ts: number } | null;
}

export class RulesEngine {
  private state = new Map<string, RuleState>();
  constructor(private rules: TelemetryRule[]) {}
  /** Replaces the rule set (site rules plus rules saved at runtime); state of rules that stay is kept. */
  setRules(rules: TelemetryRule[]) { this.rules = rules; for (const id of [...this.state.keys()]) if (!rules.some((r) => r.id === id)) this.state.delete(id); }
  list() { return this.rules; }
  /** Open conditions now (for status pages). */
  openNow() { return this.rules.filter((r) => this.state.get(r.id)?.open).map((r) => r.id); }

  private st(id: string): RuleState {
    let s = this.state.get(id);
    if (!s) { s = { breachSince: null, open: false, lastOpenedAt: null, repeats: 0, last: null }; this.state.set(id, s); }
    return s;
  }

  evaluate(r: Reading): Transition[] {
    const ts = r.ts ?? Date.now();
    const out: Transition[] = [];
    for (const rule of this.rules) {
      if (rule.asset !== r.asset || rule.metric !== r.metric) continue;
      const s = this.st(rule.id);
      const breach = this.breach(rule, r, s, ts);
      s.last = { value: r.value, ts };
      if (breach) {
        if (s.breachSince === null) s.breachSince = ts;
        const heldFor = (ts - s.breachSince) / 1000;
        if (heldFor < (rule.for_s ?? 0)) continue;
        if (s.open) { s.repeats++; continue; }
        const cooling = s.lastOpenedAt !== null && (ts - s.lastOpenedAt) / 1000 < (rule.cooldown_s ?? 0);
        if (cooling) { s.repeats++; continue; }
        s.open = true; s.lastOpenedAt = ts; s.repeats = 0;
        out.push({ phase: "open", rule, reading: r, detail: describe(rule, r) });
      } else {
        s.breachSince = null;
        if (s.open && rule.kind !== "state_change") {
          s.open = false;
          out.push({ phase: "clear", rule, reading: r, detail: `${rule.asset} ${rule.metric} back to normal (${r.value})` });
        }
        if (rule.kind === "state_change") s.open = false;
      }
    }
    return out;
  }

  private breach(rule: TelemetryRule, r: Reading, s: RuleState, ts: number): boolean {
    switch (rule.kind) {
      case "threshold": {
        const v = Number(r.value), t = Number(rule.value);
        switch (rule.op ?? ">") { case ">": return v > t; case ">=": return v >= t; case "<": return v < t; case "<=": return v <= t; }
        return false;
      }
      case "state_change":
        return s.last !== null && String(s.last.value) === rule.from && String(r.value) === rule.to;
      case "rate": {
        if (!s.last) return false;
        const mins = (ts - s.last.ts) / 60000;
        if (mins <= 0) return false;
        return (Number(r.value) - Number(s.last.value)) / mins >= (rule.per_min ?? Infinity);
      }
    }
  }
}

function describe(rule: TelemetryRule, r: Reading): string {
  switch (rule.kind) {
    case "threshold": return `${rule.asset} ${rule.metric} ${r.value} ${rule.op ?? ">"} ${rule.value}${rule.for_s ? ` for ${rule.for_s} s` : ""}`;
    case "state_change": return `${rule.asset} ${rule.metric} changed ${rule.from} → ${rule.to}`;
    case "rate": return `${rule.asset} ${rule.metric} rising faster than ${rule.per_min}/min (now ${r.value})`;
  }
}

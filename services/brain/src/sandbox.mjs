// Runs small pieces of JavaScript for workflows and workers: calculations and data transformations.
// Each run gets its own thread with a memory cap and a time limit, and a fresh context that holds
// only plain data (passed in as JSON text and parsed inside), so the code cannot reach files,
// the network, environment variables or the server. eval / new Function are switched off.
import { Worker } from "node:worker_threads";
import vm from "node:vm";

const THREAD = `
const { parentPort, workerData } = require("node:worker_threads");
const vm = require("node:vm");
const { code, json, timeoutMs } = workerData;
const ctx = vm.createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false }, microtaskMode: "afterEvaluate" });
const prelude = \`
  "use strict";
  const __logs = [];
  const console = { log: (...a) => { if (__logs.length < 50) __logs.push(a.map((x) => typeof x === "string" ? x : JSON.stringify(x)).join(" ").slice(0, 500)); } };
  const __in = JSON.parse(\${JSON.stringify(json)});
  const input = __in.input, steps = __in.steps, trigger = __in.trigger, vars = __in.vars;
  const round = (x, d = 2) => Math.round(x * 10 ** d) / 10 ** d;
  const sum = (...a) => a.flat().reduce((s, x) => s + Number(x || 0), 0);
  const avg = (...a) => { const f = a.flat(); return f.length ? sum(f) / f.length : 0; };
\`;
let body = "return (" + code + "\\n);";
try { new vm.Script("(function () {\\n" + body + "\\n})"); } catch { body = code; }
const src = prelude + "const __out = (function () {\\n" + body + "\\n})();\\nif (__out && typeof __out.then === 'function') throw new Error('return a value, not a promise (no await or async here)');\\nJSON.stringify({ value: __out === undefined ? null : __out, logs: __logs });";
try {
  const text = vm.runInContext(src, ctx, { timeout: timeoutMs, filename: "step.js" });
  parentPort.postMessage({ ok: true, ...JSON.parse(text) });
} catch (e) {
  parentPort.postMessage({ ok: false, error: String(e && e.message || e).slice(0, 300) });
}
`;

/** Compiles without running: returns an error message, or null if the code is valid. */
export function compileError(code) {
  if (typeof code !== "string" || !code.trim()) return "no code";
  try { new vm.Script("(function () {\nreturn (" + code + "\n);\n})"); return null; } catch { /* not one expression */ }
  try { new vm.Script("(function () {\n" + code + "\n})", { filename: "step.js" }); return null; }
  catch (e) { return e.message; }
}

/** Runs code with { input, steps, trigger, vars }. Resolves { ok, value, logs } or { ok:false, error }. */
export function runCode(code, data = {}, { timeoutMs = 1000, memoryMb = 32 } = {}) {
  const err = compileError(code);
  if (err) return Promise.resolve({ ok: false, error: `The code does not compile: ${err}` });
  let json;
  try { json = JSON.stringify({ input: data.input ?? null, steps: data.steps ?? {}, trigger: data.trigger ?? {}, vars: data.vars ?? {} }); }
  catch { return Promise.resolve({ ok: false, error: "inputs must be plain data" }); }
  if (json.length > 1_000_000) return Promise.resolve({ ok: false, error: "inputs are too large (1 MB limit)" });
  return new Promise((resolve) => {
    const w = new Worker(THREAD, { eval: true, workerData: { code, json, timeoutMs }, env: {}, resourceLimits: { maxOldGenerationSizeMb: memoryMb, maxYoungGenerationSizeMb: 8, codeRangeSizeMb: 8, stackSizeMb: 2 } });
    const kill = setTimeout(() => { w.terminate(); resolve({ ok: false, error: `took longer than ${timeoutMs} ms` }); }, timeoutMs + 1500);
    w.once("message", (m) => { clearTimeout(kill); w.terminate(); resolve(m.ok === false && /Script execution timed out/.test(m.error) ? { ok: false, error: `took longer than ${timeoutMs} ms` } : m); });
    w.once("error", (e) => { clearTimeout(kill); resolve({ ok: false, error: /memory/i.test(e.message) ? `used more than ${memoryMb} MB` : e.message.slice(0, 300) }); });
  });
}

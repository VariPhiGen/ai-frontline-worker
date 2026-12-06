// Client for the platform's own code sandbox (services/sandbox). Workflow code steps, custom code
// steps, workers' Python and report files all run there — on this site's server, with no internet —
// never inside a model provider. The model only reads and writes text.
import { env } from "./config.mjs";

const SAFE = /[^A-Za-z0-9_.-]/g;
export const sessionOf = (x) => String(x || "scratch").replace(SAFE, "_").slice(0, 80) || "scratch";

async function call(path, { method = "POST", body, raw = false, timeoutMs = 90000 } = {}) {
  if (!env.sandboxUrl) throw new Error("The code sandbox is not set up (SANDBOX_URL).");
  let res;
  try {
    res = await fetch(`${env.sandboxUrl}${path}`, {
      method,
      headers: { ...(env.sandboxToken ? { authorization: `Bearer ${env.sandboxToken}` } : {}), ...(body !== undefined && !Buffer.isBuffer(body) ? { "content-type": "application/json" } : {}) },
      body: body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (e) {
    throw new Error(`The code sandbox is not reachable (${e.cause?.code ?? e.message}). Is the sandbox service running?`);
  }
  if (raw) return res;
  const t = await res.text();
  let j; try { j = JSON.parse(t); } catch { j = { error: t }; }
  if (!res.ok) throw new Error(`sandbox ${res.status}: ${j.error ?? t}`.slice(0, 300));
  return j;
}

/**
 * Runs Python. data: { steps, trigger, vars, input }. The code sets `result` (or is one expression).
 * Resolves { ok, value, stdout, files } or { ok: false, error }. Never throws.
 */
export async function runCode(code, data = {}, { session = "scratch", timeoutS = 20 } = {}) {
  if (!String(code ?? "").trim()) return { ok: false, error: "no code" };
  try { return await call("/run", { body: { session: sessionOf(session), code, timeout_s: timeoutS, ...data }, timeoutMs: (timeoutS * 3 + 60) * 1000 /* may wait for a free slot */ }); }
  catch (e) { return { ok: false, error: e.message }; }
}

/** Builds an Excel/Word/PDF/PowerPoint file from a report description (see services/sandbox/reports.py). */
export async function makeReport(spec, session) {
  return call("/report", { body: { session: sessionOf(session), spec }, timeoutMs: 120000 });
}

export const listFiles = (session) => call(`/files/${sessionOf(session)}`, { method: "GET" });
export const fileResponse = (session, name) => call(`/files/${sessionOf(session)}/${encodeURIComponent(name)}`, { method: "GET", raw: true });
export const writeFile = (session, name, content) => call(`/files/${sessionOf(session)}/${encodeURIComponent(name)}`, { method: "PUT", body: Buffer.from(String(content), "utf8") });

export async function health() {
  try { return await call("/healthz", { method: "GET", timeoutMs: 3000 }); } catch (e) { return { ok: false, error: e.message }; }
}

/** Download card for a file in a session. */
export const fileCard = (session, f) => ({ type: "file", session: sessionOf(session), name: f.name, size: f.size ?? null });

/** Light checks without running anything: the code must set `result` or be one expression, and use steps that exist. */
export function codeProblems(code, stepIds = []) {
  const src = String(code ?? "");
  const out = [];
  if (!src.trim()) return ["no code"];
  if (!/\bresult\s*=/.test(src) && src.trim().includes("\n")) out.push("multi-line code must set result = …");
  if (/\b(import|from)\s+(os|subprocess|socket|requests|urllib|http|shutil|ctypes)\b/.test(src)) out.push("no system or network modules in workflow code");
  for (const m of src.matchAll(/value\(\s*["']([^"']+)["']|steps\[\s*["']([^"']+)["']\s*\]/g)) {
    const id = m[1] ?? m[2];
    if (stepIds.length && !stepIds.includes(id)) out.push(`uses step "${id}", which is not in this workflow`);
  }
  return out;
}

// HTTP clients: the event log, the enterprise modules (VMS, Home Assistant, ERP, People, Sumi, training).
import { env } from "./config.mjs";

export class HttpError extends Error {
  constructor(status, message, body) { super(message); this.status = status; this.body = body; }
}

async function call(url, method = "GET", body, headers = {}, timeoutMs = 15000) {
  const h = { accept: "application/json", ...headers };
  if (body !== undefined) h["content-type"] = "application/json";
  let res;
  try {
    res = await fetch(url, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    throw new HttpError(503, `${new URL(url).host} is not reachable (${err.cause?.code ?? err.message})`);
  }
  const text = await res.text();
  let data = text;
  try { data = text ? JSON.parse(text) : null; } catch { /* plain text */ }
  if (!res.ok) throw new HttpError(res.status, typeof data === "object" && data?.error ? data.error : `${method} ${new URL(url).pathname} → ${res.status}`, data);
  return data;
}

/** Event log REST API. */
export function el(path, method = "GET", body) {
  const headers = env.eventLogToken ? { authorization: `Bearer ${env.eventLogToken}` } : {};
  return call(env.eventLogUrl + path, method, body, headers);
}

// Module addresses and tokens set in Settings → Integrations win over .env.
let overrides = {};
export function setModuleOverrides(o) { overrides = o ?? {}; }

/** Base URL of an enterprise module: Settings first, then its *_URL variable. */
export function moduleBase(site, moduleId) {
  const m = (site.modules ?? []).find((x) => x.id === moduleId);
  const key = m?.base_url_env ?? `${moduleId.toUpperCase()}_URL`;
  const url = overrides[moduleId]?.url || process.env[key];
  if (!url) throw new HttpError(503, `${m?.name ?? moduleId} is not connected (set ${key})`);
  return url.replace(/\/$/, "");
}

/** Whether a module has an address (Settings → Integrations or its *_URL variable). */
export function moduleConnected(site, moduleId) {
  try { moduleBase(site, moduleId); return true; } catch { return false; }
}

function moduleHeaders(moduleId) {
  const token = overrides[moduleId]?.token || process.env[`${moduleId.toUpperCase()}_TOKEN`];
  return token ? { authorization: `Bearer ${token}` } : {};
}

export async function mod(site, moduleId, path, method = "GET", body) {
  return call(moduleBase(site, moduleId) + path, method, body, moduleHeaders(moduleId));
}

/** Fetches binary data (camera stills). */
export async function fetchBytes(url, headers = {}) {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new HttpError(res.status, `could not fetch ${url}`);
  return { type: (res.headers.get("content-type") ?? "").split(";")[0], bytes: Buffer.from(await res.arrayBuffer()) };
}

export { call as httpCall, moduleHeaders };

import { timingSafeEqual } from "node:crypto";

/**
 * API keys. Configure with
 *   API_KEYS="engine:<key>:write,chat:<key>:write,screen:<key>:read"
 * and/or EVENT_LOG_TOKEN (an admin key named "admin").
 * read  = GET endpoints and pages
 * write = everything a worker needs (runs, steps, follow-ups, workflows, telemetry)
 * Send as  Authorization: Bearer <key>,  X-API-Key: <key>,  or ?key=<key> (pages only).
 */
export type Scope = "read" | "write" | "admin";
export interface ApiKey { name: string; key: string; scope: Scope }

export function loadKeys(env = process.env): ApiKey[] {
  const keys: ApiKey[] = [];
  if (env.EVENT_LOG_TOKEN) keys.push({ name: "admin", key: env.EVENT_LOG_TOKEN, scope: "admin" });
  for (const part of (env.API_KEYS ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
    const [name, key, scope = "write"] = part.split(":");
    if (!name || !key) continue;
    if (!["read", "write", "admin"].includes(scope)) throw new Error(`API_KEYS: bad scope "${scope}" for ${name}`);
    if (key.length < 16) console.warn(`API key "${name}" is shorter than 16 characters`);
    keys.push({ name, key, scope: scope as Scope });
  }
  return keys;
}

const RANK: Record<Scope, number> = { read: 1, write: 2, admin: 3 };

export function findKey(keys: ApiKey[], presented: string | undefined): ApiKey | null {
  if (!presented) return null;
  const p = Buffer.from(presented);
  for (const k of keys) {
    const b = Buffer.from(k.key);
    if (b.length === p.length && timingSafeEqual(b, p)) return k;
  }
  return null;
}

export function allows(key: ApiKey | null, need: Scope, openMode: boolean): boolean {
  if (openMode) return true;
  return !!key && RANK[key.scope] >= RANK[need];
}

export function presentedKey(headers: Record<string, unknown>, query: Record<string, unknown> | undefined, allowQuery: boolean): string | undefined {
  const auth = headers["authorization"];
  if (typeof auth === "string" && auth.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim();
  const x = headers["x-api-key"];
  if (typeof x === "string") return x.trim();
  if (allowQuery && query && typeof query.key === "string") return query.key;
  return undefined;
}

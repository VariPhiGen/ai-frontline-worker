import type { Db } from "./db.js";
import type { SiteConfig } from "./config.js";

/** Checks each configured module and records the result. A failure shows red on the Modules page. */
export async function checkModules(db: Db, site: SiteConfig): Promise<void> {
  await Promise.all(site.modules.map(async (m) => {
    const base = process.env[m.base_url_env];
    if (!base) return;
    const url = base.replace(/\/$/, "") + m.health_path;
    const headers: Record<string, string> = {};
    if (m.id === "home_assistant" && process.env.HOME_ASSISTANT_TOKEN) headers.authorization = `Bearer ${process.env.HOME_ASSISTANT_TOKEN}`;
    const t0 = Date.now();
    let ok = false, code: number | null = null, error: string | null = null;
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(5000) });
      code = res.status; ok = res.ok;
      if (!ok) error = `HTTP ${res.status}`;
    } catch (e: any) {
      error = e.name === "TimeoutError" ? "timeout" : (e.cause?.code ?? e.message ?? "unreachable");
    }
    await db.query(`INSERT INTO module_checks (module, ok, status_code, ms, error) VALUES ($1,$2,$3,$4,$5)`,
      [m.id, ok, code, ok ? Date.now() - t0 : null, error]);
  }));
  await db.query(`DELETE FROM module_checks WHERE checked_at < now() - interval '3 days'`);
}

export function startHealthLoop(db: Db, site: SiteConfig, everyS: number): NodeJS.Timeout {
  const run = () => checkModules(db, site).catch((e) => console.error("module check failed", e.message));
  run();
  return setInterval(run, Math.max(10, everyS) * 1000);
}

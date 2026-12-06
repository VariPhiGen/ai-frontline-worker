import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { Service } from "./service.js";
import { HttpError } from "./service.js";

const here = dirname(fileURLToPath(import.meta.url));
const TEMPLATE_DIR = [join(here, "..", "templates"), join(here, "templates")].find(existsSync) ?? join(here, "..", "templates");
const cache = new Map<string, string>();
function tpl(name: string): string {
  if (process.env.NODE_ENV === "production" && cache.has(name)) return cache.get(name)!;
  const s = readFileSync(join(TEMPLATE_DIR, name), "utf8");
  cache.set(name, s);
  return s;
}

export const PAGES = ["control_room", "history", "insights", "modules", "followups"] as const;
export type PageName = (typeof PAGES)[number];
const TITLES: Record<PageName, string> = {
  control_room: "Control room", history: "History", insights: "Insights", modules: "Modules", followups: "Follow-ups"
};
const SCRIPTS: Record<PageName, string[]> = {
  control_room: ["layout.js", "control-room.js"], history: ["history.js"], insights: ["insights.js"],
  modules: ["modules.js"], followups: ["followups.js"]
};

/** JSON that is safe inside a <script> tag. */
export function safeJson(v: unknown): string {
  return JSON.stringify(v).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

/**
 * A full, self-contained page. The data sits in one block,
 *   <script id="afw-data" type="application/json">…</script>
 * so a worker can re-save only that block with save_page.
 */
export function assemble(page: PageName, data: unknown, title?: string): string {
  const scripts = ["common.js", ...SCRIPTS[page]].map((f) => tpl(f)).join("\n");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title ?? TITLES[page])}</title>
<style>${tpl("base.css")}</style></head>
<body><div id="app"></div>
<script id="afw-data" type="application/json">${safeJson(data)}</script>
<script>${scripts}</script>
</body></html>`;
}

function escapeHtml(s: string) { return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!)); }

export async function pageData(svc: Service, page: PageName, opts: { event_id?: string; mode?: "live" | "replay" } = {}) {
  const site = svc.site;
  const base = { page, product: site.product_name, brand: site.brand ? { name: site.brand.name, tagline: site.brand.tagline, logo_svg: site.brand.logo_svg } : null, site: site.site, theme: site.theme, saved_at: new Date().toISOString() };
  switch (page) {
    case "control_room": {
      const today = await svc.statsToday();
      const recent = await svc.listRuns({ limit: 20 });
      const open = recent.filter((r) => !r.closed).map((r) => ({ event_id: r.event_id, name: r.name, done: r.progress.done, total: r.progress.total }));
      const eventId = opts.event_id ?? open[0]?.event_id;
      if (!eventId) {
        const armed = await svc.listSpecs();
        const last = recent[0];
        return { ...base, mode: "waiting", today, armed: armed.map((a: any) => ({ workflow_id: a.workflow_id, name: a.name, version: a.version })), last_job: last ? { event_id: last.event_id, name: last.name, result: last.result, close_s: last.close_s } : null };
      }
      const run = await svc.getRun(eventId);
      return {
        ...base, mode: opts.mode ?? "live", lanes: site.lanes, today, open_jobs: open,
        blocked_devices: site.safety.blocked_devices, blocked_reason: site.safety.blocked_reason,
        run: { event_id: run.event_id, workflow_id: run.workflow_id, version: run.version, name: run.name, trigger: run.trigger, zone: run.zone, opened_at: run.opened_at, closed: run.closed },
        spec: run.spec,
        events: run.rows.map((r: any) => ({ step_id: r.step_id, status: r.status, started_at: r.started_at, ended_at: r.ended_at, actor: r.actor, module: r.module, device: r.device, result: r.result, edge_taken: r.edge_taken, proof_ref: r.proof_ref, confidence: r.confidence, created_at: r.created_at }))
      };
    }
    case "history":
      return { ...base, runs: await svc.listRuns({ limit: 200 }) };
    case "insights": {
      const today = await svc.statsToday();
      const runs = await svc.listRuns({ date: new Date().toISOString().slice(0, 10), limit: 500 });
      const names = [...new Set(runs.map((r) => r.name))];
      const hours = new Map<string, { hour: string; total: number; by: Record<string, number> }>();
      for (const r of runs) {
        const hh = String(new Date(r.opened_at).getHours()).padStart(2, "0") + ":00";
        const b = hours.get(hh) ?? { hour: hh, total: 0, by: {} };
        b.total++; b.by[r.name] = (b.by[r.name] ?? 0) + 1; hours.set(hh, b);
      }
      return { ...base, today, workflow_names: names, by_hour: [...hours.values()].sort((a, b) => a.hour.localeCompare(b.hour)) };
    }
    case "modules":
      return { ...base, modules: await svc.modulesStatus() };
    case "followups":
      return { ...base, stats: await svc.followUpStats(), followups: await svc.listFollowUps() };
  }
  throw new HttpError(404, `unknown page ${page}`);
}

export async function renderPage(svc: Service, page: PageName, opts: { event_id?: string; mode?: "live" | "replay" } = {}) {
  if (!PAGES.includes(page)) throw new HttpError(404, `unknown page ${page}; use ${PAGES.join(", ")}`);
  const data = await pageData(svc, page, opts);
  const html = assemble(page, data, `${svc.site.product_name} · ${TITLES[page]}`);
  return { page, html, bytes: Buffer.byteLength(html), data_block_id: "afw-data" };
}
